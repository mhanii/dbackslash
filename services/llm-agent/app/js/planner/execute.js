// @ts-check

import { addPageDefaults } from '../latex/ops.js'
import { maskComments } from '../latex/structure.js'
import { ACTIONS, onRoot } from './actions.js'
import { judge, outdated, regionFacts, tooBig } from './checks.js'
import { mayWritePreamble } from './context.js'
import { contentOf } from './draft.js'
import { decompose, show, solve, unmetEffects } from './htn.js'
import { projectFacts } from './plan.js'
import { Turns } from './turns.js'
import { Writer } from './writer.js'

/**
 * Carry out a plan. The task network is the controller (latex.hddl):
 *   1. it is written as an HDDL problem, with the facts as they are, and the
 *      problem is solved into actions (htn.js solve; each problem is recorded);
 *   2. code does its actions, and the writers theirs: at the same time, each as
 *      soon as the text it needs is there;
 *   3. the project is compiled once, for all of them, and the facts are tested
 *      on the result: did the actions have their effects?
 *   4. back to 1: a task whose facts hold needs no action, so what comes out is
 *      what is still missing. Nothing, or MAX_FIXES times a writer: done. A document
 *      that does not compile gets more, and a second try when a fix changed nothing.
 *      Compile errors are repaired by code first; what that does not help with
 *      is undone, and goes to a writer.
 * The best draft is kept. What is then still not met is for the planner.
 */

const MAX_FIXES = 2
/** A fix gets six of ten broken documents to compile, the third as often as the first. */
const MAX_FIXES_BROKEN = 5
/** A document with a class and nothing else. */
const BARE = /^\\documentclass\s*(?:\[[^\]]*\])?\s*\{[^}]*\}\s*\\begin\{document\}\s*\\end\{document\}$/

/**
 * @param {{
 *   request: string, plan: import('./plan.js').Plan, draft: import('./draft.js').Draft,
 *   writers: import('./writer.js').Writing,
 *   llm: import('./agent.js').Llm,
 *   recordStep: import('../agentLoop.js').RecordStep,
 *   record: (step: string, usage: any, output: object) => Promise<void>,
 *   build?: import('./checks.js').Build,
 * }} p
 */
