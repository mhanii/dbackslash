// @ts-check

/**
 * Document features: the typed part of the htn domain (doc/htn-llm-research.md).
 *
 * The planner does not describe a table, a figure or a page style in prose
 * only: it attaches a feature with typed slots to the work order that builds
 * it, filling only the slots the request fixes. Everything else follows from
 * the slots, in code (no LLM call):
 *   - the HTN tasks it implies (use-package, use-class-option), decomposed
 *     with planner/domain/latex.hddl like any other task;
 *   - construct hints, shown to the executor in the order: the LaTeX way to
 *     build each slot, so it does not hand-roll a look-alike;
 *   - checks. Every derived check is a NECESSARY condition of the slot (it
 *     fails only when the slot is certainly unmet): exact counts are avoided
 *     where correct LaTeX can vary (several equations in one align).
 *
 * Unknown kinds and malformed slots are ignored, never fatal: a feature is an
 * aid to the plan, not a precondition of it.
 *
 * @typedef {{text: string, kind: string, params: any}} Check
 * @typedef {{item: string|Check, construct: string, inCells?: boolean}} Need
 *   a hint or check that requires a LaTeX construct (latex/placement.js
 *   CONSTRUCTS); inCells: it is about the content of table cells
 * derive's second argument: all the order's features, for slots whose
 * constructs paint over each other (scripts/feature-pairs.mjs renders them)
 * @typedef {{packages: Array<[string, string]>, classOptions: string[], hints: string[], region: Check[], project: Check[], needs: Need[]}} Derived
 * @typedef {{slots: string, derive: (f: Record<string, any>, order?: Record<string, any>[]) => Derived, owns?: (check: any, f: Record<string, any>) => boolean, tier?: string}} FeatureDef
 */

import { extraFeatures } from './featureCatalog.js'
import { allowedIn } from '../latex/placement.js'

const int = v => (Number.isInteger(Number(v)) && Number(v) > 0 ? Number(v) : null)
const yes = v => v === true || v === 'true'
const text = v => (typeof v === 'string' && v.trim() ? v.trim() : null)
const oneOf = (v, xs) => (xs.includes(v) ? v : null)

const has = (t, pattern) => ({ text: t, kind: 'source_regex', params: { pattern } })
const lacks = (t, pattern) => ({ text: t, kind: 'source_regex', params: { pattern, absent: true } })
const atLeast = (t, pattern, min) => ({ text: t, kind: 'source_count', params: { pattern, min } })

/** A tabular-like environment's column spec (nested braces one level deep, p{2cm}). */
const SPEC = String.raw`\\begin\{(?:tabular\*?|tabularx|longtable|xltabular)\}(?:\[[^\]]*\])?(?:\{[^{}]*\})?\{(?:[^{}]|\{[^{}]*\})*`
const HRULES = String.raw`\\hline|\\toprule|\\midrule|\\bottomrule|\\cline`

/** Push a hint or check that requires a construct (see Need). */
const need = (d, list, item, construct, inCells = false) => {
  d[list].push(item)
  d.needs.push({ item, construct, inCells })
}

/** caption + label slots, shared by tables and figures */
function captioned(f, d) {
  if (yes(f.caption)) {
    need(d, 'hints', 'a real \\caption inside the float (or inside the longtable), not text styled to look like one', 'caption')
    need(d, 'region', has('has a \\caption', String.raw`\\caption\b`), 'caption')
  }
  const label = text(f.label)
  if (label) d.region.push({ text: `has \\label{${label}}`, kind: 'source_contains', params: { text: `\\label{${label}}` } })
}

/**
 * Row and column colours on the same table: \rowcolors paints over
 * \columncolor, so together they need one construct. With several tables in
 * the order the slots may be about different ones: then each keeps its own.
 * @param {Record<string, any>[]} order
 */
const crossColored = order => order.filter(f => f.kind === 'table').length === 1 && order.some(f => f.kind === 'table' && yes(f.rowColors)) && order.some(f => yes(f.columnColors))

