// @ts-check
import { expect } from 'chai'
import { summarise } from '../../../app/js/benchmark/runner/ResultWriter.js'

const row = judge => ({ difficulty: 'Hard', compile: { compileSuccess: true, errorCount: 0 }, latencyMs: 1, tokens: { input: 1, output: 1 }, judge })

describe('benchmark/ResultWriter summarise', function () {
  it('reports a judge outage instead of looking unjudged', function () {
    const s = /** @type {any} */ (summarise([row({ score: null, judgeFailed: true }), row({ score: null, judgeFailed: true })], {}))
    expect(s.totals).to.include({ judgeFailures: 2, judgeMeanScore: null })
  })

  it('averages numeric scores only', function () {
    const s = /** @type {any} */ (summarise([row({ score: 8 }), row({ score: null, judgeFailed: true })], {}))
    expect(s.totals).to.include({ judgeFailures: 1, judgeMeanScore: 8 })
  })
})
