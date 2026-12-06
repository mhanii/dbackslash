// @ts-check
import { expect } from 'chai'
import { STRATEGIES } from '../../../app/js/planner/strategies.js'

describe('planner/strategies', function () {
  it('orders: a rename also updates the references to the file', function () {
    const out = STRATEGIES.orders.expand(/** @type {any} */ ({ plan: { orders: [], tasks: [['rename-file', 'a.tex', 'b.tex']] }, bound: { orders: [] }, files: [], paths: new Set() }))
    expect(out).to.deep.equal({
      ok: true,
      primitives: [
        { name: 'move-file', args: ['a.tex', 'b.tex'], via: [] },
        { name: 'update-references', args: ['a.tex', 'b.tex'], via: [] },
      ],
    })
  })

  it('only htn guesses packages from the text; orders repairs what the compile reports', function () {
    expect(Object.fromEntries(Object.values(STRATEGIES).map(s => [s.name, [s.symbolicRepair, s.proactiveDeps, s.taskNetwork]]))).to.deep.equal({
      orders: [true, false, false],
      htn: [true, true, true],
      // the domain-size variants are htn with a larger feature vocabulary
      'htn-20': [true, true, true],
      'htn-40': [true, true, true],
      'htn-50': [true, true, true],
      'htn-75': [true, true, true],
      'htn-100': [true, true, true],
    })
    expect(['htn-20', 'htn-40', 'htn-50', 'htn-75', 'htn-100'].map(n => STRATEGIES[n].featureTier)).to.deep.equal(['essential', 'top', 'extended', 'large', 'full'])
  })
})
