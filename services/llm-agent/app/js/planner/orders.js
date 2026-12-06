// @ts-check

import { z } from 'zod'
import { generateText } from 'ai'
import { CheckSchema } from '../requirements/schema.js'
import { runChecks, SECTIONING } from '../requirements/checkers.js'
import { renderAnchors } from './scoper.js'
import { callJson } from './llmJson.js'
import {
  applyEditToRegions,
  emptyScope,
  fetchDocContent,
  grantRegion,
  syncRegions,
} from '../tools/scope.js'
import { maskComments, resolveAnchor } from '../latex/structure.js'
import { placementViolations } from '../latex/placement.js'
import { overfull, reportLines } from '../pdf/facts.js'
import { renderFeatures } from './features.js'
import { sendEdit } from '../tools/edit_file.js'
import { autoAcceptTrackChangesBeforeEdit } from '../tools/auto_accept_track_changes.js'
import { createFile } from '../tools/create_file.js'
import { deleteFile } from '../tools/delete_file.js'
import { moveFile } from '../tools/move_file.js'
import {
  bibHas,
  bibTargetFor,
  createBibliography,
  errorSnippets,
  insertBibEntry,
  insertClassOption, optionClashFix,
  insertPackage,
  missingPackages,
  strayPackageLines,
  updateReferences,
} from './latexOps.js'

/**
 * Work orders: planner → executor handoff (doc/htn-llm-research.md).
 *
 * The planner sees the whole document and writes one order per region it
 * decides to change: the anchor, WHAT to do there (intent) and the exact
 * checks that prove it was done. File operations it decides (create, delete,
 * move) are executed by code, not by a model.
 *
 * The executor is not an agent. One call receives, for every order, the
 * region's current text, the intent and the checks rendered exactly as they
 * will be evaluated (the contract), and returns the new text of each region.
 * Code applies the edits end to start, compiles and checks. A repair call is
 * only made for failures, and only with the orders they belong to.
 */

const CheckItemSchema = CheckSchema.extend({ text: z.string().default('') })

export const OrdersSchema = z.object({
  orders: z
    .array(
      z.object({
        id: z.string(),
        path: z.string(),
        anchor: z.string(),
        intent: z.string(),
        checks: z.array(CheckItemSchema).default([]),
        // typed document features (planner/features.js); lenient: a bad one
        // is ignored there, it never rejects the plan
        features: z.array(z.record(z.string(), z.any())).default([]),
      })
    )
    .default([]),
  // HTN task network over planner/domain/latex.hddl, e.g. ["edit","w1"],
  // ["use-package","booktabs"], ["cite","key","w2"], ["rename-file","a","b"]
  tasks: z.array(z.array(z.string()).min(1)).default([]),
  bibEntries: z.record(z.string(), z.string()).default({}),
  packageOptions: z.record(z.string(), z.string()).default({}),
  checks: z.array(CheckItemSchema).default([]),
  reason: z.string().default(''),
})

const MAX_INLINE_CHARS = 60_000
const MAX_REPAIRS = 2
/**
 * Content this far past the text width is a defect. On the 80 documents of
 * two TeXpert Hard runs, the 12 above it scored 8.67 on average, the rest 9.26.
 */
const MAX_OVERFLOW_PT = 10
const MAX_SYMBOLIC = 2
// Caps on reasoning + answer. DeepSeek v4 has no thinking budget that forces
// an answer (only reasoningEffort high|max), so a lower cap only turns a long
// call into an empty reply: every planner call gets the provider's maximum.
const FILL_MAX_TOKENS = 64_000
const REPAIR_MAX_TOKENS = 64_000
export const PLAN_MAX_TOKENS = 64_000

/** Check kinds evaluated on an order's region text (not the whole project). */
export const REGION_KINDS = new Set([
  'source_contains',
  'source_regex',
  'table_dims',
  'env_count',
  'paragraph_count',
  'source_count',
])

/**
 * The planner's system prompt. Shared across strategies; the strategy fills
 * in what code does, how implied regions are handled and the task vocabulary.
 * @param {import('./strategies.js').Strategy} strategy
 */
export function ordersSystem(strategy) {
  const extra = strategy.taskNetwork ? ', "bibEntries": {}, "packageOptions": {}' : ''
  return `You are the planner of a LaTeX editing system. You read the user's request and the whole project and decide exactly what will change. You write (1) WORK ORDERS, one per region whose text must be written, and (2) TASKS, the ordered steps of the change. An executor then writes every order's region in one pass, seeing only the read-only project, the user request and your orders. Code does the rest (${strategy.prompt.code}).

Orders ("orders"):
- "id": "w1", "w2", ...; "path": the file's current path; "anchor": an anchor id from the listing ("file", "preamble", "body", "sec:k", "env:<name>:k", "par:k"), or "new" for a file that does not exist yet.
- Use the smallest anchor that contains the change; never an anchor inside another order's region.
- ${strategy.prompt.implied}
- "intent": your decisions for that region, short and concrete: what to add, remove or change, where, and any content the request fixes (numbers, wording, keys, names). Do not draft the LaTeX or the prose yourself: the executor writes it and sees the request. For open requests ("improve", "add details") state what concretely to do. For a new document, state its structure and which request items go where.
${strategy.prompt.features ? `- ${strategy.prompt.features}
` : ''}- "checks": the contract for THIS REGION's new text, shown verbatim to the executor and evaluated on the region text only: source_contains {text, absent?}, source_regex {pattern, flags?, absent?}, table_dims {rows, cols}, env_count {name, min?, max?, equals?}, paragraph_count {min?, max?, equals?}. Only facts the request fixes; never invent exact wording the user did not give. Something that must NOT appear sets "absent": true. Each check has a short "text".

${strategy.prompt.tasks}

Project-level "checks" (whole project and PDF): package_loaded {name}, compile_clean {}, refs_resolved {}, pdf_page_count {min?, max?, equals?}, pdf_text_on_page {text, page?}, pdf_font {family}, pdf_text_position {text, position: top|middle|bottom, page?}, pdf_no_issue {issue} with issue one of overflow, image_overflow, stranded_heading, lines_before_heading, float_after_reference, overfull_box, missing_file, undefined_reference, empty_page. compile_clean is always added. pdf_text_on_page / pdf_text_position only for text written literally in the source (a title, wording the user gave), never text LaTeX generates (numbering such as "Appendix A" or "Figure 1", page numbers).

Reply with ONLY JSON: {"orders": [{"id": "w1", "path": "main.tex", "anchor": "...", "intent": "...", ${strategy.prompt.features ? '"features": [{"kind": "...", ...}], ' : ''}"checks": [{"text": "...", "kind": "...", "params": {}}]}], "tasks": []${extra}, "checks": [...], "reason": "one sentence"}`
}

