// @ts-check

/**
 * In which order the regions are written, and which of them together.
 *
 * An order that needs the new text of another one is written after it: these
 * are the ordering constraints of the task network. Everything else may happen
 * at the same time. A group is one LLM call: small writes share one, because a
 * call of their own would cost more than the text they do not need.
 *
 * @typedef {{id: string, after: string[], solo?: boolean, size: number}} Write
 *   after: the orders it needs; size: characters the executor must see for it
 * @typedef {{ids: string[], after: Group[]}} Group
 */

/** Characters that a write may have to see although it does not need them. */
const MAX_UNNEEDED = 16_000

/**
 * The writes with every one after those it needs, or the circle that prevents it.
 * @template {{id: string, after: string[]}} T
 * @param {T[]} writes
 * @returns {{sorted: T[], circle?: undefined} | {sorted?: undefined, circle: string[]}}
 */
export function sortWrites(writes) {
  /** @type {T[]} */
  const sorted = []
  let left = writes
  while (left.length) {
    const ready = left.find(w => !w.after.some(id => left.some(l => l.id === id)))
    if (!ready) return { circle: circleIn(left) }
    sorted.push(ready)
    left = left.filter(w => w !== ready)
  }
  return { sorted }
}

/** Everything left needs something that is left: following that ends in a circle. */
function circleIn(left) {
  const path = [left[0].id]
  for (;;) {
    const next = left.find(w => w.id === path.at(-1)).after.find(id => left.some(l => l.id === id))
    const at = path.indexOf(next)
    path.push(next)
    if (at !== -1) return path.slice(at)
  }
}

/**
 * @param {Write[]} sorted  by sortWrites
 * @returns {Group[]}  every one after those it needs
 */
export function groupWrites(sorted) {
  /** @type {Write[][]} */
  const groups = []
  for (const write of sorted) {
    const home = write.solo ? undefined : groups.find(g => !g.some(w => w.solo) && fits([...g, write]) && !circular(groups, g, write))
    if (home) home.push(write)
    else groups.push([write])
  }
  const named = groups.map(g => ({ id: String(groups.indexOf(g)), after: needs(groups, g) }))
  /** @type {Map<string, Group>} */
  const done = new Map()
  for (const { id, after } of sortWrites(named).sorted ?? []) {
    done.set(id, { ids: groups[Number(id)].map(w => w.id), after: after.map(a => /** @type {Group} */ (done.get(a))) })
  }
  return [...done.values()]
}

const fits = group => group.reduce((n, w) => n + w.size, 0) - Math.min(...group.map(w => w.size)) <= MAX_UNNEEDED

/** The other groups that `group` needs. */
const needs = (groups, group) => [...new Set(group.flatMap(w => w.after).map(id => groups.findIndex(g => g.some(w => w.id === id))).filter(i => i !== -1 && groups[i] !== group).map(String))]

/** Would two groups wait for each other with `write` in `home`? */
function circular(groups, home, write) {
  const next = groups.map(g => (g === home ? [...g, write] : g))
  return sortWrites(next.map((g, i) => ({ id: String(i), after: needs(next, g) }))).circle != null
}
