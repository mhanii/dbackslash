// @ts-check
import { expect } from 'chai'
import { FEATURES, applyFeatures, featuresPrompt, renderFeatures } from '../../../app/js/planner/features.js'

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
})
