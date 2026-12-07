// @ts-check

import { listAnchors, maskComments } from '../latex/structure.js'
import { contentOf } from './draft.js'

/**
 * What the executor sees of the project for the regions it writes: the
 * regions, the text next to them, the preamble, what they refer to, what the
 * planner says they need, and the names of everything else.
 */

/** Characters shown on each side of a region. */
const NEAR = 3000
/** Characters of one thing a region refers to or needs. */
const MAX_READ = 12_000
const MAX_NAMES = 300

const clip = (text, max) => (text.length > max ? `${text.slice(0, max)}\n%% (the rest is not shown)` : text)

/**
 * A preamble nobody was ordered to write ("preamble:<file>"): a repair may
 * change it, and so may whoever writes the whole text of that document.
 * @param {import('./draft.js').Draft} draft
 * @param {import('./plan.js').Order[]} orders
 * @param {boolean} repair
 * @param {string|null} id
 */
export const mayWritePreamble = (draft, orders, repair, id) =>
  !!id?.startsWith('preamble:') && (repair || orders.some(o => o.anchor === 'body' && id === `preamble:${o.path}`))

/**
 * @param {import('./draft.js').Draft} draft
 * @param {import('./plan.js').Plan} plan
 * @param {import('./plan.js').Order[]} orders  the ones being written
 * @param {boolean} repair
 */
export function showProject(draft, plan, orders, repair) {
  const own = new Set(orders.map(o => o.id))
  const mine = s => own.has(s.id) || mayWritePreamble(draft, orders, repair, s.id)
  const files = draft.files
    .filter(f => f.segments.some(s => mine(s) || s === draft.root))
    .map(f => `<file path="${f.path}">\n${f.segments.map((s, i) => show(f.segments, i)).join('')}\n</file>`)

  /** @param {import('./draft.js').Segment[]} segments @param {number} i */
  function show(segments, i) {
    const s = segments[i]
    if (mine(s)) return `%%>>> BEGIN ${s.id}\n${s.text}\n%%<<< END ${s.id}\n`
    const other = plan.orders.find(o => o.id === s.id)
    const note = other && !s.written ? `%% (someone else is changing the following text: ${other.intent.split('\n')[0].slice(0, 200)})\n` : ''
    const preamble = s === draft.root ? s.text.split('\\begin{document}')[0] : ''
    // how far the nearest regions being written are
    const distance = step => {
      let between = 0
      for (let k = i + step; segments[k]; k += step) {
        if (mine(segments[k])) return between
        between += segments[k].text.length
      }
      return Infinity
    }
    const start = Math.max(preamble.length, NEAR - distance(-1), 0)
    const end = Math.max(NEAR - distance(1), 0)
    if (start + end >= s.text.length) return note + s.text
    const tail = end ? s.text.slice(-end) : ''
    return `${note}${s.text.slice(0, start)}\n%% (${s.text.length - start - end} characters not shown)\n${tail}`
  }

  return [
    `The project (the %%>>> and %%<<< lines mark the regions and are not part of the text; change only what is between them):\n${files.join('\n')}`,
    ...needed(draft, orders, own),
    names(draft),
  ].filter(Boolean)
}

/** What the orders refer to or need, that is not in front of the executor anyway. */
function needed(draft, orders, own) {
  const blocks = new Map()
  for (const o of orders) {
    for (const d of o.deps) {
      if (own.has(d.order)) continue
      const text = d.order ? draft.segments.find(s => s.id === d.order)?.text : d.text
      if (text?.trim()) blocks.set(d.read, `<needed for="${o.id}" from="${d.read}" why="${d.why}">\n${clip(text.trim(), MAX_READ)}\n</needed>`)
    }
    const region = maskComments(draft.segments.find(s => s.id === o.id)?.text ?? '')
    for (const key of keysIn(region, /\\(?:auto|page|eq|c|C)?ref\*?\s*\{([^}]*)\}/g)) {
      if (region.includes(`\\label{${key}}`) || blocks.has(key)) continue
      const target = labelled(draft, key)
      if (target) blocks.set(key, `<referred key="${key}">\n${clip(target, MAX_READ / 4)}\n</referred>`)
    }
  }
  return blocks.size ? [`What the regions need or refer to (do not write it again):\n${[...blocks.values()].join('\n')}`] : []
}

const keysIn = (text, pattern) => [...new Set([...text.matchAll(pattern)].flatMap(m => m[1].split(',').map(k => k.trim())).filter(Boolean))]

/** The environment with the label, or the heading it is at. */
function labelled(draft, key) {
  for (const f of draft.files) {
    const content = contentOf(f)
    const at = maskComments(content).indexOf(`\\label{${key}}`)
    if (at === -1) continue
    const env = listAnchors(content).filter(a => a.kind === 'env' && a.from <= at && at < a.to).sort((a, b) => b.to - b.from - (a.to - a.from))[0]
    return env ? content.slice(env.from, env.to) : content.slice(content.lastIndexOf('\n', content.lastIndexOf('\n', at) - 1) + 1, content.indexOf('\n', at) + 1 || undefined).trim()
  }
  return null
}

/** The labels and citation keys there are, so that nobody invents one. */
function names(draft) {
  const all = maskComments(draft.files.map(contentOf).join('\n'))
  const labels = keysIn(all, /\\label\s*\{([^}]*)\}/g)
  const cites = keysIn(all, /(?:\\bibitem\s*(?:\[[^\]]*\])?\s*\{|@(?!comment|string|preamble)\w+\s*\{)\s*([^},\s]+)/gi)
  const list = (title, keys) => keys.length && `${title}: ${keys.slice(0, MAX_NAMES).join(', ')}`
  return [list('Labels in the project', labels), list('Citation keys in the project', cites)].filter(Boolean).join('\n')
}