const FILL_SYSTEM = `You are the executor of a LaTeX editing system. A planner has decided what changes; you write it. For each work order, rewrite its region so it does exactly what the intent says and satisfies every line of its contract. Keep everything in the region that the intent does not ask to change exactly as it is. Do not change anything that is not in an order. Write valid LaTeX for the document's engine and loaded packages. Everything must fit the text width: a table's column widths plus 2\\tabcolsep per column add up to at most \\linewidth. \\linewidth is the width of the innermost minipage, subfigure or p{..} cell, and inside a minipage or subfigure so is \\textwidth: content that fills the box is \\linewidth wide, not a fraction of the page again.

Reply with one block per order, containing the COMPLETE new text of that region (not a diff), and nothing else:
<region id="w1">
...new text...
</region>`

const REPAIR_SYSTEM = `You are the executor of a LaTeX editing system. Your previous edit did not meet its contract; the failures and their evidence are below, with the current text of the affected regions. Fix only what fails, keeping the rest of each region as it is. Reply with the COMPLETE new text of each region you change, one block per region:
<region id="w1">
...new text...
</region>
If a failure comes from a region that has no order (for example a package missing from the preamble), you may change that region by giving its anchor and its complete new text:
<region id="extra" path="main.tex" anchor="preamble">
...new text...
</region>`

/**
 * The contract line the executor sees, matching what the checker evaluates.
 *
 * @param {{kind: string, params?: any, text?: string}} c
 */
export function renderCheck(c) {
  const p = c.params ?? {}
  const range = () => {
    if (p.equals != null) return `exactly ${p.equals}`
    if (p.min != null && p.max != null) return `between ${p.min} and ${p.max}`
    if (p.min != null) return `at least ${p.min}`
    if (p.max != null) return `at most ${p.max}`
    return 'at least 1'
  }
  switch (c.kind) {
    case 'source_contains':
      return `${p.absent ? 'must NOT contain' : 'must contain'} the exact text ${JSON.stringify(p.text)}`
    case 'source_regex':
      return `${p.absent ? 'must NOT match' : 'must match'} the JavaScript regular expression /${p.pattern}/${p.flags ?? ''}`
    case 'table_dims':
      return `${p.any ? 'one of its tables' : `its ${p.index ? `table #${p.index}` : 'table'}`} must have ${p.rows == null ? 'any number of rows' : p.exact ? `exactly ${p.rows} rows in total, the header row counted` : `${p.rows} rows (or ${p.rows} rows plus a header row)`} and ${p.cols ?? 'any number of'} columns`
    case 'source_count':
      return `must match the JavaScript regular expression /${p.pattern}/ ${range()} time(s)`
    case 'env_count':
      return SECTIONING.test(String(p.name)) ? `must contain ${range()} \\${p.name}{...} command(s)` : `must contain ${range()} \\begin{${p.name}} environment(s)`
    case 'paragraph_count':
      return `must contain ${range()} text paragraph(s) (separated by blank lines, outside environments)`
    case 'package_loaded':
      return `the project must load the package ${p.name}`
    case 'compile_clean':
      return 'the project must compile without errors'
    case 'refs_resolved':
      return 'every \\ref and \\cite must resolve'
    default:
      return `${c.text || c.kind} (${c.kind} ${JSON.stringify(p)})`
  }
}

/** CLSI reports "./main.tex"; project paths have no "./". @param {string|undefined} p */
export const normPath = p => (p ?? '').replace(/^\.\//, '')

/** Parse <region ...>text</region> blocks. @param {string} text */
export function parseRegionBlocks(text) {
  const out = []
  const re = /<region\s+id="([^"]+)"(?:\s+path="([^"]*)")?(?:\s+anchor="([^"]*)")?\s*>\n?([\s\S]*?)\n?<\/region>/g
  for (let m; (m = re.exec(text ?? '')); ) {
    // the executor sometimes copies the inline region markers: drop them
    const text = m[4].replace(/^%%(>>> BEGIN|<<< END) \S+[ \t]*\n?/gm, '')
    out.push({ id: m[1], path: m[2], anchor: m[3], text })
  }
  return out
}

/** Keep the region's own leading/trailing whitespace so neighbours stay apart. */
export function keepEdges(oldText, newText) {
  if (oldText === '') return newText.trim() + '\n'
  const lead = /^\s*/.exec(oldText)?.[0] ?? ''
  const trail = /\s*$/.exec(oldText)?.[0] ?? ''
  return lead + newText.trim() + trail
}

const SINGLETONS = [/^[ \t]*\\documentclass\b.*\n?/m, /^[ \t]*\\begin\s*\{document\}.*\n?/m, /^[ \t]*\\end\s*\{document\}.*\n?/m]

/**
 * The once-per-document line a check is about, if any.
 * @param {{kind: string, params: any}} c
 */
function singletonOf(c) {
  if (c.kind === 'env_count' && c.params?.name === 'document') return '\\begin{document}'
  if (c.kind !== 'source_contains' && c.kind !== 'source_regex') return null
  const t = String(c.params?.text ?? c.params?.pattern ?? '').replace(/\\\\/g, '\\')
  return ['\\documentclass', '\\begin{document}', '\\end{document}'].find(x => t.includes(x)) ?? null
}

/**
 * Drop lines that occur once per document (\documentclass, \begin{document},
 * \end{document}) from a region's new text when the file already has them
 * outside the region: a "body" rewrite that restates \begin{document} would
 * otherwise duplicate it ("Can be used only in preamble").
 *
 * @param {string} outside  the file without the region
 * @param {string} newText
 */
export function dropDuplicateSingletons(outside, newText) {
  const masked = maskComments(outside)
  return SINGLETONS.reduce((text, re) => (re.test(masked) ? text.replace(new RegExp(re.source, 'gm'), '') : text), newText)
}

/** @param {string} content */
const numbered = content =>
  content
    .split('\n')
    .map((l, i) => `${String(i + 1).padStart(4)}| ${l}`)
    .join('\n')

/**
 * @param {{ model: any, request: string, files: Array<{path: string, docId: string, content: string}>, selection?: any, feedback?: string, temperature?: number, abortSignal?: AbortSignal, generate?: any }} opts
 */
export async function planOrders({ strategy, model, request, files, selection, feedback, temperature, abortSignal, generate }) {
  const total = files.reduce((a, f) => a + f.content.length, 0)
  const docs =
    total <= MAX_INLINE_CHARS
      ? files.map(f => `<file path="${f.path}">\n${numbered(f.content)}\n</file>`).join('\n\n')
      : '(project too large to show; plan from the anchors)'
  const sel = selection?.path ? `\nThe user selected ${selection.path} lines ${selection.fromLine}-${selection.toLine}.` : ''
  return callJson({
    model,
    system: ordersSystem(strategy),
    prompt: `User request:\n${request}${sel}\n\nAnchors:\n${renderAnchors(files)}\n\nProject (line numbers are not part of the text):\n${docs}${feedback ? `\n\n${feedback}` : ''}`,
    schema: OrdersSchema,
    maxOutputTokens: PLAN_MAX_TOKENS,
    temperature,
    abortSignal,
    generate,
  })
}

