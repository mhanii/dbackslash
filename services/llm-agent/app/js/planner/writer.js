// @ts-check

import { addClassOption, addPackage, addSetup, addTikzLibrary, missingClassOptions, missingPackages, missingSetup, missingTikzLibraries, takePackages } from '../latex/ops.js'
import { analyzePdf, factsForPage } from '../pdf/facts.js'
import { buildTools } from '../tools/index.js'
import { apart, onRoot } from './actions.js'
import { Agent, searchEverywhere } from './agent.js'
import { CHECKS } from './checks.js'
import { fileList, othersIn, showProject, showRegion } from './context.js'
import { contentOf } from './draft.js'

/** LLM calls for one answer. */
const MAX_STEPS = 10

/** @typedef {{tools: string[], image?: string}} Writing  tools: what writers read with (agents/registry.js); image: the only image file they use */

/** One writer call, reasoning and answer: answers took 4k tokens at the median and 23k at p90 (TeXpert Hard, 170 calls). */
const WRITER_MAX_TOKENS = 32_000

const SYSTEM = `You are a writer in a LaTeX editing system. A planner has decided what changes; you write it, and others write other parts at the same time. Code puts your text in the document, compiles it and checks it, and comes back to you if something is not right, with each error and the line it is on. So do not check in your thoughts whether a command exists, a package is loaded or the text compiles, and do not draft the text there to check it: decide what to write, then write it once, in your answer. For each work order, write its region as the user's request asks for that part of the document, with the decisions of its intent, and meet its checks. Where the intent suggests another construct than "How to build them" and the request does not ask for it, follow "How to build them". Keep everything in the region that the intent does not ask to change exactly as it is. Build what the request names the way LaTeX builds it, never with text that only looks like it: a caption is a \\caption (or \\captionof) with a \\label, something numbered is numbered by a LaTeX counter, a reference to a row, an item or a step points at its own \\label, an appendix starts with \\appendix, and a table of contents or a list of figures or tables has entries to list. A table or figure of a document has a caption and a label unless the request says otherwise. An empty region is a place for new text: write only that, not what is around it. Write valid LaTeX for the document's engine. Use any package your text needs: code loads every one it uses once you answer, so you may not see it loaded yet. Write \\usepackage only in a preamble you were given, keep the ones it has, and never leave a note about a package. A new file is loaded by code, at the place the plan chose, once it is written: do not load it yourself unless your order says so. Everything must fit the text width: a table's column widths plus 2\\tabcolsep per column add up to at most \\linewidth, and a column with more than a few words per cell is one that wraps (p or X), never l, c or r. A column that wraps is wide enough for its longest word, the header's too, and is left-aligned (>{\\raggedright\\arraybackslash}p{..}): justified text in a narrow column has ugly gaps. \\linewidth is the width of the innermost minipage, subfigure or p{..} cell, and inside a minipage or subfigure so is \\textwidth: content that fills the box is \\linewidth wide, not a fraction of the page again.

Text an order keeps must stay in its region word for word, and text it deletes must be gone.

You see what you usually need. When it is not enough (a value, a notation, how another part is written), look it up with the tools first; a region that someone else is writing is returned once it is written. Do not read what you already see. Your prompt lists every file with its lines and characters: read only the lines you need.

A marked "preamble:<file>" region is there in case you need it: rewrite it only for settings of the whole document or commands your text uses (the style of headings, captions or page headers; own commands and colours), and keep what it has.

To submit, answer without calling a tool: one block per region you write, containing the COMPLETE new text of that region (not a diff), and nothing else:
<region id="w1">
...new text...
</region>

Only if something you were asked cannot be done, or another region must change for it, add one line for the planner after the blocks: "NOTE: what, and why".`

const clip = t => (t.length > 300 ? `${t.slice(0, 150)} [...] ${t.slice(-150)}` : t)

