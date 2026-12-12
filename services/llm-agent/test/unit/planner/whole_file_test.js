// @ts-check
import { expect } from 'chai'
import { wholeFilePlan } from '../../../app/js/planner/plan.js'
import { Draft } from '../../../app/js/planner/draft.js'
import { makeCtx } from '../tools/helpers.js'

describe('planner/wholeFilePlan', function () {
  it('orders the whole root file, with the request as its only item', function () {
    const ctx = /** @type {any} */ (makeCtx())
    ctx.context.files = [{ path: 'main.tex', docId: 'd' }]
    const draft = new Draft(ctx, [{ path: 'main.tex', docId: 'd', content: '\\documentclass{article}\n\\begin{document}\n\\end{document}' }])
    const { plan, error } = wholeFilePlan('A table of 3 rows.', draft)
    expect(error).to.equal(undefined)
    expect(plan.orders).to.have.length(1)
    expect(plan.orders[0]).to.include({ id: 'w1', path: 'main.tex', anchor: 'file' })
    expect(plan.orders[0].items).to.deep.equal(['A table of 3 rows.'])
    expect(plan.actions.map(a => a.name)).to.include('write')
    // no planner names features, so the writer gets the advice of all of them
    expect(plan.orders[0].how.join(' ')).to.include('longtable').and.include('twoside')
  })
})
