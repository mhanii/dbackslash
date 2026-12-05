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
    expect(o.checks[0].params).to.deep.equal({ rows: 15, cols: 10, any: true })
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
})