/**
 * A table header that differs on odd and even pages. longtable typesets its
 * header once, so \ifodd\value{page} in it prints the same text everywhere:
 * this keeps a second header and picks one as each page starts. Safe to
 * repeat: every table that needs it gets the same hint.
 */
export const EVEN_HEAD = String.raw`\makeatletter \ifdefined\LTevenhead\else \newsavebox\LTevenhead \def\endevenhead{\LT@end@hd@ft\LTevenhead} \patchcmd{\LT@output}{\copy\LT@head}{\copy\ifodd\value{page}\LT@head\else\ifvoid\LTevenhead\LT@head\else\LTevenhead\fi\fi}{}{} \fi \makeatother`

/** table-detail cellContents → the feature kind of that content */
const CELL_CONTENT = { figures: 'figure', lists: 'list', math: 'math' }

const empty = () => /** @type {Derived} */ ({ packages: [], classOptions: [], hints: [], region: [], project: [], needs: [] })

/** @type {Record<string, FeatureDef>} */
export const FEATURES = {
  table: {
    // the table's dimensions come from the slots, which say unambiguously
    // what is counted; a free-form planner check on them can contradict it
    owns: (c, f) => c.kind === 'table_dims' && (int(f.rows) != null || int(f.cols) != null),
    slots:
      'rows (the total number of rows, the header row included: "10 rows, the first one a header" is 10, "a header and 10 data rows" is 11), cols, multipage (spans pages), repeatHeader, oddEvenHeader (true when the repeated header of the table itself differs on odd and even pages; a page header that differs is page-style), rowColors (alternating), mergedCells, verticalRules (true/false), horizontalRules ("none"|"all"|"booktabs"), computed (true only when the request asks the document itself to calculate a value, as in "a row that calculates the average"; not for a total that is only shown), valueColors (true when a cell colour depends on its value), caption (true), label',
    derive(f, order = []) {
      const d = empty()
      const rows = int(f.rows)
      const cols = int(f.cols)
      if (rows || cols) d.region.push({ text: `a ${rows ?? '?'}×${cols ?? '?'} table`, kind: 'table_dims', params: { ...(rows ? { rows, exact: true } : {}), ...(cols ? { cols } : {}), any: true } })
      if (yes(f.multipage) || yes(f.oddEvenHeader)) {
        d.packages.push(['longtable', ''])
        need(d, 'hints', 'a multipage table is a longtable (never inside a table float); its caption goes in the longtable, its header before \\endfirsthead and \\endhead', 'longtable')
        d.region.push(has('a page-breaking table', String.raw`\\begin\{(?:longtable|xltabular|supertabular|longtblr)\}`))
        if (yes(f.repeatHeader) || yes(f.oddEvenHeader)) d.region.push(has('the header repeats on every page', String.raw`\\endhead`))
        if (yes(f.oddEvenHeader)) {
          d.packages.push(['etoolbox', ''])
          d.hints.push(
            `a table header that differs on odd and even pages: longtable typesets its header once, so \\ifodd\\value{page} inside it shows the same text on every page. Before the table write ${EVEN_HEAD} and then give the longtable three headers: first page \\endfirsthead, even pages \\endevenhead, odd pages \\endhead`
          )
          d.region.push(has('the table has a header for even pages', String.raw`\\endevenhead|\\LT@(?:output|head)\b`))
        }
      }
      if (yes(f.rowColors)) {
        d.packages.push(['xcolor', 'table'])
        if (crossColored(order)) {
          d.hints.push(
            'row and column colours together: \\rowcolors paints over \\columncolor, so colour each cell from its column and the row number. Put \\rowcolors{1}{}{} before the table (it only counts rows) and give every column >{\\ifodd\\rownum\\cellcolor{<light shade>}\\else\\cellcolor{<darker shade>}\\fi}p{..} with its own colour; a header or highlighted row sets \\cellcolor{..} in each of its cells (\\rowcolor would be painted over)'
          )
          d.region.push(has('row and column colours both show', String.raw`\\cellcolor|\\begin\{(?:long)?tblr\}|\\begin\{NiceTabular`))
        } else d.hints.push('alternating row colours with \\rowcolors{<first row>}{<colour 1>}{<colour 2>} (xcolor with the table option)')
        if (!crossColored(order)) d.region.push(has('rows are coloured', String.raw`\\rowcolors|\\rowcolor`))
      }
      if (yes(f.mergedCells)) {
        d.packages.push(['multirow', ''])
        d.hints.push('merged cells with \\multicolumn{n}{spec}{text} across columns and \\multirow{n}{*}{text} down rows')
        if (yes(f.rowColors) || order.some(x => yes(x.columnColors))) {
          d.hints.push('in coloured rows or columns a \\multirow goes in the last of its rows with a negative count (\\multirow{-2}{*}{text}) and the cells above it stay empty: the colour of a later row paints over text written in the first one')
        }
        d.region.push(has('has merged cells', String.raw`\\multicolumn|\\multirow`))
      }
      if (f.verticalRules === true || f.verticalRules === 'true') d.region.push(has('has vertical rules', `${SPEC}\\|`))
      if (f.verticalRules === false || f.verticalRules === 'false') {
        d.region.push({ ...has('no vertical rules', `${SPEC}\\|`), params: { pattern: `${SPEC}\\|`, absent: true } })
      }
      const h = oneOf(f.horizontalRules, ['none', 'all', 'booktabs'])
      if (h === 'booktabs') {
        d.packages.push(['booktabs', ''])
        d.hints.push('booktabs rules: \\toprule, \\midrule, \\bottomrule, no \\hline and no vertical rules')
        d.region.push(has('booktabs rules', String.raw`\\toprule`))
      }
      if (yes(f.computed)) {
        d.packages.push(['xfp', ''])
        d.hints.push('a calculated value (average, sum) is computed by LaTeX from the cell values with \\fpeval{...} (xfp), never a number worked out by hand')
        d.region.push(has('a value computed in LaTeX', String.raw`\\fpeval|\\inteval|\\pgfmathparse|\\FPeval|\\numexpr`))
      }
      if (yes(f.valueColors)) {
        d.packages.push(['xcolor', 'table'])
        d.hints.push(
          'value-dependent cell colours: one macro that picks the colour from its argument with thresholds (\\ifdim #1pt<30pt \\cellcolor{..}\\else ...\\fi) and prints the value, used in every value cell'
        )
        d.region.push(has('cells coloured by value', String.raw`\\cellcolor`))
      }
      if (h === 'none') d.region.push(lacks('no horizontal rules', HRULES))
      if (h === 'all') d.region.push(has('horizontal rules', String.raw`\\hline`))
      captioned(f, d)
      return d
    },
  },

  figure: {
    // side-by-side or grid images share one float: a planner check counting
    // figure environments (one per image) contradicts the layout
    owns: (c, f) => c.kind === 'env_count' && /^figure\*?$/.test(String(c.params?.name)) && ['side-by-side', 'grid'].includes(oneOf(f.layout, ['single', 'side-by-side', 'grid']) ?? ''),
    slots: 'images (how many), layout ("single"|"side-by-side"|"grid"), subCaptions (true), caption (true), label',
    derive(f) {
      const d = empty()
      const images = int(f.images)
      if (images) {
        d.packages.push(['graphicx', ''])
        d.hints.push(
          'every image is a real \\includegraphics; when the project has no image file for it use example-image-a, example-image-b, example-image-c (shipped with TeX Live), never a box, rule or drawing as a stand-in, and never the draft option'
        )
        d.region.push(atLeast(`${images} image(s)`, String.raw`\\includegraphics`, images))
      }
      const layout = oneOf(f.layout, ['single', 'side-by-side', 'grid'])
      if (layout && layout !== 'single') {
        if (images && images > 1) {
          // necessary for any side-by-side arrangement: two images in one environment
          const inOne = String.raw`\\begin\{(figure\*?|center)\}(?:(?!\\end\{\1\})[\s\S])*?\\includegraphics(?:(?!\\end\{\1\})[\s\S])*?\\includegraphics`
          need(d, 'region', has('the images share one figure', inOne), 'float')
        }
        if (yes(f.subCaptions)) {
          d.packages.push(['subcaption', ''])
          need(
            d,
            'hints',
            'images with their own captions are subfigure environments (subcaption), each with \\includegraphics and a \\caption holding all the caption text the request gives for that image (title and description), inside one figure',
            'subfigure'
          )
          need(d, 'region', has('sub-figures with captions', String.raw`\\begin\{subfigure\}|\\subcaptionbox`), 'subfigure')
        } else need(d, 'hints', 'images side by side in one figure: minipages or \\includegraphics separated by \\hfill, widths summing below \\linewidth', 'float')
      }
      captioned(f, d)
      return d
    },
  },

  'page-style': {
    slots:
      'header, footer (same on every page), oddHeader, evenHeader, oddFooter, evenFooter: the text as it must read in the PDF, only when the request gives it literally (leave out text LaTeX generates, such as section names or page numbers); oddEven (true when odd and even pages differ in any way), timestamp (true when a date and time is shown), alternatingBackground (true when odd and even pages have different background colours)',
    derive(f) {
      const d = empty()
      const parts = {
        header: [null, 'head'],
        footer: [null, 'foot'],
        oddHeader: ['odd', 'head'],
        evenHeader: ['even', 'head'],
        oddFooter: ['odd', 'foot'],
        evenFooter: ['even', 'foot'],
      }
      const given = Object.entries(parts).filter(([k]) => text(f[k]))
      if (yes(f.timestamp)) {
        d.packages.push(['datetime2', ''])
        d.hints.push('a timestamp is the date and the time: \\DTMnow (datetime2), not \\today alone')
        d.project.push(has('a time is shown', String.raw`\\DTMnow|\\DTMcurrenttime|\\currenttime|\\xxivtime`))
      }
      if (yes(f.alternatingBackground)) {
        d.hints.push(
          'odd/even page backgrounds: \\AddToHook{shipout/background}{\\put(0,0){\\makebox(0,0)[lb]{\\color{...}\\rule{\\paperwidth}{\\paperheight}}}} choosing the colour with \\ifodd\\value{page}, and a text colour that stays readable on each (a positive-height rule from the bottom-left corner)'
        )
        d.packages.push(['xcolor', ''])
      }
      const oddEven = yes(f.oddEven) || given.some(([, [parity]]) => parity)
      if (!given.length && !oddEven && !yes(f.timestamp)) return d
      d.packages.push(['fancyhdr', ''])
      d.hints.push(
        'headers and footers with fancyhdr: \\pagestyle{fancy}, \\fancyhf{}, then \\fancyhead[..]{..} / \\fancyfoot[..]{..} with positions L, C, R; the current section title is \\leftmark (set by \\section through \\sectionmark)'
      )
      d.project.push(has('fancyhdr page style', String.raw`\\pagestyle\{fancy\}`))
      if (oddEven) {
        d.classOptions.push('twoside')
        d.hints.push('different odd/even pages use the selectors O and E (\\fancyhead[LE,RO]{..}); code adds the twoside class option they need')
      }
      for (const [k, [parity]] of given) {
        const t = text(f[k])
        d.project.push({ text: `"${t}" in the ${k}`, kind: 'pdf_text_on_page', params: { text: t, ...(parity ? { parity } : {}) } })
      }
      return d
    },
  },

  list: {
    slots: 'type ("itemize"|"enumerate"|"description"), depth (nesting levels), labelStyle (custom labels, true)',
    derive(f) {
      const d = empty()
      // "kind" is taken: it names the feature itself
      const kind = oneOf(f.type, ['itemize', 'enumerate', 'description'])
      const depth = int(f.depth)
      if (kind) d.region.push({ text: `${kind} list${depth ? ` nested ${depth} levels` : ''}`, kind: 'env_count', params: { name: kind, min: depth ?? 1 } })
      if (depth && depth > 1) d.hints.push('nested lists are list environments inside \\item, one level per environment')
      if (yes(f.labelStyle)) {
        d.packages.push(['enumitem', ''])
        d.hints.push('custom item labels with enumitem: \\begin{enumerate}[label=...]')
      }
      return d
    },
  },

  'text-style': {
    slots: 'fontFamily (a font the request names), color (true when text is coloured)',
    derive(f) {
      const d = empty()
      const family = text(f.fontFamily)
      if (family) {
        d.hints.push(
          'fonts under pdflatex come from packages: Times → newtxtext,newtxmath; Helvetica/Arial → helvet with \\renewcommand{\\familydefault}{\\sfdefault}; Palatino → newpxtext; Calibri → carlito. \\setmainfont (fontspec) only under xelatex/lualatex'
        )
        d.project.push({ text: `uses the ${family} font`, kind: 'pdf_font', params: { family } })
      }
      if (yes(f.color)) {
        d.packages.push(['xcolor', ''])
        d.hints.push('coloured text with xcolor: \\textcolor{name}{..}, \\definecolor for custom colours')
      }
      return d
    },
  },

  links: {
    slots: 'clickable (true when references, citations or URLs must be clickable or "linked")',
    derive(f) {
      const d = empty()
      if (!yes(f.clickable)) return d
      d.packages.push(['hyperref', ''])
      d.hints.push('clickable references, citations and URLs come from hyperref (loaded last); \\ref, \\cite and \\url become links on their own')
      d.project.push({ text: 'hyperref is loaded', kind: 'package_loaded', params: { name: 'hyperref' } })
      return d
    },
  },

  math: {
    slots: 'numbered (true), aligned (multi-line, true)',
    derive(f) {
      const d = empty()
      d.packages.push(['amsmath', ''])
      d.region.push(atLeast('has displayed math', String.raw`\\begin\{(?:equation|align|alignat|flalign|gather|multline)\*?\}|\\\[`, 1))
      if (yes(f.aligned)) {
        d.hints.push('aligned multi-line equations with align (amsmath), & at the alignment point')
        d.region.push(has('aligned equations', String.raw`\\begin\{(?:align|aligned|alignat)\*?\}`))
      }
      if (yes(f.numbered)) d.hints.push('numbered equations: equation/align (not the starred forms), \\label{eq:..}, referenced with \\eqref')
      return d
    },
  },

  'front-matter': {
    slots: 'title, abstract, toc, listOfFigures, listOfTables (true for each the request asks for)',
    derive(f) {
      const d = empty()
      const want = [
        ['title', 'a title', String.raw`\\maketitle|\\begin\{titlepage\}`],
        ['abstract', 'an abstract', String.raw`\\begin\{abstract\}`],
        ['toc', 'a table of contents', String.raw`\\tableofcontents`],
        ['listOfFigures', 'a list of figures', String.raw`\\listoffigures`],
        ['listOfTables', 'a list of tables', String.raw`\\listoftables`],
      ]
      for (const [slot, what, pattern] of want) if (yes(f[slot])) d.project.push(has(`has ${what}`, pattern))
      return d
    },
  },
}