/** @param {import('./plan.js').Order} o */
const showOrder = o => {
  const slots = f => Object.entries(f).filter(([k, v]) => k !== 'kind' && v !== false && v !== '').map(([k, v]) => (v === true ? k : `${k}: ${JSON.stringify(v)}`))
  const block = (title, items) => (items.length ? `${title}:\n${items.map(i => `- ${i}`).join('\n')}\n` : '')
  const after = o.deps.filter(d => d.order).map(d => `${d.order}: ${d.why}`)
  return `<order id="${o.id}" path="${o.path}"${o.anchor === 'new' ? ' new file' : ''}>
Intent: ${o.intent}
${block('What the user asked for here, in full (the intent may not say all of it)', o.items)}${block('Builds on the new text of', after)}${block('Keep this text in the region, word for word', o.keep.map(clip))}${block('Delete this text', o.delete.map(clip))}${block('Features', o.features.map(f => `${f.kind}: ${slots(f).join(', ')}`))}${block('How to build them', o.how)}${block("Checks on the region's new text", o.checks.map(c => CHECKS[c.kind].says(c.params)))}</order>`
}

/**
 * An agent that writes some of the regions. It may read everything, and what it
 * submits only reaches its own regions. When one of them comes back it goes on
 * in the same conversation.
 */
export class Writer {
  /**
   * @param {{
   *   orders: import('./plan.js').Order[], after: Writer[],
   *   request: string, plan: import('./plan.js').Plan, draft: import('./draft.js').Draft,
   *   turns: import('./turns.js').Turns, team: Writer[], writers: Writing,
   *   llm: import('./agent.js').Llm, recordStep: import('../agentLoop.js').RecordStep,
   * }} p  after: the writers whose text it needs; team: all the writers
   */
  constructor({ orders, after, request, plan, draft, turns, team, writers, llm, recordStep }) {
    this.request = request
    this.plan = plan
    this.draft = draft
    this.turns = turns
    this.team = team
    this.orders = orders
    this.after = after
    this.place = Math.min(...orders.map(o => draft.segments.findIndex(s => s.id === o.id)))
    this.toolNames = writers.tools
    const image = writers.image ? `\n\nThe project has no image files: every image is \\includegraphics{${writers.image}}, never another file.` : ''
    // a writer's answer is a few thousand tokens: a call past this is thinking in circles, and its region is written again
    this.agent = new Agent({ name: 'write', system: SYSTEM + image, ctx: draft.ctx, llm, recordStep, maxOutputTokens: WRITER_MAX_TOKENS })
    this.started = false
    /** @type {Map<string|null, string>} */
    this.submitted = new Map()
  }

  /** @param {string|null} id */
  owns(id) {
    return this.orders.some(o => o.id === id)
  }

  /**
   * Write the regions, or go on with them when something fails.
   * @param {{failures: import('./checks.js').Failure[], worse: string[], preambles: string[], evidence?: Omit<import('./checks.js').Evidence, 'text'>}} state
   *   worse: what the last attempt led to, when it was undone; preambles: the ones it may also rewrite; evidence: the last compile
   * @returns {Promise<string[]>} its notes for the planner
   */
  async write({ failures, worse, preambles, evidence }) {
    const cut = this.agent.cutOff ? { at: this.agent.maxOutputTokens, taken: this.taken } : null
    const message = this.started ? fixPrompt(this, failures, worse, preambles, cut) : writePrompt(this, failures.map(f => f.text), preambles)
    this.started = true
    const answer = await this.agent.say(message, { tools: this.tools(evidence), maxSteps: MAX_STEPS })
    // the next turn shows a region again only if code changed it since
    const applied = applyReply(answer, this.draft, id => this.owns(id) || preambles.includes(id))
    for (const [id, text] of applied) this.submitted.set(id, text)
    /** how many regions of its last answer were taken */
    this.taken = applied.size
    return [...answer.replace(REGION, '').matchAll(/^NOTE: *(.+)/gm)].map(m => m[1])
  }

