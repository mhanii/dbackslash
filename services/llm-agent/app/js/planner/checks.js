// @ts-check

import { setTimeout } from 'node:timers/promises'
import { listAnchors, maskComments } from '../latex/structure.js'
import { fitFloat, fitImages, hasEntry, hasLabel, hasPackage, letBreak, loadsFile, missingPackages, wideBox } from '../latex/ops.js'
import { repair } from '../latex/repairs.js'
import { breakTable, columnWidths, tableSizes } from '../latex/tables.js'
import { matching } from '../regexLimit.js'
import { compileAndCheck } from '../tools/compile_and_check.js'
import { fetchPdfText } from '../pdf/fetch.js'
import { analyzePdf, overfull, reportLines, UNDEFINED_REF } from '../pdf/facts.js'
import { decodeSynctex, pagesOfLines } from '../pdf/synctex.js'
import { contentOf } from './draft.js'

/**
 * The facts of latex.hddl about the text of a region and about the PDF, tested
 * on the result without an LLM. Each thing that is wrong is a failure, and a
 * fact holds when it has none:
 *   - changed, kept, deleted: what the plan says about the old text;
 *   - compiles, fits: always, for what was written;
 *   - meets-checks: its references exist, and the plan's own checks hold:
 *     facts the request fixes (a size, a count, a wording, a font), on an
 *     order's region or on the whole project;
 *   - current: no order whose new text it builds on is rewritten for what
 *     that text says (changed, kept, deleted, meets-checks). An error or a
 *     width is how it looks, and leaves what builds on it as it is.
 * They judge the result, never which construct produced it.
 *
 * @typedef {{kind: string, params: Record<string, any>}} Check
 * @typedef {{text: string, root: string, files: Record<string, string>, compiled: import('../tools/compile_and_check.js').CompileResult, pdf: any, region?: Place|null}} Evidence
 *   text: the source checked (a region, or everything); region: where that region is, for a check of an order
 * @typedef {{path: string, from: number, to: number}} Place  a file and its lines, 1-based and inclusive
 * @typedef {{says: (p: any) => string, run: (p: any, e: Evidence) => [pass: boolean, evidence: string]}} CheckKind
 *   says: the line the writer reads; run: the verdict
 * @typedef {{fact: string, id: string|null, text: string, packages?: Array<[string, string]>, message?: string, canRepair?: boolean, box?: string|null, table?: string|null, loose?: boolean|{from: string, to: string}|null}} Failure
 *   id: the order whose region it is in, if it is in one; packages: the missing ones that explain it; message: what TeX says; canRepair: code has a repair for it (latex/repairs.js); box: the source of what is too big, if code can scale it; table: of one that is too high, if code can let it go on on the next page; loose: is it a line of text that LaTeX may set with wider spaces, or the line of a cell with a word that it may break
 * @typedef {{compile: typeof compileAndCheck, pdf: typeof fetchPdfText}} Build
 */

/** Content this far past the text width is visible; below it, it rarely is. */
const MAX_OVERFLOW_PT = 10

/** Less, for a table, a drawing or a cell: they have an edge, or text right next to them. */
const MAX_BOX_OVERFLOW_PT = 3

/** A table or drawing wider than this is too small to read when it is scaled to the text width. */
const MAX_SCALED_PT = 100

/** The same for the height of a page, of 550pt or more: scaled to three quarters, the text of a figure can be read. */
const MAX_SCALED_HIGH_PT = 180

const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '')

const within = (n, p) => n >= (p.equals ?? p.min ?? (p.max == null ? 1 : 0)) && n <= (p.equals ?? p.max ?? Infinity)
const range = p =>
  p.equals != null ? `exactly ${p.equals}` : p.min != null && p.max != null ? `between ${p.min} and ${p.max}` : p.max != null ? `at most ${p.max}` : `at least ${p.min ?? 1}`

/** "(?i)" in front of a pattern is not JavaScript. */
const regex = p => {
  const [, inline = '', source] = /** @type {RegExpExecArray} */ (/^(?:\(\?([ims]+)\))?([\s\S]*)$/.exec(String(p.pattern)))
  return new RegExp(source, [...new Set(`${p.flags ?? ''}${inline}`.replace(/[^imsu]/g, ''))].join(''))
}

/** The names under which TeX Live embeds common fonts. */
const FONTS = {
  calibri: ['carlito', 'crlt'],
  cambria: ['caladea'],
  arial: ['arimo', 'liberationsans', 'helvetica', 'nimbussans', 'texgyreheros'],
  helvetica: ['nimbussans', 'texgyreheros', 'arial', 'arimo'],
  times: ['tinos', 'liberationserif', 'nimbusrom', 'termes'],
  timesnewroman: ['times', 'tinos', 'liberationserif', 'nimbusrom', 'termes'],
  palatino: ['pagella', 'palladio'],
  computermodern: ['cmr', 'lmroman', 'latinmodern'],
}

/**
 * A table or a figure as a reader counts them, however they are built: the
 * outermost of these environments, and for figures also the captions numbered
 * as figures outside them (in table cells, where a float cannot be).
 * @type {Record<string, {envs: string[], counter?: string, says: string}>}
 */
