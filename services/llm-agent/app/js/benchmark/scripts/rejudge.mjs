// Re-score the outputs of a benchmark run with the judge, N times, to
// separate judge noise from generation noise. Usage:
//   node app/js/benchmark/scripts/rejudge.mjs <rows.jsonl> <judge-model> [times]
import fs from 'node:fs'
import { providerFromEnv } from '../../providers/index.js'
import { JudgeEvaluator } from '../evaluator/JudgeEvaluator.js'

const [file, model, times = '2'] = process.argv.slice(2)
const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
const judge = new JudgeEvaluator({ provider: providerFromEnv(), model })
const out = []
for (let i = 0; i < rows.length; i += 8) {
  await Promise.all(
    rows.slice(i, i + 8).map(async r => {
      const scores = []
      for (let k = 0; k < Number(times); k++) {
        const j = await judge.evaluate({ task: { prompt: r.prompt, reference: r.reference }, output: r.output, compileResult: r.compile })
        scores.push(j.score)
      }
      out.push({ taskId: r.taskId, original: r.judge?.score ?? null, scores })
    })
  )
}
console.log(JSON.stringify(out))
