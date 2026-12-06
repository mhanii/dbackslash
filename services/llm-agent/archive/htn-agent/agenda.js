// @ts-check

/**
 * The htn-agent executor (doc/htn-llm-research.md): an htn plan worked
 * through by the agent loop instead of one fill call.
 *
 * The plan is made exactly as for htn (planner/index.js planWithStrategy:
 * orders, features, task network, decomposition). Code then runs only the
 * file operations (renames with their reference updates, removals). The rest
 * becomes a to-do list the agent completes with its own tools:
 *   - a "preamble" objective for the packages and class options the plan names
 *   - one objective per work order, with its intent, construct hints, checks
 *     and the citations it must add
 * Only the current objective's regions may be edited (the scope guard), and
 * only the tools those regions need are offered. The agent finishes an
 * objective with mark_done, which runs the objective's checks and a compile:
 * failing checks refuse the "done" (up to MAX_DONE_REJECTS times, then the
 * objective is accepted with its failures recorded). Region requests
 * (request_scope) go to the planner in the background; the agent keeps
 * working and the decision appears in its plan step.
 */

import { describeRegions, emptyScope, fetchDocContent, grantRegion, scopeGuard, syncRegions } from '../tools/scope.js'
import { listAnchors, maskComments } from '../latex/structure.js'
import { moveFile } from '../tools/move_file.js'
import { deleteFile } from '../tools/delete_file.js'
import { sendEdit } from '../tools/edit_file.js'
import { autoAcceptTrackChangesBeforeEdit } from '../tools/auto_accept_track_changes.js'
import { checkOrders, renderCheck } from './orders.js'
import { renderFeatures } from './features.js'
import { updateReferences } from './latexOps.js'

const MAX_DONE_REJECTS = 2
const MAX_STOP_ROUNDS = 3
const WRITE_TOOLS = new Set(['edit_file', 'create_file', 'delete_file', 'move_file'])
const COMPILES = { kind: 'compile_clean', params: {}, text: 'compiles without errors' }
// before the last objective the body may still be empty: errors only
const NO_ERRORS = { kind: 'compile_clean', params: { errorsOnly: true }, text: 'compiles without errors' }

/**
 * @typedef {{
 *   id: string, title: string, intent: string, items: string[],
 *   order: {id: string, path: string, region: any, checks: any[], isNew: boolean, features?: any[], hints?: string[]},
 *   scope: import('../tools/scope.js').Scope,
 *   status: 'pending'|'current'|'done', rejects: number, failing: string[],
 * }} Objective
 */

/** Tools usable with this scope: the write tools only where the scope allows them. */
export function agendaGrant(allowed, scope) {
  return allowed.filter(name => {
    if (!WRITE_TOOLS.has(name)) return true
    if (name === 'edit_file') return scope.regions.length > 0
    if (name === 'create_file') return scope.newFiles.length > 0
    return scope.wholeFiles.length > 0
  })
}

/**
 * Build the agenda for a planned run and return the plan object the agent
 * loop drives (grant / stepText / onStop / summary).
 *
 * @param {{
 *   ctx: import('../types.js').RunContext, request: string, allowed: string[],
 *   plan: any, orders: import('./orders.js').BoundOrder[],
 *   primitives: import('./htn.js').Primitive[],
 *   files: Array<{path: string, docId: string, content: string}>,
 *   arbiter: (scope: import('../tools/scope.js').Scope) => (req: {path: string, anchor: string, reason: string}) => Promise<{approved: boolean, note?: string}>,
 *   charge: (name: string, usage: any, output: object) => Promise<void>,
 *   checkEnv: (ctx: any) => Promise<import('../requirements/checkers.js').CheckEnv>,
 * }} p
 */