// the domain-size experiment: core (the 8 above) and the larger vocabularies
// of planner/featureCatalog.js, each including the smaller ones
const EXTRA = extraFeatures({ empty, has, atLeast, int, yes, text, oneOf, need, crossColored })
const TIERS = ['core', 'essential', 'extended', 'large', 'full']
const ALL = { ...FEATURES, ...EXTRA }

// top: core + the 32 features the planner used most per run they were
// offered in (htn-20, htn-50, htn-100 on TeXpert Hard), from any tier
const TOP = [
  'sections', 'table-detail', 'cross-references', 'caption-format', 'tikz-diagram', 'appendix', 'bibliography', 'heading-format',
  'page-breaks', 'footnotes', 'float-placement', 'table-width', 'document-class', 'font-size', 'page-numbering', 'hyperref-setup',
  'conditional', 'page-layout', 'table-rules', 'theorem', 'urls', 'custom-colors', 'macros', 'plot',
  'columns', 'equation-numbering', 'bibliography-filter', 'page-background', 'per-page-counters', 'spanning-float', 'text-decoration', 'title-page',
]

/**
 * The vocabulary of a domain tier, or of the top pick.
 * @param {string} [tier]
 * @returns {Record<string, FeatureDef>}
 */
export function featuresOf(tier = 'core') {
  if (tier === 'top') return { ...FEATURES, ...Object.fromEntries(TOP.map(k => [k, EXTRA[k]])) }
  const max = TIERS.indexOf(tier)
  if (max < 0) throw new Error(`unknown feature tier ${tier}`)
  return { ...FEATURES, ...Object.fromEntries(Object.entries(EXTRA).filter(([, d]) => TIERS.indexOf(d.tier ?? 'full') <= max)) }
}

