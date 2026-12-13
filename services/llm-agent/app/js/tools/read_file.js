// @ts-check
import {
  resolveFile,
  docUpdaterUrl,
  unknownPathError,
  binaryFileError,
} from './utils.js'

/**
 * Read lines from a LaTeX file, optionally sliced to a 1-indexed inclusive range.
 *
 * @param {{ path: string, fromLine?: number, toLine?: number }} input
 * @param {import('../types.js').RunContext} ctx
 * @returns {Promise<string>} Numbered lines, or an error string on failure.
 */
export async function readFile({ path, fromLine, toLine }, ctx) {
  const file = resolveFile(path, ctx)
  if (!file) return unknownPathError(path)
  if ('binary' in file) return binaryFileError(path)
  const { docId } = file
  const base = `${docUpdaterUrl()}/project/${ctx.projectId}/doc/${docId}`
  // Peek first — Redis-only, lock-free, reflects the latest in-flight edits
  // from any active client. On 404 the doc isn't in Redis yet; fall back to
  // the loading endpoint, which reads from docstore and warms Redis.
  let res = await fetch(`${base}/peek`, { signal: AbortSignal.timeout(30_000) })
  if (res.status === 404) {
    res = await fetch(base, { signal: AbortSignal.timeout(30_000) })
  }
  if (res.status === 404) {
    return `"${path}" not found in project storage: check the path.`
  }
  if (!res.ok) {
    return `Failed to read "${path}": HTTP ${res.status}`
  }
  const { lines } = /** @type {{lines: string[]}} */ (await res.json())
  if (
    (fromLine != null && (!Number.isInteger(fromLine) || fromLine < 1)) ||
    (toLine != null && (!Number.isInteger(toLine) || toLine < 1))
  ) {
    return 'Invalid line range: fromLine/toLine must be positive integers (1-indexed).'
  }

  const startLine = fromLine ?? 1
  const endLine = toLine ?? lines.length
  if (endLine < startLine) {
    return 'Invalid line range: toLine must be greater than or equal to fromLine.'
  }

  const slice = lines.slice(startLine - 1, endLine)
  return slice.map((l, i) => `${startLine + i}: ${l}`).join('\n')
}
