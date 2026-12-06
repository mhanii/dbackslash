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

  it('hybrid: an ensure-dependencies after every write, the orders expansion otherwise', function () {
    const bound = { orders: [{ id: 'w1', isNew: false }, { id: 'w2', isNew: true }] }
    const plan = { orders: [{ id: 'w1', anchor: 'preamble' }, { id: 'w2', anchor: 'new' }], tasks: [['remove-file', 'old.tex']] }
    const out = STRATEGIES.hybrid.expand(/** @type {any} */ ({ plan, bound, files: [], paths: new Set() }))
    expect(out.ok && out.primitives.map(p => `${p.name} ${p.args.join(' ')}`)).to.deep.equal([
      'delete-file old.tex',
      'write-region w1',
      'ensure-dependencies w1',
      'write-new-file w2',
      'ensure-dependencies w2',
    ])
    expect(STRATEGIES.hybrid.features).to.equal(undefined)
    expect(STRATEGIES.hybrid.prompt.implied).to.equal(STRATEGIES.orders.prompt.implied)
  })

  it('htn and hybrid guess packages from the text; orders repairs what the compile reports', function () {
    expect(Object.fromEntries(Object.values(STRATEGIES).map(s => [s.name, [s.symbolicRepair, s.proactiveDeps, s.taskNetwork]]))).to.deep.equal({
      orders: [true, false, false],
      // orders' planning, htn's package fallback, no task network
      hybrid: [true, true, false],
      htn: [true, true, true],
      // the domain-size variants are htn with a larger feature vocabulary
      'htn-20': [true, true, true],
      'htn-50': [true, true, true],
      'htn-100': [true, true, true],
    })
    expect(['htn-20', 'htn-50', 'htn-100'].map(n => STRATEGIES[n].featureTier)).to.deep.equal(['essential', 'extended', 'full'])
  })
})
