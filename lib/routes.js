import { credentialRefStatus } from './secrets.js'
import { isTrustedWriteRequest, rejectUntrustedRequest, rejectUntrustedWrite } from './http-guard.js'
import { buildGitSnapshot, isGitDir, SNAPSHOT_CACHE_TTL_MS, clearSnapshotCache } from './git-local.js'
import { selectChipRepoDir } from './session-git.js'
import { GiteaClient } from './gitea-client.js'
import { getCachedClient } from './client-cache.js'
import { getChipEnrichment, chipScopeKey, chipCacheKey } from './chip-cache.js'
import { parseRemoteRepo } from './repo-link.js'
import { handleHubRequest } from './routes-hub.js'

export function writeJson(res, code, body) {
  try {
    res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(JSON.stringify(body))
  } catch { /* socket closed */ }
}

// #85: the webhook endpoint is unauthenticated by nature. Guard the buffer the
// sandbox keeps: only a valid signature is worth recording, and a flood must
// not be able to evict the legitimate entries.
const WEBHOOK_WINDOW_MS = 60_000
const WEBHOOK_MAX_PER_SOURCE = 60
const WEBHOOK_MAX_BYTES = 1024 * 1024
const webhookHits = new Map()

/**
 * Per-source sliding-window allowance for the webhook endpoint.
 *
 * @param {string} [sourceIp] - peer address (`unknown` when absent).
 * @param {number} [now=Date.now()] - clock, injectable for tests.
 * @returns {boolean} true when the request may proceed.
 */
export function allowWebhookSource(sourceIp, now = Date.now()) {
  const ip = String(sourceIp || 'unknown')
  const hits = (webhookHits.get(ip) || []).filter((at) => now - at < WEBHOOK_WINDOW_MS)
  if (hits.length >= WEBHOOK_MAX_PER_SOURCE) {
    webhookHits.set(ip, hits)
    return false
  }
  hits.push(now)
  webhookHits.set(ip, hits)
  // Keep the map bounded: drop sources without a hit in the window.
  if (webhookHits.size > 500) {
    for (const [key, times] of webhookHits) {
      const live = times.filter((at) => now - at < WEBHOOK_WINDOW_MS)
      if (live.length === 0) webhookHits.delete(key)
      else webhookHits.set(key, live)
      if (webhookHits.size <= 400) break
    }
  }
  return true
}

/** #85: only a verified payload belongs in the replay ring. */
export function shouldRecordWebhook(signatureStatus) {
  return signatureStatus === 'valid'
}

