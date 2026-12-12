// @ts-check

import { FEATURES, describeFeatures, expandFeatures } from '../planner/features.js'

/**
 * What the HTN planner and its writers know about building document features
 * (planner/features.js), for an agent: without features, the catalog the
 * planner reads; with some, how to build them and the packages and class
 * options they need, as the writers and code get them.
 *
 * @param {{features?: Array<{kind: string, slots?: Array<{name: string, value: unknown}>}>}} input
 */
export async function latexFeatures({ features } = {}) {
  if (!features?.length) return describeFeatures(FEATURES.length)
  const { how, tasks } = expandFeatures(features.map(f => ({ kind: f.kind, ...Object.fromEntries((f.slots ?? []).map(s => [s.name, s.value])) })))
  const unknown = features.filter(f => !FEATURES.some(d => d.kind === f.kind)).map(f => f.kind)
  return {
    how,
    packages: tasks.filter(t => t.name === 'use-package').map(t => (t.args[1] ? `${t.args[0]}[${t.args[1]}]` : t.args[0])),
    classOptions: tasks.filter(t => t.name === 'use-class-option').map(t => t.args[0]),
    ...(unknown.length ? { unknown } : {}),
  }
}
