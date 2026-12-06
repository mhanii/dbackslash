// @ts-check

import { latexDomain } from './hddl.js'
import { bibHas, bibTargetFor, classOptions, packageAvailable, referencesTo } from './latexOps.js'

/**
 * Total-order HTN decomposition (SHOP-style, with backtracking) of the
 * planner's task network over planner/domain/latex.hddl. Preconditions are
 * evaluated against the live project (World) plus the effects of earlier
 * primitives in the same plan, so "use-package booktabs" twice, or a rename
 * followed by an edit of the new file, decompose correctly.
 *
 * @typedef {{name: string, args: string[]}} Call
 * @typedef {{name: string, args: string[], via: string[]}} Primitive
 * @typedef {{
 *   files: Record<string, string>,      text files, path → content
 *   paths: Set<string>,                 every project path (text and binary)
 *   regions: Record<string, {path: string}>,  order id → region
 *   root: string|null,                  path of the file with \documentclass
 *   bibEntries: Record<string, string>,
 *   packageOptions: Record<string, string>,
 * }} World
 */

/** @type {Record<string, (w: World, ...args: string[]) => boolean>} */
export const PREDICATES = {
  'file-exists': (w, x) => w.paths.has(w.regions[x]?.path ?? x),
  referenced: (w, f) => Object.entries(w.files).some(([p, c]) => p !== f && referencesTo(c, f).length > 0),
  'package-loaded': (w, p) => !!w.root && packageAvailable(w.files[w.root], p, w.packageOptions[p] ?? ''),
  'bib-has': (w, k) => bibHas(w.files, k),
  'entry-given': (w, k) => !!w.bibEntries[k]?.trim(),
  'bib-target': (w, k) => !!w.bibEntries[k] && bibTargetFor(w.files, w.bibEntries[k]) != null,
  'class-option': (w, o) => !!w.root && classOptions(w.files[w.root]).includes(o),
}

const key = (name, args) => `${name} ${args.join(' ')}`

/**
 * @param {Call[]} network
 * @param {World} world
 * @param {import('./hddl.js').Domain} [domain]
 * @returns {{ok: true, primitives: Primitive[]} | {ok: false, error: string}}
 */
export function decompose(network, world, domain = latexDomain()) {
  for (const t of network) {
    const def = domain.tasks[t.name]
    if (!def)
      return {
        ok: false,
        error: `unknown task "${t.name}" (tasks: ${Object.keys(domain.tasks).join(', ')})`,
      }
    if (def.params.length !== t.args.length)
      return {
        ok: false,
        error: `${t.name} takes ${def.params.length} argument(s), got ${t.args.length}`,
      }
  }

  /** @param {{add: Set<string>, del: Set<string>}} state */
  const holds = (state, name, args) => {
    const k = key(name, args)
    if (state.add.has(k)) return true
    if (state.del.has(k)) return false
    const fn = PREDICATES[name]
    if (!fn) throw new Error(`no evaluator for predicate ${name}`)
    return fn(world, ...args)
  }
  let deepest = ''
  let steps = 0

  /**
   * @param {Array<{call: Call, via: string[]}>} agenda
   * @param {{add: Set<string>, del: Set<string>}} state
   * @returns {Primitive[] | null}
   */
  const expand = (agenda, state) => {
    if (++steps > 5000) throw new Error('decomposition did not terminate')
    if (agenda.length === 0) return []
    const [{ call, via }, ...rest] = agenda
    const action = domain.actions[call.name]
    if (action) {
      const bind = Object.fromEntries(action.params.map((p, i) => [p, call.args[i]]))
      const next = { add: new Set(state.add), del: new Set(state.del) }
      for (const e of action.effects) {
        const k = key(
          e.name,
          e.args.map(a => bind[a] ?? a)
        )
        if (e.negated) {
          next.add.delete(k)
          next.del.add(k)
        } else {
          next.del.delete(k)
          next.add.add(k)
        }
      }
      const tail = expand(rest, next)
      return tail && [{ name: call.name, args: call.args, via }, ...tail]
    }
    const tried = []
    for (const m of domain.methods.filter(x => x.task.name === call.name)) {
      const bind = Object.fromEntries(m.task.args.map((v, i) => [v, call.args[i]]))
      const failed = m.pre.find(
        l =>
          holds(
            state,
            l.name,
            l.args.map(a => bind[a] ?? a)
          ) === l.negated
      )
      if (failed) {
        tried.push(`${m.name} needs ${failed.negated ? 'not ' : ''}(${failed.name} ${failed.args.map(a => bind[a] ?? a).join(' ')})`)
        continue
      }
      const label = `${key(call.name, call.args)} [${m.name}]`
      const sub = m.subtasks.map(s => ({
        call: { name: s.name, args: s.args.map(a => bind[a] ?? a) },
        via: [...via, label],
      }))
      const out = expand([...sub, ...rest], state)
      if (out) return out
      tried.push(`${m.name} applied but the rest of the plan failed`)
    }
    const msg = `(${key(call.name, call.args)}): ${tried.length ? tried.join('; ') : 'no method'}`
    if (!deepest) deepest = msg
    return null
  }

  const prims = expand(
    network.map(call => ({ call, via: [] })),
    { add: new Set(), del: new Set() }
  )
  if (!prims) return { ok: false, error: `no decomposition for ${deepest}` }
  // a region is written (and its dependencies ensured) once, at its first use
  const seen = new Set()
  const primitives = prims.filter(p => {
    if (!['write-region', 'write-new-file', 'ensure-dependencies'].includes(p.name)) return true
    const k = key(p.name, p.args)
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })
  return { ok: true, primitives }
}

/**
 * The task network of a plan: its explicit tasks, plus an edit (or new-file)
 * for every order no task mentions, and with entries an add-entry for every
 * bibEntries key no cite task adds.
 *
 * @param {{tasks?: string[][], orders: Array<{id: string, anchor: string}>, packageOptions?: Record<string, string>, bibEntries?: Record<string, string>}} plan
 * @param {(id: string) => boolean} isNew
 * @param {{entries?: boolean}} [opts]
 * @returns {Call[]}
 */
export function networkOf(plan, isNew, { entries = false } = {}) {
  const calls = (plan.tasks ?? [])
    .filter(t => Array.isArray(t) && t.length)
    .map(t => ({ name: String(t[0]), args: t.slice(1).map(String) }))
  // ["use-package", "xcolor", "table"]: the options as a third element mean
  // what packageOptions means (planners write it so)
  for (const c of calls) {
    if (c.name !== 'use-package' || c.args.length !== 2) continue
    const [name, options] = c.args
    if ('packageOptions' in plan) {
      const all = [plan.packageOptions?.[name], options].flatMap(o => String(o ?? '').split(',')).map(o => o.trim()).filter(Boolean)
      plan.packageOptions = { ...plan.packageOptions, [name]: [...new Set(all)].join(',') }
    }
    c.args = [name]
  }
  const mentioned = new Set(calls.flatMap(c => c.args))
  for (const o of plan.orders) {
    if (!mentioned.has(o.id)) calls.push({ name: isNew(o.id) ? 'new-file' : 'edit', args: [o.id] })
  }
  // every entry the plan gives goes into the bibliography, cited or not:
  // the planner writes the entries a \nocite needs without a cite task each
  if (entries) {
    const cited = new Set(calls.filter(c => c.name === 'cite').map(c => c.args[0]))
    for (const k of Object.keys(plan.bibEntries ?? {})) if (!cited.has(k)) calls.push({ name: 'add-entry', args: [k] })
  }
  return calls
}
