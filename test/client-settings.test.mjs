import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { getRejectionStatus, getWriteRejectionStatus, isLoopbackAddress, isTrustedHost } from '../lib/http-guard.js'
import { registerPluginUpdater } from '../lib/plugin-updater.js'
import { credentialRefStatus, unwrapVolatile } from '../lib/secrets.js'
import { normalizeExternalUrl } from '../lib/url-safety.js'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const client = readFileSync(join(root, 'lib/client.js'), 'utf8')
const routes = readFileSync(join(root, 'lib/routes.js'), 'utf8')
const updater = readFileSync(join(root, 'lib/plugin-updater.js'), 'utf8')
const hostEntry = readFileSync(join(root, 'lib/index.js'), 'utf8')
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')

test('client manifest and bundle exports are present', () => {
  assert.equal(pkg.name, 'dsh-fortea')
  assert.equal(pkg.dsh?.client?.platform, 'web')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.match(pkg.exports['./cordis.patch.yml'], /cordis\.patch\.yml$/)
  assert.ok(pkg.peerDependencies['@deepseek-ai/dsh-tools'].includes('0.2.0-rc.1'))
  for (const peer of [
    '@deepseek-ai/dsh-credentials',
    '@deepseek-ai/dsh-host-webserver',
    '@deepseek-ai/dsh-settings',
    '@deepseek-ai/dsh-tools',
  ]) {
    assert.ok(
      pkg.peerDependencies[peer].includes('>=0.3.0-0 <0.4.0-0'),
      `${peer} must accept the DSH 0.3 line`,
    )
  }
})

test('every Host route declares its DSH 0.3 auth policy', () => {
  // DSH 0.3 web routes default to `required`; an undeclared route would be
  // ambiguous across releases. The webhook is the one public endpoint and
  // authenticates itself with the HMAC signature.
  const required = routes.match(/auth: 'required'/g) || []
  const anonymous = routes.match(/auth: 'anonymous'/g) || []
  assert.equal(required.length, 7, 'seven authenticated Host routes')
  assert.equal(anonymous.length, 1, 'the webhook is the only anonymous route')
  assert.match(routes, /path: '\/dsh-gitea\/webhook',[\s\S]{0,240}auth: 'anonymous'/)
  assert.match(updater, /path: options\.endpoint,\s*auth: 'required'/)
})

