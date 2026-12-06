// @ts-check

import { listAnchors, resolveAnchor } from '../latex/structure.js'
import { docUpdaterUrl, resolveFile } from './utils.js'

/**
 * Plan-scoped editing (doc/htn-llm-research.md).
 *
 * When a run has `ctx.scope`, every write is checked against a set of allowed
 * regions. A region is granted by anchor id (latex/structure.js) and then
 * tracked as a live variable: its offsets shift after every applied edit, and
 * if a concurrent change moved it, it is re-located by its expected text. So
 * scopes never go stale the way fixed line numbers would.
 *
 * @typedef {Object} Region
 * @property {string} path
 * @property {string} anchor     anchor id it was granted from
 * @property {number} from
 * @property {number} to
 * @property {string} text       expected current content of [from, to)
 *
 * @typedef {Object} ScopeLogEntry
 * @property {string} path
 * @property {string} anchor
 * @property {string} reason
 * @property {boolean} approved
 * @property {string} [note]
 * @property {boolean} [pending]        async requests (agenda runs) not decided yet
 *
 * @typedef {Object} Scope
 * @property {Region[]} regions
 * @property {string[]} newFiles        paths the agent may create
 * @property {string[]} wholeFiles      paths the agent may delete/move/rewrite
 * @property {ScopeLogEntry[]} log      request_scope history (scope-creep metric)
 * @property {number} outOfScopeRejections
 * @property {(req: {path: string, anchor: string, reason: string}) => Promise<{approved: boolean, note?: string}>} [arbiter]
 * @property {boolean} [async]          request_scope returns at once; the decision lands in the log
 */