  /** @param {Omit<import('./checks.js').Evidence, 'text'>} [evidence] */
  tools(evidence) {
    const pdf = evidence?.pdf
    const { draft } = this
    // everything it searches is the draft: the project has the text of a fix that was undone, and lacks a file not saved yet
    const known = draft.ctx.context?.files ?? []
    const added = draft.files.filter(f => !known.some(k => k.path === f.path)).map(f => ({ path: f.path, docId: f.docId ?? '' }))
    const ctx = { ...draft.ctx, context: { ...draft.ctx.context, files: [...known, ...added] }, draftText: path => draft.file(path) && contentOf(draft.file(path)) }
    const tools = searchEverywhere(buildTools(ctx, [...this.toolNames, ...(pdf ? ['pdf_facts'] : [])]))
    const search = tools.grep
    if (search) {
      tools.grep = {
        ...search,
        execute: async (input, options) => {
          // before the search: who submits during it may not be in what it found
          const note = this.beingWritten()
          return [await search.execute(input, options), note].filter(Boolean).join('\n')
        },
      }
    }
    const read = tools.read_file
    tools.read_file = { ...read, execute: async (input, options) => (await this.read(input)) ?? (await read.execute(input, options)) }
    // the compile that all writers share: nobody starts one of their own
    if (pdf) {
      tools.pdf_facts = {
        ...tools.pdf_facts,
        description: tools.pdf_facts.description.replace(/^Compile the project and return/, 'Return, for the compile your text was checked on,'),
        execute: async ({ page }) => {
          const facts = analyzePdf(pdf, evidence.compiled, evidence.files)
          return page == null ? facts : factsForPage(facts, page)
        },
      }
    }
    return tools
  }

  /** What others have not submitted yet, which a search finds as it was. */
  beingWritten() {
    const busy = id => this.team.some(w => w !== this && w.owns(id) && this.turns.open.has(w))
    const old = this.draft.files.flatMap(f => linesOf(f).filter(s => busy(s.segment.id)).map(s => `${s.segment.id}, ${f.path} lines ${s.from}-${s.to}`))
    return old.length ? `(Still being written, so this may be the old text: ${old.join('; ')})` : ''
  }

  /**
   * Lines of the draft, once whoever is writing there has submitted.
   * @param {{path: string, fromLine?: number, toLine?: number}} input
   * @returns {Promise<string|null>} null: it is not in the draft
   */
  async read({ path, fromLine = 1, toLine = Infinity }) {
    const file = this.draft.file(path)
    if (!file) return null
    const old = []
    const asked = linesOf(file).filter(s => s.from <= toLine && s.to >= fromLine).map(s => ({ ...s, text: s.segment.text }))
    if (!asked.length) return null
    for (const { segment } of asked) {
      const other = this.team.find(w => w !== this && w.owns(segment.id))
      if (other && !(await this.turns.wait(this, other))) old.push(segment)
    }
    // the lines may have moved meanwhile; of a region that was rewritten, all of them
    const now = s => linesOf(file).find(n => n.segment === s.segment) ?? s
    const [first, last] = [asked[0], asked[asked.length - 1]]
    const start = now(first).from + (first.segment.text === first.text ? Math.max(0, fromLine - first.from) : 0)
    const end = now(last).to - (last.segment.text === last.text ? Math.max(0, last.to - toLine) : 0)
    const lines = contentOf(file).split('\n').slice(start - 1, end).map((line, i) => `${start + i}: ${line}`)
    const changing = linesOf(file).filter(s => old.includes(s.segment)).map(s => `(Lines ${s.from}-${s.to} are the old text: ${s.segment.id} rewrites it)`)
    return [...lines, ...changing].join('\n')
  }
}

/** The lines of every segment. @param {import('./draft.js').DraftFile} file */
function linesOf(file) {
  let from = 1
  return file.segments.map(segment => {
    const to = from + segment.text.split('\n').length - 1
    const at = { segment, from, to }
    from = to
    return at
  })
}