const KINDS = {
  table: { envs: ['table', 'table*', 'sidewaystable', 'longtable', 'xltabular', 'longtblr', 'tabular', 'tabular*', 'tabularx', 'tabulary', 'tblr'], says: 'a table float, a longtable or a tabular' },
  figure: { envs: ['figure', 'figure*', 'sidewaysfigure', 'wrapfigure'], counter: 'figure', says: 'a figure float, or a caption numbered as a figure' },
}

/** @param {string} text @param {typeof KINDS[string]} kind */
function countKind(text, { envs, counter }) {
  const found = listAnchors(text).filter(a => a.kind === 'env' && envs.includes(a.id.slice(4, a.id.lastIndexOf(':'))))
  const outer = found.filter(a => !found.some(b => b !== a && b.from <= a.from && a.to <= b.to))
  const captions = counter ? [...maskComments(text).matchAll(new RegExp(`\\\\(?:refstepcounter|captionof)\\s*\\{${counter}\\}`, 'g'))].filter(m => !outer.some(a => a.from <= m.index && m.index < a.to)) : []
  return outer.length + captions.length
}

/** @type {Record<string, CheckKind>} */
export const CHECKS = {
  // ── on the source ──
  source_contains: {
    says: p => `${p.absent ? 'must NOT contain' : 'must contain'} the exact text ${JSON.stringify(p.text)}`,
    run: (p, e) => {
      const found = e.text.includes(String(p.text))
      return [found === !p.absent, found ? 'it is there' : 'it is not there']
    },
  },
  source_regex: {
    says: p => `${p.absent ? 'must NOT match' : 'must match'} the JavaScript regular expression /${p.pattern}/${p.flags ?? ''}`,
    run: (p, e) => {
      const found = matching(regex(p), [e.text]).length > 0
      return [found === !p.absent, found ? 'it matches' : 'it does not match']
    },
  },
  table_dims: {
    says: p => `must have a table with ${p.rows ?? 'any number of'} rows (or one more, if that does not count the header) and ${p.cols ?? 'any number of'} columns`,
    run: (p, e) => {
      const sizes = tableSizes(e.text)
      const fits = t => (p.rows == null || t.rows === Number(p.rows) || t.rows === Number(p.rows) + 1) && (p.cols == null || t.cols === Number(p.cols))
      return [sizes.some(fits), sizes.length ? `rows × columns, header included: ${sizes.map(t => `${t.rows}×${t.cols}`).join(', ')}` : 'there is no table']
    },
  },
  column_widths: {
    says: p => `must have a table whose columns are as wide as ${(p.ratios ?? []).join(' : ')}, each within a tenth`,
    run: (p, e) => {
      const want = (p.ratios ?? []).map(Number)
      const norm = ws => ws.map(w => w / ws.reduce((a, b) => a + b, 0))
      const tables = columnWidths(e.text)
      const fits = ws => ws.length === want.length && ws.every(w => w != null) && norm(ws).every((w, i) => Math.abs(w - norm(want)[i]) <= norm(want)[i] / 10)
      const show = ws => (ws.every(w => w != null) ? norm(ws).map(w => (w * ws.length).toFixed(2)).join(' : ') : `${ws.length} columns, ${ws.filter(w => w == null).length} without a width of their own (l, c, r)`)
      return [tables.some(fits), tables.length ? `the columns are: ${tables.map(show).join('; ')}` : 'there is no table']
    },
  },
  // not for the planner: code adds it for a part inside a region that is rewritten
  loads_file: {
    says: p => `must load the file ${p.path}`,
    run: (p, e) => [loadsFile(e.text, p.path), 'no command loads it'],
  },
  env_count: {
    says: p => `must contain ${range(p)} ${p.name} (${KINDS[p.name]?.says ?? 'environment, or sectioning command'})`,
    run: (p, e) => {
      const name = String(p.name).replace(/[^\w*]/g, '').replace('*', '\\*')
      const exact = (maskComments(e.text).match(new RegExp(`\\\\begin\\s*\\{${name}\\}|\\\\${name}\\*?\\s*(?:\\[[^\\]]*\\])?\\s*\\{`, 'g')) ?? []).length
      if (!KINDS[p.name]) return [within(exact, p), `there are ${exact}`]
      // a kind counts every way to build it (a longtable is a table), outermost only; "at most"
      // counts only the environment named: "no table" means no table float, not no longtable
      const n = countKind(e.text, KINDS[p.name])
      if (p.equals != null || p.max == null) return [within(n, p), `there are ${n}`]
      return [within(n, { min: p.min ?? 0 }) && within(exact, { min: 0, max: p.max }), n === exact ? `there are ${n}` : `there are ${n}, ${exact} of them ${p.name} itself`]
    },
  },
  paragraph_count: {
    says: p => `must contain ${range(p)} text paragraph(s) (separated by blank lines, outside environments)`,
    run: (p, e) => {
      const n = listAnchors(e.text).filter(a => a.kind === 'paragraph').length
      return [within(n, p), `there are ${n}`]
    },
  },
  package_loaded: {
    says: p => `the project must load the package ${p.name}`,
    run: (p, e) => [hasPackage(e.root, String(p.name)), 'judged on the preamble'],
  },

  // ── on the PDF ──
  pdf_page_count: {
    says: p => `the PDF must have ${range(p)} page(s)`,
    run: (p, e) => [within(e.compiled.pageCount ?? 0, p), `it has ${e.compiled.pageCount}`],
  },
  pdf_text_on_page: {
    says: p => `the text ${JSON.stringify(p.text)} must be in the PDF${p.page ? ` on page ${p.page}` : ''}${p.parity ? ` on ${p.parity} pages` : ''}`,
    run: (p, e) => {
      const on = e.pdf.pages.filter(x => norm(x.spans.map(s => s.text).join(' ')).includes(norm(p.text))).map(x => x.number)
      const here = n => (p.page == null || n === Number(p.page)) && (p.parity == null || n % 2 === (p.parity === 'odd' ? 1 : 0))
      // an even-page header cannot show in a document of one page
      return [on.some(here) || (p.page == null && !e.pdf.pages.some(x => here(x.number))), on.length ? `it is on page(s) ${on.join(', ')}` : 'it is on no page']
    },
  },
  pdf_text_position: {
    says: p => `the text ${JSON.stringify(p.text)} must be at the ${p.position} of ${p.page ? `page ${p.page}` : 'its page'}`,
    run: (p, e) => {
      const found = e.pdf.pages
        .filter(x => p.page == null || x.number === Number(p.page))
        .flatMap(x => x.spans.filter(s => norm(s.text).includes(norm(p.text))).map(s => s.top / x.height))
        .map(y => (y < 0.33 ? 'top' : y > 0.67 ? 'bottom' : 'middle'))
      return [found.includes(p.position), found.length ? `it is at the ${[...new Set(found)].join(', ')}` : 'it is not there']
    },
  },
  pdf_font: {
    says: p => `the PDF must use the font ${p.family}`,
    run: (p, e) => {
      const used = [...new Set([...Object.values(e.pdf.fonts).map(f => f.family), ...e.pdf.fontNames.map(n => n.replace(/^[A-Z]{6}\+/, ''))])]
      const names = [norm(p.family), ...(FONTS[norm(p.family)] ?? [])]
      return [used.some(u => names.some(n => norm(u).includes(n))), `it uses ${used.slice(0, 8).join(', ')}`]
    },
  },
  // the pages SyncTeX puts the region's lines on
  pdf_spans: {
    says: p => `must be printed on ${range(p)} page(s) of the PDF`,
    run: (p, e) => {
      const sync = e.region && decodeSynctex(e.pdf?.synctex)
      if (!sync) return [true, 'not measured']
      const pages = pagesOfLines(sync, e.region.path, e.region.from, e.region.to)
      return [within(pages.length, p), pages.length ? `it is printed on page(s) ${pages.join(', ')}` : 'it is printed on no page']
    },
  },
  // an issue pdf/facts.js finds: stranded_heading, image_overflow, ...
  pdf_no_issue: {
    says: p => `the PDF must have no ${p.issue}`,
    run: (p, e) => {
      const hits = analyzePdf(e.pdf, e.compiled, e.files).issues.filter(i => i.type === p.issue && (p.page == null || i.page == null || i.page === p.page))
      return [!hits.length, hits.length ? hits.slice(0, 3).map(i => i.detail).join(' | ') : 'none']
    },
  },
}

