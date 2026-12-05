// @ts-check

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Parser for the HDDL subset used by planner/domain/latex.hddl: tasks,
 * total-order methods (:ordered-subtasks) and actions whose preconditions
 * and effects are conjunctions of (possibly negated) atoms. Enough for
 * SHOP-style decomposition (planner/htn.js).
 *
 * @typedef {string | SExpr[]} SExpr
 * @typedef {{name: string, args: string[], negated: boolean}} Literal
 * @typedef {{name: string, args: string[]}} Call
 * @typedef {{name: string, params: string[]}} TaskDef
 * @typedef {{name: string, params: string[], task: Call, pre: Literal[], subtasks: Call[]}} MethodDef
 * @typedef {{name: string, params: string[], pre: Literal[], effects: Literal[]}} ActionDef
 * @typedef {{name: string, predicates: string[], tasks: Record<string, TaskDef>, methods: MethodDef[], actions: Record<string, ActionDef>}} Domain
 */

/** @param {string} src @returns {SExpr} */
export function parseSexpr(src) {
  const tokens = src
    .replace(/;[^\n]*/g, '')
    .replace(/[()]/g, m => ` ${m} `)
    .split(/\s+/)
    .filter(Boolean)
  let i = 0
  /** @returns {SExpr} */
  const read = () => {
    if (i >= tokens.length) throw new Error('unexpected end of input')
    const t = tokens[i++]
    if (t === ')') throw new Error('unexpected )')
    if (t !== '(') return t.toLowerCase()
    const list = []
    while (tokens[i] !== ')') {
      if (i >= tokens.length) throw new Error('unbalanced parentheses')
      list.push(read())
    }
    i++
    return list
  }
  const expr = read()
  if (i !== tokens.length) throw new Error('trailing input after the domain')
  return expr
}

/** "(?a - t ?b ?c - u)" → ["?a", "?b", "?c"] */
const params = list => (Array.isArray(list) ? list.filter(x => typeof x === 'string' && x.startsWith('?')) : [])

/** (:k1 v1 :k2 v2 ...) → {':k1': v1, ...} */
function keywords(def) {
  const kw = {}
  for (let k = 0; k < def.length - 1; k++) {
    if (typeof def[k] === 'string' && def[k].startsWith(':')) kw[def[k]] = def[k + 1]
  }
  return kw
}

/** @returns {Literal[]} */
function literals(expr) {
  if (!Array.isArray(expr) || expr.length === 0) return []
  if (expr[0] === 'and') return expr.slice(1).flatMap(literals)
  if (expr[0] === 'not') return literals(expr[1]).map(l => ({ ...l, negated: !l.negated }))
  return [{ name: String(expr[0]), args: expr.slice(1).map(String), negated: false }]
}

/** (and (t1 (x ?a)) (t2 (y))) | (x ?a) | (and) → calls */
function subtasks(expr) {
  if (!Array.isArray(expr) || expr.length === 0) return []
  const items = expr[0] === 'and' ? expr.slice(1) : [expr]
  return items.map(it => {
    const call = Array.isArray(it[1]) ? it[1] : it
    return { name: String(call[0]), args: call.slice(1).map(String) }
  })
}

/**
 * Parse and check a domain: every subtask names a task or an action with
 * the right arity, and every method variable is bound by its parameters.
 *
 * @param {string} src
 * @returns {Domain}
 */
export function parseDomain(src) {
  const root = parseSexpr(src)
  if (!Array.isArray(root) || root[0] !== 'define') throw new Error('not an HDDL domain')
  const nameDecl = root.find(x => Array.isArray(x) && x[0] === 'domain')
  /** @type {Domain} */
  const domain = {
    name: String(nameDecl?.[1] ?? ''),
    predicates: [],
    tasks: {},
    methods: [],
    actions: {},
  }
  for (const def of root.slice(1)) {
    if (!Array.isArray(def)) continue
    const kw = keywords(def)
    switch (def[0]) {
      case ':predicates':
        domain.predicates = def.slice(1).map(p => String(p[0]))
        break
      case ':task':
        domain.tasks[String(def[1])] = {
          name: String(def[1]),
          params: params(kw[':parameters']),
        }
        break
      case ':method': {
        const task = /** @type {SExpr[]} */ (kw[':task'])
        domain.methods.push({
          name: String(def[1]),
          params: params(kw[':parameters']),
          task: { name: String(task[0]), args: task.slice(1).map(String) },
          pre: literals(kw[':precondition']),
          subtasks: subtasks(kw[':ordered-subtasks']),
        })
        break
      }
      case ':action':
        domain.actions[String(def[1])] = {
          name: String(def[1]),
          params: params(kw[':parameters']),
          pre: literals(kw[':precondition']),
          effects: literals(kw[':effect']),
        }
        break
    }
  }
  for (const m of domain.methods) {
    if (!domain.tasks[m.task.name]) throw new Error(`${m.name}: unknown task ${m.task.name}`)
    const vars = new Set(m.params)
    const uses = [...m.task.args, ...m.pre.flatMap(l => l.args), ...m.subtasks.flatMap(s => s.args)]
    for (const v of uses) if (v.startsWith('?') && !vars.has(v)) throw new Error(`${m.name}: unbound ${v}`)
    for (const l of m.pre) if (!domain.predicates.includes(l.name)) throw new Error(`${m.name}: unknown predicate ${l.name}`)
    for (const s of m.subtasks) {
      const def = domain.tasks[s.name] ?? domain.actions[s.name]
      if (!def) throw new Error(`${m.name}: unknown subtask ${s.name}`)
      if (def.params.length !== s.args.length) throw new Error(`${m.name}: ${s.name} takes ${def.params.length} argument(s)`)
    }
  }
  return domain
}

let cached = null

/** The LaTeX editing domain shipped with the planner (parsed once). */
export function latexDomain() {
  if (!cached) {
    const here = path.dirname(fileURLToPath(import.meta.url))
    cached = parseDomain(fs.readFileSync(path.join(here, 'domain', 'latex.hddl'), 'utf8'))
  }
  return cached
}