/** @returns {Scope} */
export function emptyScope() {
  return {
    regions: [],
    newFiles: [],
    wholeFiles: [],
    log: [],
    outOfScopeRejections: 0,
  }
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
 * Grant the anchor `anchorId` of `path` (resolved against `content`).
 * Returns the region, or null when the anchor does not exist.
 *
 * @param {Scope} scope
 * @param {string} path
 * @param {string} content
 * @param {string} anchorId
 */
export function grantRegion(scope, path, content, anchorId) {
  const anchor = resolveAnchor(content, anchorId)
  if (!anchor) return null
  if (anchorId === 'file' && !scope.wholeFiles.includes(path)) {
    scope.wholeFiles.push(path)
  }
  const existing = scope.regions.find(
    r => r.path === path && r.from === anchor.from && r.to === anchor.to
  )
  if (existing) return existing
  /** @type {Region} */
  const region = {
    path,
    anchor: anchorId,
    from: anchor.from,
    to: anchor.to,
    text: content.slice(anchor.from, anchor.to),
  }
  scope.regions.push(region)
  return region
}

/**
 * Re-sync the regions of `path` with the live content. A region whose text
 * moved (e.g. a concurrent human edit) is re-located when its text is still
 * unique; otherwise it is dropped.
 *
 * @param {Scope} scope
 * @param {string} path
 * @param {string} content
 */
export function syncRegions(scope, path, content) {
  scope.regions = scope.regions.filter(r => {
    if (r.path !== path) return true
    if (content.slice(r.from, r.to) === r.text) return true
    const at = content.indexOf(r.text)
    if (at === -1 || content.indexOf(r.text, at + 1) !== -1) return false
    r.from = at
    r.to = at + r.text.length
    return true
  })
}

/**
 * Decide where (if anywhere) `oldText` may be replaced.
 *
 * @param {Scope} scope
 * @param {string} path
 * @param {string} content
 * @param {string} oldText
 * @returns {{ok: true, pos: number} | {ok: false, reason: 'not_found'|'out_of_scope'|'ambiguous'}}
 */
export function locateEdit(scope, path, content, oldText) {
  // '' occurs everywhere (and indexOf('', i) never returns -1): not an edit target
  if (!oldText) return { ok: false, reason: 'not_found' }
  const occurrences = []
  for (let at = content.indexOf(oldText); at !== -1; at = content.indexOf(oldText, at + 1)) {
    occurrences.push(at)
  }
  if (occurrences.length === 0) return { ok: false, reason: 'not_found' }
  const regions = scope.regions.filter(r => r.path === path)
  const allowed = occurrences.filter(at =>
    regions.some(r => r.from <= at && at + oldText.length <= r.to)
  )
  if (allowed.length === 0) return { ok: false, reason: 'out_of_scope' }
  if (allowed.length > 1) return { ok: false, reason: 'ambiguous' }
  return { ok: true, pos: allowed[0] }
}

/**
 * An edit whose oldText quotes unchanged text outside a region (e.g.
 * "\\begin{document}\\n\\end{document}" to fill an empty body) is in scope
 * when everything outside one region is left as it was. The whitespace next
 * to a region counts as part of it (a blank line before or after a
 * paragraph), and the region grows to cover what the edit wrote there.
 * Returns the minimal edit, or null.
 *
 * @param {Scope} scope
 * @param {string} path
 * @param {string} content
 * @param {string} oldText  occurs exactly once in content
 * @param {string} newText
 * @returns {{pos: number, oldText: string, newText: string, region: Region, from: number, to: number} | null}
 */
export function narrowEdit(scope, path, content, oldText, newText) {
  const at = content.indexOf(oldText)
  if (!oldText || at === -1 || content.indexOf(oldText, at + 1) !== -1) return null
  const after = content.slice(0, at) + newText + content.slice(at + oldText.length)
  for (const r of scope.regions.filter(x => x.path === path)) {
    let from = r.from
    let to = r.to
    while (from > 0 && /\s/.test(content[from - 1])) from--
    while (to < content.length && /\s/.test(content[to])) to++
    const pre = content.slice(0, from)
    const post = content.slice(to)
    if (after.length < pre.length + post.length || !after.startsWith(pre) || !after.endsWith(post)) continue
    const was = content.slice(from, to)
    const now = after.slice(from, after.length - post.length)
    let p = 0
    while (p < was.length && p < now.length && was[p] === now[p]) p++
    let s = 0
    while (s < was.length - p && s < now.length - p && was[was.length - 1 - s] === now[now.length - 1 - s]) s++
    // a pure insertion carries one character of the region as its anchor
    if (p + s === was.length) {
      if (s > 0) s--
      else if (p > 0) p--
      else return null
    }
    const pos = from + p
    const old = was.slice(p, was.length - s)
    // the region covers the edit (with what it rewrote around it)
    return { pos, oldText: old, newText: now.slice(p, now.length - s), region: r, from: Math.min(r.from, pos), to: Math.max(r.to, pos + old.length) }
  }
  return null
}

/**
 * Shift/grow the regions of `path` after `oldText` at `pos` became `newText`.
 *
 * @param {Scope} scope
 * @param {string} path
 * @param {string} contentBefore
 * @param {number} pos
 * @param {string} oldText
 * @param {string} newText
 */
export function applyEditToRegions(scope, path, contentBefore, pos, oldText, newText) {
  const delta = newText.length - oldText.length
  const after =
    contentBefore.slice(0, pos) + newText + contentBefore.slice(pos + oldText.length)
  for (const r of scope.regions) {
    if (r.path !== path) continue
    if (r.from === r.to && pos === r.from && !oldText) {
      // text inserted into an empty region (a new file's first write) is its content
      r.to += delta
    } else if (pos + oldText.length <= r.from) {
      r.from += delta
      r.to += delta
    } else if (r.from <= pos && pos + oldText.length <= r.to) {
      r.to += delta
    } else {
      continue
    }
    r.text = after.slice(r.from, r.to)
  }
}

/**
 * Human-readable list of the allowed regions, with current line numbers.
 *
 * @param {Scope} scope
 * @param {Record<string, string>} [contents]  path → current content
 */
export function describeRegions(scope, contents = {}) {
  if (scope.regions.length === 0 && scope.newFiles.length === 0) {
    return 'No regions are allowed. Call request_scope if the task needs an edit.'
  }
  const lines = scope.regions.map(r => {
    const content = contents[r.path]
    let span = ''
    if (content != null) {
      const fromLine = content.slice(0, r.from).split('\n').length
      const toLine = content.slice(0, Math.max(r.from, r.to - 1)).split('\n').length
      span = ` (lines ${fromLine}-${toLine})`
    }
    return `- ${r.path} ${r.anchor}${span}`
  })
  for (const p of scope.newFiles) lines.push(`- ${p} (new file)`)
  return lines.join('\n')
}

/**
 * Serialize writes within one run: parallel edit_file calls would otherwise
 * compute positions from the same snapshot.
 *
 * @template T
 * @param {import('../types.js').RunContext} ctx
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withEditLock(ctx, fn) {
  const c = /** @type {any} */ (ctx)
  const prev = c._editLock ?? Promise.resolve()
  const next = prev.then(fn, fn)
  c._editLock = next.catch(() => {})
  return next
}