/** @param {Writer} writer @param {string[]} failures @param {string[]} preambles */
export function writePrompt({ request, draft, plan, orders }, failures, preambles) {
  const others = othersIn(plan, id => orders.some(o => o.id === id))
  return [
    `User request:\n${request}`,
    ...showProject(draft, plan, orders, preambles),
    fileList(draft),
    `Work orders:\n${orders.map(showOrder).join('\n\n')}`,
    others.length && `Others do the rest of the request, so do not write it:\n${others.map(o => `- ${o.id} (${o.path} ${o.anchor}): ${o.intent.split('\n')[0]}`).join('\n')}`,
    plan.checks.length && `Checks on the whole project:\n${plan.checks.map(c => `- ${CHECKS[c.kind].says(c.params)}`).join('\n')}`,
    failures.length && `What is wrong with the current text:\n${failures.map(f => `- ${f}`).join('\n')}`,
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** @param {Writer} writer @param {import('./checks.js').Failure[]} failures @param {string[]} worse @param {string[]} preambles */
function fixPrompt({ draft, submitted }, failures, worse, preambles, cut) {
  const regions = draft.segments.filter(s => (failures.some(f => f.id === s.id) || preambles.includes(s.id ?? '')) && submitted.get(s.id) !== s.text)
  return [
    cut && `Your last answer was cut off after ${cut.at} tokens: ${cut.taken ? 'only the regions you had finished were taken' : 'you had written no region, so none of it was taken'}. Code compiles your text and reports each error with its line: decide what to write, and write it.`,
    `${cut && !cut.taken ? 'The document was compiled and checked as it is.' : 'The document was compiled and checked with your text in it.'} This is not right yet:\n${failures.map(f => `- ${f.text}`).join('\n')}`,
    worse.length && `Your last attempt was undone, because it led to this:\n${worse.map(f => `- ${f}`).join('\n')}`,
    regions.length && `These regions, as they are now:\n${regions.map(showRegion).join('')}`,
    'Fix only what is not right, keep the rest as it is, and submit the complete text of each region you change.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/**
 * A region in a reply. Models also write curly quotes, or close it with the
 * marker of the prompt. One that is not closed at all was cut off: not taken.
 */
const REGION = /<region\s+id=["'“”]([^"'“”]+)["'“”][^>]*>\n?([\s\S]*?)\n?(?:<\/region>|%%<<< END \1[ \t]*(?=\n|$))/g

/**
 * Put the regions of an answer in the draft.
 * @param {string} reply
 * @param {import('./draft.js').Draft} draft
 * @param {(id: string) => boolean} may  the regions it was given
 * @returns {Map<string, string>} the text of each region as the writer gave it, before code adds to it
 */
export function applyReply(reply, draft, may) {
  const given = new Map()
  // what the project used without loading it comes from its class or its own files; if not, LaTeX says so (load-missing)
  const provided = missingPackages(draft.files.map(f => f.original).join('\n'), draft.files.find(f => /\\documentclass/.test(f.original))?.original ?? '').map(([name]) => name)
  // the markers the prompt shows the regions with are taken as tags: a model may open a region with them too
  const tagged = reply.replace(/%%>>> BEGIN ([^\s<]+)[ \t]*/g, '\n<region id="$1">\n').replace(/%%<<< END ([^\s<]+)[ \t]*(?=\n|$)/g, '\n</region>\n')
  for (const [, id, block] of tagged.matchAll(REGION)) {
    const file = draft.files.find(f => f.segments.some(s => s.id === id))
    const segment = file?.segments.find(s => s.id === id)
    if (!file || !segment || !may(id)) continue
    // a reply may wrap the prompt's markers in a tag too: neither is text
    let text = block.replace(/^%%(>>> BEGIN|<<< END) .*\n?/gm, '').replace(/^<\/?region\b[^>]*>\n?/gm, '')
    // lines a document has once, written again although they are around the region
    const around = file.segments.filter(s => s !== segment).map(s => s.text).join('')
    for (const once of ['\\documentclass', '\\begin{document}', '\\end{document}']) {
      if (around.includes(once)) text = text.split('\n').filter(l => !l.trim().startsWith(once)).join('\n')
    }
    /** @type {Array<[string, string]>} */
    let packages = []
    if (segment !== draft.root && /\.tex$/i.test(file.path) && !/\\documentclass/.test(text)) ({ text, packages } = takePackages(text))
    // the space around the region stays, so its neighbours stay apart
    const [, before, after] = /** @type {RegExpExecArray} */ (/^(\s*)[\s\S]*?(\s*)$/.exec(segment.text))
    segment.text = segment.text.trim() ? before + text.trim() + after : segment.text ? `${before}${text.trim()}\n` : apart(file, segment, text)
    segment.written = true
    given.set(id, segment.text)
    if (/\.tex$/i.test(file.path)) {
      for (const library of missingTikzLibraries(segment.text, draft.files.map(contentOf).join('\n'))) onRoot(draft, t => addTikzLibrary(t, library))
      for (const [name, options] of [...packages, ...missingPackages(segment.text, draft.root?.text ?? '', draft.files.map(contentOf).join('\n')).filter(([name]) => !provided.includes(name))]) onRoot(draft, t => addPackage(t, name, options))
      for (const option of missingClassOptions(segment.text, draft.root?.text ?? '')) onRoot(draft, t => addClassOption(t, option))
      for (const line of missingSetup(segment.text, draft.root?.text ?? '')) onRoot(draft, t => addSetup(t, line))
    }
  }
  return given
}