/** The issues of pdf/facts.js a plan may check; the others are always judged, with a tolerance. */
const PDF_ISSUES = ['image_overflow', 'stranded_heading', 'lines_before_heading', 'missing_file', 'empty_page']

/** Is it one of the checks the planner was told about? @param {Check} c */
export const isKnown = c => !!CHECKS[c.kind] && (c.kind !== 'pdf_no_issue' || PDF_ISSUES.includes(c.params.issue))

const REGION_FACTS = ['changed', 'kept', 'deleted', 'meets-checks', 'current', 'compiles', 'fits']
const CONTENT_FACTS = ['changed', 'kept', 'deleted', 'meets-checks']

/**
 * The orders that build on the new text of one that has to be rewritten for its content.
 * @param {Failure[]} failures
 * @param {import('./plan.js').Order[]} orders
 * @returns {Failure[]}
 */
export function outdated(failures, orders) {
  const rewritten = new Set(failures.filter(f => CONTENT_FACTS.includes(f.fact)).map(f => f.id))
  const on = o => [...new Set(o.deps.map(d => d.order).filter(id => id && id !== o.id && rewritten.has(id)))]
  // down the whole chain: what is written again for an order is new text for the orders that build on it
  for (let grew = true; grew; ) {
    grew = false
    for (const o of orders) if (!rewritten.has(o.id) && on(o).length) grew = !!rewritten.add(o.id)
  }
  return orders.flatMap(o => {
    const ids = on(o)
    return ids.length ? [{ fact: 'current', id: o.id, text: `${o.id}: ${ids.join(', ')}, whose new text it builds on, is rewritten. Read it again once it is, and make ${o.id} agree with it; change nothing else` }] : []
  })
}

/**
 * The predicates of latex.hddl about regions.
 * @param {Failure[]} failures
 * @param {import('./plan.js').Order[]} orders
 * @returns {Record<string, (...args: string[]) => boolean>}
 */
export function regionFacts(failures, orders) {
  const of = (fact, id) => failures.filter(f => f.fact === fact && f.id === id)
  /** does it explain all the failures there are? */
  const all = (found, explains) => found.length > 0 && found.every(explains)
  return {
    ...Object.fromEntries(REGION_FACTS.map(fact => [fact, id => !of(fact, id).length])),
    goes: id => !!orders.find(o => o.id === id)?.goes,
    'lacks-package': id => all(of('compiles', id), f => f.packages?.length),
    'can-repair': id => of('compiles', id).some(f => f.canRepair),
    'can-break': id => of('fits', id).some(f => f.table),
    'can-loosen': id => of('fits', id).some(f => f.loose),
    'can-scale': id => all(of('fits', id), f => f.box),
  }
}