export async function executePlan({ request, plan, draft, writers, llm, recordStep, record, build }) {
  const turns = new Turns()
  /** @type {Writer[]} */
  const team = []
  /** @param {string[]} ids @param {string[][]} [after] */
  const hire = (ids, after = []) => {
    const needs = team.filter(w => after.some(g => w.owns(g[0])))
    team.push(new Writer({ orders: plan.orders.filter(o => ids.includes(o.id)), after: needs, request, plan, draft, turns, team, writers, llm, recordStep }))
  }
  for (const g of plan.groups) hire(g.ids, g.after.map(a => a.ids))

  /** @type {Set<string>} */
  const notes = new Set()
  /** @type {import('./htn.js').Call[]} */
  const done = []

  /**
   * @param {import('./htn.js').Call[]} actions
   * @param {{failures: import('./checks.js').Failure[], worse: string[], evidence?: any}} state  what they are for
   * @returns {Promise<string[]>} what could not be saved
   */
  const perform = async (actions, { failures, worse, evidence }) => {
    done.push(...actions)
    // an action is only for its effects: one whose effects hold already, because a writer did it, is not done
    const act = async calls => {
      for (const call of calls) if (unmetEffects([call], factsWith(failures)).length) await ACTIONS[call.name]({ draft, plan, failures }, ...call.args)
    }
    const toWrite = new Set(actions.filter(a => a.name === 'write').map(a => a.args[0]))
    const code = actions.filter(a => a.name !== 'write')
    // a part is loaded when it is written: the document never loads a file that is not there
    const isLate = a => (a.name === 'load-part' ? toWrite.has(a.args[0]) : !draft.root && ['load-package', 'set-class-option'].includes(a.name))
    // a new document has no \documentclass until it is written: its settings follow then
    const late = code.filter(isLate)
    await act(code.filter(a => !isLate(a)))

    const orphans = [...toWrite].filter(id => !team.some(w => w.owns(id)))
    if (orphans.length) hire(orphans)
    const busy = team.filter(w => w.orders.some(o => toWrite.has(o.id)))
    for (const w of busy) turns.begin(w)
    // only one may rewrite a preamble: whoever writes the whole text of that document, else the first one with an error
    const fixer = evidence && busy.find(w => failures.some(f => f.fact === 'compiles' && w.owns(f.id)))
    const isFor = (writer, id) => writer === (busy.find(w => mayWritePreamble(w.orders, id)) ?? fixer)

    /** @param {Writer} writer */
    const write = async writer => {
      const mine = failures.filter(f => evidence && writer.owns(f.id))
      const preambles = draft.segments.map(s => s.id ?? '').filter(id => id.startsWith('preamble:') && isFor(writer, id))
      for (const note of await writer.write({ failures: mine, worse, preambles, evidence })) notes.add(note)
      const isWritten = id => writer.owns(id) && draft.segments.some(s => s.id === id && s.written)
      // a writer of a whole document rewrites its preamble too, and may leave out settings code made:
      // they are made again here (act skips what still holds), not found missing after a compile
      const settings = code.filter(a => !isLate(a) && ['load-package', 'set-class-option'].includes(a.name))
      await act([...settings, ...late.filter(a => a.name !== 'load-part' || isWritten(a.args[0]))])
      // only for a document that had nothing of its own: a template's page is the user's choice
      const was = draft.files.find(f => f.segments.includes(draft.root))?.original ?? ''
      if ((!was || BARE.test(maskComments(was).trim())) && writer.orders.some(o => isWritten(o.id))) onRoot(draft, text => addPageDefaults(text, draft.files.map(contentOf).join('\n')))
      return await draft.save()
    }
    /** @type {Map<Writer, Promise<string[]>>} */
    const calls = new Map()
    for (const writer of busy) {
      const before = Promise.allSettled(writer.after.map(w => calls.get(w)))
      calls.set(writer, before.then(() => write(writer)).finally(() => turns.end(writer)))
    }
    const results = await Promise.allSettled(calls.values())
    const failed = results.filter(r => r.status === 'rejected')
    // a writer that failed leaves its regions as they were, which the facts show; unless nothing was written at all
    if (failed.length && ((!evidence && failed.length === results.length) || llm.abortSignal?.aborted)) throw failed[0].reason
    return [...results.flatMap(r => (r.status === 'fulfilled' ? r.value : [])), ...(await draft.save())]
  }

  /** The predicates of latex.hddl, on the project and what the compiler says of it. */
  const factsWith = failures => ({ ...projectFacts(draft, plan.orders), ...regionFacts(failures, plan.orders) })

  /** Compile, and compare the result with the plan. */
  const inspect = async () => {
    const verdict = await judge(draft, plan, build, llm.abortSignal)
    // what no region explains (the PDF, an unordered preamble) is for the order that wrote the most lines;
    // a box too wide outside every region (code's text) is nobody's to rewrite, and goes to the planner
    const lines = s => s.text.split('\n').length
    const most = draft.segments.filter(s => s.written && plan.orders.some(o => o.id === s.id)).sort((a, b) => lines(b) - lines(a))[0]?.id ?? null
    const failures = verdict.failures.map(f => ({ ...f, id: f.id ?? (f.fact === 'fits' ? null : most) }))
    // only what its own text explains makes an order's text new for those that build on it
    failures.push(...outdated(verdict.failures, plan.orders))
    // the facts about regions are in the failures already
    const regional = regionFacts([], [])
    for (const { fact, holds, by } of unmetEffects(done, factsWith(failures))) {
      if (!(fact.name in regional)) failures.push({ fact: fact.name, id: null, text: `${show(by)} should have made ${show(fact)} ${holds}, and it is ${!holds}` })
    }
    return { ...verdict, failures, badness: 1000 * verdict.broken + failures.length, big: tooBig(verdict.evidence.compiled, draft).length }
  }

  await record('hddl', {}, { problem: plan.problem, steps: plan.steps })
  /** @type {(Awaited<ReturnType<typeof inspect>> & {snapshot: ReturnType<typeof draft.snapshot>})|undefined} */
  let best
  // code changes what is there already: the project as it is, to go back to
  if (plan.actions.some(a => ['break-table', 'scale', 'loosen-lines'].includes(a.name))) best = { ...(await inspect()), snapshot: draft.snapshot() }
  const first = byItself(plan.actions)
  let unsaved = await perform(first, { failures: plan.failures, worse: [] })
  // the first text a writer gives is no fix, also when wider spaces went before it
  let fixes = onlyLoosens(first) ? -1 : 0
  /** how many fixes in a row changed nothing */
  let same = 0
  /** was the last round only code's repairs? did one not help? */
  let repaired = false
  /** did it only loosen lines? that stays only when less is too big, of everything and not of the failures, which are a few of it */
  let loosened = onlyLoosens(first)
  let undone = false
  for (;;) {
    const result = await inspect()
    const texts = result.failures.map(f => f.text)
    if (!repaired && !loosened) same = best && String(best.failures.map(f => f.text)) === String(texts) ? same + 1 : 0
    /** @type {string[]} */
    let worse = []
    if (!best || (repaired ? helped(best, result) : loosened ? result.badness <= best.badness && result.big < best.big : result.badness <= best.badness)) best = { ...result, snapshot: draft.snapshot() }
    else {
      draft.restore(best.snapshot)
      // a repair that did not help is nobody's attempt
      if (repaired) undone = true
      else if (loosened) for (const f of best.failures) f.loose = false
      else {
        worse = texts
        // the way code made it fit may be why: the next one is tried
        for (const f of best.failures) {
          if (f.table) f.table = null
          else f.box = null
        }
      }
    }
    if (undone) for (const f of best.failures) f.canRepair = false
    const facts = factsWith(best.failures)
    // a task that cannot be done any more is for the planner; the others go on
    const doable = new Map(plan.tasks.flatMap((t, i) => (decompose([t], facts).actions ? [[i, t]] : [])).map(([i, t], k) => [i, { t, k }]))
    const ordering = plan.ordering.flatMap(([a, b]) => (doable.has(a) && doable.has(b) ? [/** @type {[number, number]} */ ([doable.get(a).k, doable.get(b).k])] : []))
    const solved = solve([...doable.values()].map(d => d.t), ordering, facts)
    const actions = byItself(solved.actions ?? [])
    repaired = actions.length > 0 && actions.every(a => a.name === 'repair')
    loosened = onlyLoosens(actions)
    // what code does alone costs no call
    const free = actions.length > 0 && actions.every(a => ['repair', 'break-table', 'scale', 'loosen-lines'].includes(a.name))
    const ends = same > (best.broken ? 1 : 0) || (!free && fixes >= (best.broken ? MAX_FIXES_BROKEN : MAX_FIXES))
    const last = ends || unsaved.length > 0 || !actions.length
    await record('check', {}, { failures: [...texts, ...unsaved], checked: result.checked, badness: result.badness, next: last ? [] : actions.map(show) })
    if (last) break
    await record('hddl', {}, { problem: solved.problem, steps: solved.steps })
    if (!free) fixes++
    unsaved = await perform(actions, { failures: best.failures, worse, evidence: best.evidence })
  }
  // the last fix may have been undone
  unsaved.push(...(await draft.save()))
  return { failures: [...new Set([...best.failures.map(f => f.text), ...unsaved])], notes: [...notes], checked: best.checked, fixes, writers: team.length, pages: best.evidence.compiled.pageCount }
}

/** Wider spaces are tried first, in a round of their own: they cost no call, and only so the compile says whether they help. @param {import('./plan.js').Plan['actions']} actions */
function byItself(actions) {
  const loosens = actions.filter(a => a.name === 'loosen-lines')
  return loosens.length ? loosens : actions
}

const onlyLoosens = actions => actions.length > 0 && actions.every(a => a.name === 'loosen-lines')

/** Did a repair help: are there fewer errors, or is the first one gone and TeX stops further on? */
function helped(before, after) {
  if (after.broken !== before.broken) return after.broken < before.broken
  const [was, is] = [before, after].map(r => r.evidence.compiled.errors ?? [])
  return is.length < was.length || (is.length > 0 && is[0].message !== was[0]?.message && Number(is[0].line) > Number(was[0]?.line))
}