export async function prepareAgendaRun(p) {
  const { ctx, request, allowed, plan, orders, primitives, files, arbiter, charge, checkEnv } = p
  const free = { inputTokens: 0, outputTokens: 0, latencyMs: 0 }
  const ops = await runFileOps({ ctx, primitives, files, orders })
  if (ops.length) await charge('planner.deterministic', free, { ops })

  const root = files.find(f => /\\documentclass/.test(maskComments(f.content))) ?? null
  const objectives = buildObjectives({ plan, orders, files, root })
  if (!objectives.length) return null
  for (const o of objectives) {
    o.scope.arbiter = arbiter(o.scope)
    o.scope.async = true
  }
  /**
   * Make an objective current. Its regions were bound at plan time; an
   * earlier objective may have edited them (the preamble one does), so a
   * region whose text moved is resolved again by its anchor.
   */
  const activate = async o => {
    o.status = 'current'
    const stale = []
    for (const path of new Set(o.scope.regions.map(r => r.path))) {
      const f = files.find(x => x.path === path)
      const live = f ? await fetchDocContent(ctx, f.docId) : null
      if (live == null) continue
      f.content = live
      // every region syncRegions drops is re-resolved, not only the one
      // being visited (two objectives can share a bibliography)
      const before = o.scope.regions.filter(r => r.path === path)
      syncRegions(o.scope, path, live)
      for (const r of before) if (!o.scope.regions.includes(r)) stale.push({ r, live })
    }
    for (const { r, live } of stale) {
      const region = grantRegion(o.scope, r.path, live, r.anchor)
      if (region && o.order.region === r) o.order.region = region
    }
  }
  await activate(objectives[0])
  const current = () => objectives.find(o => o.status === 'current') ?? null
  // after the last objective: every region of the run, for final fixes
  const finalScope = emptyScope()
  finalScope.arbiter = arbiter(finalScope)
  finalScope.async = true
  const scopeNow = () => current()?.scope ?? finalScope
  ctx.scope = scopeNow()
  ctx.guard = async (toolName, toolInput, runCtx) => {
    if (!agendaGrant(allowed, scopeNow()).includes(toolName)) {
      scopeNow().outOfScopeRejections++
      return `Tool ${toolName} is not available for the current objective. Use request_scope if it needs a region you were not granted.`
    }
    return scopeGuard(toolName, toolInput, runCtx)
  }

  let stopRounds = 0
  let finalResults = null
  const projectChecks = [...(plan.checks ?? []).filter(c => c.kind !== 'compile_clean'), COMPILES]

  /** Check one objective: its order's checks plus a compile. */
  const checkObjective = async o => {
    const started = Date.now()
    const env = await checkEnv(ctx)
    // a file the agent created binds the order now (create_file granted it)
    if (o.order.isNew) {
      const r = o.scope.regions.find(x => x.path === o.order.path)
      if (r) o.order.region = r
    }
    const results = o.order.isNew && !o.scope.regions.some(x => x.path === o.order.path)
      ? [{ id: `${o.id}.file`, text: `${o.order.path} exists`, pass: false, evidence: 'the file was not created', order: o.id }]
      : await checkOrders([o.order], [objectives.at(-1) === o ? COMPILES : NO_ERRORS], env, o.scope)
    await charge('planner.check', { ...free, latencyMs: Date.now() - started }, { objective: o.id, results })
    return results
  }

  ctx.agenda = {
    async markDone(id) {
      const o = current()
      if (!o) return 'Every objective is already done. Reply to the user with a short summary.'
      if (id !== o.id) return `The current objective is ${o.id}, not ${id}. Finish it first.`
      const results = await checkObjective(o)
      const failing = results.filter(r => !r.pass)
      if (failing.length && o.rejects < MAX_DONE_REJECTS) {
        o.rejects++
        return [
          `Not done: ${failing.length} check(s) fail.`,
          ...failing.map(f => `- ${f.text}: ${f.evidence}`),
          'Fix them and call mark_done again. If a failure lies outside your regions, request the region with request_scope. A check can be wrong: if one contradicts the request, say so in your final reply and call mark_done again.',
        ].join('\n')
      }
      o.failing = failing.map(f => `${f.text}: ${f.evidence}`)
      o.status = 'done'
      for (const r of o.scope.regions) if (!finalScope.regions.includes(r)) finalScope.regions.push(r)
      const next = objectives.find(x => x.status === 'pending')
      if (next) await activate(next)
      ctx.scope = scopeNow()
      const head = failing.length ? `Accepted ${o.id} with ${failing.length} failing check(s) recorded.` : `${o.id} done.`
      return next ? `${head} Next objective: ${next.id} (see the plan step).` : `${head} All objectives are done: reply to the user with a short summary of what changed.`
    },
  }

  const grant = () => agendaGrant(allowed, scopeNow())

  return {
    grant,
    stepText: async () => {
      const o = current()
      /** @type {Record<string, string>} */
      const contents = {}
      for (const r of scopeNow().regions) {
        if (contents[r.path] != null) continue
        const f = files.find(x => x.path === r.path)
        const live = f ? await fetchDocContent(ctx, f.docId) : null
        if (live != null) {
          contents[r.path] = live
          syncRegions(scopeNow(), r.path, live)
        }
      }
      return agendaText({ request, objectives, current: o, scope: scopeNow(), contents, grant: grant() })
    },
    onStop: async () => {
      if (stopRounds >= MAX_STOP_ROUNDS) return null
      stopRounds++
      const o = current()
      if (o) return `<agenda>\nObjective ${o.id} is not done: continue with it and call mark_done when its work is complete.\n</agenda>`
      const started = Date.now()
      const env = await checkEnv(ctx)
      // final fixes can reach every region: recheck the objectives that
      // passed, so a fix cannot silently undo checked work
      const passed = objectives.filter(x => x.status === 'done' && !x.failing.length).map(x => x.order)
      finalResults = await checkOrders(passed, projectChecks, env, finalScope)
      await charge('planner.check', { ...free, latencyMs: Date.now() - started }, { final: true, results: finalResults })
      const failing = finalResults.filter(r => !r.pass)
      if (!failing.length) return null
      return ['<requirement_check>', 'The finished document fails these checks; fix them, then reply:', ...failing.map(f => `- ${f.order ? `[${f.order}] ` : ''}${f.text}: ${f.evidence}`), '</requirement_check>'].join('\n')
    },
    summary: async () => ({
      executor: 'htn-agent',
      objectives: objectives.length,
      objectivesDone: objectives.filter(o => o.status === 'done').length,
      doneRejected: objectives.reduce((a, o) => a + o.rejects, 0),
      acceptedWithFailures: objectives.filter(o => o.failing.length).map(o => ({ id: o.id, failing: o.failing })),
      regionRequests: objectives.reduce((a, o) => a + o.scope.log.length, finalScope.log.length),
      regionApproved: [...objectives.map(o => o.scope), finalScope].reduce((a, s) => a + s.log.filter(l => l.approved).length, 0),
      outOfScopeRejections: [...objectives.map(o => o.scope), finalScope].reduce((a, s) => a + s.outOfScopeRejections, 0),
      requirementsPassed: finalResults ? finalResults.filter(r => r.pass).length : null,
      deterministic: ops,
    }),
  }
}

