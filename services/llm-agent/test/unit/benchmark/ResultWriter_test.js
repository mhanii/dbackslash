// @ts-check
import { expect } from 'chai'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ResultWriter, summarise } from '../../../app/js/benchmark/runner/ResultWriter.js'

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

describe('benchmark/ResultWriter', function () {
  it('never writes over a run that is saved', async function () {
    const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'runs-')), 'a.jsonl')
    const writer = new ResultWriter({ outputPath })
    writer.write(row({ score: 8 }))
    await writer.finalize({})
    const saved = fs.readFileSync(outputPath, 'utf8')
    expect(JSON.parse(saved).judge.score).to.equal(8)
    expect(() => new ResultWriter({ outputPath })).to.throw('EEXIST')
    expect(fs.readFileSync(outputPath, 'utf8')).to.equal(saved)
  })
})