/**
 * @typedef {{id: string, path: string, anchor: string, intent: string, checks: any[], features: any[], hints?: string[], region: import('../tools/scope.js').Region, isNew: boolean, original?: string}} BoundOrder
 */

/**
 * Bind planned orders to live regions. Duplicate or nested orders are merged
 * into the outer one; orders whose anchor does not resolve are reported.
 *
 * @param {z.infer<typeof OrdersSchema>} plan
 * @param {Array<{path: string, docId: string, content: string}>} files
 */
export function bindOrders(plan, files) {
  const scope = emptyScope()
  /** @type {BoundOrder[]} */
  const bound = []
  const unknown = []
  for (const o of plan.orders) {
    const file = files.find(f => f.path === o.path)
    if (!file) {
      if (o.anchor === 'new' || o.anchor === 'file') {
        scope.newFiles.push(o.path)
        bound.push({ ...o, isNew: true, region: { path: o.path, anchor: 'new', from: 0, to: 0, text: '' } })
      } else unknown.push(`${o.path} ${o.anchor}`)
      continue
    }
    const region = grantRegion(scope, o.path, file.content, o.anchor === 'new' ? 'file' : o.anchor)
    if (!region) {
      unknown.push(`${o.path} ${o.anchor}`)
      continue
    }
    bound.push({ ...o, isNew: false, region, original: region.text })
  }
  /** @type {BoundOrder[]} */
  const kept = []
  const size = o => o.region.to - o.region.from
  for (const o of [...bound].sort((a, b) => size(b) - size(a))) {
    const outer = !o.isNew && kept.find(k => !k.isNew && k.path === o.path && k.region.from <= o.region.from && o.region.to <= k.region.to)
    if (outer) {
      outer.intent += `\nAlso, in its part ${o.anchor}: ${o.intent}`
      outer.checks.push(...o.checks)
      outer.features = [...(outer.features ?? []), ...(o.features ?? [])]
    } else kept.push(o)
  }
  // A region check on \documentclass / \begin{document} / \end{document}
  // can only pass if the region holds that line; one outside the region can
  // never pass (and code keeps exactly one of each, dropDuplicateSingletons).
  const dropped = []
  for (const o of kept) {
    if (o.isNew || o.region.anchor === 'file') continue
    o.checks = o.checks.filter(c => {
      const line = singletonOf(c)
      if (!line || o.region.text.includes(line)) return true
      dropped.push(`${o.id}: ${c.text || c.kind}`)
      return false
    })
  }
  scope.regions = kept.filter(k => !k.isNew).map(k => k.region)
  kept.sort((a, b) => (a.path === b.path ? a.region.from - b.region.from : a.path.localeCompare(b.path)))
  return { scope, orders: kept, unknown, dropped }
}

/**
 * Apply new region texts as tracked changes, end to start per file so every
 * position stays valid; new files are created with their content.
 *
 * @param {import('../types.js').RunContext} ctx
 * @param {import('../tools/scope.js').Scope} scope
 * @param {Array<{order?: BoundOrder, region: import('../tools/scope.js').Region, newText: string}>} writes
 * @param {Array<{path: string, docId: string, content: string}>} files  updated in place
 * @returns {Promise<{failures: string[], failed: Map<string, string>}>} messages, and why each order was not written
 */
export async function applyWrites(ctx, scope, writes, files) {
  const failures = []
  /** @type {Map<string, string>} */
  const failed = new Map()
  const fail = (w, msg) => {
    failures.push(msg)
    if (w?.order) failed.set(w.order.id, msg)
  }
  for (const w of writes.filter(w => w.order?.isNew)) {
    const content = keepEdges('', w.newText)
    const created = await createFile({ path: w.region.path, content }, ctx)
    if (typeof created === 'string') {
      fail(w, `${w.region.path}: ${created}`)
      continue
    }
    files.push({ path: created.path, docId: created.docId, content })
    w.order.isNew = false
    Object.assign(w.region, { anchor: 'file', from: 0, to: content.length, text: content })
    scope.regions.push(w.region)
  }
  const byPath = new Map()
  for (const w of writes.filter(w => !w.order?.isNew && w.region.anchor !== 'new')) {
    if (!byPath.has(w.region.path)) byPath.set(w.region.path, [])
    byPath.get(w.region.path).push(w)
  }
  for (const [path, list] of byPath) {
    const file = files.find(f => f.path === path)
    if (!file) continue
    // like the agent's edit_file: accept the previous turn's pending changes
    // first, so rejecting this turn's change cannot undo them too
    await autoAcceptTrackChangesBeforeEdit({ path }, ctx)
    let content = await fetchDocContent(ctx, file.docId)
    if (content == null) {
      for (const w of list) fail(w, `${path}: could not read`)
      continue
    }
    syncRegions(scope, path, content)
    list.sort((a, b) => b.region.from - a.region.from)
    for (const w of list) {
      const oldText = w.region.text
      const pos = w.region.from
      const outside = content.slice(0, pos) + content.slice(pos + oldText.length)
      const newText = keepEdges(oldText, dropDuplicateSingletons(outside, w.newText))
      if (newText === oldText) continue
      const res = await sendEdit(path, file.docId, oldText, newText, ctx, pos)
      if (res !== 'Change applied.') {
        fail(w, `${path} ${w.region.anchor}: ${res}`)
        continue
      }
      applyEditToRegions(scope, path, content, pos, oldText, newText)
      content = content.slice(0, pos) + newText + content.slice(pos + oldText.length)
    }
    file.content = content
  }
  return { failures, failed }
}

/**
 * The lines a change removed and added (order kept, unchanged lines left
 * out), at most `max` of each.
 *
 * @param {string} label
 * @param {string} oldText
 * @param {string} newText
 */
export function lineDiff(label, oldText, newText, max = 12) {
  const oldLines = oldText.split('\n')
  const newLines = newText.split('\n')
  const kept = new Set(oldLines.filter(l => newLines.includes(l)))
  const removed = oldLines.filter(l => !kept.has(l) && l.trim())
  const added = newLines.filter(l => !oldLines.includes(l) && l.trim())
  if (!removed.length && !added.length) return ''
  const cap = (lines, sign) => [...lines.slice(0, max).map(l => `${sign} ${l}`), ...(lines.length > max ? [`${sign} ... (${lines.length - max} more)`] : [])]
  return [`${label}:`, ...cap(removed, '-'), ...cap(added, '+')].join('\n')
}

/**
 * Earlier repair rounds for the next repair prompt.
 *
 * @param {Array<{round: number, diff: string, before: string[], after?: string[], undone?: boolean}>} history
 */