/**
 * Renames (and the reference updates that follow them) and removals, in
 * plan order. Everything else in the plan is left to the agent.
 */
async function runFileOps({ ctx, primitives, files, orders }) {
  const ops = []
  const failedMoves = new Set()
  for (const pr of primitives) {
    const step = `${pr.name} ${pr.args.join(' ')}`
    if (pr.name === 'move-file') {
      const [from, to] = pr.args
      const res = await moveFile({ oldPath: from, newPath: to }, ctx)
      if (res === 'Moved.') {
        for (const f of files) if (f.path === from) f.path = to
        for (const o of orders) {
          if (o.path === from) o.path = to
          // the bound region too: the objective's scope is built from it
          if (o.region?.path === from) o.region.path = to
        }
      } else failedMoves.add(`${from}\n${to}`)
      ops.push({ step, result: res })
    } else if (pr.name === 'update-references') {
      const [from, to] = pr.args
      if (failedMoves.has(`${from}\n${to}`)) {
        ops.push({ step, result: 'skipped: the rename failed' })
        continue
      }
      let n = 0
      for (const f of files) {
        await autoAcceptTrackChangesBeforeEdit({ path: f.path }, ctx)
        const content = await fetchDocContent(ctx, f.docId)
        if (content == null) continue
        let text = content
        // bottom-up so earlier positions stay valid
        for (const edit of updateReferences(content, from, to).sort((a, b) => b.pos - a.pos)) {
          if ((await sendEdit(f.path, f.docId, edit.oldText, edit.newText, ctx, edit.pos)) === 'Change applied.') {
            text = text.slice(0, edit.pos) + edit.newText + text.slice(edit.pos + edit.oldText.length)
            n++
          }
        }
        f.content = text
      }
      ops.push({ step, result: `${n} reference(s) updated` })
    } else if (pr.name === 'delete-file') {
      const res = await deleteFile({ path: pr.args[0] }, ctx)
      const k = files.findIndex(x => x.path === pr.args[0])
      if (k !== -1) files.splice(k, 1)
      ops.push({ step, result: res })
    }
  }
  return ops
}

/**
 * The to-do list: the preamble objective (packages and class options the
 * plan names), then one objective per order in plan order.
 */