/**
 * Compile the saved draft and judge it.
 *
 * @param {import('./draft.js').Draft} draft
 * @param {Pick<import('./plan.js').Plan, 'orders'|'checks'>} plan
 * @param {Build} [build]
 * @param {AbortSignal} [signal]
 * @returns {Promise<{failures: Failure[], checked: number, broken: number, evidence: Omit<Evidence, 'text'>}>}
 *   broken: 0 when it compiles, more without a PDF than with errors
 */
export async function judge(draft, plan, build = { compile: compileAndCheck, pdf: fetchPdfText }, signal) {
  const compiled = await whenAllowed(() => build.compile({}, draft.ctx), signal)
  const errors = compiled.errors ?? []
  const first = compiled.pageCount ? await build.pdf(draft.ctx).catch(() => null) : null
  // once more, with the pages of the drawings that were written: is anything drawn under their labels?
  const ink = first && !errors.length ? drawingPages(first, draft, plan.orders) : []
  const pdf = ink.length ? ((await build.pdf(draft.ctx, ink).catch(() => null)) ?? first) : first
  const files = Object.fromEntries(draft.files.map(f => [f.path, contentOf(f)]))
  const evidence = { root: draft.root?.text ?? '', files, compiled, pdf }
  /** @type {Failure[]} */
  const failures = []
  let checked = 0

  const check = (/** @type {Check[]} */ checks, /** @type {string|null} */ id, /** @type {string} */ text, /** @type {Place|null} */ region = null) => {
    for (const { kind, params } of checks) {
      // with a compile error the PDF is missing or half made: fix that first
      if (!CHECKS[kind] || (kind.startsWith('pdf_') && (errors.length || !pdf))) continue
      checked++
      const [pass, found] = verdict(kind, params, { ...evidence, text, region })
      if (!pass) failures.push({ fact: 'meets-checks', id, text: `${id ?? 'project'}: ${CHECKS[kind].says(params)}. Found: ${found}` })
    }
  }
  for (const order of plan.orders) {
    const old = oldText(order, draft)
    failures.push(...old)
    if (!old.some(f => f.fact === 'changed')) check(order.checks, order.id, draft.segments.find(s => s.id === order.id)?.text ?? '', placeOf(draft, order.id))
  }
  failures.push(...duplicates(draft))
  check(plan.checks, null, Object.values(files).join('\n'))

  // the log may report an error twice: once each, so that it does not hide the others
  failures.push(...[...new Map(causes(errors, draft).map(e => compileError(e, draft)).map(f => [f.text, f])).values()].slice(0, 8))
  if (!compiled.success && !errors.length) failures.push({ fact: 'compiles', id: null, text: `the project does not compile: ${compiled.hint ?? compiled.status}` })
  if (!errors.length) failures.push(...overflows(compiled, draft, plan.orders), ...undefinedReferences(compiled, draft), ...labelsOnDrawings(pdf, draft, plan.orders))
  return { failures, checked: checked + 3, broken: (compiled.pageCount ? 0 : 2) + (errors.length ? 1 : 0), evidence }
}

const squeeze = text => text.replace(/\s+/g, ' ').trim()
const CLASS = /\\documentclass\s*(?:\[([^\]]*)\])?/
/** A text and the options of its class, which is not one in a comment. @param {string} text */
function withoutOptions(text) {
  const found = CLASS.exec(maskComments(text))
  if (!found) return { text, options: [] }
  return { text: `${text.slice(0, found.index)}\\documentclass${text.slice(found.index + found[0].length)}`, options: (found[1] ?? '').split(',').map(o => o.trim()).filter(Boolean) }
}
/** Is the kept text there? Its class may have got more options: the plan can add them itself. @param {string} now @param {string} kept */
function isKept(now, kept) {
  if (squeeze(now).includes(squeeze(kept))) return true
  const [a, b] = [withoutOptions(now), withoutOptions(kept)]
  return squeeze(a.text).includes(squeeze(b.text)) && b.options.every(o => a.options.includes(o))
}
const count = (texts, part) => texts.reduce((n, t) => n + t.split(part).length - 1, 0)

/** What the order says about the text that was there. @param {import('./plan.js').Order} order @param {import('./draft.js').Draft} draft @returns {Failure[]} */
function oldText(order, draft) {
  const { id } = order
  const segment = draft.segments.find(s => s.id === id)
  const now = squeeze(segment?.text ?? '')
  if (order.change && now === squeeze(segment?.original ?? '')) return [{ fact: 'changed', id, text: `${id}: the region must change, and is as it was` }]
  const quote = t => `"${t.length > 160 ? `${t.slice(0, 80)} [...] ${t.slice(-80)}` : t}"`
  // deleted: there is one less in the whole project, because it may have been moved
  const texts = draft.files.map(f => squeeze(contentOf(f)))
  const before = draft.files.map(f => squeeze(f.segments.map(s => s.original).join('')))
  return [
    ...order.keep.filter(t => !isKept(segment?.text ?? '', t)).map(squeeze).map(t => ({ fact: 'kept', id, text: `${id}: this text must be in the region as it was, word for word: ${quote(t)}` })),
    ...order.delete.flatMap(pieces).filter(t => count(texts, t) >= count(before, t)).map(t => ({ fact: 'deleted', id, text: `${id}: this text must go, and is still in the project: ${quote(t)}` })),
  ]
}

