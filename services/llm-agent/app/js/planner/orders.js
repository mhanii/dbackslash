// @ts-check

import { z } from 'zod'
import { generateText } from 'ai'
import { CheckSchema } from '../requirements/schema.js'
import { runChecks } from '../requirements/checkers.js'
import { renderAnchors } from './scoper.js'
import { callJson } from './llmJson.js'
import {
  applyEditToRegions,
  emptyScope,
  fetchDocContent,
  grantRegion,
  syncRegions,
} from '../tools/scope.js'
import { resolveAnchor } from '../latex/structure.js'
import { sendEdit } from '../tools/edit_file.js'
import { createFile } from '../tools/create_file.js'
import { deleteFile } from '../tools/delete_file.js'
import { moveFile } from '../tools/move_file.js'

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
      })
    )
    .default([]),
  deleteFiles: z.array(z.string()).default([]),
  moveFiles: z.array(z.object({ from: z.string(), to: z.string() })).default([]),
  checks: z.array(CheckItemSchema).default([]),
  reason: z.string().default(''),
})

const MAX_INLINE_CHARS = 60_000
const MAX_REPAIRS = 2

/** Check kinds evaluated on an order's region text (not the whole project). */
export const REGION_KINDS = new Set([
  'source_contains',
  'source_regex',
  'table_dims',
  'env_count',
  'paragraph_count',
])

const ORDERS_SYSTEM = `You are the planner of a LaTeX editing system. You read the user's request and the whole project, decide exactly what will change, and write WORK ORDERS for an executor. The executor sees only your orders (each with the current text of its region) and the read-only document. It cannot explore or ask, so every decision must be in the orders.

Orders:
- "anchor": an anchor id from the listing ("file", "preamble", "body", "sec:k", "env:<name>:k", "par:k"), or "new" for a file that does not exist yet (its whole content is written). Use the smallest anchor that contains the change; never one inside another order's region; one order per region.
- Include every region the change implies: the "preamble" when new commands need a package (booktabs for \\toprule, xcolor with the table option for \\rowcolor, graphicx, amsmath, hyperref...), the bibliography when a new reference is cited, the place a \\label is referenced.
- "intent": precise instructions for that region: what to add, remove or change, with the concrete content (numbers, wording, keys, package names). For open requests ("improve", "add details"), decide what concretely should be done and state it; the executor follows your decision and does nothing else.
- "checks": the contract for THIS REGION's new text. They are shown verbatim to the executor and evaluated on the region text only (no path/anchor params): source_contains {text, absent?}, source_regex {pattern, flags?, absent?}, table_dims {rows, cols}, env_count {name, min?, max?, equals?}, paragraph_count {min?, max?, equals?}. Check facts the request fixes (structure, commands, given numbers or wording); do not invent exact wording the user did not give. Something that must NOT appear sets "absent": true. Each check has a short "text".

Project-level "checks" (whole project and PDF): package_loaded {name}, compile_clean {}, refs_resolved {}, pdf_page_count {min?, max?, equals?}, pdf_text_on_page {text, page?}, pdf_font {family}, pdf_text_position {text, position: top|middle|bottom, page?}, pdf_no_issue {issue} with issue one of overflow, image_overflow, stranded_heading, lines_before_heading, float_after_reference, overfull_box, missing_file, undefined_reference, empty_page. compile_clean is always added.

Files to remove go in "deleteFiles"; renames in "moveFiles" [{"from", "to"}]; both are executed by code before the executor runs.
Reply with ONLY JSON: {"orders": [{"id": "w1", "path": "main.tex", "anchor": "...", "intent": "...", "checks": [{"text": "...", "kind": "...", "params": {}}]}], "deleteFiles": [], "moveFiles": [], "checks": [...], "reason": "one sentence"}`