export function repairHistory(history) {
  return [
    'Earlier repair rounds (what each changed, and what failed before and after it):',
    ...history.map(h =>
      [
        `Round ${h.round}${h.undone ? ' (it made the build worse and was undone)' : ''}:`,
        h.diff || '(no change applied)',
        `Failing before: ${h.before.join('; ') || 'nothing'}`,
        `Failing after: ${h.after?.join('; ') || 'nothing'}`,
      ].join('\n')
    ),
  ].join('\n\n')
}

/**
 * TeX's reports of boxes too wide for the text, from lines the order wrote:
 * a wide table that was already in the region is not the order's to fix.
 *
 * @param {BoundOrder} o
 * @param {string} content  the file the region is in
 * @param {{typesetting?: Array<{message: string, file?: string}>}} compiled
 * @param {string} mainPath
 */
function overflowing(o, content, compiled, mainPath) {
  const lines = content.split('\n')
  const lineAt = offset => content.slice(0, offset).split('\n').length
  const first = lineAt(o.region.from)
  const last = lineAt(Math.max(o.region.from, o.region.to - 1))
  const old = new Set((o.original ?? '').split('\n').map(l => l.trim()))
  return (compiled.typesetting ?? [])
    .filter(t => {
      const at = reportLines(t.message)
      if (!/Overfull \\hbox/.test(t.message) || overfull(t.message) < MAX_OVERFLOW_PT || !at) return false
      if ((normPath(t.file) || mainPath) !== o.path || at[0] < first || at[0] > last) return false
      return lines.slice(at[0] - 1, at[1]).some(l => l.trim() && !old.has(l.trim()))
    })
    .map(t => t.message.split('\n')[0])
}

/**
 * Evaluate the contract: project-level checks, then each order's checks
 * (region kinds on the region's live text, the rest on the project).
 *
 * @param {BoundOrder[]} orders
 * @param {any[]} projectChecks
 * @param {import('../requirements/checkers.js').CheckEnv} env
 * @param {import('../tools/scope.js').Scope} scope
 */
export async function checkOrders(orders, projectChecks, env, scope) {
  for (const path of Object.keys(env.files)) syncRegions(scope, path, env.files[path])
  const results = []
  const leaf = (id, c) => ({ id, text: c.text || c.kind, check: { kind: c.kind, params: c.params ?? {} } })
  for (const r of await runChecks(projectChecks.map((c, k) => leaf(`p${k + 1}`, c)), env)) {
    results.push({ ...r, order: null })
  }
  for (const o of orders) {
    const local = o.checks.filter(c => REGION_KINDS.has(c.kind))
    const other = o.checks.filter(c => !REGION_KINDS.has(c.kind))
    // a region changed outside the plan (a collaborator) no longer holds its
    // saved text: its checks fail instead of passing on the old text
    const live = env.files[o.path]
    if (live != null && local.length && live.slice(o.region.from, o.region.to) !== o.region.text) {
      local.forEach((c, k) =>
        results.push({ id: `${o.id}.${k + 1}`, text: c.text || c.kind, pass: false, evidence: `the region ${o.path} ${o.region.anchor} was changed outside the plan; re-read it`, order: o.id })
      )
      local.length = 0
    }
    const regionEnv = { ...env, files: { [o.path]: o.region.text }, mainPath: o.path }
    const onRegion = c => ({ ...c, params: { ...(c.params ?? {}), path: o.path, anchor: undefined } })
    for (const r of await runChecks(local.map((c, k) => leaf(`${o.id}.${k + 1}`, onRegion(c))), regionEnv)) {
      results.push({ ...r, order: o.id })
    }
    for (const r of await runChecks(other.map((c, k) => leaf(`${o.id}.p${k + 1}`, c)), env)) {
      results.push({ ...r, order: o.id })
    }
    // constructs in the region placed where pdflatex cannot typeset them,
    // judged on the whole file so the region's surroundings count
    if (live != null && live.slice(o.region.from, o.region.to) === o.region.text) {
      const v = placementViolations(live).filter(x => x.at >= o.region.from && x.at < o.region.to)
      results.push({
        id: `${o.id}.placement`,
        text: 'every construct sits where LaTeX can typeset it',
        kind: 'placement',
        pass: v.length === 0,
        evidence: v.length ? v.slice(0, 3).map(x => x.message).join(' | ') : 'no construct placed where it cannot compile',
        order: o.id,
      })
      const wide = overflowing(o, live, await env.compile(), env.mainPath)
      results.push({
        id: `${o.id}.fits`,
        text: 'everything fits the text width',
        kind: 'pdf_fits',
        pass: wide.length === 0,
        evidence: wide.length ? wide.slice(0, 3).join(' | ') : `nothing is more than ${MAX_OVERFLOW_PT}pt too wide`,
        order: o.id,
      })
    }
  }
  return results
}

/**
 * Which orders a failure belongs to. Order checks name their order; compile
 * errors are mapped by line to the order whose region contains the line.
 * Returns the failures that no order owns separately.
 *
 * @param {any[]} failing
 * @param {Array<{file?: string, line?: any, message: string}>} errors
 * @param {BoundOrder[]} orders
 * @param {Record<string, string>} contents
 * @param {string} mainPath
 */
export function attributeFailures(failing, errors, orders, contents, mainPath) {
  /** @type {Map<string, string[]>} */
  const byOrder = new Map()
  const unowned = []
  const add = (id, msg) => {
    if (!byOrder.has(id)) byOrder.set(id, [])
    byOrder.get(id).push(msg)
  }
  // With a compile error, reference and PDF failures are consequences (LaTeX
  // stopped before resolving them): give only the root causes, the rest is
  // re-evaluated after the fix.
  const compileFailed = failing.some(f => f.kind === 'compile_clean')
  const consequence = f => compileFailed && (f.kind === 'refs_resolved' || String(f.kind).startsWith('pdf_'))
  for (const f of failing) {
    if (f.kind === 'compile_clean' || consequence(f)) continue
    if (f.order) add(f.order, `${f.text}: ${f.evidence}`)
    else unowned.push(`${f.text}: ${f.evidence}`)
  }
  for (const e of errors) {
    const path = normPath(e.file) || mainPath
    const content = contents[path] ?? ''
    const lineNo = Number(e.line)
    const msg = String(e.message).split('\n')[0]
    if (!lineNo) {
      unowned.push(`compile error: ${msg}`)
      continue
    }
    const lines = content.split('\n')
    const offset = lines.slice(0, lineNo - 1).reduce((a, l) => a + l.length + 1, 0)
    const owner = orders.find(o => o.path === path && o.region.from <= offset && offset < o.region.to)
    const where = `${path}:${lineNo} ${msg}\n    line: ${(lines[lineNo - 1] ?? '').trim()}`
    if (owner) add(owner.id, `compile error at ${where}`)
    else unowned.push(`compile error at ${where}`)
  }
  return { byOrder, unowned }
}

