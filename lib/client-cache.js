/**
 * Shared GiteaClient instances.
 *
 * The REST client keeps a short GET cache and ETags. A new client per HTTP
 * request throws that away, so every chip poll used to fetch from Forgejo
 * again. Routes and tools share the instance through this module; the cache is
 * keyed by URL, token and timeout so credential rotation never reuses a client.
 */

import { GiteaClient } from './gitea-client.js'

const clientCache = new Map()

export function clearClientCache() {
  clientCache.clear()
}

export function getCachedClient({ baseUrl, token, timeoutMs }) {
  const key = `${baseUrl}#${token}#${timeoutMs}`
  let client = clientCache.get(key)
  if (!client) {
    if (clientCache.size >= 50) {
      const oldestKey = clientCache.keys().next().value
      if (oldestKey !== undefined) clientCache.delete(oldestKey)
    }
    client = new GiteaClient({ baseUrl, token, timeoutMs })
    clientCache.set(key, client)
  }
  return client
}