/** Text that had to go is there as long as one of its paragraphs is. */
function pieces(text) {
  const paragraphs = text.split(/\n\s*\n/).map(squeeze).filter(p => p.length >= 40)
  return paragraphs.length ? paragraphs : [squeeze(text)].filter(Boolean)
}

/**
 * Web refuses a compile within a second of another one. That says nothing
 * about the document, so nobody is told: wait until it compiles, or the run is
 * cancelled.
 * @template {{status?: string}} T
 * @param {() => Promise<T>} compile
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
export async function whenAllowed(compile, signal) {
  for (;;) {
    const compiled = await compile()
    if (compiled?.status !== 'too-recently-compiled') return compiled
    await setTimeout(1000, undefined, { signal })
  }
}

/**
 * The file and lines of a region, as the compiler numbers them, with the
 * blank lines after it: TeX breaks a paragraph into lines when it reaches the
 * blank line that ends it, so SyncTeX puts the paragraph's rows there.
 * @param {import('./draft.js').Draft} draft @param {string} id @returns {Place|null}
 */
function placeOf(draft, id) {
  for (const file of draft.files) {
    let line = 1
    for (const s of file.segments) {
      const to = line + s.text.split('\n').length - 1
      if (s.id === id) {
        const lines = contentOf(file).split('\n')
        let end = to
        while (end < lines.length && !lines[end].trim()) end++
        return { path: file.path, from: line, to: end }
      }
      line = to
    }
  }
  return null
}

/** The order that has this line. @param {import('./draft.js').DraftFile|undefined} file @param {number} line */
function regionOf(file, line) {
  let last = 0
  for (const s of file?.segments ?? []) {
    const first = last
    last += s.text.split('\n').length - 1
    if (s.id && !/^(preamble|load):/.test(s.id) && line > first && line <= last + (s.text.endsWith('\n') ? 0 : 1)) return s.id
  }
  return null
}

/** A check the planner wrote wrong (a pattern that is invalid, or too slow) is not the document's fault. */
function verdict(kind, params, evidence) {
  try {
    return CHECKS[kind].run(params, evidence)
  } catch {
    return [true, '']
  }
}

/**
 * The file a log entry is about and its lines; `at(n)` quotes line n, because
 * the writer sees no line numbers.
 */
export function source(entry, draft) {
  const file = draft.file(entry.file?.replace(/^\.\//, '')) ?? draft.files.find(f => f.segments.includes(draft.root))
  const lines = file ? contentOf(file).split('\n') : []
  return { file, lines, at: n => (lines[n - 1] == null ? '' : ` at ${file.path}:${n}: ${lines[n - 1].trim().slice(0, 200)}`) }
}

/** "\\begin{itemize} on input line 12 ended by ...": the line it names is where the mistake is. */
export const errorLine = e => Number(/on input line (\d+)/.exec(e.message)?.[1] ?? e.line)

/**
 * The errors that are causes. TeX goes on after an error, and much of what it
 * reports next is what that error did: a definition run to the end of the
 * file, an \iffalse left open at the \input of the file, BibTeX on a broken
 * run. With errors that have a line, one with no line, or at the \input of a
 * file that has errors of its own, is left for the next compile: if it is
 * real, it is reported again, alone. Otherwise each goes to a writer that
 * looks in its own text for what is in another.
 * @param {any[]} errors @param {import('./draft.js').Draft} draft
 */
function causes(errors, draft) {
  const located = errors.filter(e => Number(e.line) > 0)
  if (!located.length) return errors
  const broken = new Set(located.map(e => source(e, draft).file?.path))
  const own = located.filter(e => {
    const loads = /\\(?:input|include)\s*\{([^}]+)\}/.exec(source(e, draft).lines[Number(e.line) - 1] ?? '')
    return !loads || !broken.has(loads[1].endsWith('.tex') ? loads[1] : `${loads[1]}.tex`)
  })
  // a compile that failed never looks clean (a file that loads itself has its error on that \input)
  return own.length ? own : located
}

/**
 * The missing packages that explain an error: those of its line, and the one of
 * what TeX names as undefined, also when the project defines it somewhere.
 * @param {{message: string, content?: string}} error @param {string} line @param {import('./draft.js').Draft} draft
 * @returns {Array<[string, string]>}
 */
export function neededBy({ message, content }, line, draft) {
  const root = draft.root?.text ?? ''
  // TeX shows the line up to the command it does not know
  const command = /Undefined control sequence/.test(message) && /\\[a-zA-Z]+(?=\s*$)/.exec(String(content ?? '').split('\n')[0])?.[0]
  const environment = /Environment (\S+) undefined/.exec(message)?.[1]
  const unknown = command || (environment ? `\\begin{${environment}}` : '')
  const needed = [...missingPackages(line, root, draft.files.map(contentOf).join('\n')), ...missingPackages(unknown, root, '')]
  return [...new Map(needed.map(p => [String(p), p])).values()]
}

/** @returns {Failure} */
function compileError(e, draft) {
  const { file, lines, at } = source(e, draft)
  const line = errorLine(e)
  const id = regionOf(file, line)
  const text = draft.segments.find(s => id && s.id === id)?.text
  const message = String(e.message)
  return { fact: 'compiles', id, message, canRepair: !!text && !!repair([message], text, draft.root?.text ?? ''), packages: neededBy(e, lines[line - 1] ?? '', draft), text: `compile error: ${String(e.message).split('\n')[0]}${at(Number(e.line))}` }
}

/** @param {ReturnType<typeof tooBig>[number]} big */
const floatOf = big => big.lines.slice(big.from - 1, big.to).join('\n').trim()

/** The source of a table that is too high and can go on on the next page. @param {ReturnType<typeof tooBig>[number]} big @param {string} region  its text */
export const breakable = (big, region) => (big.high && region.includes(floatOf(big)) && breakTable(floatOf(big)) ? floatOf(big) : null)

/**
 * The source of what code can scale to make it fit: the only image of the
 * region, the table or drawing that the log measured, or a figure or table that
 * is too high.
 * @param {ReturnType<typeof tooBig>[number]} big
 * @param {string} region  its text
 */
export function scalable(big, region) {
  if (big.high) {
    const float = floatOf(big)
    return big.pt <= MAX_SCALED_HIGH_PT && region.includes(float) && fitFloat(float) !== float ? float : null
  }
  const images = region.match(/\\includegraphics\s*(?:\[[^\]]*\])?\s*\{[^}]*\}/g) ?? []
  if (images.length === 1 && !/\\begin\{(tabular|tikzpicture|minipage|subfigure)/.test(region) && fitImages(images[0]) !== images[0]) return images[0]
  const box = big.pt <= MAX_SCALED_PT ? wideBox(contentOf(big.file), big.from, big.to) : null
  return box && region.includes(box) ? box : null
}

