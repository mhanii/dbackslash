// @ts-check
import { expect } from 'chai'
import { isEmptyDocument, wholeFilePlan } from '../../../app/js/planner/plan.js'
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
  })

  it('tells a document with no text yet from one that has text', function () {
    const draftOf = files => new Draft(/** @type {any} */ (makeCtx()), files.map(([path, content], i) => ({ path, docId: String(i), content })))
    expect(isEmptyDocument(draftOf([['main.tex', '\\documentclass{article}\n\\begin{document}\n% to do\n\\end{document}']]))).to.equal(true)
    expect(isEmptyDocument(draftOf([['main.tex', '\\documentclass{article}\n\\begin{document}\nHello.\n\\end{document}']]))).to.equal(false)
    expect(isEmptyDocument(draftOf([['main.tex', '\\documentclass{article}\n\\begin{document}\n\\end{document}'], ['a.tex', 'x']]))).to.equal(false)
  })
})
