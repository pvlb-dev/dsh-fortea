/**
 * Chip enrichment cache.
 *
 * The Git chip in the session header polls its local status every few seconds.
 * Forgejo must not see that cadence: the chip's PR/CI/mirror lookup is cached
 * for a few minutes, and a repository that does not exist (404) or cannot be
 * read (401/403) is not probed again for an hour. Concurrent callers share one
 * in-flight lookup.
 */

import { createHash } from 'node:crypto'

const POSITIVE_TTL_MS = 5 * 60 * 1000
const NEGATIVE_TTL_MS = 60 * 60 * 1000
const MAX_ENTRIES = 500

const positive = new Map()
const negative = new Map()
const inflight = new Map()

function clone(value) {
  return typeof structuredClone === 'function'
    ? structuredClone(value)
    : JSON.parse(JSON.stringify(value))
}

function fingerprint(token) {
  return createHash('sha256').update(String(token || '')).digest('hex')
}

/**
 * Key for the per-repository cache (negative entries and ownership).
 *
 * The token is represented by a hash, never by its value. Lower-casing the
 * owner/repo matches Forgejo's case-insensitive repository names.
 */
export function chipScopeKey({ baseUrl = '', token = '', owner = '', repo = '' } = {}) {
  return [
    String(baseUrl || '').replace(/\/+$/, ''),
    fingerprint(token),
    String(owner || '').toLowerCase(),
    String(repo || '').toLowerCase(),
  ].join('\u0000')
}

/** Key for one branch/head enrichment result. */
export function chipCacheKey({ scopeKey = '', branch = '', headSha = '' } = {}) {
  return [scopeKey, String(branch || ''), String(headSha || '')].join('\u0000')
}

function prunePositive(now) {
  for (const [key, entry] of positive) {
    if (now - entry.at >= POSITIVE_TTL_MS) positive.delete(key)
  }
  while (positive.size > MAX_ENTRIES) {
    const oldest = positive.keys().next().value
    if (oldest === undefined) break
    positive.delete(oldest)
  }
}

function pruneNegative(now) {
  for (const [key, entry] of negative) {
    if (now >= entry.until) negative.delete(key)
  }
  while (negative.size > MAX_ENTRIES) {
    const oldest = negative.keys().next().value
    if (oldest === undefined) break
    negative.delete(oldest)
  }
}

/**
 * Return a cached enrichment, run the loader, or wait for the in-flight one.
 *
 * The loader returns the same shape as `enrichChip`. A `skip` field marks a
 * result that must be negatively cached; `retryAfterMs` can shorten or extend
 * that window (404/auth use the default hour, transient failures use minutes).
 *
 * @param {{
 *   scopeKey?: string,
 *   cacheKey?: string,
 *   refresh?: boolean,
 *   loader: () => Promise<object>,
 *   now?: number | (() => number),
 * }} options
 * @returns {Promise<object>}
 */
export async function getChipEnrichment({ scopeKey = '', cacheKey = '', refresh = false, loader, now: clock = Date.now } = {}) {
  if (typeof loader !== 'function') throw new TypeError('loader is required')
  const now = () => (typeof clock === 'function' ? clock() : clock)

  if (refresh) {
    positive.delete(cacheKey)
    negative.delete(scopeKey)
  } else {
    const blocked = negative.get(scopeKey)
    if (blocked && now() < blocked.until) return clone(blocked.result)
    const cached = positive.get(cacheKey)
    if (cached && now() - cached.at < POSITIVE_TTL_MS) {
      // Refresh recency so a hot entry survives pruning.
      positive.delete(cacheKey)
      positive.set(cacheKey, cached)
      return clone(cached.result)
    }
  }

  if (inflight.has(cacheKey)) return inflight.get(cacheKey)

  const promise = Promise.resolve()
    .then(loader)
    .then((result) => {
      const at = now()
      if (result && result.skip) {
        const ttl = Math.max(60_000, Number(result.retryAfterMs) || NEGATIVE_TTL_MS)
        negative.set(scopeKey, { at, until: at + ttl, result: clone(result) })
        positive.delete(cacheKey)
        pruneNegative(at)
      } else if (result && result.ok) {
        positive.set(cacheKey, { at, result: clone(result) })
        negative.delete(scopeKey)
        prunePositive(at)
      }
      return clone(result)
    })
    .finally(() => {
      if (inflight.get(cacheKey) === promise) inflight.delete(cacheKey)
    })

  inflight.set(cacheKey, promise)
  return promise
}

/** Drop all chip cache state (settings change, tests, operator refresh). */
export function clearChipCache() {
  positive.clear()
  negative.clear()
  inflight.clear()
}
