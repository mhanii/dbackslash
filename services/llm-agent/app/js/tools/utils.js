// @ts-check
import settings from '@overleaf/settings'

/**
 * @param {string} path
 * @param {import('../types.js').RunContext} ctx
 * @returns {{path: string, docId: string} | {path: string, binary: true} | null}
 */
export function resolveFile(path, ctx) {
  return ctx.context?.files?.find(f => f.path === path) ?? null
}

/**
 * Standard error string for an unknown path, used by read/edit/outline tools.
 * @param {string} path
 * @returns {string}
 */
export function unknownPathError(path) {
  return `File "${path}" not found: check the path against the files of the project.`
}

/**
 * Standard error string when a text tool is pointed at a binary file.
 * @param {string} path
 * @returns {string}
 */
export function binaryFileError(path) {
  return `"${path}" is a binary file (image, PDF, ...) and cannot be read or edited as text.`
}

export function docUpdaterUrl() {
  return settings.apis.documentUpdater.url
}

export function webUrl() {
  return settings.apis.web.url
}

/**
 * A call to web's internal API; its JSON answer, or null.
 * @param {'GET'|'POST'} method
 * @param {string} path
 * @param {object} [body]
 */
export async function callWeb(method, path, body) {
  const res = await fetch(new URL(path, webUrl()), {
    method,
    headers: { Authorization: basicAuth(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`${method} ${path} failed with HTTP ${res.status}`)
  return await res.json().catch(() => null)
}

export function basicAuth() {
  return (
    'Basic ' +
    Buffer.from(
      `${settings.httpAuthUser}:${settings.httpAuthPass}`
    ).toString('base64')
  )
}

/**
 * Current text of a doc, from document-updater (same source as read_file).
 *
 * @param {import('../types.js').RunContext} ctx
 * @param {string} docId
 * @returns {Promise<string|null>}
 */
export async function fetchDocContent(ctx, docId) {
  const base = `${docUpdaterUrl()}/project/${ctx.projectId}/doc/${docId}`
  let res = await fetch(`${base}/peek`, { signal: AbortSignal.timeout(30_000) })
  if (res.status === 404) {
    res = await fetch(base, { signal: AbortSignal.timeout(30_000) })
  }
  if (!res.ok) return null
  const { lines } = /** @type {{lines: string[]}} */ (await res.json())
  return Array.isArray(lines) ? lines.join('\n') : ''
}

/**
 * Every text file of the project with its current content.
 *
 * @param {import('../types.js').RunContext} ctx
 */
export async function fetchDocs(ctx) {
  const docs = []
  for (const f of ctx.context?.files ?? []) {
    if ('binary' in f) continue
    const content = await fetchDocContent(ctx, f.docId)
    if (content != null) docs.push({ path: f.path, docId: f.docId, content })
  }
  return docs
}