/**
 * An order as the executor sees it. With `withText`, the region's current
 * text is included; otherwise the region is marked inline in the document.
 *
 * @param {BoundOrder} o
 * @param {boolean} withText
 */
const orderBlock = (o, withText) =>
  [
    `<order id="${o.id}" path="${o.path}" anchor="${o.isNew ? 'new file' : o.region.anchor}">`,
    `Intent: ${o.intent}`,
    renderFeatures(o),
    o.checks.length ? `Contract (checked on this region's new text):\n${o.checks.map(c => `- ${renderCheck(c)}`).join('\n')}` : '',
    o.isNew
      ? 'Current text: (new file, empty)'
      : withText
        ? `Current text:\n<current id="${o.id}">\n${o.region.text.trim()}\n</current>`
        : `Current text: marked in the project between "%%>>> BEGIN ${o.id}" and "%%<<< END ${o.id}".`,
    '</order>',
  ]
    .filter(Boolean)
    .join('\n')

/**
 * A file with the regions of `orders` marked inline (end to start so offsets
 * stay valid).
 *
 * @param {string} content
 * @param {BoundOrder[]} orders  orders on this file
 */
export function markRegions(content, orders) {
  let out = content
  for (const o of [...orders].sort((a, b) => b.region.from - a.region.from)) {
    const { from, to } = o.region
    out = `${out.slice(0, from)}%%>>> BEGIN ${o.id}\n${out.slice(from, to)}\n%%<<< END ${o.id}\n${out.slice(to)}`
  }
  return out
}

/** Preamble of a file (empty for files without \begin{document}). @param {string} content */
function preambleOf(content) {
  const a = resolveAnchor(content, 'preamble')
  return a ? content.slice(a.from, a.to).trim() : ''
}

/**
 * Read-only preambles of the files `orders` touch (skipped when an order
 * rewrites the preamble itself: its text is in the order).
 *
 * @param {Array<{path: string, content: string}>} live
 * @param {BoundOrder[]} orders
 */
function preambles(live, orders) {
  const parts = []
  for (const f of live) {
    if (!orders.some(o => o.path === f.path)) continue
    if (orders.some(o => o.path === f.path && ['preamble', 'file'].includes(o.region.anchor))) continue
    const pre = preambleOf(f.content)
    if (pre) parts.push(`<preamble path="${f.path}" readonly="true">\n${pre}\n</preamble>`)
  }
  return parts.join('\n')
}

/** Largest output budget a retry may ask for (DeepSeek v4 accepts 64k). */
const MAX_OUTPUT_CAP = 64_000

export async function callText({ model, system, prompt, temperature, abortSignal, maxOutputTokens, generate = generateText }) {
  const started = Date.now()
  const call = cap => generate({ model, system, prompt, abortSignal, ...(cap ? { maxOutputTokens: cap } : {}), ...(temperature != null ? { temperature } : {}) })
  let res = await call(maxOutputTokens)
  let inputTokens = res.usage?.inputTokens ?? 0
  let outputTokens = res.usage?.outputTokens ?? 0
  const replies = [res.text ?? '']
  // A reasoning model can spend the whole budget thinking and return no
  // text: that is not an answer. Retry once with a larger budget.
  const hitCap = r => r.finishReason === 'length' || (maxOutputTokens != null && (r.usage?.outputTokens ?? 0) >= maxOutputTokens)
  if (!(res.text ?? '').trim() && maxOutputTokens && maxOutputTokens < MAX_OUTPUT_CAP && hitCap(res)) {
    try {
      res = await call(Math.min(maxOutputTokens * 2, MAX_OUTPUT_CAP))
      inputTokens += res.usage?.inputTokens ?? 0
      outputTokens += res.usage?.outputTokens ?? 0
      replies.push(res.text ?? '')
    } catch (err) {
      // cancelled: stop; otherwise answer with the first (empty) reply, so
      // the completed call's tokens are still charged
      if (abortSignal?.aborted) throw err
    }
  }
  return {
    text: res.text ?? '',
    inputTokens,
    outputTokens,
    latencyMs: Date.now() - started,
    trace: { system, prompt, replies },
  }
}

/**
 * What code will do after the executor's edits, so the executor relies on it
 * instead of doing it again (a package it would otherwise define itself, a
 * bibliography it would write twice). Empty when code does nothing.
 *
 * @param {import('./htn.js').Primitive[]} primitives
 * @param {{packageOptions: Record<string, string>}} plan
 * @param {{plannerPreamble?: boolean}} [opts] the planner's preamble order loads packages (hybrid): code only fills gaps
 */
export function codeSteps(primitives, plan, { plannerPreamble = false } = {}) {
  const packages = primitives
    .filter(p => p.name === 'insert-package')
    .map(p => (plan.packageOptions[p.args[0]] ? `${p.args[0]} [${plan.packageOptions[p.args[0]]}]` : p.args[0]))
  // entries of cite tasks are cited by the executor; add-entry ones are not
  // (a \nocite list, or none): only the cited ones get "Cite them"
  const entry = p => p.name === 'insert-bib-entry' || p.name === 'create-bibliography'
  const uncited = p => p.via.length > 0 && p.via.every(v => v.startsWith('add-entry '))
  const keys = primitives.filter(p => entry(p) && !uncited(p)).map(p => p.args[0])
  const listed = primitives.filter(p => entry(p) && uncited(p)).map(p => p.args[0])
  const options = primitives.filter(p => p.name === 'insert-class-option').map(p => p.args[0])
  const lines = [
    packages.length &&
      (plannerPreamble
        ? `- loads these packages in the preamble if no order of yours loads them: ${packages.join(', ')}. Load the packages your preamble order's intent names, as it says.`
        : `- loads these packages in the preamble: ${packages.join(', ')}. Use them; do not load or redefine them.`),
    options.length && `- adds the class option(s) ${options.join(', ')} to \\documentclass.`,
    keys.length && `- adds the bibliography entries for ${keys.join(', ')} (creating the bibliography if there is none). Cite them; do not write these entries or another bibliography.`,
    listed.length && `- also adds the entries ${listed.join(', ')} to the bibliography. Cite them only where an order's intent says so; do not write these entries.`,
    primitives.some(p => p.name === 'ensure-dependencies') && '- loads any other package your new text needs: never write \\usepackage outside the preamble.',
  ].filter(Boolean)
  return lines.length ? `After your edits, code:\n${lines.join('\n')}` : ''
}

