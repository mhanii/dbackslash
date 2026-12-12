// @ts-check
import { expect } from 'chai'
import { latexFeatures } from '../../../app/js/tools/latex_features.js'
import { describeFeatures, FEATURES } from '../../../app/js/planner/features.js'

describe('tools/latex_features', function () {
  it('gives the catalog the htn planner reads when no feature is named', async function () {
    expect(await latexFeatures({})).to.equal(describeFeatures(FEATURES.length))
  })

  it('gives the advice and packages the htn writers and code get', async function () {
    const out = /** @type {any} */ (await latexFeatures({ features: [{ kind: 'page-x-of-y', slots: [{ name: 'where', value: 'footer' }] }, { kind: 'no-such' }] }))
    expect(out.how.join(' ')).to.include('LastPage')
    expect(out.packages).to.include('lastpage')
    expect(out.unknown).to.deep.equal(['no-such'])
  })
})
