// @ts-check
import {
  resolveFile,
  docUpdaterUrl,
  unknownPathError,
  binaryFileError,
} from './utils.js'
import {
  applyEditToRegions,
  fetchDocContent,
  locateEdit,
  narrowEdit,
  outOfScopeMessage,
  syncRegions,
  withEditLock,
} from './scope.js'

async function readErrorBody(res) {
  const body = await res.text().catch(() => '')
  if (!body) return {}
  try {
    return JSON.parse(body)
  } catch {
    return { error: body }
  }
}

/**
 * Replace exact text in a file as a tracked change.
 * Re-read the file first to get exact text. If old_text is not found, re-read and retry.
 *
 * @param {{ path: string, oldText: string, newText: string }} input
 * @param {import('../types.js').RunContext} ctx
 * @returns {Promise<string>}
 */
export async function editFile({ path, oldText, newText }, ctx) {
  const file = resolveFile(path, ctx)
  if (!file) return unknownPathError(path)
  if ('binary' in file) return binaryFileError(path)
  if (!ctx.scope) return sendEdit(path, file.docId, oldText, newText, ctx)

  // Plan-scoped run: the edit must fall inside an allowed region. Serialized
  // so the position we compute is still valid when the server applies it.
  const scope = ctx.scope
  return withEditLock(ctx, async () => {
    const content = await fetchDocContent(ctx, file.docId)
    if (content == null) return `Edit failed: could not read ${path}.`
    syncRegions(scope, path, content)
    // an empty file in scope: its first text goes in at position 0 (the
    // server accepts an empty old_text only there, and only while empty)
    if (!oldText && content === '' && scope.regions.some(r => r.path === path)) {
      const result = await sendEdit(path, file.docId, '', newText, ctx, 0)
      if (result === 'Change applied.') applyEditToRegions(scope, path, content, 0, '', newText)
      return result
    }
    const where = locateEdit(scope, path, content, oldText)
    if (!where.ok) {
      if (where.reason === 'not_found') {
        return `"${oldText}" not found in ${path} — re-read the file and retry.`
      }
      if (where.reason === 'ambiguous') {
        return `The target text appears more than once inside your allowed regions of ${path} — provide a longer, unique oldText.`
      }
      const narrow = narrowEdit(scope, path, content, oldText, newText)
      if (!narrow) return outOfScopeMessage(scope, path, content)
      const result = await sendEdit(path, file.docId, narrow.oldText, narrow.newText, ctx, narrow.pos)
      if (result === 'Change applied.') {
        Object.assign(narrow.region, { from: narrow.from, to: narrow.to, text: content.slice(narrow.from, narrow.to) })
        applyEditToRegions(scope, path, content, narrow.pos, narrow.oldText, narrow.newText)
      }
      return result
    }
    const result = await sendEdit(path, file.docId, oldText, newText, ctx, where.pos)
    if (result === 'Change applied.') {
      applyEditToRegions(scope, path, content, where.pos, oldText, newText)
    }
    return result
  })
}

/**
 * @param {string} path
 * @param {string} docId
 * @param {string} oldText
 * @param {string} newText
 * @param {import('../types.js').RunContext} ctx
 * @param {number} [pos]
 * @returns {Promise<string>}
 */
export async function sendEdit(path, docId, oldText, newText, ctx, pos) {
  const res = await fetch(
    `${docUpdaterUrl()}/project/${ctx.projectId}/doc/${docId}/agent-replace`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        old_text: oldText,
        new_text: newText,
        user_id: ctx.userId,
        ...(pos != null ? { pos } : {}),
      }),
      signal: AbortSignal.timeout(30_000), // 30s timeout
    }
  )
  if (res.ok) {
    return 'Change applied.'
  }

  const errorBody = await readErrorBody(res)

  if (res.status === 404) {
    return `"${oldText}" not found in ${path} — re-read the file and retry.`
  }
  if (res.status === 409) {
    if (errorBody?.code === 'DOC_NOT_EMPTY') {
      return `${path} is no longer empty — re-read it and retry.`
    }
    if (errorBody?.code === 'AMBIGUOUS_OLD_TEXT') {
      return `The target text appears multiple times in ${path} — re-read and provide a more specific oldText snippet.`
    }
    return `Edit conflict in ${path}; re-read and retry with a more specific target.`
  }
  const body = typeof errorBody?.error === 'string' ? errorBody.error : ''
  return `Edit failed: HTTP ${res.status} — ${body}`
}