/**
 * Execute a decomposed plan (planner/htn.js primitives):
 *   1. file primitives (delete-file, move-file) in plan order
 *   2. one executor call writes every write-region / write-new-file
 *   3. deterministic content primitives in plan order (insert-bib-entry,
 *      insert-package, update-references, ensure-dependencies), each
 *      re-checking its precondition on the live project, since the writes may
 *      already have done it
 *   4. compile + contract; on failure a symbolic repair first (packages named
 *      by compile errors, stray \usepackage), then an LLM repair of the
 *      owning orders only
 * Generative steps are batched (their regions are disjoint) and run before
 * the deterministic ones so that code never edits text the executor is
 * rewriting from an older copy.
 *
 * @param {{
 *   strategy: import('./strategies.js').Strategy,
 *   ctx: import('../types.js').RunContext, model: any, request: string,
 *   plan: z.infer<typeof OrdersSchema>, orders: BoundOrder[],
 *   primitives: import('./htn.js').Primitive[], projectChecks: any[],
 *   scope: import('../tools/scope.js').Scope,
 *   files: Array<{path: string, docId: string, content: string}>,
 *   temperature?: number, abortSignal?: AbortSignal, generate?: any,
 *   charge: (name: string, usage: any, output: object) => Promise<void>,
 *   checkEnv: (ctx: any) => Promise<import('../requirements/checkers.js').CheckEnv>,
 * }} p
 */
