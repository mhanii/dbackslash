// @ts-check

import { latexDomain } from './hddl.js'

/**
 * Total-order HTN decomposition (SHOP-style, with backtracking): tasks become
 * actions through the methods of planner/latex.hddl. A precondition is judged
 * on the effects of the actions before it, else on the project itself.
 *
 * @typedef {{name: string, args: string[]}} Call
 * @typedef {Map<string, boolean>} State  what earlier actions made true or false
 */

const show = (/** @type {Call} */ { name, args }) => `(${[name, ...args].join(' ')})`

/**
 * @param {Call[]} tasks
 * @param {Record<string, (...args: string[]) => boolean>} facts  a test per predicate, on the project
 * @param {import('./hddl.js').Domain} [domain]
 * @returns {{actions: Call[], error?: undefined} | {actions?: undefined, error: string}}
 */
export function decompose(tasks, facts, domain = latexDomain()) {
  for (const t of tasks) {
    const def = domain.tasks[t.name]
    if (!def) return { error: `unknown task "${t.name}" (tasks: ${Object.keys(domain.tasks).join(', ')})` }
    if (def.params.length !== t.args.length) return { error: `${show(t)}: ${t.name} takes ${def.params.length} argument(s)` }
  }
  let error = ''

  /** @param {Call[]} agenda @param {State} state @returns {Call[]|null} */
  const expand = ([call, ...rest], state) => {
    if (!call) return []
    /** @param {{name: string, args: string[]}} x @param {string[]} params */
    const bind = (x, params) => ({ name: x.name, args: x.args.map(a => call.args[params.indexOf(a)] ?? a) })

    const action = domain.actions[call.name]
    if (action) {
      const next = new Map(state)
      for (const e of action.effects) next.set(show(bind(e, action.params)), !e.negated)
      const tail = expand(rest, next)
      return tail && [call, ...tail]
    }

    const why = []
    for (const method of domain.methods.filter(m => m.task.name === call.name)) {
      const unmet = method.pre.find(p => {
        const fact = bind(p, method.task.args)
        return (state.get(show(fact)) ?? facts[fact.name](...fact.args)) === p.negated
      })
      if (unmet) {
        why.push(`${method.name} needs ${unmet.negated ? 'not ' : ''}${show(bind(unmet, method.task.args))}`)
        continue
      }
      const actions = expand([...method.subtasks.map(s => bind(s, method.task.args)), ...rest], state)
      if (actions) return actions
    }
    error ||= `${show(call)} cannot be done: ${why.join('; ')}`
    return null
  }

  const actions = expand(tasks, new Map())
  return actions ? { actions } : { error }
}
