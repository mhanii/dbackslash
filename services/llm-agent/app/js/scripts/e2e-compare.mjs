#!/usr/bin/env node
// @ts-check

/**
 * Free agent vs planner-driven agent on the same document (HTN research
 * line, doc/htn-llm-research.md). Two kinds of request:
 *   specific  many precise, checkable requirements
 *   broad     vague requests ("improve how it looks", "add more detail")
 *
 * For each (task, agent) it reports wall time, LLM steps, tokens, cost,
 * compile errors, layout issues from pdf_facts, how much of the document
 * changed, the planner's requirement results, and saves the final main.tex
 * so the outputs can be read side by side.
 *
 * Run inside the llm-agent container (full dev stack up):
 *   docker compose exec llm-agent node app/js/scripts/e2e-compare.mjs \
 *     [--agents default,orders,htn] [--only <task>] [--reps 1]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import minimist from 'minimist'
import { AgentPipeline } from '../benchmark/pipelines/AgentPipeline.js'
import { pdfFacts } from '../tools/pdf_facts.js'
import { mongoClient } from '../mongodb.js'

const argv = minimist(process.argv.slice(2), {
  string: ['agents', 'only', 'model'],
  default: { agents: 'default,orders,htn', reps: 1 },
})

const SEED = String.raw`\documentclass{article}
\usepackage{amsmath}
\usepackage{graphicx}
\title{Robust Sensor Fusion for Indoor Localisation}
\author{A. Author}
\begin{document}
\maketitle

\section{Introduction}
Indoor localisation remains difficult because satellite signals do not reach inside buildings. Many systems therefore combine inertial and radio measurements.

Previous work relies on fingerprinting, which needs an expensive site survey. Our approach removes the survey step.

\section{Methods}
We fuse accelerometer and Wi-Fi readings with an extended Kalman filter. Each measurement is weighted by its estimated noise.

The filter runs at 50 Hz on a commodity phone.

\section{Results}
Table~\ref{tab:results} compares our method with two baselines.

\begin{table}[h]
\centering
\begin{tabular}{lcc}
\hline
Method & Mean error (m) & Runtime (ms) \\
\hline
Fingerprinting & 2.4 & 12 \\
PDR only & 3.1 & 3 \\
Ours & 1.2 & 5 \\
\hline
\end{tabular}
\caption{Results.}
\label{tab:results}
\end{table}

\section{Conclusion}
The results are promising and suggest that survey-free localisation is practical.

\begin{thebibliography}{9}
\bibitem{kalman1960} R. E. Kalman. A new approach to linear filtering and prediction problems. 1960.
\end{thebibliography}
\end{document}
`

const TASKS = [
  {
    id: 'specific',
    kind: 'specific',
    request: [
      'Make these exact changes:',
      '1. Load the booktabs package and use \\toprule, \\midrule and \\bottomrule in the results table instead of \\hline.',
      '2. Place the table at the top of the page ([t]).',
      '3. Change the table caption to "Localisation error (m) and runtime (ms) per method."',
      '4. Make the column headers bold.',
      '5. In the Conclusion, add one sentence stating that our mean error is 1.2 m, half that of fingerprinting.',
      '6. In the first sentence of the Methods section, cite kalman1960.',
      'Do not change anything else.',
    ].join('\n'),
    // gold checks, same for every agent
    gold: {
      booktabs: d => /\\usepackage(\[[^\]]*\])?\{[^}]*booktabs/.test(d),
      rules: d => ['toprule', 'midrule', 'bottomrule'].every(r => d.includes(`\\${r}`)),
      'no hline': d => !d.includes('\\hline'),
      'placement [t]': d => /\\begin\{table\}\[t\]/.test(d),
      caption: d => d.includes('\\caption{Localisation error (m) and runtime (ms) per method.}'),
      'bold headers': d => (d.match(/\\textbf\{/g) ?? []).length >= 3,
      'conclusion 1.2 m': d => /\\section\{Conclusion\}[\s\S]*1\.2[\s\S]*\\begin\{thebibliography\}/.test(d),
      'cite in methods': d => /\\section\{Methods\}\s*\n[^\n]*\\cite\{kalman1960\}/.test(d),
      'intro untouched': d => d.includes('Previous work relies on fingerprinting, which needs an expensive site survey. Our approach removes the survey step.'),
    },
  },
  {
    id: 'broad-looks',
    kind: 'broad',
    request: 'Improve how this document looks.',
  },
  {
    id: 'broad-details',
    kind: 'broad',
    request: 'Add more details to the Methods section.',
  },
]

async function ownerId() {
  if (process.env.BENCHMARK_USER_ID) return process.env.BENCHMARK_USER_ID
  const user = await mongoClient.db().collection('users').findOne({}, { projection: { _id: 1 }, sort: { _id: 1 } })
  if (!user) throw new Error('no users; create an admin at /launchpad first')
  return user._id.toString()
}

/** Share of seed lines that no longer appear in the output (rough change size). */
function changedShare(seed, final) {
  const finalLines = new Set(final.split('\n').map(l => l.trim()))
  const seedLines = seed.split('\n').map(l => l.trim()).filter(Boolean)
  return seedLines.filter(l => !finalLines.has(l)).length / seedLines.length
}