export async function executePlan(p) {
  const { strategy, ctx, model, request, plan, orders, primitives, projectChecks, scope, files, temperature, abortSignal, generate, charge, checkEnv } = p
  const free = { inputTokens: 0, outputTokens: 0, latencyMs: 0 }
  /** @type {Array<{step: string, result: string}>} */
  const ops = []
  /** renames that failed: their reference updates must not run */
  const failedMoves = new Set()
  const step = pr => `${pr.name} ${pr.args.join(' ')}`

  const live = async path => {
    const f = files.find(x => x.path === path)
    const c = f ? await fetchDocContent(ctx, f.docId) : null
    if (f && c != null) {
      f.content = c
      syncRegions(scope, path, c)
    }
    return c
  }
  const rootPath = () => files.find(f => /\\documentclass/.test(maskComments(f.content)))?.path ?? null
  /** Apply a deterministic edit as a tracked change and keep regions live. */
  const applyEdit = async (path, edit) => {
    const f = files.find(x => x.path === path)
    await autoAcceptTrackChangesBeforeEdit({ path }, ctx)
    const content = await live(path)
    if (!f || content == null) return `cannot read ${path}`
    if (content.slice(edit.pos, edit.pos + edit.oldText.length) !== edit.oldText) return 'stale position'
    const res = await sendEdit(path, f.docId, edit.oldText, edit.newText, ctx, edit.pos)
    if (res !== 'Change applied.') return res
    applyEditToRegions(scope, path, content, edit.pos, edit.oldText, edit.newText)
    f.content = content.slice(0, edit.pos) + edit.newText + content.slice(edit.pos + edit.oldText.length)
    return 'ok'
  }
  const usePackage = async (name, options) => {
    const root = rootPath()
    if (!root) return 'no root file'
    const edit = insertPackage(await live(root) ?? '', name, options)
    return edit ? applyEdit(root, edit) : 'already available'
  }
  /**
   * Keep \usepackage out of the document body and load what `text` needs.
   * @param {string} path  file whose stray \usepackage lines to move
   * @param {string} text  new text whose dependencies to load
   */
  const ensureDependencies = async (path, text) => {
    const results = []
    const content = await live(path)
    const stray = content == null ? [] : strayPackageLines(content)
    for (const line of [...stray].sort((a, b) => b.pos - a.pos)) {
      results.push(`moved ${line.text.trim()} to the preamble: ${await applyEdit(path, { pos: line.pos, oldText: line.text, newText: '' })}`)
    }
    const root = rootPath()
    const rootContent = root ? (await live(root)) ?? '' : ''
    const wanted = [...stray.flatMap(l => l.packages), ...missingPackages(text, rootContent)]
    for (const { name, options } of wanted) {
      const r = await usePackage(name, options)
      if (r !== 'already available') results.push(`${name}${options ? `[${options}]` : ''}: ${r}`)
    }
    return results
  }

  /**
   * Add key k's entry where its kind belongs, re-checked on the live project
   * (the executor may have written it, or an earlier step created the
   * bibliography); create the bibliography when allowed and there is none.
   */
  const addBibEntry = async (k, create) => {
    const contents = Object.fromEntries((await liveFiles()).map(f => [f.path, f.content]))
    const entry = plan.bibEntries[k] ?? ''
    if (bibHas(contents, k)) return 'already present'
    const target = bibTargetFor(contents, entry)
    if (target) {
      const edit = insertBibEntry(contents[target], target, entry)
      return edit ? applyEdit(target, edit) : `cannot insert into ${target}`
    }
    const root = rootPath()
    // the style a bibliography feature names ("APA only": apalike); the
    // executor is told not to write bibliography commands, so code must
    const style = orders.flatMap(o => o.features ?? []).find(f => f?.kind === 'bibliography' && f.bibStyle)?.bibStyle
    const bib = create && root ? createBibliography(contents[root], entry, { style }) : null
    if (!bib) return 'no bibliography for this entry kind'
    if (bib.file) {
      const created = await createFile(bib.file, ctx)
      if (typeof created === 'string') return created
      files.push({ path: created.path, docId: created.docId, content: bib.file.content })
    }
    const results = []
    for (const edit of bib.edits) results.push(await applyEdit(/** @type {string} */ (root), edit))
    return results.every(r => r === 'ok') ? `created ${bib.file?.path ?? 'thebibliography'}` : results.join('; ')
  }

  // ── 1. file primitives ──
  for (const pr of primitives) {
    if (pr.name === 'move-file') {
      const [from, to] = pr.args
      const res = await moveFile({ oldPath: from, newPath: to }, ctx)
      if (res !== 'Moved.') failedMoves.add(`${from}\n${to}`)
      if (res === 'Moved.') {
        for (const f of files) if (f.path === from) f.path = to
        for (const o of orders) if (o.path === from) o.path = to
        for (const r of scope.regions) if (r.path === from) r.path = to
      }
      ops.push({ step: step(pr), result: res })
    } else if (pr.name === 'delete-file') {
      const res = await deleteFile({ path: pr.args[0] }, ctx)
      const k = files.findIndex(x => x.path === pr.args[0])
      if (k !== -1) files.splice(k, 1)
      ops.push({ step: step(pr), result: res })
    }
  }

  /** Live content of the files, with regions synced. */
  const liveFiles = async () => {
    const out = []
    for (const f of files) {
      const c = await live(f.path)
      if (c != null) out.push({ path: f.path, content: c })
    }
    return out
  }
  const fits = list => list.reduce((a, f) => a + f.content.length, 0) <= MAX_INLINE_CHARS

  // ── 2. one executor call for every generative step ──
  const writeIds = new Set(primitives.filter(pr => pr.name === 'write-region' || pr.name === 'write-new-file').map(pr => pr.args[0]))
  const toFill = orders.filter(o => writeIds.has(o.id))
  /**
   * Small projects are shown once with the regions marked inline (no second
   * copy of them); large ones show the preambles and each region's text.
   */
  const afterFill = codeSteps(primitives, plan, { plannerPreamble: !!strategy.plannerPreamble })
  const fillPrompt = async () => {
    const list = await liveFiles()
    if (fits(list)) {
      const shown = list
        .map(f => `<file path="${f.path}">\n${markRegions(f.content, toFill.filter(o => !o.isNew && o.path === f.path))}\n</file>`)
        .join('\n')
      return [
        `User request:\n${request}`,
        `The project (the %%>>> / %%<<< marker lines are not part of the text; change only the marked regions):\n${shown}`,
        `Work orders:\n${toFill.map(o => orderBlock(o, false)).join('\n\n')}`,
        afterFill,
      ]
        .filter(Boolean)
        .join('\n\n')
    }
    return [`User request:\n${request}`, preambles(list, toFill), `Work orders:\n${toFill.map(o => orderBlock(o, true)).join('\n\n')}`, afterFill]
      .filter(Boolean)
      .join('\n\n')
  }
  const toWrites = (blocks, contents = {}) => {
    const writes = []
    const extras = []
    for (const b of blocks) {
      const order = orders.find(x => x.id === b.id)
      if (order) {
        writes.push({ order, region: order.region, newText: b.text })
        continue
      }
      // executor → planner feedback: a region the plan did not include
      const path = b.path || orders[0]?.path
      const content = contents[path]
      const a = content != null && b.anchor ? resolveAnchor(content, b.anchor) : null
      if (!a) {
        extras.push({ path, anchor: b.anchor, applied: false, reason: content == null ? `no file ${path}` : `no anchor ${b.anchor}` })
        continue
      }
      // the same span as a region already granted (an order's, or an earlier
      // repair's extra): write that region, as the order when it is one
      const same = scope.regions.find(r => r.path === path && r.from === a.from && r.to === a.to)
      if (same) {
        const owner = orders.find(o => o.region === same)
        writes.push(owner ? { order: owner, region: same, newText: b.text } : { region: same, newText: b.text })
        extras.push({ path, anchor: b.anchor, applied: true, ...(owner ? { as: owner.id } : {}) })
        continue
      }
      const overlap = scope.regions.find(r => r.path === path && r.from < a.to && a.from < r.to)
      if (overlap) {
        extras.push({ path, anchor: b.anchor, applied: false, reason: `overlaps the granted region ${overlap.anchor}` })
        continue
      }
      const region = grantRegion(scope, path, content, b.anchor)
      if (region) {
        writes.push({ region, newText: b.text })
        extras.push({ path, anchor: b.anchor, applied: true })
      }
    }
    return { writes, extras }
  }

  /**
   * Orders whose region was not written (no block from the executor, or the
   * edit failed): failed work, checked and repaired like any failing check.
   * @type {Map<string, string>}
   */
  let unwritten = new Map()
  if (toFill.length) {
    const fill = await callText({ model, system: FILL_SYSTEM, prompt: await fillPrompt(), temperature, abortSignal, generate, maxOutputTokens: FILL_MAX_TOKENS })
    const blocks = parseRegionBlocks(fill.text)
    const { writes } = toWrites(blocks)
    const missing = toFill.filter(o => !blocks.some(b => b.id === o.id)).map(o => o.id)
    const { failures: applyErrors, failed } = await applyWrites(ctx, scope, writes, files)
    for (const id of missing) unwritten.set(id, 'the executor returned no text for this region')
    for (const [id, msg] of failed) unwritten.set(id, `the edit could not be applied (${msg})`)
    await charge('planner.fill', fill, { orders: toFill.map(o => o.id), blocks: blocks.map(b => b.id), missing, applyErrors })
  }
  const unwrittenResults = () =>
    [...unwritten].map(([id, why]) => ({ id: `${id}.written`, kind: 'region_written', text: `write region ${id}`, pass: false, evidence: why, order: id }))

  // ── 3. deterministic content primitives, in plan order ──
  for (const pr of primitives) {
    if (pr.name === 'insert-package') {
      const [name] = pr.args
      ops.push({ step: step(pr), result: await usePackage(name, plan.packageOptions[name] ?? '') })
    } else if (pr.name === 'insert-bib-entry' || pr.name === 'create-bibliography') {
      ops.push({ step: step(pr), result: await addBibEntry(pr.args[0], pr.name === 'create-bibliography') })
    } else if (pr.name === 'insert-class-option') {
      const root = rootPath()
      const edit = root ? insertClassOption((await live(root)) ?? '', pr.args[0]) : null
      ops.push({ step: step(pr), result: !root ? 'no root file' : edit ? await applyEdit(root, edit) : 'already set' })
    } else if (pr.name === 'update-references') {
      const [from, to] = pr.args
      if (failedMoves.has(`${from}\n${to}`)) {
        ops.push({ step: step(pr), result: 'skipped: the rename failed' })
        continue
      }
      let n = 0
      for (const f of await liveFiles()) {
        for (const edit of updateReferences(f.content, from, to)) if ((await applyEdit(f.path, edit)) === 'ok') n++
      }
      ops.push({ step: step(pr), result: `${n} reference(s) updated` })
    } else if (pr.name === 'ensure-dependencies') {
      const o = orders.find(x => x.id === pr.args[0])
      if (!o) continue
      await live(o.path)
      const done = await ensureDependencies(o.path, o.region.text)
      ops.push({ step: step(pr), result: done.length ? done.join('; ') : 'nothing missing' })
    }
  }
  if (ops.length) await charge('planner.deterministic', free, { ops })

  // ── 4. check; symbolic repair first, LLM repair of the owners second ──
  const allExtras = []
  let results = []
  let repairs = 0
  let symbolic = 0
  let lastFailures = ''
  /** state before the last LLM repair, to undo it if it made things worse */
  let before = null
  let reverted = false
  /**
   * Earlier LLM repair rounds: what each changed and what failed before and
   * after it. Each repair call starts fresh, so without this a second round
   * cannot tell its predecessor's change from the original text (and undoes it).
   * @type {Array<{round: number, diff: string, before: string[], after?: string[], undone?: boolean}>}
   */
  const history = []
  const describeFailures = (failing, errors) =>
    [...failing.map(f => `${f.text}: ${f.evidence}`), ...errors.map(e => `compile error${e.line ? ` at line ${e.line}` : ''}: ${String(e.message).split('\n')[0]}`)].slice(0, 6)
  for (;;) {
    const started = Date.now()
    const env = await checkEnv(ctx)
    results = [...(await checkOrders(orders, projectChecks, env, scope)), ...unwrittenResults()]
    const failing = results.filter(r => !r.pass)
    await charge('planner.check', { ...free, latencyMs: Date.now() - started }, { round: repairs + symbolic, results })
    if (failing.length === 0) break
    const compiled = await env.compile()
    const errors = (compiled.errors ?? []).slice(0, 8)
    // badness: no PDF at all is worse than any number of failing checks
    const badness = (compiled.pageCount ? 0 : 1000) + failing.length
    const last = history.at(-1)
    if (last && !last.after) Object.assign(last, { after: describeFailures(failing, errors), undone: !!before && badness > before.badness })
    if (before && badness > before.badness) {
      // The repair made it worse: put the regions back. With repair budget
      // left, try again from the restored state, telling the next repair
      // what this one broke; otherwise keep the restored state.
      const { failures: undoErrors } = await applyWrites(ctx, scope, before.regions.map(r => ({ region: r.region, newText: r.text })), files)
      results = before.results
      unwritten = before.unwritten
      await charge('planner.revert', free, { round: repairs, badness: [before.badness, badness], undoErrors })
      reverted = true
      before = null
      if (repairs >= MAX_REPAIRS) break
      lastFailures = '' // the restored state repeats the old failures: that is not "no progress"
      continue
    }
    before = null

    if (strategy.symbolicRepair && symbolic < MAX_SYMBOLIC && errors.length) {
      // packages named by the errors, \usepackage after \begin{document}
      const snippets = errorSnippets(errors, file => env.files[normPath(file) || env.mainPath] ?? '')
      const fixes = []
      for (const f of await liveFiles()) {
        if (strayPackageLines(f.content).length) fixes.push(...(await ensureDependencies(f.path, '')))
      }
      if (snippets) fixes.push(...(await ensureDependencies(rootPath() ?? env.mainPath, snippets)))
      // "Option clash for package xcolor": pass the options before \documentclass
      const root = rootPath()
      for (const name of new Set(errors.map(e => /Option clash for package ([\w-]+)/.exec(String(e.message))?.[1]).filter(Boolean))) {
        const edit = root ? optionClashFix((await live(root)) ?? '', String(name)) : null
        if (edit && (await applyEdit(root, edit)) === 'ok') fixes.push(`${name}: options passed before \\documentclass`)
      }
      if (fixes.length) {
        symbolic++
        await charge('planner.symbolic-repair', free, { round: symbolic, errors: errors.map(e => `${normPath(e.file)}:${e.line} ${String(e.message).split('\n')[0]}`), fixes })
        continue
      }
    }
    // A repair that left exactly the same failures (with the same evidence
    // and the same compile errors) will not do better on a second try (an
    // unsatisfiable or misjudged contract): stop. Without a PDF the checks
    // only say "compile failed", so the errors tell a changed build apart.
    const signature = JSON.stringify([failing.map(f => [f.kind, f.order, f.text, f.evidence]), errors.map(e => [normPath(e.file), e.line, String(e.message).split('\n')[0]])])
    if (repairs >= MAX_REPAIRS || (repairs > 0 && signature === lastFailures)) break
    lastFailures = signature
    repairs++

    const { byOrder, unowned } = attributeFailures(failing, errors, orders, env.files, env.mainPath)
    const targets = byOrder.size ? orders.filter(o => byOrder.has(o.id)) : orders
    // Repair context: the failing orders with their current text, their
    // failures with the offending lines, and the preamble. Not the project.
    const prompt = [
      `User request:\n${request}`,
      preambles(Object.entries(env.files).map(([path, content]) => ({ path, content })), targets),
      unowned.length ? `Project-level failures (not inside any order's region):\n${unowned.map(u => `- ${u}`).join('\n')}` : '',
      history.length ? repairHistory(history) : '',
      ...targets.map(o =>
        [orderBlock(o, true), byOrder.has(o.id) ? `Failures of ${o.id}:\n${byOrder.get(o.id).map(m => `- ${m}`).join('\n')}` : ''].filter(Boolean).join('\n')
      ),
    ]
      .filter(Boolean)
      .join('\n\n')
    const failuresBefore = describeFailures(failing, errors)
    const repair = await callText({ model, system: REPAIR_SYSTEM, prompt, temperature, abortSignal, generate, maxOutputTokens: REPAIR_MAX_TOKENS })
    const rblocks = parseRegionBlocks(repair.text)
    const { writes: rwrites, extras } = toWrites(rblocks, env.files)
    before = { badness, results, unwritten: new Map(unwritten), regions: rwrites.map(w => ({ region: w.region, text: w.region.text })) }
    allExtras.push(...extras)
    const { failures: rerr, failed: rfailed } = await applyWrites(ctx, scope, rwrites, files)
    history.push({
      round: repairs,
      diff: before.regions.map((r, k) => lineDiff(`${r.region.path} ${r.region.anchor}`, r.text, rwrites[k].newText)).filter(Boolean).join('\n'),
      before: failuresBefore,
    })
    for (const w of rwrites) if (w.order && !rfailed.has(w.order.id)) unwritten.delete(w.order.id)
    if (strategy.proactiveDeps) for (const w of rwrites) if (w.order) await ensureDependencies(w.order.path, w.order.region.text)
    await charge('planner.repair', repair, {
      round: repairs,
      targets: targets.map(o => o.id),
      failures: Object.fromEntries(byOrder),
      unowned,
      blocks: rblocks.map(b => b.id),
      extras,
      applyErrors: rerr,
    })
  }

  const passed = results.filter(r => r.pass).length
  const failing = results.filter(r => !r.pass)
  const text = [
    `Changed ${toFill.length - unwritten.size} region(s):`,
    ...toFill.filter(o => !unwritten.has(o.id)).map(o => `- ${o.path} ${o.region.anchor}: ${o.intent.split('\n')[0]}`),
    ...[...unwritten].map(([id, why]) => `- NOT changed: ${toFill.find(o => o.id === id)?.region.anchor ?? id} (${why})`),
    ...ops.filter(o => !/^(ensure-dependencies .*: nothing missing|.*: already (available|present|set))$/.test(`${o.step}: ${o.result}`)).map(o => `- ${o.step}: ${o.result}`),
    ...allExtras.filter(e => e.applied).map(e => `- ${e.path} ${e.anchor}: also changed to fix the build`),
    '',
    ...(reverted ? ['', 'A repair that made things worse was undone.'] : []),
    `Checks: ${passed}/${results.length} pass${repairs || symbolic ? ` after ${[symbolic && `${symbolic} symbolic`, repairs && `${repairs} LLM`].filter(Boolean).join(' and ')} repair round(s)` : ''}.`,
    ...failing.map(f => `- still failing: ${f.text} (${f.evidence})`),
  ].join('\n')
  return { text, results, repairs, symbolic, reverted, extras: allExtras, ops }
}
