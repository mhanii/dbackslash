// @ts-check

import { listAnchors, maskComments } from '../latex/structure.js'
import { contentOf } from './draft.js'

/**
 * What a writer sees of the project for the regions it writes: the
 * regions, whole; the text next to them; the preamble; what they refer to and
 * what the planner says they need, whole too; and the names of everything else.
 * The rest it can look up (writer.js).
 */

/** Characters shown on each side of a region. */
const NEAR = 3000
const MAX_NAMES = 300

/** The orders that someone else is writing. @param {import('./plan.js').Plan} plan @param {(id: string|null) => boolean} own */
export const othersIn = (plan, own) => plan.orders.filter(o => !own(o.id) && plan.groups.some(g => g.ids.includes(o.id)))

/**
 * A file of the project with its size, so that reads can take what they need:
 * "main.tex (120 lines, 5400 characters)"; a file a writer is still to write is "(new)".
 * @param {import('./draft.js').Draft} draft
 * @param {{path: string}} f  a file of the project's context, or of the draft
 */
export function describeFile(draft, f) {
  const file = draft.file(f.path)
  if (!file) return 'binary' in f ? `${f.path} (binary)` : f.path
  const text = contentOf(file)
  if (!text && !file.docId) return `${f.path} (new)`
  return `${f.path} (${text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0} lines, ${text.length} characters)`
}

/** Every file of the project, as it is now. @param {import('./draft.js').Draft} draft */
export function fileList(draft) {
  const known = draft.ctx.context?.files ?? []
  const files = [...known, ...draft.files.filter(d => !known.some(k => k.path === d.path))]
  return `Files of the project, as they are now:\n${files.map(f => `- ${describeFile(draft, f)}`).join('\n')}`
}

/** A region as a writer sees it. @param {import('./draft.js').Segment} s */
export const showRegion = s => `%%>>> BEGIN ${s.id}\n${s.text}\n%%<<< END ${s.id}\n`

/**
 * A preamble nobody was ordered to write ("preamble:<file>") may be changed by
 * whoever writes the whole text of that document.
 * @param {import('./plan.js').Order[]} orders
 * @param {string} id
 */
export const mayWritePreamble = (orders, id) => orders.some(o => o.anchor === 'body' && id === `preamble:${o.path}`)

/**
 * @param {import('./draft.js').Draft} draft
 * @param {import('./plan.js').Plan} plan
 * @param {import('./plan.js').Order[]} orders  the ones being written
 * @param {string[]} preambles  the ones that may be rewritten too
 */
export function showProject(draft, plan, orders, preambles) {
  /** @type {Set<string|null>} */
  const own = new Set([...orders.map(o => o.id), ...preambles])
  const files = draft.files
    .filter(f => f.segments.some(s => own.has(s.id) || s === draft.root))
    .map(f => `<file path="${f.path}">\n${showFile(f, draft, plan, own)}\n</file>`)
  return [
    `The project (the %%>>> and %%<<< lines mark the regions and are not part of the text; change only what is between them):\n${files.join('\n')}`,
    ...needed(draft, orders, own),
    names(draft),
  ].filter(Boolean)
}

/**
 * @param {import('./draft.js').DraftFile} file
 * @param {import('./draft.js').Draft} draft
 * @param {import('./plan.js').Plan} plan
 * @param {Set<string|null>} own
 */
function showFile({ segments }, draft, plan, own) {
  return segments.map((s, i) => {
    if (own.has(s.id)) return showRegion(s)
    const other = othersIn(plan, id => own.has(id)).find(o => o.id === s.id)
    const note = other && !s.written ? `%% (${other.id} rewrites the following text)\n` : ''
    const preamble = s === draft.root ? s.text.split('\\begin{document}')[0] : ''
    // how far the nearest regions being written are
    const distance = step => {
      let between = 0
      for (let k = i + step; segments[k]; k += step) {
        if (own.has(segments[k].id)) return between
        between += segments[k].text.length
      }
      return Infinity
    }
    const start = Math.max(preamble.length, NEAR - distance(-1), 0)
    const end = Math.max(NEAR - distance(1), 0)
    if (start + end >= s.text.length) return note + s.text
    const tail = end ? s.text.slice(-end) : ''
    return `${note}${s.text.slice(0, start)}\n%% (${s.text.length - start - end} characters not shown)\n${tail}`
  }).join('')
}

/** What the orders refer to or need, that is not in front of the writer anyway. */
function needed(draft, orders, own) {
  const blocks = new Map()
  for (const o of orders) {
    for (const d of o.deps) {
      if (own.has(d.order)) continue
      const text = d.order ? draft.segments.find(s => s.id === d.order)?.text : d.text
      if (text?.trim()) blocks.set(d.read, `<needed for="${o.id}" from="${d.read}" why="${d.why}">\n${text.trim()}\n</needed>`)
    }
    const region = maskComments(draft.segments.find(s => s.id === o.id)?.text ?? '')
    for (const key of keysIn(region, /\\(?:auto|page|eq|c|C)?ref\*?\s*\{([^}]*)\}/g)) {
      if (region.includes(`\\label{${key}}`) || blocks.has(key)) continue
      const target = labelled(draft, key)
      if (target) blocks.set(key, `<referred key="${key}">\n${target}\n</referred>`)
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
