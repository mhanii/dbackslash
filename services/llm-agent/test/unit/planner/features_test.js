// @ts-check
import { expect } from 'chai'
import { describeFeatures, expandFeatures, FEATURES } from '../../../app/js/planner/features.js'

describe('planner/features', function () {
  it('every feature is data the prompt and the expansion can read', function () {
    expect(new Set(FEATURES.map(f => f.kind)).size).to.equal(FEATURES.length)
    for (const f of FEATURES) {
      for (const [name, slot] of Object.entries(f.slots ?? {})) expect(typeof slot === 'string' ? slot : slot.is, `${f.kind}.${name}`).to.be.a('string').and.not.empty
      // every slot set: nothing throws, and packages parse
      for (const t of expandFeatures([{ kind: f.kind, ...Object.fromEntries(Object.keys(f.slots ?? {}).map(s => [s, true])) }]).tasks) expect(t.args[0]).to.match(/^[\w-]+$/)
    }
  })

  it('describes the first n', function () {
    expect(describeFeatures(8).split('\n')).to.have.lengthOf(8)
    expect(describeFeatures(8)).to.include('"table"').and.not.include('"plot"')
    expect(describeFeatures(50)).to.include('"plot"')
    // a fact the planner decides with, not only the executor
    expect(describeFeatures(8)).to.match(/"figure", \.\.\.\}: images\. Slots: images/)
    // placeholder images are the benchmark's business (agents/registry.js), never a feature's
    expect(describeFeatures(50) + JSON.stringify(expandFeatures([{ kind: 'figure', images: 2 }]))).to.not.include('example-image')
  })

  it('brings the packages, class options and advice of a feature and its used slots', function () {
    const { how, tasks } = expandFeatures([
      { kind: 'table', rows: 3, rowColors: true, mergedCells: false },
      { kind: 'page-style', oddEven: 'true' },
    ])
    expect(tasks).to.deep.equal([
      { name: 'use-class-option', args: ['twoside'] },
      { name: 'use-package', args: ['xcolor', 'table'] },
      { name: 'use-package', args: ['fancyhdr', ''] },
    ])
    expect(how.join()).to.include('\\rowcolors').and.not.include('\\multirow')
  })

  it('ignores kinds and slots that do not exist', function () {
    expect(expandFeatures([{ kind: 'nope', a: 1 }, { kind: 'math', nope: true }, {}])).to.deep.equal({ how: [], tasks: [{ name: 'use-package', args: ['amsmath', ''] }] })
  })
})
