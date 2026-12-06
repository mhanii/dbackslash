// @ts-check
import { expect } from 'chai'
import { FEATURES, applyFeatures, backedSlots, featuresOf, featuresPrompt, renderFeatures } from '../../../app/js/planner/features.js'
import { toRegExp } from '../../../app/js/requirements/checkers.js'

const plan = (over = {}) => ({ tasks: [['edit', 'w1']], checks: [], packageOptions: {}, ...over })
const order = features => ({ id: 'w1', checks: [], features })

describe('planner/features', function () {
  it('turns a table into package tasks, hints and region checks', function () {
    const p = plan({ packageOptions: { xcolor: 'dvipsnames' } })
    const o = order([{ kind: 'table', rows: 15, cols: 10, multipage: true, repeatHeader: true, rowColors: true, horizontalRules: 'booktabs' }])
    applyFeatures(p, [o])
    expect(p.tasks).to.deep.equal([['use-package', 'longtable'], ['use-package', 'xcolor'], ['use-package', 'booktabs'], ['edit', 'w1']])
    expect(p.packageOptions.xcolor).to.equal('dvipsnames,table') // merged, not overwritten
    expect(o.checks.map(c => c.kind)).to.deep.equal(['table_dims', 'source_regex', 'source_regex', 'source_regex', 'source_regex'])
    expect(o.checks[0].params).to.deep.equal({ rows: 15, exact: true, cols: 10, any: true })
    expect(o.hints.join(' ')).to.include('longtable').and.include('\\rowcolors')
  })

  it('odd/even headers need twoside and are checked on pages of that parity', function () {
    const p = plan()
    applyFeatures(p, [order([{ kind: 'page-style', oddHeader: 'Draft', evenHeader: 'Report' }])])
    expect(p.tasks.slice(0, 2)).to.deep.equal([['use-package', 'fancyhdr'], ['use-class-option', 'twoside']])
    expect(p.checks.filter(c => c.kind === 'pdf_text_on_page').map(c => c.params)).to.deep.equal([
      { text: 'Draft', parity: 'odd' },
      { text: 'Report', parity: 'even' },
    ])
  })

  it('ignores unknown kinds, malformed slots and slots the request did not fix', function () {
    const p = plan()
    const o = order([{ kind: 'spaceship' }, null, { kind: 'table', rows: 'many', multipage: 'no' }, { kind: 'page-style' }])
    applyFeatures(p, [o])
    expect(p.tasks).to.deep.equal([['edit', 'w1']])
    expect(o.checks).to.deep.equal([])
    expect(p.checks).to.deep.equal([])
  })

  it('shows the executor the slots and how to build them; the planner every kind', function () {
    const o = order([{ kind: 'figure', images: 3, layout: 'side-by-side', subCaptions: true, caption: true }])
    applyFeatures(plan(), [o])
    const shown = renderFeatures(o)
    expect(shown).to.include('- figure: images: 3, layout: "side-by-side", subCaptions, caption')
    expect(shown).to.include('example-image-a')
    expect(renderFeatures(order([]))).to.equal('')
    for (const kind of Object.keys(FEATURES)) expect(featuresPrompt()).to.include(`"kind": "${kind}"`)
  })

  it('checks a list by its type slot, and accepts every displayed-math environment', function () {
    const p = plan()
    const o = order([{ kind: 'list', type: 'enumerate', depth: 3 }, { kind: 'math' }])
    applyFeatures(p, [o])
    expect(o.checks[0]).to.deep.include({ kind: 'env_count', params: { name: 'enumerate', min: 3 } })
    const display = new RegExp(o.checks[1].params.pattern)
    for (const env of ['equation', 'align*', 'alignat', 'flalign*', 'gather', 'multline']) expect(display.test(`\\begin{${env}}`), env).to.equal(true)
    expect(featuresPrompt()).to.include('type ("itemize"')
  })

  it('derives the slots behind the low TeXpert scores', function () {
    const o = order([
      { kind: 'table', computed: true, valueColors: true },
      { kind: 'page-style', oddEven: true, timestamp: true, alternatingBackground: true },
      { kind: 'links', clickable: true },
    ])
    const p = plan()
    applyFeatures(p, [o])
    expect(p.tasks.map(t => t.join(' '))).to.include.members(['use-package xfp', 'use-package datetime2', 'use-package hyperref', 'use-package fancyhdr', 'use-class-option twoside'])
    expect(p.packageOptions).to.deep.include({ xcolor: 'table' })
    const computed = new RegExp(o.checks.find(c => c.text === 'a value computed in LaTeX').params.pattern)
    expect(computed.test('\\fpeval{(1+2)/2}')).to.equal(true)
    expect(p.checks.map(c => c.kind)).to.include.members(['package_loaded', 'source_regex'])
    expect(o.hints.join(' ')).to.include('\\DTMnow').and.include('shipout/background')
  })

  it('a feature owns its construct: contradicting planner checks give way to its own', function () {
    const t = order([{ kind: 'table', rows: 10, cols: 3 }])
    t.checks.push({ kind: 'table_dims', params: { rows: 10, cols: 3 }, text: 'table has 10 rows' }, { kind: 'source_contains', params: { text: '\\cite' }, text: 'citations' })
    applyFeatures(plan(), [t])
    expect(t.checks.filter(c => c.kind === 'table_dims').map(c => c.params)).to.deep.equal([{ rows: 10, exact: true, cols: 3, any: true }])
    expect(t.checks.some(c => c.kind === 'source_contains')).to.equal(true)

    // "a 2x2 grid of figures" is one float, not four
    const g = order([{ kind: 'figure', images: 4, layout: 'grid', caption: true }])
    g.checks.push({ kind: 'env_count', params: { name: 'figure', equals: 4 }, text: 'Four figures' })
    applyFeatures(plan(), [g])
    expect(g.checks.some(c => c.kind === 'env_count')).to.equal(false)
    const grid = new RegExp(g.checks.find(c => c.text === 'the images share one figure').params.pattern)
    expect(grid.test('\\begin{figure}\\includegraphics{a}\\hfill\\includegraphics{b}\\end{figure}')).to.equal(true)
    expect(grid.test('\\begin{figure}\\includegraphics{a}\\end{figure}\\begin{figure}\\includegraphics{b}\\end{figure}')).to.equal(false)

    // a single image per figure keeps the planner's count
    const one = order([{ kind: 'figure', images: 1, layout: 'single' }])
    one.checks.push({ kind: 'env_count', params: { name: 'figure', equals: 1 }, text: 'one figure' })
    applyFeatures(plan(), [one])
    expect(one.checks.some(c => c.kind === 'env_count')).to.equal(true)
  })

  it('keeps the dimension checks of every table in an order, and drops only the planner\'s own', function () {
    const o = order([{ kind: 'table', rows: 3, cols: 2 }, { kind: 'table', rows: 5, cols: 4 }])
    o.checks.push({ kind: 'table_dims', params: { rows: 9, cols: 9 }, text: 'planner guess' })
    applyFeatures(plan(), [o])
    const dims = o.checks.filter(c => c.kind === 'table_dims').map(c => [c.params.rows, c.params.cols])
    expect(dims).to.deep.equal([[3, 2], [5, 4]])
  })

  describe('domain tiers', function () {
    // slots a planner could plausibly fill, for every feature
    const SLOTS = {
      rows: 4, cols: 3, count: 3, depth: 2, level: 'subsection', envs: ['theorem', 'proof'], names: ['R', 'mybox'], language: 'python',
      lineNumbers: true, labelStyle: true, color: true, clickable: true, numbered: true, aligned: true, title: true, toc: true,
      clever: true, pageRefs: true, bibStyle: 'ieee', landscape: true, wholeDocument: true, headerRow: true, columnColors: true,
      cellContents: ['figures', 'lists', 'math'], legend: true, axisLabels: true, style: 'roman', none: true, class: 'report',
      options: ['twoside'], name: 'Spanish', where: 'here', text: 'DRAFT', fontFamily: 'Times', caption: true, label: 'tab:x',
    }

    it('has 8, 20, 50, 75 and 100 features, each tier containing the smaller ones', function () {
      const sizes = ['core', 'essential', 'extended', 'large', 'full'].map(t => Object.keys(featuresOf(t)))
      expect(sizes.map(s => s.length)).to.deep.equal([8, 20, 50, 75, 100])
      for (let i = 1; i < sizes.length; i++) expect(sizes[i]).to.include.members(sizes[i - 1])
      expect(featuresPrompt('core')).to.equal(featuresPrompt())
      expect(featuresPrompt('full')).to.include('"kind": "subequations"')
    })

    it('a biblatex bibliography loads biblatex in code (from benchmark runs)', function () {
      // 40F05998: \printbibliography with nothing loading biblatex, so code wrote BibTeX commands
      const p = plan()
      applyFeatures(p, [order([{ kind: 'bibliography', style: 'biblatex' }])], 'essential')
      expect(p.tasks).to.deep.include(['use-package', 'biblatex'])
      const q = plan()
      applyFeatures(q, [order([{ kind: 'bibliography', style: 'bibtex' }])], 'essential')
      expect(q.tasks).to.not.deep.include(['use-package', 'biblatex'])
      // the requested style becomes biblatex's style option
      const r = plan()
      applyFeatures(r, [order([{ kind: 'bibliography', style: 'biblatex', bibStyle: 'authoryear' }])], 'essential')
      expect(r.packageOptions.biblatex).to.equal('style=authoryear')
    })

    it('drops hints and checks whose construct cannot compile where the order puts it (from benchmark runs)', function () {
      // A6F96BAB: figures with captions in a multipage table's cells; the
      // figure feature asked for one float with sub-figures, which cannot
      // compile in longtable cells, and table-detail for \\captionof, which neither can
      const p = plan()
      const o = order([
        { kind: 'table', rows: 2, cols: 6, multipage: true },
        { kind: 'table-detail', cellContents: ['figures'] },
        { kind: 'figure', images: 12, layout: 'grid', subCaptions: true, caption: true },
      ])
      const { conflicts } = applyFeatures(p, [o], 'top')
      expect(conflicts).to.deep.equal([
        'w1.table-detail: captionof in longtable cell',
        'w1.figure: float in longtable cell',
        'w1.figure: subfigure in longtable cell',
        'w1.figure: caption in longtable cell',
      ])
      const texts = o.checks.map(c => c.text)
      expect(texts).to.not.include.members(['the images share one figure', 'sub-figures with captions', 'has a \\caption'])
      expect(texts).to.include('images inside table cells')
      expect(o.hints.join('\n')).to.include('\\refstepcounter{figure}').and.not.include('subfigure environments').and.not.include('\\captionof{figure}{..} (caption package)')
      // in an ordinary tabular, \\captionof compiles: only the float goes
      const q = order([{ kind: 'table', rows: 2, cols: 2 }, { kind: 'table-detail', cellContents: ['figures'] }, { kind: 'figure', images: 4, layout: 'grid', caption: true }])
      expect(applyFeatures(plan(), [q], 'top').conflicts).to.deep.equal(['w1.figure: float in cell', 'w1.figure: caption in cell'])
      expect(q.hints.join('\n')).to.include('\\captionof{figure}{..} (caption package)')
      // a figure on its own keeps its float and sub-figures
      const r = order([{ kind: 'figure', images: 2, layout: 'side-by-side', subCaptions: true, caption: true }])
      expect(applyFeatures(plan(), [r], 'top').conflicts).to.deep.equal([])
      expect(r.checks.map(c => c.text)).to.include.members(['the images share one figure', 'sub-figures with captions'])
    })

    it('the top pick is core plus 32 known features', function () {
      const top = Object.keys(featuresOf('top'))
      expect(top).to.have.length(40)
      expect(top).to.include.members(Object.keys(featuresOf('core')))
      expect(top.every(k => featuresOf('full')[k])).to.equal(true)
      expect(featuresPrompt('top')).to.include('"kind": "page-breaks"')
    })

    it('every feature derives with valid check patterns', function () {
      for (const [kind, def] of Object.entries(featuresOf('full'))) {
        const d = def.derive({ kind, ...SLOTS })
        for (const c of [...d.region, ...d.project]) {
          expect(c.text, kind).to.be.a('string').and.not.empty
          if (c.params?.pattern) expect(() => toRegExp(c.params.pattern), `${kind}: ${c.params.pattern}`).not.to.throw()
        }
        for (const [name] of d.packages) expect(name, kind).to.match(/^[\w-]+$/)
      }
    })

    it('derives no check from a number the request does not give (from benchmark runs)', function () {
      // EB5256AD: no row count in the request, the planner set rows 5 and a hard check followed
      const req = 'include a table that spans multiple pages, where each table cell contains bulleted lists'
      const o = order([{ kind: 'table', rows: 5, cols: 4, caption: true }])
      const { dropped } = applyFeatures(plan(), [o], 'core', req)
      expect(dropped).to.deep.equal(['w1.table.rows=5', 'w1.table.cols=4'])
      expect(o.checks.filter(c => c.kind === 'table_dims')).to.have.length(0)
      // given as digits or words, or rows one more than the request (the header row)
      expect(backedSlots({ kind: 'table', rows: 11, cols: 3 }, 'a header and 10 data rows in three columns').dropped).to.deep.equal([])
      expect(backedSlots({ kind: 'table', rows: 2 }, 'version 2.5').dropped).to.deep.equal(['table.rows=2'])
      expect(backedSlots({ kind: 'table', cols: 2 }, 'a table of 20 rows').dropped).to.deep.equal(['table.cols=2'])
      // the planner's own table_dims for a guessed shape goes with the guess
      const o3 = { id: 'w1', checks: [{ kind: 'table_dims', params: { rows: 5, cols: 4 }, text: 'shape' }], features: [{ kind: 'table', rows: 5, cols: 4 }] }
      applyFeatures(plan(), [o3], 'core', req)
      expect(o3.checks.filter(c => c.kind === 'table_dims')).to.have.length(0)
      // no request: nothing dropped
      const o2 = order([{ kind: 'table', rows: 5, cols: 4 }])
      expect(applyFeatures(plan(), [o2]).dropped).to.deep.equal([])
    })

    it('drops features outside the tier', function () {
      const o = order([{ kind: 'theorem', envs: ['lemma'] }, { kind: 'list', type: 'itemize' }])
      applyFeatures(plan(), [o])
      expect(o.features.map(f => f.kind)).to.deep.equal(['list'])
      const o2 = order([{ kind: 'theorem', envs: ['lemma'] }])
      const p = plan()
      applyFeatures(p, [o2], 'essential')
      expect(o2.checks.map(c => c.text)).to.include('a lemma environment')
      expect(p.tasks).to.deep.include(['use-package', 'amsthm'])
    })

    it('asks for one construct when two slots paint over each other (from benchmark runs)', function () {
      // EB5256AD: \rowcolors hid the \columncolor the other feature asked for
      const both = order([{ kind: 'table', rowColors: true, mergedCells: true }, { kind: 'table-detail', columnColors: true, headerRow: true }])
      applyFeatures(plan(), [both], 'extended')
      const hints = both.hints.join('\n')
      expect(hints).to.include('\\ifodd\\rownum\\cellcolor').and.include('\\multirow{-2}')
      expect(hints).to.not.include('>{\\columncolor')
      expect(both.checks.map(c => c.text)).to.include('row and column colours both show').and.not.include('coloured columns')
      const check = new RegExp(both.checks.find(c => c.text === 'row and column colours both show').params.pattern)
      expect(check.test('\\rowcolors{1}{a}{b}\\begin{tabular}{>{\\columncolor{c}}l}')).to.equal(false)
      // two tables: the slots may be about different ones
      const two = order([{ kind: 'table', rowColors: true }, { kind: 'table' }, { kind: 'table-detail', columnColors: true }])
      applyFeatures(plan(), [two], 'extended')
      expect(two.checks.map(c => c.text)).to.include('rows are coloured').and.include('coloured columns')
      // one of them alone keeps its own construct
      const rows = order([{ kind: 'table', rowColors: true, mergedCells: true }])
      applyFeatures(plan(), [rows], 'extended')
      expect(rows.hints.join('\n')).to.include('\\rowcolors{<first row>}').and.include('\\multirow{-2}')
    })

    it('an odd/even table header is its own slot, built with a second longtable header (from benchmark runs)', function () {
      // 642CDF1D: the planner could only say it as an odd/even page header
      const p = plan()
      const o = order([{ kind: 'table', oddEvenHeader: true }])
      applyFeatures(p, [o], 'extended')
      expect(p.tasks.map(t => t.join(' '))).to.include.members(['use-package longtable', 'use-package etoolbox'])
      expect(p.tasks.map(t => t.join(' '))).to.not.include('use-class-option twoside')
      expect(o.hints.join('\n')).to.include('\\def\\endevenhead{\\LT@end@hd@ft\\LTevenhead}')
      const check = new RegExp(o.checks.find(c => c.text === 'the table has a header for even pages').params.pattern)
      expect(check.test('\\ifodd\\value{page}A\\else B\\fi\\\\ \\endhead')).to.equal(false)
      expect(check.test('B\\\\ \\endevenhead A\\\\ \\endhead')).to.equal(true)
    })

    it('table-detail checks images and lists inside the table, not elsewhere', function () {
      const d = featuresOf('essential')['table-detail'].derive({ cellContents: ['figures', 'lists'], columnColors: true })
      const [cols, imgs, lists] = d.region.map(c => toRegExp(c.params.pattern))
      const inside = '\\begin{tabular}{>{\\columncolor{a}}p{3cm}}\\includegraphics{x} & \\begin{itemize}\\item a\\end{itemize}\\\\\\end{tabular}'
      const outside = '\\begin{tabular}{ll}a & b\\end{tabular}\\includegraphics{x}\\begin{itemize}\\item a\\end{itemize}'
      expect([cols.test(inside), imgs.test(inside), lists.test(inside)]).to.deep.equal([true, true, true])
      expect([imgs.test(outside), lists.test(outside)]).to.deep.equal([false, false])
    })

    it('loads hyperref before cleveref, whichever feature comes first', function () {
      const p = plan()
      applyFeatures(p, [order([{ kind: 'cross-references', clever: true }, { kind: 'links', clickable: true }])], 'essential')
      const pkgs = p.tasks.filter(t => t[0] === 'use-package').map(t => t[1])
      expect(pkgs.indexOf('hyperref')).to.be.below(pkgs.indexOf('cleveref'))
    })

    it('checks nothing for defaults and inline quotes, which correct LaTeX writes many ways', function () {
      const all = featuresOf('full')
      expect(all.theorem.derive({ style: 'plain' }).project).to.have.length(0)
      expect(all['font-size'].derive({ base: '10pt' }).project).to.have.length(0)
      expect(all.quotes.derive({}).region).to.have.length(0)
      const [block] = all.quotes.derive({ display: true }).region.map(c => toRegExp(c.params.pattern))
      expect([block.test('\\begin{quote}x\\end{quote}'), block.test("``inline''")]).to.deep.equal([true, false])
    })

    it('accepts a boxed display in tcolorbox and fixed-width rules', function () {
      const all = featuresOf('full')
      const [boxed] = all['boxed-math'].derive({}).region.map(c => toRegExp(c.params.pattern))
      expect(['\\begin{tcolorbox}\\[ E=mc^2 \\]\\end{tcolorbox}', '$\\boxed{x}$', '\\fbox{$x$}'].map(x => boxed.test(x))).to.deep.equal([true, true, true])
      const [rule] = all['horizontal-rules'].derive({}).region.map(c => toRegExp(c.params.pattern))
      expect(['\\rule{8cm}{0.4pt}', '\\rule{\\linewidth}{1pt}', '\\hrulefill'].map(x => rule.test(x))).to.deep.equal([true, true, true])
      // an image placeholder box is not a rule
      expect(rule.test('\\rule{4cm}{3cm}')).to.equal(false)
    })

    it('accepts the starred and range forms of references and siunitx lists', function () {
      const all = featuresOf('extended')
      const re = (kind, slots) => all[kind].derive(slots).region.map(c => toRegExp(c.params.pattern))
      const [ref] = re('cross-references', {})
      expect(['\\ref*{fig:x}', '\\crefrange{a}{b}', '\\cpageref{a}'].map(x => ref.test(x))).to.deep.equal([true, true, true])
      const [units] = re('units', {})
      expect(units.test('\\SIlist{1;2;3}{\\metre}')).to.equal(true)
    })
  })
})
