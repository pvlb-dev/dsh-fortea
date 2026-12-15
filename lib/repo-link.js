/**
 * repo-link: the clickable repository link the Git sidebar shows next to the
 * branch badge (#63).
 *
 * The URL comes from the **origin** remote, not from `defaultOwner` /
 * `defaultRepo`: those configure the Gitea tools for a repository this session
 * may not be in, while the sidebar describes the working copy. The configured
 * owner/repo are only a fallback when the checkout has no usable origin.
 */

/** `git@host:owner/repo.git` — scp-like syntax, not a URL. */
const SCP_LIKE = /^(?:[^@/]+@)?([^:/]+):(?!\/\/)(.+)$/

const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])(?::\d+)?$/i

function parseBaseUrl(baseUrl) {
  try {
    const parsed = new URL(String(baseUrl || ''))
    return {
      host: parsed.host,
      hostname: parsed.hostname,
      port: parsed.port,
      protocol: parsed.protocol.replace(':', ''),
    }
  } catch {
    return { host: '', hostname: '', port: '', protocol: '' }
  }
}

/**
 * Split a git remote into the pieces the link and the chip identity need.
 *
 * @param {string} remoteUrl
 * @returns {{ hostname: string, port: string, protocol: string, parts: string[] } | null}
 */
function parseRemote(remoteUrl = '') {
  const raw = String(remoteUrl || '').trim().replace(/^git\+/, '')
  if (!raw) return null

  let hostname = ''
  let port = ''
  let protocol = ''
  let pathname = ''
  const scp = raw.match(SCP_LIKE)
  if (scp) {
    hostname = scp[1]
    pathname = scp[2]
    protocol = 'ssh'
  } else {
    let parsed
    try {
      parsed = new URL(raw)
    } catch {
      return null
    }
    if (parsed.protocol === 'file:' || !parsed.hostname) return null
    hostname = parsed.hostname
    port = parsed.port
    protocol = parsed.protocol.replace(':', '')
    pathname = parsed.pathname
  }

  // Forgejo/Gitea are owner/repo; ignore anything deeper (branch, blob paths).
  const parts = String(pathname || '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .split('/')
    .filter(Boolean)
  if (!hostname || parts.length < 2) return null
  return { hostname, port, protocol, parts }
}

/**
 * Turn a git remote into the repository's browsable web URL.
 *
 * Handles `ssh://`, scp-like `git@host:owner/repo.git`, and `http(s)://`
 * remotes; drops a trailing `.git`, the default SSH port, and any path below
 * `owner/repo`. Returns `''` for anything that cannot yield a web URL (local
 * paths, `file://`, a bare host).
 *
 * @param {string} remoteUrl - output of `git remote get-url origin`.
 * @param {{ baseUrl?: string, forceHttps?: boolean }} [options] - the configured
 *   instance URL decides the scheme when it names the same host.
 * @returns {string}
 */
export function parseRemoteWebUrl(remoteUrl = '', { baseUrl = '', forceHttps = false } = {}) {
  const remote = parseRemote(remoteUrl)
  if (!remote) return ''
  const keepPort = remote.port && !(remote.protocol === 'ssh' && remote.port === '22')
  const host = remote.hostname + (keepPort ? ':' + remote.port : '')

  let scheme = LOOPBACK.test(host) ? 'http' : 'https'
  const base = parseBaseUrl(baseUrl)
  if (base.host && base.host === host && (base.protocol === 'http' || base.protocol === 'https')) {
    scheme = base.protocol
  }
  if (forceHttps && scheme === 'http') scheme = 'https'

  return `${scheme}://${host}/${encodeURIComponent(remote.parts[0])}/${encodeURIComponent(remote.parts[1])}`
}

/**
 * The repository identity of a checkout, derived from its **origin** remote.
 *
 * The Git chip polls `/git-status`; that automatic lookup must describe the
 * checkout, not the configured tool default. Return `null` unless the remote
 * names the same instance (hostname; for HTTP(S) also the port). SSH ports are
 * ignored because the configured base URL is the web endpoint.
 *
 * @param {string} remoteUrl - output of `git remote get-url origin`.
 * @param {{ baseUrl?: string }} [options] - the configured Gitea/Forgejo URL.
 * @returns {{ owner: string, repo: string } | null}
 */
export function parseRemoteRepo(remoteUrl = '', { baseUrl = '' } = {}) {
  const remote = parseRemote(remoteUrl)
  if (!remote) return null
  const base = parseBaseUrl(baseUrl)
  if (!base.hostname || (base.protocol !== 'http' && base.protocol !== 'https')) return null
  if (remote.hostname.toLowerCase() !== base.hostname.toLowerCase()) return null

  if (remote.protocol === 'http' || remote.protocol === 'https') {
    const remotePort = remote.port || (remote.protocol === 'https' ? '443' : '80')
    const basePort = base.port || (base.protocol === 'https' ? '443' : '80')
    if (remotePort !== basePort) return null
  }

  return { owner: remote.parts[0], repo: remote.parts[1] }
}

/**
 * Build the Git-sidebar link payload: `{ url, icon }` or `null`.
 *
 * `icon` is `forgejo` (default), `gitea`, or `none` to hide the link. An
 * unknown value falls back to `forgejo` so a newer client/Host skew never
 * produces a broken header.
 *
 * @param {object} args
 * @param {string} [args.remoteUrl]
 * @param {string} [args.baseUrl]
 * @param {string} [args.defaultOwner]
 * @param {string} [args.defaultRepo]
 * @param {string} [args.repoName]
 * @param {string} [args.icon]
 * @param {boolean} [args.forceHttps]
 * @returns {{ url: string, icon: 'gitea' | 'forgejo' } | null}
 */
export function buildRepoLink({
  remoteUrl = '',
  baseUrl = '',
  defaultOwner = '',
  defaultRepo = '',
  repoName = '',
  icon = 'forgejo',
  forceHttps = false,
} = {}) {
  const mode = icon === 'gitea' || icon === 'forgejo' || icon === 'none' ? icon : 'forgejo'
  if (mode === 'none') return null

  let url = parseRemoteWebUrl(remoteUrl, { baseUrl, forceHttps })
  if (!url && baseUrl && defaultOwner) {
    const repo = defaultRepo || repoName
    if (repo) {
      url = String(baseUrl).replace(/\/+$/, '') + '/' + encodeURIComponent(defaultOwner) + '/' + encodeURIComponent(repo)
    }
  }
  if (!url) return null
  return { url, icon: mode }
}

/**
 * Strip the userinfo from a remote URL before it leaves the process. A
 * checkout made by a credential helper often keeps
 * `https://oauth2:TOKEN@host/owner/repo.git` as its origin, and the snapshot
 * is serialized into `/git-status` as a whole. The scp-like form has no
 * password component and is returned unchanged.
 *
 * @param {string} remoteUrl - `git remote get-url origin` output.
 * @returns {string} the same URL without a userinfo component.
 */
export function redactRemoteUrl(remoteUrl = '') {
  const raw = String(remoteUrl || '').trim()
  const m = raw.match(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)([/?#].*)?$/i)
  if (!m) return raw
  const at = m[2].lastIndexOf('@')
  if (at < 0) return raw
  return `${m[1]}${m[2].slice(at + 1)}${m[3] || ''}`
}
