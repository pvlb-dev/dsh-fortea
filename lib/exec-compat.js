/**
 * #86: one compatibility layer for the injected git executor.
 *
 * The plugin receives `execFile` through several layers. Two shapes show up:
 * the Node callback API (arity >= 4: `(cmd, args, opts, cb)`) and a promisified
 * or otherwise promise-returning function (arity 3). Call sites written against
 * the callback API never settle when the host injects the promise shape — the
 * callbacks simply never fire, so the surrounding promise hangs with no error.
 *
 * `runExecCompat` accepts both, so a call site does not have to know which
 * shape the host provides.
 *
 * Pure module: no imports, no process state.
 *
 * @module dsh-gitea/exec-compat
 */

function isPromiseLike(value) {
  return Boolean(value) && typeof value.then === 'function'
}

/** Normalize whatever the executor returned into `{ stdout, stderr }`. */
function normalizeResult(value) {
  if (value && typeof value === 'object' && 'stdout' in value) {
    return { stdout: value.stdout ?? '', stderr: value.stderr ?? '' }
  }
  return { stdout: String(value ?? ''), stderr: '' }
}

/**
 * Run one command through either executor shape.
 *
 * @param {Function} run - injected executor.
 * @param {string} cmd - program.
 * @param {string[]} args - arguments.
 * @param {object} [opts] - exec options (cwd, maxBuffer, windowsHide, ...).
 * @returns {Promise<{stdout: string, stderr: string}>} captured output.
 */
export async function runExecCompat(run, cmd, args, opts = {}) {
  if (typeof run !== 'function') throw new TypeError('executor is required')
  if (run.length >= 4) {
    return await new Promise((resolve, reject) => {
      const settle = (err, stdout, stderr) => {
        if (err) {
          try {
            err.stdout = stdout
            err.stderr = stderr
          } catch { /* frozen error object */ }
          reject(err)
          return
        }
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' })
      }
      let returned
      try {
        returned = run(cmd, args, opts, settle)
      } catch (err) {
        reject(err)
        return
      }
      // A wrapper can have callback-style arity and still return a promise.
      if (isPromiseLike(returned)) {
        returned.then((value) => resolve(normalizeResult(value)), reject)
      }
    })
  }
  const result = await run(cmd, args, opts)
  return normalizeResult(result)
}