/** The line that begins the table this line is inside of. @param {string[]} lines @param {number} n */
function tableAround(lines, n) {
  const at = lines.slice(0, n - 1).findLastIndex(l => /\\(begin|end)\{(tabular|longtable)/.test(l))
  return at !== -1 && /\\begin\{(tabular|longtable)(?!.*\\end\{)/.test(lines[at]) && !/\\end\{(tabular|longtable)/.test(lines[n - 1]) ? lines[at].trim() : null
}

/**
 * Why it does not fit, and what helps: for the writer, and for the planner if
 * that one does not solve it.
 * @param {ReturnType<typeof tooBig>[number]} big
 */
export function howToFit({ lines, from, to, high, whole, printed, pt }) {
  const here = lines.slice(from - 1, to).join('\n')
  const isTable = /\\(begin|end)\{(tabular|longtable)/.test(here)
  const table = tableAround(lines, from)
  const text = printedText(printed)
  if (high) return isTable && !/\\begin\{figure/.test(here) ? 'Let the table continue on the next page (longtable), with its header repeated.' : 'Split it in two, or tighten it.'
  // TeX shows what is in the line that is too wide: only boxes, or text it could not break
  if (table && !whole && printed && !text) return `The table itself is not the problem: in this row a box (an image, a rule or a parbox) is wider than its column. Make it at most \\linewidth wide. The columns are: ${table}`
  if (table && !whole && text) return `The table itself is not the problem: TeX could not break "${text}" to fit its column. Make that column wider (never narrower), taking the space from a column with short words, or let that text break. The columns are: ${table}`
  if (table && !whole) return `The table itself is not the problem: something in this row is wider than its column, such as a word that cannot be broken. Make that column wider (never narrower), and take the space from a column with short words. The columns are: ${table}`
  if ((isTable || table) && wraps(table ?? here)) return `The table as a whole is ${Math.round(pt ?? 0)}pt wider than the text: its column widths and the space between them (2\\tabcolsep and the rules per column) add up to more than \\linewidth. Make the columns narrower by that much in total, or the space between them smaller.`
  if (isTable || table) return 'The table as a whole is too wide, because l, c and r columns never wrap. Let the long cells wrap (tabularx, or p columns that add up to the text width, each wide enough for its longest word), with a smaller font and less space between columns if they are many.'
  if (/\\(begin|end)\{(tikzpicture|circuitikz)\}/.test(here)) return 'The drawing as a whole is too wide. Put its parts closer together, or in more rows.'
  if (text) return `TeX could not break "${text}" over lines: break it, or put it on lines of its own.`
  return 'Something there cannot be broken over lines, such as a long formula, a URL or code: break it, or put it on lines of its own.'
}

/**
 * Does the column spec of the table in `text` have no l, c or r column: do
 * all its columns have a width (p, m, b, X, or types of the document's own)?
 * @param {string} text
 */
function wraps(text) {
  const spec = /\\begin\{(?:tabular\*?|tabularx|longtable)\}(?:\[[^\]]*\])?(?:\{[^{}]*\})?\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/.exec(text)?.[1]
  if (spec == null) return false
  // *{3}{l} is three l columns: keep what is repeated, then drop widths and other arguments
  const columns = spec.replace(/\*\s*\{\d+\}\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/g, '$1')
  return !/[lcr]/.test(columns.replace(/\{(?:[^{}]|\{[^{}]*\})*\}/g, ''))
}

/**
 * The text of a line TeX reports too wide, from what it shows of the box:
 * "[]|\OT1/cmr/m/n/10 word|" is "word"; "[]|[]|", only boxes, is "".
 * @param {string} [printed]
 */
export const printedText = printed => (printed ?? '').replace(/\\[A-Z0-9]+\/\S*\s?/g, '').replace(/[[\]|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120)

/**
 * What lets LaTeX break it: wider spaces in a line of a paragraph, when the
 * project does not set them already (true), or the line of a table to write for
 * a word that is too wide for its cell.
 * @param {ReturnType<typeof tooBig>[number]} big @param {import('./draft.js').Draft} draft
 */
export function loosens({ lines, from, to, high, whole, printed }, draft) {
  if (high || whole) return false
  const text = printedText(printed)
  if (tableAround(lines, from)) {
    // "cen-tri" is broken already
    const word = /^\p{L}{5,}(?![\p{L}-])/u.exec(text)?.[0]
    const line = word && lines.slice(from - 1, to).find(l => letBreak(l, word))
    return line ? { from: line, to: String(letBreak(line, word)) } : false
  }
  const isBox = /\\(begin|end)\{(tabular|longtable|tikzpicture|circuitikz)/.test(lines.slice(from - 1, to).join('\n'))
  return text.includes(' ') && !isBox && !draft.files.some(f => /\\(emergencystretch|sloppy|fussy)/.test(maskComments(contentOf(f))))
}

/** Boxes too wide for the text, and slides, figures and tables too high for the page, that the log places in the source. */
export function tooBig(compiled, draft) {
  const floats = (compiled.warnings ?? []).flatMap(w => {
    const [, pt, line] = /Float too large for page by ([\d.]+)pt on input line (\d+)/.exec(w.message) ?? []
    const { file, lines, at } = source(w, draft)
    // it is reported at its end; what is below the page is not printed
    const float = file && listAnchors(contentOf(file)).find(a => /^env:(figure|table)\*?:/.test(a.id) && a.toLine === Number(line))
    return float && Number(pt) >= MAX_OVERFLOW_PT ? [{ file, lines, at, pt: Number(pt), high: true, whole: true, printed: '', from: float.fromLine, to: float.toLine }] : []
  })
  const boxes = (compiled.typesetting ?? []).flatMap(t => {
    const range = reportLines(t.message)
    const pt = overfull(t.message)
    const { file, lines, at } = source(t, draft)
    if (!range || !file) return []
    // with \LTleft and \LTright fixed, TeX reports a longtable's caption row as too wide ("detected at line") when
    // nothing is; caption text that is too wide is reported "in paragraph", and stays
    if (/detected at line/.test(t.message) && /\\caption\b/.test(lines[range[0] - 1] ?? '') && /longtable/.test(tableAround(lines, range[0]) ?? '')) return []
    const isBox = tableAround(lines, range[0]) || /\\(begin|end)\{(tabular|longtable|tikzpicture|circuitikz)/.test(lines.slice(range[0] - 1, range[1]).join('\n'))
    if (pt < (isBox ? MAX_BOX_OVERFLOW_PT : MAX_OVERFLOW_PT)) return []
    const high = !/\\hbox/.test(t.message)
    // a slide is reported at its end
    const frame = high ? listAnchors(contentOf(file)).find(a => a.id.startsWith('env:frame:') && a.fromLine <= range[1] && range[1] <= a.toLine) : null
    if (high && !frame) return []
    return [{ file, lines, at, pt, high, whole: /in alignment/.test(t.message), printed: t.content ?? '', from: frame?.fromLine ?? range[0], to: frame?.toLine ?? range[1] }]
  })
  return [...floats, ...boxes]
}

const DRAWING = /\\begin\s*\{(tikzpicture|circuitikz)\}[\s\S]*?\\end\s*\{\1\}/g

/** Every drawing of the project, in the order of the source, with its file and lines, and whether it was written. @param {import('./draft.js').Draft} draft @param {import('./plan.js').Order[]} orders */
function drawings(draft, orders) {
  const ids = new Set(orders.map(o => o.id))
  return draft.files.flatMap(file => {
    let line = 1
    return file.segments.flatMap(s => {
      const from = line
      line += s.text.split('\n').length - 1
      return [...s.text.matchAll(DRAWING)].map(m => ({ id: s.id, written: ids.has(s.id), path: file.path, text: m[0], from: from + s.text.slice(0, m.index).split('\n').length - 1, to: from + s.text.slice(0, m.index + m[0].length).split('\n').length - 1 }))
    })
  })
}

/** The pages the written drawings are on. @param {any} pdf @param {import('./draft.js').Draft} draft @param {import('./plan.js').Order[]} orders */
function drawingPages(pdf, draft, orders) {
  const sync = decodeSynctex(pdf.synctex)
  return sync ? [...new Set(drawings(draft, orders).filter(d => d.written).flatMap(d => pagesOfLines(sync, d.path, d.from, d.to)))].sort((a, b) => a - b) : []
}

/**
 * Labels of a written drawing with a line or the edge of a box under them,
 * found by CLSI (PdfInk.js). A label is known by its text and its page: on a
 * page, the drawings that have that text come in the order of the source, top
 * to bottom, and so do its spans; only those that were written are reported.
 * Without SyncTeX, only a text one drawing has.
 * @param {any} pdf @param {import('./draft.js').Draft} draft @param {import('./plan.js').Order[]} orders @returns {Failure[]}
 */
function labelsOnDrawings(pdf, draft, orders) {
  const all = drawings(draft, orders)
  const sync = decodeSynctex(pdf?.synctex)
  const onPage = (d, page) => (sync ? pagesOfLines(sync, d.path, d.from, d.to).includes(page) : true)
  /** @type {Map<string|null, string[]>} */
  const found = new Map()
  for (const page of pdf?.pages ?? []) {
    for (const span of page.spans) {
      const text = span.text.trim()
      if (!span.drawnUnder || text.length < 2) continue
      // one entry per time a drawing has the text, in the order of the source
      const places = all.filter(d => onPage(d, page.number)).flatMap(d => Array(d.text.split(text).length - 1).fill(d))
      if (!sync && new Set(places).size > 1) continue
      const same = page.spans.filter(s => s.text.trim() === text).sort((a, b) => a.top - b.top)
      const d = places[same.indexOf(span)]
      if (d?.written) found.set(d.id, [...(found.get(d.id) ?? []), `"${text}" (page ${page.number})`])
    }
  }
  return [...found].map(([id, labels]) => ({
    fact: 'fits',
    id,
    text: `${id}: a label of the drawing must not sit on a line or the edge of a box. Found: ${labels.slice(0, 5).join(', ')}. Move the label (anchor=above, below, left or right; xshift, yshift) or what is under it, and change nothing else`,
  }))
}

/** What is too big, on lines that were not in the file before or in regions that had to be fixed. */
function overflows(compiled, draft, orders) {
  return tooBig(compiled, draft)
    .filter(b => {
      if (orders.some(o => !o.change && o.id === regionOf(b.file, b.from))) return true
      const before = new Set(b.file.original.split('\n').map(l => l.trim()))
      return b.lines.slice(b.from - 1, b.to).some(l => l.trim() && !before.has(l.trim()))
    })
    .map(b => {
      // a float that was there before grows with the region written inside it
      const inside = () => b.lines.slice(b.from, b.to).map((_, i) => regionOf(b.file, b.from + 1 + i)).find(id => id && orders.some(o => o.id === id))
      const id = regionOf(b.file, b.from) ?? (b.high ? inside() : null) ?? null
      const region = b.file.segments.find(s => id && s.id === id)?.text ?? ''
      return { fact: 'fits', id, box: scalable(b, region), table: breakable(b, region), loose: loosens(b, draft), text: `everything must fit the ${b.high ? 'page' : 'text width'}. Found: ${Math.round(b.pt)}pt too ${b.high ? 'high' : 'wide'}${b.at(b.from)}. ${howToFit(b)}` }
    })
    .slice(0, 3)
}

/** A paragraph this long is in a document once. */
const LONG_PARAGRAPH = 200

/** Paragraphs that were written a second time, usually in place of another one. */
function duplicates(draft) {
  const paragraphs = text => text.split(/\n\s*\n/).map(p => p.trim()).filter(p => p.length >= LONG_PARAGRAPH)
  const now = draft.files.filter(f => f.path.endsWith('.tex')).map(contentOf)
  const before = draft.files.map(f => f.original)
  const found = new Map()
  for (const s of draft.segments.filter(s => s.written)) {
    for (const p of paragraphs(s.text)) if (!s.original.includes(p) && count(now, p) > Math.max(1, count(before, p))) found.set(p, s.id)
  }
  return [...found].slice(0, 3).map(([p, id]) => ({ fact: 'kept', id, text: `the same paragraph must not be in the document twice; if it replaced another one, put that back: "${p.slice(0, 120)}..."` }))
}

/** Undefined \ref and \cite keys, in the text that was written. */
function undefinedReferences(compiled, draft) {
  const written = draft.segments.filter(s => s.written)
  const before = draft.files.map(f => maskComments(f.original)).join('\n')
  return (compiled.warnings ?? [])
    .filter(w => UNDEFINED_REF.test(String(w.message)))
    .flatMap(w => {
      // the line the log names, else the region with the key as an argument ({key} or {a,key}): a key such as
      // "o", from \cref written bare in prose, is in every region's text
      const m = String(w.message)
      const { file, at } = source(w, draft)
      const line = errorLine(w)
      const key = /[`']([^']*)'/.exec(m)?.[1] ?? ''
      const literal = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const asArgument = new RegExp(`[{,]\\s*${literal}\\s*[},]`)
      // \ref, \Cref, \citep..., and those that take more keys, each in its own braces: \crefrange, \parencites
      const asReference = new RegExp(`\\\\(?:[a-z]*(?:cite[a-z]*|(?<!h)ref)\\*?\\s*|[a-z]*(?:cites|refrange)\\*?\\s*(?:(?:\\[[^\\]]*\\]|\\{[^{}]*\\})\\s*)*)(?:\\[[^\\]]*\\]\\s*)*\\{(?:[^{}]*,)?\\s*${literal}\\s*[},]`, 'i')
      // the project used it and never had it: not this writer's fault, and nothing it could put there is true
      if (key && asReference.test(before) && !hasLabel(before, key) && !hasEntry(before, key)) return []
      const byLine = written.find(s => s.id === regionOf(file, line))
      const id = byLine?.id ?? written.find(s => asArgument.test(s.text))?.id
      return id ? [{ fact: 'meets-checks', id, text: `every reference and citation must resolve. Found: ${m.split('\n')[0]}${byLine ? at(line) : ''}` }] : []
    })
    .slice(0, 3)
}
