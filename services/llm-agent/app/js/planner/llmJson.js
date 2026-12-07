// @ts-check

/**
 * Parse a JSON object out of a model reply, tolerating code fences, prose
 * around the object and LaTeX backslashes that are not valid JSON escapes.
 *
 * @param {string} text
 * @returns {any|null}
 */
export function extractJson(text) {
  if (!text) return null
  const trimmed = text.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const candidate = fence ? fence[1] : trimmed
  const direct = tolerantParse(candidate)
  if (direct) return direct
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  return tolerantParse(candidate.slice(start, end + 1))
}

/** @param {string} s */
function tolerantParse(s) {
  try {
    return JSON.parse(s)
  } catch {}
  const escaped = s.replace(/\\\\|\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})/g, m =>
    m === '\\\\' ? m : '\\\\'
  )
  try {
    return JSON.parse(escaped)
  } catch {
    return null
  }
}