export function readBody(req, maxBytes = 256 * 1024) {
  return new Promise((resolve, reject) => {
    // #83: a handler that awaits before reading can find the stream already
    // consumed. Subscribing after 'end' fired would never resolve (silent hang).
    if (req.readableEnded === true || req.destroyed === true) {
      resolve(Buffer.alloc(0))
      return
    }
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > maxBytes) { reject(new Error('body too large')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

export function registerHttpRoutes(ctx, options) {
  const {
    parseConfig,
    live,
    getSettingsScope,
    resolveToken,
    eventsStore,
    giteaEventsService,
    pinGitFromSessionLog,
    execFile,
  } = options

  const getService = (c, name) => (c && typeof c.get === 'function' ? c.get(name) : (c && c[name]))

  const tokenConfigured = options.tokenConfigured || (async (tokenEnv) => {
    try {
      const val = await resolveToken(tokenEnv)
      return !!val
    } catch { return false }
  })

  const resolveConnection = options.resolveConnection || (() => {
    try {
      if (ctx && typeof ctx.get === 'function') {
        return ctx.get('connection')
      }
    } catch { /* ignore */ }
    try {
      if (ctx && ctx.connection) {
        return ctx.connection
      }
    } catch { /* ignore */ }
    return undefined
  })

  const routeOptions = (peer) => ({
    get connection() {
      return options.connection || resolveConnection()
    },
    // DSH 0.3 WebServer admits the route before calling the handler and passes
    // the admitted Peer; its auth fence is authoritative, so the handler must
    // not authenticate a second time. DSH 0.2.x passes no Peer and still needs
    // the Connection delegation in the guard below.
    peer,
  })

  // The Host Settings service is the only persistence path for live Config
  // fields. Report it to the form so a remote page renders read-only values
  // ("writable": false) instead of hiding the whole section.
  const settingsWritable = () => {
    try {
      if (typeof options.isSettingsReady === 'function') return !!options.isSettingsReady()
    } catch { /* treat as unavailable */ }
    return true
  }

  async function configResponse() {
    const cfg = { ...live() }
    delete cfg.webhookSecret
    const status = credentialRefStatus(cfg.tokenEnv)
    return {
      ok: true,
      config: cfg,
      tokenConfigured: await tokenConfigured(cfg.tokenEnv),
      tokenEnvError: status.ok ? '' : status.error,
      writable: settingsWritable(),
      // #49: what the plugin actually registered, so the form can show the
      // active surface and any selection pattern that matched nothing.
      toolSurface: typeof options.toolSurface === 'function' ? options.toolSurface() : undefined,
      // 0.8.8: the Host is the authority on which preset names it accepts. The
      // form renders this list, so a stale client bundle can never offer a
      // preset the running Host would reject (the 0.8.7 dropdown bug).
      presets: Array.isArray(options.presets) ? options.presets : undefined,
    }
  }

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/config',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method === 'GET') {
        if (rejectUntrustedRequest(req, res, routeOptions(peer))) return
        writeJson(res, 200, await configResponse())
        return
      }
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method', message: 'GET or POST' } })
        return
      }
      if (rejectUntrustedWrite(req, res, routeOptions(peer))) return
      const settingsScope = getSettingsScope()
      if (!settingsScope) {
        writeJson(res, 503, { ok: false, error: { code: 'settings', message: 'settings not ready' } })
        return
      }
      if (!settingsWritable()) {
        writeJson(res, 503, { ok: false, error: { code: 'settings', message: 'Host Settings service is unavailable; configuration cannot be persisted' } })
        return
      }
      let raw
      try { raw = await readBody(req) } catch (e) {
        writeJson(res, 400, { ok: false, error: { code: 'body', message: e.message } })
        return
      }
      let payload
      try { payload = JSON.parse(raw.toString('utf8') || '{}') } catch {
        writeJson(res, 400, { ok: false, error: { code: 'json', message: 'invalid json' } })
        return
      }
      if (payload && typeof payload.config === 'object') payload = payload.config
      const rawCurrent = (typeof getSettingsScope === 'function' && getSettingsScope()?.get?.()) || live() || {}
      const current = live()
      const merged = { ...current, ...payload }
      // #314 & #331: Preserve existing webhookSecret in settings document when UI form submits without it
      if (rawCurrent && ('webhookSecret' in rawCurrent) && !('webhookSecret' in payload)) {
        merged.webhookSecret = rawCurrent.webhookSecret
      } else if (payload && ('webhookSecret' in payload)) {
        merged.webhookSecret = payload.webhookSecret
      }
      let parsed
      try { parsed = parseConfig(merged) } catch (e) {
        writeJson(res, 400, { ok: false, error: { code: 'schema', message: String(e?.message || e) } })
        return
      }
      const cred = credentialRefStatus(parsed.tokenEnv)
      if (!cred.ok) {
        writeJson(res, 400, { ok: false, error: { code: 'tokenEnv', message: cred.error } })
        return
      }
      try {
        await settingsScope.update(parsed)
        writeJson(res, 200, await configResponse())
      } catch (e) {
        writeJson(res, 500, { ok: false, error: { code: 'save', message: String(e?.message || e) } })
      }
    },
  }), 'dsh-gitea: /config')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/webhook',
    // Forgejo cannot carry a DSH browser session; this endpoint authenticates
    // itself with the HMAC signature check below. DSH 0.3.x web routes default
    // to `required`, so the public webhook must opt out explicitly.
    auth: 'anonymous',
    handler: async (req, res, peer) => {
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'method', message: 'POST' } })
        return
      }
      const declared = Number(req.headers['content-length'])
      if (Number.isFinite(declared) && declared > WEBHOOK_MAX_BYTES) {
        writeJson(res, 413, { ok: false, error: { code: 'too_large', message: 'webhook payload too large' } })
        return
      }
      const sourceIp = req.socket?.remoteAddress
      if (!allowWebhookSource(sourceIp)) {
        writeJson(res, 429, { ok: false, error: { code: 'rate_limited', message: 'too many webhook requests from this source' } })
        return
      }
      try {
        const raw = await readBody(req, WEBHOOK_MAX_BYTES)
        const bodyText = raw.toString('utf8')
        let payload = {}
        try { payload = JSON.parse(bodyText || '{}') } catch { payload = {} }

        const { verifySignature } = await import('./webhook-signature.js')
        const { recordWebhook } = await import('./webhook-sandbox.js')
        const cfg = live()
        const secretEnv = cfg.webhookSecretEnv || ''
        const signature = String(req.headers['x-gitea-signature'] || req.headers['x-hub-signature-256'] || '')
          .replace(/^sha256=/, '')

        let signatureStatus = 'unsigned'
        let secret = null
        if (secretEnv) {
          try { secret = await resolveToken(secretEnv) } catch { /* ignore */ }
        }

        if (!secretEnv || !secret) {
          signatureStatus = 'unconfigured'
        } else if (!signature) {
          signatureStatus = 'unsigned'
        } else if (!verifySignature(secret, bodyText, signature)) {
          signatureStatus = 'invalid'
        } else {
          signatureStatus = 'valid'
        }

        // #85: an unsigned/invalid/unconfigured payload is rejected below; it
        // must not enter the shared replay ring and evict real events.
        if (shouldRecordWebhook(signatureStatus)) {
          recordWebhook({
            headers: req.headers,
            rawBody: bodyText,
            payload,
            signatureStatus,
            sourceIp,
          })
        }

        if (signatureStatus === 'unconfigured') {
          writeJson(res, 401, { ok: false, error: { code: 'signature', message: 'webhook secret not configured' } })
          return
        }
        if (signatureStatus !== 'valid') {
          writeJson(res, 401, { ok: false, error: { code: 'signature', message: 'invalid webhook signature' } })
          return
        }

        const event = String(req.headers['x-gitea-event'] || req.headers['x-github-event'] || '')
        const action = String(payload.action || '')
        const ev = eventsStore.fromWebhook({ event, action, payload })
        eventsStore.push(ev)
        try {
          giteaEventsService.emit({ event, action, payload, ev })
        } catch { /* isolated */ }
        // push notifications for critical events (new PR / failed CI)
        try {
          const { pushNotify } = await import('./push-notify.js')
          await pushNotify(ev, { webhookUrl: live().notifyWebhook })
        } catch { /* notification failure must not fail webhook */ }
        writeJson(res, 200, { ok: true, event: ev.type })
      } catch (e) {
        writeJson(res, 400, { ok: false, error: { code: 'webhook', message: String(e?.message || e) } })
      }
    },
  }), 'dsh-gitea: /webhook')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/events',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method !== 'GET') {
        writeJson(res, 405, { ok: false, error: { code: 'method', message: 'GET' } })
        return
      }
      if (rejectUntrustedRequest(req, res, routeOptions(peer))) return
      writeJson(res, 200, { ok: true, data: eventsStore.list() })
    },
  }), 'dsh-gitea: /events')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/git-status',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method !== 'GET') {
        writeJson(res, 405, { ok: false, error: { code: 'method', message: 'GET' } })
        return
      }
      if (rejectUntrustedRequest(req, res, routeOptions(peer))) return
      let cwd = ''
      let sessionId = ''
      let refresh = false
      try {
        const parsedUrl = new URL(req.url, 'http://dsh.local')
        cwd = parsedUrl.searchParams.get('cwd') || ''
        sessionId = parsedUrl.searchParams.get('sessionId') || ''
        refresh = parsedUrl.searchParams.get('refresh') === '1' || parsedUrl.searchParams.get('fresh') === '1'
      } catch { /* ignore malformed url */ }
      const repoDir = await selectChipRepoDir(
        { cwd, sessionId },
        (dir) => isGitDir(dir, execFile),
        pinGitFromSessionLog,
      )
      if (refresh) clearSnapshotCache(repoDir)
      const snap = await buildGitSnapshot({ repoDir, execFile, maxAgeMs: refresh ? 0 : SNAPSHOT_CACHE_TTL_MS })
      // #63: repository link for the drawer header. Derived from the origin
      // remote (the checkout's own repo), with the configured owner/repo only
      // as a fallback; a bad remote must never fail the chip.
      if (snap?.ok) {
        try {
          const cfg = live()
          const { buildRepoLink } = await import('./repo-link.js')
          snap.repoLink = buildRepoLink({
            remoteUrl: snap.remoteUrl || '',
            baseUrl: cfg.baseUrl || '',
            defaultOwner: cfg.defaultOwner || '',
            defaultRepo: cfg.defaultRepo || '',
            repoName: snap.repoName || '',
            icon: cfg.repoLinkIcon,
            forceHttps: cfg.forceHttpsUrls === true,
          })
        } catch { /* chip must never fail due to the repo link */ }
      }
      // Enrich the chip with PR/CI/mirror data for the checkout's own remote.
      // defaultOwner/defaultRepo describe the tool defaults, not this working
      // copy; using them here produced the wrong-owner 404 storm (#98).
      try {
        const cfg = live()
        const token = await resolveToken(cfg.tokenEnv)
        const identity = snap?.ok ? parseRemoteRepo(snap.remoteUrl || '', { baseUrl: cfg.baseUrl || '' }) : null
        if (cfg.baseUrl && token && identity) {
          const scopeKey = chipScopeKey({ baseUrl: cfg.baseUrl, token, owner: identity.owner, repo: identity.repo })
          const cacheKey = chipCacheKey({ scopeKey, branch: snap.branch || '', headSha: snap.head || '' })
          const client2 = getCachedClient({ baseUrl: cfg.baseUrl, token, timeoutMs: cfg.timeoutMs })
          if (refresh && typeof client2.clearCache === 'function') client2.clearCache()
          const { enrichChip } = await import('./chip-pr-ci.js')
          const enriched = await getChipEnrichment({
            scopeKey,
            cacheKey,
            refresh,
            loader: () => enrichChip({
              branch: snap.branch,
              headSha: snap.head || '',
              owner: identity.owner,
              repo: identity.repo,
              repoDir,
            }, { client: client2, execFile }),
          })
          if (enriched?.ok) snap.pr = enriched.data
        }
      } catch { /* chip must never fail due to enrichment */ }
      writeJson(res, 200, snap)
    },
  }), 'dsh-gitea: /git-status')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/git-graph',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method !== 'GET') {
        writeJson(res, 405, { ok: false, error: { code: 'method', message: 'GET' } })
        return
      }
      if (rejectUntrustedRequest(req, res, routeOptions(peer))) return
      let cwd = ''
      let sessionId = ''
      let limit = 100
      let skip = 0
      try {
        const parsedUrl = new URL(req.url, 'http://dsh.local')
        cwd = parsedUrl.searchParams.get('cwd') || ''
        sessionId = parsedUrl.searchParams.get('sessionId') || ''
        limit = parseInt(parsedUrl.searchParams.get('limit') || '100', 10) || 100
        skip = parseInt(parsedUrl.searchParams.get('skip') || parsedUrl.searchParams.get('offset') || '0', 10) || 0
      } catch { /* ignore malformed url */ }
      const repoDir = await selectChipRepoDir(
        { cwd, sessionId },
        (dir) => isGitDir(dir, execFile),
        pinGitFromSessionLog,
      )
      if (!repoDir) {
        writeJson(res, 200, { ok: false, error: 'Not a git repository' })
        return
      }
      const { fetchCommitGraph } = await import('./graph.js')
      const graphRes = await fetchCommitGraph({ gitWrapper: 'git', cwd: repoDir, limit, skip, execFile })
      if (graphRes.ok && Array.isArray(graphRes.data?.commits)) {
        try {
          const cfg = live()
          const token = await resolveToken(cfg.tokenEnv)
          const snap = await buildGitSnapshot({ repoDir, execFile })
          const identity = parseRemoteRepo(snap?.remoteUrl || '', { baseUrl: cfg.baseUrl || '' })
          if (cfg.baseUrl && token && identity) {
            const client2 = getCachedClient({ baseUrl: cfg.baseUrl, token, timeoutMs: cfg.timeoutMs })
            const owner = identity.owner
            const repo = identity.repo
            const checkCount = Math.min(15, graphRes.data.commits.length)
            await Promise.allSettled(
              graphRes.data.commits.slice(0, checkCount).map(async (commit) => {
                try {
                  const st = await client2.getCombinedCommitStatus(owner, repo, commit.oid)
                  if (st?.ok && st.data?.state) {
                    commit.ciStatus = st.data.state
                  }
                } catch { /* ignore commit status failure */ }
              })
            )
            graphRes.data.baseUrl = cfg.baseUrl
            graphRes.data.owner = owner
            graphRes.data.repo = repo
          }
        } catch { /* ignore Gitea enrichment failures */ }
      }
      writeJson(res, 200, graphRes)
    },
  }), 'dsh-gitea: /git-graph')
  // #255: Server-Sent Events (SSE) streaming endpoint
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/sse',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (req.method !== 'GET') {
        writeJson(res, 405, { ok: false, error: { code: 'method', message: 'GET' } })
        return
      }
      if (rejectUntrustedRequest(req, res, routeOptions(peer))) return

      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.write(': connected\n\n')
      res.write(`event: ready\ndata: ${JSON.stringify({ ok: true, timestamp: Date.now() })}\n\n`)

      let unsubscribe = null
      if (giteaEventsService && typeof giteaEventsService.subscribe === 'function') {
        unsubscribe = giteaEventsService.subscribe((safeEv) => {
          try {
            res.write(`event: gitea-event\ndata: ${JSON.stringify(safeEv)}\n\n`)
          } catch {
            if (unsubscribe) { unsubscribe(); unsubscribe = null }
          }
        })
      }

      const pingTimer = setInterval(() => {
        try {
          res.write(`event: ping\ndata: ${JSON.stringify({ time: Date.now() })}\n\n`)
        } catch {
          clearInterval(pingTimer)
          if (unsubscribe) { unsubscribe(); unsubscribe = null }
        }
      }, 20_000)

      req.on('close', () => {
        clearInterval(pingTimer)
        if (unsubscribe) { unsubscribe(); unsubscribe = null }
      })
    },
  }), 'dsh-gitea: /sse')

  // #255: One-Click Release Assistant endpoint
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/release-assistant',
    auth: 'required',
    handler: async (req, res, peer) => {
      if (rejectUntrustedRequest(req, res, routeOptions(peer))) return
      const { runReleaseAssistant } = await import('./release-assistant.js')
      if (req.method === 'GET') {
        let targetVersion = ''
        try {
          const parsedUrl = new URL(req.url, 'http://dsh.local')
          targetVersion = parsedUrl.searchParams.get('targetVersion') || ''
        } catch { /* ignore */ }
        const result = await runReleaseAssistant({ action: 'preflight', targetVersion }, { execFile, cwd: process.cwd() })
        writeJson(res, 200, result)
        return
      }
      if (req.method === 'POST') {
        if (rejectUntrustedWrite(req, res, routeOptions(peer))) return
        let raw
        try { raw = await readBody(req) } catch (e) {
          writeJson(res, 400, { ok: false, error: { code: 'body', message: e.message } })
          return
        }
        let payload
        try { payload = JSON.parse(raw.toString('utf8') || '{}') } catch {
          writeJson(res, 400, { ok: false, error: { code: 'json', message: 'invalid json' } })
          return
        }
        const result = await runReleaseAssistant(payload, { execFile, cwd: process.cwd() })
        writeJson(res, 200, result)
        return
      }
      writeJson(res, 405, { ok: false, error: { code: 'method', message: 'GET or POST' } })
    },
  }), 'dsh-gitea: /release-assistant')

  // #252: Gitea Hub endpoint (Assigned issues, Open PRs)
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: '/dsh-gitea/hub',
    auth: 'required',
    handler: async (req, res, peer) => {
      await handleHubRequest(req, res, {
        cfg: live(),
        options,
        ctx,
        execFile,
        readBody,
        writeJson,
        routeOptions: () => routeOptions(peer),
        GiteaClient,
        resolveToken,
      })
    },
  }), 'dsh-gitea: /hub')
}