/**
 * Out-of-scope message returned to the model.
 *
 * @param {Scope} scope
 * @param {string} path
 * @param {string} content
 */
export function outOfScopeMessage(scope, path, content) {
  scope.outOfScopeRejections++
  return [
    `Out of scope: this edit in ${path} touches text outside the regions you may change.`,
    'Allowed regions:',
    describeRegions(scope, { [path]: content }),
    'Edit only inside these regions, one edit per region. If the task really needs another region, call request_scope with the anchor and the reason.',
  ].join('\n')
}

/**
 * Keep the scope in step with a file operation the guard allowed, so the
 * agent can keep editing the file without asking again: a created file is
 * granted whole; a moved file takes its regions and grants to the new path.
 *
 * @param {Scope|undefined} scope
 * @param {{op: 'create', path: string, content: string} | {op: 'move', oldPath: string, newPath: string}} change
 */
export function scopeAfterFileOp(scope, change) {
  if (!scope) return
  if (change.op === 'create') {
    grantRegion(scope, change.path, change.content, 'file')
    return
  }
  const rename = p => (p === change.oldPath ? change.newPath : p)
  for (const r of scope.regions) r.path = rename(r.path)
  scope.wholeFiles = scope.wholeFiles.map(rename)
  scope.newFiles = scope.newFiles.map(rename)
}

/**
 * Guard for file-level writes (create/delete/move). Returns an error string
 * or null. edit_file does its own region check (it needs the position).
 *
 * @param {string} toolName
 * @param {any} input
 * @param {import('../types.js').RunContext} ctx
 * @returns {Promise<string|null>}
 */
export async function scopeGuard(toolName, input, ctx) {
  const scope = ctx.scope
  if (!scope) return null
  if (toolName === 'create_file') {
    if (scope.newFiles.includes(input.path)) return null
    scope.outOfScopeRejections++
    return `Out of scope: creating ${input.path} was not planned. Call request_scope with anchor "new" and the reason.`
  }
  if (toolName === 'delete_file' || toolName === 'move_file') {
    const path = toolName === 'delete_file' ? input.path : input.oldPath
    if (scope.wholeFiles.includes(path)) return null
    scope.outOfScopeRejections++
    return `Out of scope: ${toolName} on ${path} needs the whole-file anchor "file". Call request_scope if the task needs it.`
  }
  return null
}

/**
 * Anchor listing for a project file, as returned by the list_anchors tool.
 *
 * @param {{path: string}} input
 * @param {import('../types.js').RunContext} ctx
 */
export async function listAnchorsTool({ path }, ctx) {
  const file = resolveFile(path, ctx)
  if (!file) return `File "${path}" not found. Call list_files to see available files.`
  if ('binary' in file) return `"${path}" is a binary file.`
  const content = await fetchDocContent(ctx, file.docId)
  if (content == null) return `Could not read ${path}.`
  return listAnchors(content).map(a => ({
    id: a.id,
    lines: `${a.fromLine}-${a.toLine}`,
    title: a.title,
  }))
}