async function main() {
  const userId = await ownerId()
  const agents = String(argv.agents).split(',')
  const tasks = TASKS.filter(t => !argv.only || t.id === argv.only)
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../benchmark/runs', `compare-${ts}`)
  fs.mkdirSync(outDir, { recursive: true })
  const rows = []

  for (let rep = 0; rep < Number(argv.reps); rep++) {
    for (const task of tasks) {
      for (const agentName of agents) {
        const pipeline = new AgentPipeline({ agentName, userId, model: argv.model, temperature: 0 })
        const started = Date.now()
        const out = await pipeline.run({
          prompt: task.request,
          metadata: { taskId: `cmp-${task.id}`, seedDocLines: SEED.split('\n') },
        })
        const wallMs = Date.now() - started
        const main = out.files.find(f => f.path === 'main.tex')?.content ?? ''
        const projectId = out.steps[0]?.metadata?.projectId
        const facts = /** @type {any} */ (await pdfFacts({}, /** @type {any} */ ({ projectId, userId })).catch(err => ({ error: err.message })))
        const summary = out.steps.find(s => s.name === 'planner.summary')?.metadata ?? {}
        const planner = out.steps.filter(s => String(s.name).startsWith('planner.') && s.name !== 'planner.summary')
        const row = {
          task: task.id,
          kind: task.kind,
          agent: agentName,
          rep,
          wallMs,
          // every step that spent tokens is one LLM call (agent loop or planner)
          llmCalls: out.steps.filter(s => (s.metadata?.inputTokens ?? 0) > 0).length,
          plannerCalls: planner.filter(s => (s.metadata?.inputTokens ?? 0) > 0).length,
          gold: task.gold ? Object.values(task.gold).filter(fn => fn(main)).length : null,
          goldTotal: task.gold ? Object.keys(task.gold).length : null,
          inputTokens: out.totals.inputTokens,
          outputTokens: out.totals.outputTokens,
          costUsd: Number(out.steps.reduce((a, s) => a + (s.metadata?.costUsd ?? 0), 0).toFixed(5)),
          pages: facts?.pageCount ?? null,
          layoutIssues: facts?.issues?.length ?? null,
          layoutIssueTypes: facts?.issues ? [...new Set(facts.issues.map(i => i.type))] : null,
          changedShare: Number(changedShare(SEED, main).toFixed(2)),
          requirements: summary.requirements ?? null,
          requirementsPassed: summary.requirementsPassed ?? null,
          checkRounds: summary.checkRounds ?? null,
          scopeRequests: summary.scopeRequests ?? null,
          outOfScopeRejections: summary.outOfScopeRejections ?? null,
          error: out.error ?? null,
          projectId,
        }
        fs.writeFileSync(path.join(outDir, `${task.id}-${agentName}-r${rep}.tex`), main)
        rows.push(row)
        console.log(
          `${task.id.padEnd(14)} ${agentName.padEnd(8)} ${Math.round(wallMs / 1000)}s calls=${row.llmCalls} (planner ${row.plannerCalls}) gold=${row.gold ?? '-'}/${row.goldTotal ?? '-'} in=${row.inputTokens} $=${row.costUsd} pages=${row.pages} issues=${row.layoutIssues} changed=${Math.round(row.changedShare * 100)}% req=${row.requirementsPassed ?? '-'}/${row.requirements ?? '-'} rounds=${row.checkRounds ?? '-'}`
        )
      }
    }
  }
  fs.writeFileSync(path.join(outDir, 'rows.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  fs.writeFileSync(path.join(outDir, 'seed.tex'), SEED)
  console.log(`\noutputs in ${outDir}`)
  await mongoClient.close()
}

await main()
