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

  it('hybrid: htn with the planner naming the preamble itself', function () {
    const { hybrid, htn, orders } = STRATEGIES
    expect([hybrid.features, hybrid.taskNetwork, hybrid.proactiveDeps]).to.deep.equal([true, true, true])
    expect(hybrid.expand).to.equal(htn.expand)
    expect(hybrid.prompt.tasks).to.equal(htn.prompt.tasks)
    expect(hybrid.prompt.features).to.equal(htn.prompt.features)
    expect(hybrid.prompt.implied).to.include('Load packages in the preamble order yourself')
    expect([hybrid.plannerPreamble, htn.plannerPreamble]).to.deep.equal([true, undefined])
    // a hybrid per domain size: the hybrid's prompt, the htn-N domain
    const h50 = STRATEGIES['hybrid-50']
    expect([h50.plannerPreamble, h50.featureTier, h50.prompt.features, h50.prompt.implied]).to.deep.equal([true, 'extended', STRATEGIES['htn-50'].prompt.features, hybrid.prompt.implied])
    expect(htn.prompt.implied).to.include('do not write a preamble order only to load a package')
    expect(orders.prompt.implied).to.include('the "preamble" when new commands need a package')
  })

  it('htn and hybrid guess packages from the text; orders repairs what the compile reports', function () {
    expect(Object.fromEntries(Object.values(STRATEGIES).map(s => [s.name, [s.symbolicRepair, s.proactiveDeps, s.taskNetwork]]))).to.deep.equal({
      orders: [true, false, false],
      // htn, with the planner writing the preamble itself
      hybrid: [true, true, true],
      htn: [true, true, true],
      // the domain-size variants are htn with a larger feature vocabulary
      'htn-20': [true, true, true],
      'htn-40': [true, true, true],
      'htn-50': [true, true, true],
      'htn-75': [true, true, true],
      'htn-100': [true, true, true],
      'hybrid-20': [true, true, true],
      'hybrid-40': [true, true, true],
      'hybrid-50': [true, true, true],
      'hybrid-75': [true, true, true],
      'hybrid-100': [true, true, true],
    })
    expect(['htn-20', 'htn-40', 'htn-50', 'htn-75', 'htn-100'].map(n => STRATEGIES[n].featureTier)).to.deep.equal(['essential', 'top', 'extended', 'large', 'full'])
  })
})