/**
 * The planner prompt's description of the vocabulary.
 * @param {string} [tier]
 */
export function featuresPrompt(tier = 'core') {
  const features = featuresOf(tier)
  return `Features ("features" on an order): when the region builds one of these, describe it with the slots the request fixes; omit a slot the request does not fix (never guess one). Code derives the packages, the LaTeX construct to use and the checks from the slots: do not repeat them as tasks or checks.
${Object.entries(features)
  .map(([kind, def]) => `- {"kind": "${kind}", ...}: ${def.slots}`)
  .join('\n')}`
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty']

/**
 * The feature without the numeric slots the request does not back: a number
 * (rows, cols, count ...) that appears in the request neither as digits nor
 * as a word derives no check or hint. 1 is always kept ("a table"), and
 * rows may be one more than the request's number (the header row).
 *
 * @param {Record<string, any>} raw
 * @param {string} request
 * @returns {{feature: Record<string, any>, dropped: string[]}}
 */
export function backedSlots(raw, request) {
  const text = request.toLowerCase()
  const said = n => new RegExp(`(?<![\\d.])${n}(?!\\d|\\.\\d)`).test(text) || (n <= 20 && new RegExp(`\\b${NUMBER_WORDS[n]}\\b`).test(text))
  const feature = { ...raw }
  const dropped = []
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'kind' || !(typeof v === 'number' || (typeof v === 'string' && /^\d+$/.test(v)))) continue
    const n = Number(v)
    if (n <= 1 || said(n) || (k === 'rows' && said(n - 1))) continue
    delete feature[k]
    dropped.push(`${raw.kind}.${k}=${n}`)
  }
  return { feature, dropped }
}

