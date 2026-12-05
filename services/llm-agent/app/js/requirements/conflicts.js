// @ts-check

import { resolveAnchor } from '../latex/structure.js'

/**
 * Conflicts between style requirements (doc/htn-llm-research.md): two leaves
 * set the same property to different values on overlapping scopes. Most
 * apparent conflicts are scoped and satisfiable ("Calibri in p1, Times in
 * p2" do not overlap). When they overlap, the more specific scope wins (the
 * general one then holds "everywhere else"); at equal specificity the user
 * must decide, so both leaves leave the check set and a question is raised.
 *
 * @param {any[]} leafNodes
 * @param {Record<string, string>} files   path → content (to size anchors)
 * @returns {{ conflicts: Array<{a: string, b: string, key: string, resolution: 'specific_wins'|'ask', winner?: string}>, dropped: Set<string> }}
 */
export function resolveConflicts(leafNodes, files) {
  const span = n => {
    if (!n.scope) return { path: null, from: 0, to: Infinity }
    const content = files[n.scope.path]
    const a = content != null ? resolveAnchor(content, n.scope.anchor) : null
    return a ? { path: n.scope.path, from: a.from, to: a.to } : { path: n.scope.path, from: 0, to: Infinity }
  }
  const overlap = (x, y) =>
    (x.path == null || y.path == null || x.path === y.path) && x.from < y.to && y.from < x.to
  const withProp = leafNodes.filter(n => n.property?.key)
  const conflicts = []
  const dropped = new Set()
  for (let i = 0; i < withProp.length; i++) {
    for (let j = i + 1; j < withProp.length; j++) {
      const a = withProp[i]
      const b = withProp[j]
      if (a.property.key !== b.property.key) continue
      if (String(a.property.value).toLowerCase() === String(b.property.value).toLowerCase()) continue
      const sa = span(a)
      const sb = span(b)
      if (!overlap(sa, sb)) continue
      const la = sa.to - sa.from
      const lb = sb.to - sb.from
      if (la === lb) {
        conflicts.push({ a: a.id, b: b.id, key: a.property.key, resolution: 'ask' })
        dropped.add(a.id)
        dropped.add(b.id)
      } else {
        conflicts.push({ a: a.id, b: b.id, key: a.property.key, resolution: 'specific_wins', winner: la < lb ? a.id : b.id })
      }
    }
  }
  return { conflicts, dropped }
}