test('client registers the DSH 0.2.x settings and row configuration seats', () => {
  assert.match(client, /slotsSvc\.inject\('settings\.section'/)
  assert.match(client, /name: 'settings\.section'/)
  assert.match(client, /slotsSvc\.inject\('plugins\.row\.config'/)
  assert.match(client, /name: 'plugins\.row\.config'/)
  // Row key is `<package name>#<row id>` as declared by the bundle patch.
  assert.match(client, /const ROW_CONFIG_KEY = PKG \+ '#' \+ ROW_ID/)
  const rowId = patch.match(/-\s*insert:\s*\n\s*-\s*id:\s*([A-Za-z0-9._-]+)/)
  assert.ok(rowId, 'cordis.patch.yml declares an inserted row id')
  assert.match(client, new RegExp(`const ROW_ID = '${rowId[1]}'`))
})

test('event panel labels are present in both locale dictionaries', () => {
  // Regression: the settings page rendered the raw `eventsTitle` /
  // `eventsEmptyHint` keys because neither dictionary defined them.
  assert.match(client, /eventsTitle: 'Recent Events'/)
  assert.match(client, /eventsEmptyHint: 'No events yet\./)
  assert.match(client, /eventsTitle: '最近事件'/)
  assert.match(client, /eventsEmptyHint: '暂无事件/)
  assert.match(client, /function makeT\(locale\)/)
})

test('configuration form does not depend on the browser configForms mirror', () => {
  // On non-loopback pages the mirror is memory-only and reports `unavailable`,
  // which used to hide the entire form behind one message.
  assert.doesNotMatch(client, /getService\(ctx, 'configForms'\)/)
  assert.doesNotMatch(client, /scope\.set\(/)
  assert.match(client, /inject: \['slots', 'locale'\]\)?/)
})

test('configuration form reads and saves through the Host route', () => {
  assert.match(client, /clientFetch\('\/dsh-gitea\/config'/)
  assert.match(client, /method: 'POST'/)
  assert.match(client, /settingsUnavailable/)
  // Only a failing GET may show the unavailable state.
  assert.match(client, /setStatus\('unavailable'\)/)
})

test('Host reports settings writability and refuses non-persistent writes', () => {
  assert.match(routes, /writable: settingsWritable\(\)/)
  assert.match(routes, /Host Settings service is unavailable/)
  assert.match(routes, /isSettingsReady/)
  assert.match(hostEntry, /const isSettingsReady = \(\) =>/)
  assert.match(hostEntry, /settings\/document-updated', applySettingsEvent/)
})

test('http guard keeps loopback-only fallbacks and same-origin writes', () => {
  assert.equal(isLoopbackAddress('127.0.0.1'), true)
  assert.equal(isLoopbackAddress('::ffff:127.0.0.1'), true)
  assert.equal(isLoopbackAddress('203.0.113.9'), false)
  assert.equal(isTrustedHost('localhost:3080'), true)
  assert.equal(isTrustedHost('gitea.example.com:443'), false)

  const baseRequest = (headers, remoteAddress = '127.0.0.1') => ({
    headers,
    socket: { remoteAddress },
  })
  assert.equal(getWriteRejectionStatus(baseRequest({ host: '127.0.0.1:3080' })), undefined)
  assert.equal(getWriteRejectionStatus(baseRequest({})), 403)
  assert.equal(getWriteRejectionStatus(baseRequest({ host: '127.0.0.1:3080', 'sec-fetch-site': 'cross-site' })), 403)
  assert.equal(getWriteRejectionStatus(baseRequest({ host: '127.0.0.1:3080', origin: 'http://evil.example' })), 403)
  assert.equal(getWriteRejectionStatus(baseRequest({ host: '127.0.0.1:3080' }, '203.0.113.9')), 403)
})

test('a mounted Connection fence is authoritative for trusted non-loopback hosts', () => {
  // Regression: an admitted Tailscale/LAN request used to fall through to the
  // loopback-only fallback and become 403 even though Connection admitted it.
  const admitted = { requestRejection: () => undefined }
  const rejected401 = { requestRejection: () => 401 }
  const rejected403 = { requestRejection: () => 403 }
  const throwing = { requestRejection: () => { throw new Error('connection failure') } }
  const trustedTailscaleRequest = {
    headers: {
      host: 'harness.example.ts.net',
      origin: 'https://harness.example.ts.net',
      'sec-fetch-site': 'same-origin',
    },
    socket: { remoteAddress: '100.64.0.8' },
  }

  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: admitted }), undefined)
  assert.equal(getWriteRejectionStatus(trustedTailscaleRequest, { connection: admitted }), undefined)
  // Connection is authoritative about same-origin for writes too; the guard must
  // not re-compare a proxy-rewritten Host against the browser Origin.
  assert.equal(getWriteRejectionStatus(
    { ...trustedTailscaleRequest, headers: { ...trustedTailscaleRequest.headers, origin: 'https://proxy.internal' } },
    { connection: admitted },
  ), undefined)
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: rejected401 }), 401)
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: rejected403 }), 403)
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: throwing }), 403)
  // Without Connection the same request stays fail-closed.
  assert.equal(getRejectionStatus(trustedTailscaleRequest), 403)
  assert.equal(getWriteRejectionStatus(trustedTailscaleRequest), 403)
})

test('a DSH 0.3 Connection fence exposes admit() instead of requestRejection()', () => {
  const admitted = { admit: () => ({ peer: {} }) }
  const rejected401 = { admit: () => ({ rejection: 401 }) }
  const rejected403 = { admit: () => ({ rejection: 403 }) }
  const unavailable503 = { admit: () => ({ rejection: 503 }) }
  const throwing = { admit: () => { throw new Error('connection failure') } }
  const trustedTailscaleRequest = {
    headers: {
      host: 'harness.example.ts.net',
      origin: 'https://harness.example.ts.net',
      'sec-fetch-site': 'same-origin',
    },
    socket: { remoteAddress: '100.64.0.8' },
  }

  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: admitted }), undefined)
  assert.equal(getWriteRejectionStatus(trustedTailscaleRequest, { connection: admitted }), undefined)
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: rejected401 }), 401)
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: rejected403 }), 403)
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: unavailable503 }), 503)
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: throwing }), 403)
  // A Connection object without either fence method is not authoritative.
  assert.equal(getRejectionStatus(trustedTailscaleRequest, { connection: {} }), 403)
})

test('a Peer passed by DSH 0.3 WebServer means the route is already admitted', () => {
  // Calling connection.admit() again from a plugin that does not inject the
  // Connection services throws "without inject"; the handler must trust the
  // Peer WebServer admitted and skip the duplicate check.
  const denied = { admit: () => ({ rejection: 401 }) }
  const request = {
    headers: { host: 'harness.example.ts.net' },
    socket: { remoteAddress: '100.64.0.8' },
  }
  assert.equal(getRejectionStatus(request, { connection: denied, peer: { id: 'peer' } }), undefined)
  assert.equal(getWriteRejectionStatus(request, { connection: denied, peer: { id: 'peer' } }), undefined)
  // The Peer alone is enough even if the plugin cannot resolve Connection.
  assert.equal(getWriteRejectionStatus(request, { peer: { id: 'peer' } }), undefined)
})

