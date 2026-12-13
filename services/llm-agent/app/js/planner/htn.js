// @ts-check

import { latexDomain, readProblem, writeProblem } from './hddl.js'

/**
 * Total-order HTN decomposition (SHOP-style, with backtracking): tasks become
 * actions through the methods of planner/latex.hddl. A precondition is judged
 * on the effects of the actions before it, else on the project itself.
 *
 * @typedef {{name: string, args: string[]}} Call
 * @typedef {Map<string, boolean>} State  what earlier actions made true or false
 */

export const show = (/** @type {Call} */ { name, args }) => `(${[name, ...args].join(' ')})`

/** A literal, task or action of the domain with the arguments of `call` for `params`. @param {Call} x @param {string[]} params @param {Call} call */
const bind = (x, params, call) => ({ name: x.name, args: x.args.map(a => call.args[params.indexOf(a)] ?? a) })

/**
 * @param {Call[]} tasks
 * @param {Record<string, (...args: string[]) => boolean>} facts  a test per predicate, on the project
 * @param {import('./hddl.js').Domain} [domain]
 * @returns {{actions: Call[], error?: undefined} | {actions?: undefined, error: string}}
 */
export function decompose(tasks, facts, domain = latexDomain()) {
  const wrong = checkTasks(tasks, domain)
  if (wrong) return { error: wrong }
  let error = ''

  /** @param {Call[]} agenda @param {State} state @returns {Call[]|null} */
  const expand = ([call, ...rest], state) => {
    if (!call) return []
    const action = domain.actions[call.name]
    if (action) {
      const next = new Map(state)
      for (const e of action.effects) next.set(show(bind(e, action.params, call)), !e.negated)
      const tail = expand(rest, next)
      return tail && [call, ...tail]
    }

    const why = []
    for (const method of domain.methods.filter(m => m.task.name === call.name)) {
      const unmet = method.pre.find(p => {
        const fact = bind(p, method.task.args, call)
        return (state.get(show(fact)) ?? facts[fact.name](...fact.args)) === p.negated
      })
      if (unmet) {
        why.push(`${method.name} needs ${unmet.negated ? 'not ' : ''}${show(bind(unmet, method.task.args, call))}`)
        continue
      }
      const actions = expand([...method.subtasks.map(s => bind(s, method.task.args, call)), ...rest], state)
      if (actions) return actions
    }
    error ||= `${show(call)} cannot be done: ${why.join('; ')}`
    return null
  }

  const actions = expand(tasks, new Map())
  return actions ? { actions } : { error }
}

/** Why the tasks are not a network of the domain, if they are not. @param {Call[]} tasks @param {import('./hddl.js').Domain} domain */
function checkTasks(tasks, domain) {
  for (const t of tasks) {
    const def = domain.tasks[t.name]
    if (!def) return `unknown task "${t.name}" (tasks: ${Object.keys(domain.tasks).join(', ')})`
    if (def.params.length !== t.args.length) return `${show(t)}: ${t.name} takes ${def.params.length} argument(s)`
  }
  return null
}

/**
 * Solve a task network as an HDDL problem: write it with the facts as they
 * are, read the problem back and decompose what it says. The problem is what
 * the actions come from, so it is kept with the run, and another planner can
 * solve it too (scripts/check-hddl.mjs).
 *
 * @param {Call[]} tasks
 * @param {Array<[number, number]>} ordering  pairs of indices of tasks: the first comes before the second
 * @param {Record<string, (...args: string[]) => boolean>} facts  a test per predicate, on the project
 * @param {import('./hddl.js').Domain} [domain]
 * @returns {{problem: string, steps?: string[], actions: Call[], error?: undefined} | {problem?: string, actions?: undefined, error: string}}
 *   steps: the actions as the problem names them
 */
export function solve(tasks, ordering, facts, domain = latexDomain()) {
  const wrong = checkTasks(tasks, domain)
  if (wrong) return { error: wrong }
  const { text, values } = writeProblem(domain, tasks, ordering, facts)
  const read = readProblem(text)
  const holds = new Set(read.init)
  const state = Object.fromEntries(domain.predicates.map(name => [name, (...args) => holds.has(show({ name, args }))]))
  const result = decompose(read.tasks, state, domain)
  const named = (/** @type {string} */ name) => values.get(name) ?? name
  if (!result.actions) return { problem: text, error: result.error.replace(/\b[a-z]+\d+\b/g, name => named(name)) }
  return { problem: text, steps: result.actions.map(show), actions: result.actions.map(a => ({ name: a.name, args: a.args.map(named) })) }
}

/**
 * The effects the actions should have had, all together, and have not.
 * @param {Call[]} actions  carried out, in order
 * @param {Record<string, (...args: string[]) => boolean>} facts
 * @param {import('./hddl.js').Domain} [domain]
 * @returns {Array<{fact: Call, holds: boolean, by: Call}>}  holds: what it should be
 */
export function unmetEffects(actions, facts, domain = latexDomain()) {
  const expected = new Map()
  for (const by of actions) {
    const { params, effects } = domain.actions[by.name]
    for (const e of effects) {
      const fact = bind(e, params, by)
      expected.set(show(fact), { fact, holds: !e.negated, by })
    }
  }
  return [...expected.values()].filter(({ fact, holds }) => facts[fact.name](...fact.args) !== holds)
}