export function buildObjectives({ plan, orders, files, root }) {
  /** @type {Objective[]} */
  const out = []
  const tasks = plan.tasks ?? []
  const packages = [...new Set(tasks.filter(t => t[0] === 'use-package').map(t => t[1]))]
  const options = [...new Set(tasks.filter(t => t[0] === 'use-class-option').map(t => t[1]))]
  const opt = n => plan.packageOptions?.[n]
  const preambleItems = [
    ...packages.map(n => `load ${n}${opt(n) ? ` with options [${opt(n)}]` : ''}`),
    ...options.map(o => `pass the class option ${o} to \\documentclass`),
  ]
  const preambleChecks = [
    ...packages.map(n => ({ text: `${n} is loaded`, kind: 'package_loaded', params: { name: n } })),
    ...options.map(o => ({ text: `class option ${o}`, kind: 'source_regex', params: { pattern: String.raw`\\documentclass\s*\[[^\]]*\b${o}\b` } })),
  ]
  // an order that rewrites the root preamble takes these items itself
  const owner = root ? orders.find(o => !o.isNew && o.path === root.path && (o.region?.anchor === 'preamble' || o.region?.anchor === 'file')) : null
  if (root && !owner && (packages.length || options.length)) {
    const scope = emptyScope()
    const region = grantRegion(scope, root.path, root.content, 'preamble')
    if (region) {
      out.push({
        id: 'preamble',
        title: `${root.path} preamble`,
        intent: 'Load what the plan needs in the preamble, keeping what is there.',
        items: preambleItems,
        order: { id: 'preamble', path: root.path, region, isNew: false, checks: preambleChecks },
        scope,
        status: 'pending',
        rejects: 0,
        failing: [],
      })
    }
  }
  const bibFile = files.find(f => /\.bib$/i.test(f.path))
  for (let o of orders) {
    const scope = emptyScope()
    if (o.isNew) scope.newFiles.push(o.path)
    else if (o.region) scope.regions.push(o.region)
    const cites = tasks.filter(t => t[0] === 'cite' && t[2] === o.id).map(t => t[1])
    const items = o === owner ? [...preambleItems] : []
    if (o === owner) o = { ...o, checks: [...o.checks, ...preambleChecks] }
    items.push(...cites.map(k => {
      const entry = plan.bibEntries?.[k]
      return `cite ${k}${entry ? `; if the bibliography lacks it, add: ${entry}` : ''}`
    }))
    if (cites.length) {
      // the bibliography is part of this objective: the .bib file, or the
      // root's thebibliography; without one the agent requests a region
      const thebib = root ? listAnchors(root.content).find(a => a.id.startsWith('env:thebibliography')) : null
      const granted = bibFile ? grantRegion(scope, bibFile.path, bibFile.content, 'file') : thebib && root ? grantRegion(scope, root.path, root.content, thebib.id) : null
      if (!granted) items.push('the project has no bibliography yet: request a region for one with request_scope (or anchor "new" for a .bib file)')
    }
    out.push({
      id: o.id,
      title: `${o.path} ${o.isNew ? '(new file)' : o.anchor}`,
      intent: o.intent,
      items,
      order: o,
      scope,
      status: 'pending',
      rejects: 0,
      failing: [],
    })
  }
  return out
}

/** The plan step shown to the agent. */
export function agendaText({ request, objectives, current, scope, contents, grant }) {
  const mark = o => (o.status === 'done' ? '[x]' : o.status === 'current' ? '[>]' : '[ ]')
  const out = ['<plan_step>', `Task: ${request}`, '', 'To-do (in order; finish each with mark_done):', ...objectives.map(o => `${mark(o)} ${o.id}: ${o.title}`), '']
  if (current) {
    out.push(`Current objective ${current.id} (${current.title}):`, `Intent: ${current.intent}`)
    if (current.items.length) out.push('Also:', ...current.items.map(i => `- ${i}`))
    const features = renderFeatures(current.order)
    if (features) out.push(features)
    if (current.order.checks.length) out.push('Checked on mark_done (with a compile):', ...current.order.checks.map(c => `- ${renderCheck(c)}`))
    out.push('')
  } else out.push('All objectives are done. Fix any failing project check, then reply to the user with a short summary of what changed.', '')
  if (scope.regions.length || scope.newFiles.length) out.push('You may change ONLY:', describeRegions(scope, contents), '')
  const requests = scope.log
  if (requests.length) {
    out.push('Region requests to the planner:', ...requests.map(r => `- ${r.path} ${r.anchor}: ${r.pending ? 'pending (keep working meanwhile)' : r.approved ? 'approved' : `denied${r.note ? ` (${r.note})` : ''}`}`), '')
  }
  out.push(`Tools available now: ${grant.join(', ')}`)
  out.push(
    '',
    'Rules: edits outside these regions are rejected. When the objective needs another region, call request_scope (anchor ids from list_anchors) and keep working on the rest; the decision appears here.'
  )
  out.push('</plan_step>')
  return out.join('\n')
}