const FILL_SYSTEM = `You are the executor of a LaTeX editing system. A planner has decided what changes; you write it. For each work order, rewrite its region so it does exactly what the intent says and satisfies every line of its contract. Keep everything in the region that the intent does not ask to change exactly as it is. Do not change anything that is not in an order. Write valid LaTeX for the document's engine and loaded packages.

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
      return `its ${p.index ? `table #${p.index}` : 'table'} must have ${p.rows} data rows (one header row allowed on top) and ${p.cols} columns`
    case 'env_count':
      return `must contain ${range()} \\begin{${p.name}} environment(s)`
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

/** @param {string} content */
const numbered = content =>
  content
    .split('\n')
    .map((l, i) => `${String(i + 1).padStart(4)}| ${l}`)
    .join('\n')

/**
 * @param {{ model: any, request: string, files: Array<{path: string, docId: string, content: string}>, selection?: any, feedback?: string, temperature?: number, abortSignal?: AbortSignal, generate?: any }} opts
 */
export async function planOrders({ model, request, files, selection, feedback, temperature, abortSignal, generate }) {
  const total = files.reduce((a, f) => a + f.content.length, 0)
  const docs =
    total <= MAX_INLINE_CHARS
      ? files.map(f => `<file path="${f.path}">\n${numbered(f.content)}\n</file>`).join('\n\n')
      : '(project too large to show; plan from the anchors)'
  const sel = selection?.path ? `\nThe user selected ${selection.path} lines ${selection.fromLine}-${selection.toLine}.` : ''
  return callJson({
    model,
    system: ORDERS_SYSTEM,
    prompt: `User request:\n${request}${sel}\n\nAnchors:\n${renderAnchors(files)}\n\nProject (line numbers are not part of the text):\n${docs}${feedback ? `\n\n${feedback}` : ''}`,
    schema: OrdersSchema,
    temperature,
    abortSignal,
    generate,
  })
}

/**
 * @typedef {{id: string, path: string, anchor: string, intent: string, checks: any[], region: import('../tools/scope.js').Region, isNew: boolean}} BoundOrder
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
    bound.push({ ...o, isNew: false, region })
  }
  /** @type {BoundOrder[]} */
  const kept = []
  const size = o => o.region.to - o.region.from
  for (const o of [...bound].sort((a, b) => size(b) - size(a))) {
    const outer = !o.isNew && kept.find(k => !k.isNew && k.path === o.path && k.region.from <= o.region.from && o.region.to <= k.region.to)
    if (outer) {
      outer.intent += `\nAlso, in its part ${o.anchor}: ${o.intent}`
      outer.checks.push(...o.checks)
    } else kept.push(o)
  }
  scope.regions = kept.filter(k => !k.isNew).map(k => k.region)
  kept.sort((a, b) => (a.path === b.path ? a.region.from - b.region.from : a.path.localeCompare(b.path)))
  return { scope, orders: kept, unknown }
}

/**
 * Apply new region texts as tracked changes, end to start per file so every
 * position stays valid; new files are created with their content.
 *
 * @param {import('../types.js').RunContext} ctx
 * @param {import('../tools/scope.js').Scope} scope
 * @param {Array<{order?: BoundOrder, region: import('../tools/scope.js').Region, newText: string}>} writes
 * @param {Array<{path: string, docId: string, content: string}>} files  updated in place
 */
export async function applyWrites(ctx, scope, writes, files) {
  const failures = []
  for (const w of writes.filter(w => w.order?.isNew)) {
    const content = keepEdges('', w.newText)
    const created = await createFile({ path: w.region.path, content }, ctx)
    if (typeof created === 'string') {
      failures.push(`${w.region.path}: ${created}`)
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
    let content = await fetchDocContent(ctx, file.docId)
    if (content == null) {
      failures.push(`${path}: could not read`)
      continue
    }
    syncRegions(scope, path, content)
    list.sort((a, b) => b.region.from - a.region.from)
    for (const w of list) {
      const oldText = w.region.text
      const newText = keepEdges(oldText, w.newText)
      if (newText === oldText) continue
      const pos = w.region.from
      const res = await sendEdit(path, file.docId, oldText, newText, ctx, pos)
      if (res !== 'Change applied.') {
        failures.push(`${path} ${w.region.anchor}: ${res}`)
        continue
      }
      applyEditToRegions(scope, path, content, pos, oldText, newText)
      content = content.slice(0, pos) + newText + content.slice(pos + oldText.length)
    }
    file.content = content
  }
  return failures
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
    const regionEnv = { ...env, files: { [o.path]: o.region.text }, mainPath: o.path }
    const onRegion = c => ({ ...c, params: { ...(c.params ?? {}), path: o.path, anchor: undefined } })
    for (const r of await runChecks(local.map((c, k) => leaf(`${o.id}.${k + 1}`, onRegion(c))), regionEnv)) {
      results.push({ ...r, order: o.id })
    }
    for (const r of await runChecks(other.map((c, k) => leaf(`${o.id}.p${k + 1}`, c)), env)) {
      results.push({ ...r, order: o.id })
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
  for (const f of failing) {
    if (f.order) add(f.order, `${f.text}: ${f.evidence}`)
    else if (f.kind !== 'compile_clean') unowned.push(`${f.text}: ${f.evidence}`)
  }
  for (const e of errors) {
    const path = e.file || mainPath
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

async function callText({ model, system, prompt, temperature, abortSignal, generate = generateText }) {
  const started = Date.now()
  const res = await generate({ model, system, prompt, abortSignal, ...(temperature != null ? { temperature } : {}) })
  return {
    text: res.text ?? '',
    inputTokens: res.usage?.inputTokens ?? 0,
    outputTokens: res.usage?.outputTokens ?? 0,
    latencyMs: Date.now() - started,
  }
}

/**
 * Execute a work-order plan: file operations, one fill call, apply, check,
 * targeted repair.
 *
 * @param {{
 *   ctx: import('../types.js').RunContext, model: any, request: string,
 *   plan: z.infer<typeof OrdersSchema>, orders: BoundOrder[], projectChecks: any[],
 *   scope: import('../tools/scope.js').Scope,
 *   files: Array<{path: string, docId: string, content: string}>,
 *   temperature?: number, abortSignal?: AbortSignal, generate?: any,
 *   charge: (name: string, usage: any, output: object) => Promise<void>,
 *   checkEnv: (ctx: any) => Promise<import('../requirements/checkers.js').CheckEnv>,
 * }} p
 */
export async function executeOrders(p) {
  const { ctx, model, request, plan, orders, projectChecks, scope, files, temperature, abortSignal, generate, charge, checkEnv } = p
  const free = { inputTokens: 0, outputTokens: 0, latencyMs: 0 }

  // ── deterministic file operations ──
  const fileOps = []
  for (const { from, to } of plan.moveFiles) {
    const res = await moveFile({ oldPath: from, newPath: to }, ctx)
    fileOps.push({ op: 'move', from, to, result: res })
    const f = files.find(x => x.path === from)
    if (f && res === 'Moved.') f.path = to
  }
  for (const path of plan.deleteFiles) {
    const res = await deleteFile({ path }, ctx)
    fileOps.push({ op: 'delete', path, result: res })
    const k = files.findIndex(x => x.path === path)
    if (k !== -1) files.splice(k, 1)
  }
  if (fileOps.length) await charge('planner.files', free, { fileOps })

  /** Live content of every file (the regions are synced to it). */
  const liveFiles = async () => {
    const out = []
    for (const f of files) {
      const c = await fetchDocContent(ctx, f.docId)
      if (c == null) continue
      syncRegions(scope, f.path, c)
      out.push({ path: f.path, content: c })
    }
    return out
  }
  const fits = live => live.reduce((a, f) => a + f.content.length, 0) <= MAX_INLINE_CHARS

  /**
   * Fill context: small projects are shown once, with the order regions
   * marked inline (no second copy); large projects show each file's
   * preamble and every region's text inside its order.
   */
  const fillPrompt = async () => {
    const live = await liveFiles()
    if (fits(live)) {
      const shown = live
        .map(f => `<file path="${f.path}">\n${markRegions(f.content, orders.filter(o => !o.isNew && o.path === f.path))}\n</file>`)
        .join('\n')
      return [
        `User request:\n${request}`,
        `The project (the %%>>> / %%<<< marker lines are not part of the text; change only the marked regions):\n${shown}`,
        `Work orders:\n${orders.map(o => orderBlock(o, false)).join('\n\n')}`,
      ].join('\n\n')
    }
    return [
      `User request:\n${request}`,
      preambles(live, orders),
      `Work orders:\n${orders.map(o => orderBlock(o, true)).join('\n\n')}`,
    ]
      .filter(Boolean)
      .join('\n\n')
  }

  const toWrites = (blocks, env) => {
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
      const content = env?.files?.[path]
      const a = content != null && b.anchor ? resolveAnchor(content, b.anchor) : null
      if (!a || scope.regions.some(r => r.path === path && r.from < a.to && a.from < r.to)) {
        extras.push({ path, anchor: b.anchor, applied: false })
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

  // ── fill: one call for every order ──
  const fill = await callText({
    model,
    system: FILL_SYSTEM,
    prompt: await fillPrompt(),
    temperature,
    abortSignal,
    generate,
  })
  const blocks = parseRegionBlocks(fill.text)
  const { writes } = toWrites(blocks)
  const missing = orders.filter(o => !blocks.some(b => b.id === o.id)).map(o => o.id)
  const applyErrors = await applyWrites(ctx, scope, writes, files)
  await charge('planner.fill', fill, { blocks: blocks.map(b => b.id), missing, applyErrors })

  // ── check, then repair only what failed ──
  const allExtras = []
  let results = []
  let repairs = 0
  for (;;) {
    const started = Date.now()
    const env = await checkEnv(ctx)
    results = await checkOrders(orders, projectChecks, env, scope)
    const failing = results.filter(r => !r.pass)
    await charge('planner.check', { ...free, latencyMs: Date.now() - started }, { round: repairs, results })
    if (failing.length === 0 || repairs >= MAX_REPAIRS) break
    repairs++

    const compiled = await env.compile()
    const { byOrder, unowned } = attributeFailures(failing, (compiled.errors ?? []).slice(0, 8), orders, env.files, env.mainPath)
    // the owners of the failures; unowned failures alone → the orders
    // whose new text could have caused them (all of them, nothing better known)
    const targets = byOrder.size ? orders.filter(o => byOrder.has(o.id)) : orders
    // Repair context: only the failing orders (with their current text),
    // their failures with the offending lines, and the preamble the fix may
    // depend on. Not the whole project.
    const prompt = [
      `User request:\n${request}`,
      preambles(Object.entries(env.files).map(([path, content]) => ({ path, content })), targets),
      unowned.length ? `Project-level failures (not inside any order's region):\n${unowned.map(u => `- ${u}`).join('\n')}` : '',
      ...targets.map(o =>
        [orderBlock(o, true), byOrder.has(o.id) ? `Failures of ${o.id}:\n${byOrder.get(o.id).map(m => `- ${m}`).join('\n')}` : ''].filter(Boolean).join('\n')
      ),
    ]
      .filter(Boolean)
      .join('\n\n')
    const repair = await callText({ model, system: REPAIR_SYSTEM, prompt, temperature, abortSignal, generate })
    const rblocks = parseRegionBlocks(repair.text)
    const { writes: rwrites, extras } = toWrites(rblocks, env)
    allExtras.push(...extras)
    const rerr = await applyWrites(ctx, scope, rwrites, files)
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
    `Changed ${orders.length} region(s):`,
    ...orders.map(o => `- ${o.path} ${o.region.anchor}: ${o.intent.split('\n')[0]}`),
    ...fileOps.map(f => (f.op === 'move' ? `- moved ${f.from} → ${f.to}: ${f.result}` : `- deleted ${f.path}: ${f.result}`)),
    ...allExtras.filter(e => e.applied).map(e => `- ${e.path} ${e.anchor}: also changed to fix the build`),
    '',
    `Checks: ${passed}/${results.length} pass${repairs ? ` after ${repairs} repair round(s)` : ''}.`,
    ...failing.map(f => `- still failing: ${f.text} (${f.evidence})`),
  ].join('\n')
  return { text, results, repairs, extras: allExtras, fileOps }
}