/**
 * Apply the features of the bound orders to a plan: region checks and hints
 * on each order, project checks and HTN tasks (use-package,
 * use-class-option) on the plan, package options merged. Mutates both.
 *
 * @param {{tasks: string[][], checks: any[], packageOptions: Record<string, string>}} plan
 * @param {Array<{id: string, checks: any[], features?: any[], hints?: string[]}>} orders
 * @param {string} [tier] the domain tier (featuresOf); features outside it are dropped
 * @param {string} [request] the user's request: numeric slots it does not back are dropped (backedSlots)
 * @returns {{dropped: string[], conflicts: string[]}} the dropped slots, "order.kind.slot=n", and
 *   the hints and checks dropped because they require a construct that
 *   cannot compile where the order puts the feature, "order.kind: construct in container"
 */
export function applyFeatures(plan, orders, tier = 'core', request = null) {
  const features = featuresOf(tier)
  const tasks = []
  const seen = new Set()
  const task = (...t) => {
    const k = t.join(' ')
    if (!seen.has(k)) {
      seen.add(k)
      tasks.push(t)
    }
  }
  const dropped = []
  const conflicts = []
  // columns for the whole document hold every order's content
  const allInColumns = orders.some(o => (o.features ?? []).some(f => f?.kind === 'columns' && yes(f.wholeDocument)))
  for (const o of orders) {
    o.hints = []
    const raw = (o.features ?? []).filter(f => f && typeof f === 'object' && features[f.kind])
    // the planner's own checks a feature owns go first, judged on the feature
    // as written: dropping a guessed slot also drops the check it replaced
    o.checks = o.checks.filter(c => !raw.some(f => features[f.kind].owns?.(c, f)))
    o.features = raw
      .map(f => {
        if (request == null) return f
        const b = backedSlots(f, request)
        dropped.push(...b.dropped.map(d => `${o.id}.${d}`))
        return b.feature
      })
    // where the order puts each feature's content, as its features say:
    // cellContents puts figures, lists and math in the table's cells, a
    // multipage table makes those cells longtable cells
    const inCells = new Set(o.features.flatMap(f => (Array.isArray(f.cellContents) ? f.cellContents.map(c => CELL_CONTENT[c]).filter(Boolean) : [])))
    const cells = o.features.some(f => yes(f.multipage) || yes(f.oddEvenHeader)) ? 'longtable cell' : 'cell'
    // columns for part of the document may or may not hold this content: unknown
    const base = allInColumns ? 'columns' : null
    for (const raw of o.features) {
      const def = features[raw.kind]
      const d = def.derive(raw, o.features)
      // a hint or check requiring a construct that cannot compile there is
      // dropped, and the placement rule's way to build it is shown instead
      for (const n of d.needs ?? []) {
        const where = n.inCells || inCells.has(raw.kind) ? cells : base
        const a = where ? allowedIn(n.construct, where) : { ok: true }
        if (a.ok) continue
        d.hints = d.hints.filter(h => h !== n.item)
        d.region = d.region.filter(c => c !== n.item)
        const c = `${o.id}.${raw.kind}: ${n.construct} in ${where}`
        if (!conflicts.includes(c)) conflicts.push(c)
        if (a.rule && !d.hints.includes(a.rule.instead)) d.hints.push(a.rule.instead)
      }
      o.checks.push(...d.region)
      plan.checks.push(...d.project)
      for (const h of d.hints) if (!o.hints.includes(h)) o.hints.push(h)
      for (const [name, options] of d.packages) {
        if (options) {
          const have = (plan.packageOptions[name] ?? '').split(',').map(s => s.trim()).filter(Boolean)
          plan.packageOptions[name] = [...new Set([...have, ...options.split(',')])].join(',')
        }
        task('use-package', name)
      }
      for (const opt of d.classOptions) task('use-class-option', opt)
    }
  }
  // packages and class options first, so the executor's text finds them
  plan.tasks = [...tasks, ...plan.tasks]
  return { dropped, conflicts }
}

/**
 * The order's features as the executor sees them: the slots, and how to
 * build them.
 *
 * @param {{features?: any[], hints?: string[]}} o
 */
export function renderFeatures(o) {
  const shown = (o.features ?? []).filter(f => f && ALL[f.kind])
  if (!shown.length) return ''
  const slots = f =>
    Object.entries(f)
      .filter(([k, v]) => k !== 'kind' && v != null && v !== false && v !== '')
      .map(([k, v]) => (v === true ? k : `${k}: ${JSON.stringify(v)}`))
      .join(', ')
  return [
    `Features (required):\n${shown.map(f => `- ${f.kind}: ${slots(f)}`).join('\n')}`,
    o.hints?.length ? `How to build them:\n${o.hints.map(h => `- ${h}`).join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n')
}