test('credential references reject token-shaped input', () => {
  assert.equal(credentialRefStatus('GITEA_TOKEN').ok, true)
  assert.equal(credentialRefStatus('0123456789abcdef0123456789abcdef').ok, false)
  assert.equal(credentialRefStatus('not a ref').ok, false)
})

test('volatile wrappers unwrap recursively', () => {
  const wrapper = (value) => ({ get: () => value })
  assert.deepEqual(unwrapVolatile({ baseUrl: wrapper('https://git.example'), nested: wrapper(wrapper(3)) }), {
    baseUrl: 'https://git.example',
    nested: 3,
  })
})

test('https URL rewriting only upgrades matching Gitea hosts', () => {
  assert.equal(
    normalizeExternalUrl('http://git.example/owner/repo', { baseUrl: 'https://git.example', dshProtocol: 'https:' }),
    'https://git.example/owner/repo',
  )
  assert.equal(
    normalizeExternalUrl('http://other.example/x', { baseUrl: 'https://git.example', dshProtocol: 'https:' }),
    'http://other.example/x',
  )
})

test('fork off-switch: config flag gates the in-UI updater everywhere', () => {
  // The updater installs the fork's own `dsh-fortea@<version>`, which replaces a
  // link:ed fork checkout. The switch must exist in the schema, be wired into
  // the updater, and be reflected in the form (field + hidden panel + no poll).
  assert.match(hostEntry, /updates: z\.boolean\(\)\.default\(true\)/)
  assert.match(hostEntry, /isEnabled: \(\) => live\(\)\.updates !== false/)
  assert.match(client, /updates: cfg\.updates !== false/)
  assert.match(client, /draft\.updates !== false/)
  assert.match(client, /t\('updatesEnabled'\)/)
  assert.doesNotMatch(client, /React\.useEffect\(\(\) => \{\s*checkUpdates\(\)/)
  assert.match(client, /maybeCheckUpdates\(data && data\.config\)/)
})

test('updater is pointed at the pvlb.dev Forgejo registry', () => {
  // The fork publishes its own package; the updater must never install the
  // upstream npmjs tarball over this tree.
  assert.match(hostEntry, /const UPDATE_REGISTRY = 'https:\/\/git\.pvlb\.dev\/api\/packages\/dsh-plugins\/npm\/'/)
  assert.match(hostEntry, /packageName: 'dsh-fortea'/)
  assert.match(hostEntry, /registry: UPDATE_REGISTRY/)
  assert.match(hostEntry, /resolveRegistryToken: \(\) => resolveToken\(live\(\)\.tokenEnv\)/)
  assert.match(client, /const PKG = 'dsh-fortea'/)
  assert.match(client, /pvlb\.dev Forgejo npm registry/)
  assert.match(client, /pvlb\.dev npm registry/)
})

test('plugin updater refuses every request while the off-switch is off', async () => {
  const registrations = []
  const ctx = {
    get: (name) => (name === 'webServer' ? { register: (options) => { registrations.push(options); return () => {} } } : undefined),
  }
  registerPluginUpdater(ctx, {
    endpoint: '/api/test/update',
    packageName: 'test-package',
    manifestUrl: new URL('../package.json', import.meta.url),
    isEnabled: () => false,
  })
  assert.equal(registrations.length, 1)
  assert.equal(registrations[0].path, '/api/test/update')

  const call = (request) => new Promise((resolve, reject) => {
    const response = {
      status: 0,
      writeHead(status) { this.status = status },
      end(chunk) {
        try {
          resolve({ status: this.status, body: JSON.parse(String(chunk || '{}')) })
        } catch (error) {
          reject(error)
        }
      },
    }
    Promise.resolve(registrations[0].handler(request, response)).catch(reject)
  })

  for (const method of ['GET', 'HEAD', 'POST']) {
    const result = await call({ method, headers: {}, socket: { remoteAddress: '127.0.0.1' } })
    assert.equal(result.status, 403)
    assert.equal(result.body.code, 'disabled')
  }
})

// 0.10.0 regression: the client bundle still registered under the old package
// name, so the module loader never materialized it — Settings → Gitea and the
// Git chip silently disappeared.
test('the client registers under the package name and keys the row seat by it (#90)', () => {
  assert.match(client, new RegExp(`id: '${pkg.name}'`), 'module id must be the package name')
  assert.match(client, new RegExp(`const PKG = '${pkg.name}'`), 'row seat key must use the package name')
  assert.match(client, /const ROW_ID = 'dsh-gitea'/, 'the profile row id did not move')
})
