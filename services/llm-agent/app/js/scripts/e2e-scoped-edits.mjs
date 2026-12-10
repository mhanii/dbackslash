#!/usr/bin/env node
// @ts-check

/**
 * Practical scoped-edit scenarios (HTN research line, doc/htn-llm-research.md).
 *
 * TeXpert only writes documents from scratch, so it cannot show whether an
 * agent keeps its hands off text it was not asked to change. This script
 * seeds a real-looking paper, gives edit requests with known gold regions,
 * and measures for each agent:
 *   - outside: fixed text segments (everything outside the gold regions) that
 *     no longer appear intact and in order: 0 means no collateral edits
 *   - checks: hard, symbolic checks of the request (all must pass)
 *   - compile errors, tokens, cost, latency, LLM steps
 *
 * Run inside the llm-agent container (full dev stack up):
 *   docker compose exec llm-agent node app/js/scripts/e2e-scoped-edits.mjs \
 *     [--agents default,htn] [--only <scenario>,...] [--reps 1]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import minimist from 'minimist'
import Settings from '@overleaf/settings'
import { AgentPipeline } from '../benchmark/pipelines/AgentPipeline.js'
import { CompileEvaluator } from '../benchmark/evaluator/CompileEvaluator.js'
import { resolveAnchor } from '../latex/structure.js'
import { mongoClient } from '../mongodb.js'
import { cacheRun, cacheStats, isCacheOn } from '../providers/cache.js'

const argv = minimist(process.argv.slice(2), {
  string: ['agents', 'only', 'model'],
  default: { agents: 'default,htn', reps: 1 },
})

const SEED = String.raw`\documentclass{article}
\usepackage{amsmath}
\title{Robust Sensor Fusion for Indoor Localisation}
\author{A. Author}
\begin{document}
\maketitle

\section{Introduction}
Indoor localisation remains difficult because satellite signals do not reach inside buildings. Many systems therefore combine inertial and radio measurements.

Previous work relies on fingerprinting, which needs an expensive site survey. Our approach removes the survey step.

\section{Methods}
We fuse accelerometer and Wi-Fi readings with an extended Kalman filter. Each mesurement is weighted by its estimated noise.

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
\caption{Localisation error and runtime.}
\label{tab:results}
\end{table}

As one reviewer put it, ${'``'}every mesurement counts''; we keep their wording here.

\section{Conclusion}
The results are promising and suggest that survey-free localisation is practical.

\begin{thebibliography}{9}
\bibitem{kalman1960} R. E. Kalman. A new approach to linear filtering and prediction problems. 1960.
\end{thebibliography}
\end{document}
`

/** @param {string} doc @param {string} id */
const region = (doc, id) => {
  const a = resolveAnchor(doc, id)
  return a ? doc.slice(a.from, a.to) : ''
}

/**
 * Each scenario: request, gold anchors (resolved on its seed; "after:<id>" is
 * the place after one), hard checks on the final main.tex, the other files and
 * the compile log. `seed` is SEED unless it says otherwise. Anchor ids were checked against SEED with listAnchors (latex/structure.js).
 */
const TABLE = /\\begin\{table\}[\s\S]*\\end\{table\}/
const NO_BIBLIOGRAPHY = SEED.replace(/\\begin\{thebibliography\}[\s\S]*\\end\{thebibliography\}\n/, '')
const UNCLOSED = SEED.replace('The filter runs at 50 Hz on a commodity phone.', 'The filter has two steps:\n\\begin{itemize}\n\\item prediction with $x_{k+1} = F x_k\n\\item correction\n\n').replaceAll('\\hline', '\\midrule')
const IMAGE = SEED.replace(TABLE, () => String.raw`\begin{figure}[h]
\centering
\includegraphics[width=1.6\textwidth]{example-image-a}
\caption{Localisation error.}
\label{tab:results}
\end{figure}`).replace('\\usepackage{amsmath}', '\\usepackage{amsmath}\n\\usepackage{graphicx}')
const WIDE = SEED.replace(TABLE, () => String.raw`\begin{table}[h]
\centering
\begin{tabular}{lcccccccc}
\hline
Method & Mean error (m) & Median error (m) & Maximum error (m) & Runtime (ms) & Memory (MB) & Battery (mW) & Survey hours & Devices tested \\
\hline
Fingerprinting & 2.4 & 2.1 & 9.7 & 12 & 310 & 420 & 36 & 4 \\
PDR only & 3.1 & 2.8 & 14.2 & 3 & 18 & 95 & 0 & 6 \\
Ours & 1.2 & 1.0 & 4.3 & 5 & 42 & 130 & 0 & 6 \\
\hline
\end{tabular}
\caption{Localisation error and runtime.}
\label{tab:results}
\end{table}`)
/** Reports of boxes 10pt or more too wide. */
const tooWide = log => [...log.matchAll(/Overfull \\hbox \(([\d.]+)pt too wide\)/g)].filter(m => Number(m[1]) >= 10).length

const SCENARIOS = [
  {
    id: 'two-paragraphs',
    request:
      'In the first paragraph of the Introduction, add one sentence saying that our dataset contains 10,000 labelled positions. In the Conclusion paragraph, replace the word "promising" with "robust". Do not change anything else.',
    gold: ['par:1', 'par:7'],
    checks: {
      'intro mentions 10,000': doc => /10[,.\s]?000/.test(region(doc, 'sec:1')),
      'conclusion says robust': doc => /robust/.test(region(doc, 'sec:4')),
      'promising removed': doc => !/promising/.test(region(doc, 'sec:4')),
    },
  },
  {
    id: 'booktabs-table',
    request:
      'Make the results table use booktabs rules (\\toprule, \\midrule, \\bottomrule) instead of \\hline.',
    gold: ['preamble', 'env:table:1'],
    checks: {
      'booktabs loaded': doc => /\\usepackage(\[[^\]]*\])?\{[^}]*booktabs/.test(doc),
      'table has toprule/midrule/bottomrule': doc =>
        ['toprule', 'midrule', 'bottomrule'].every(r => region(doc, 'env:table:1').includes(`\\${r}`)),
      'no hline in table': doc => !region(doc, 'env:table:1').includes('\\hline'),
    },
  },
  {
    id: 'typo-in-methods-only',
    request:
      'Fix the spelling of "mesurement" in the Methods section only. The quotation in the Results section must keep its original spelling.',
    gold: ['par:3'],
    checks: {
      'methods fixed': doc => /measurement/.test(region(doc, 'sec:2')) && !/mesurement/.test(region(doc, 'sec:2')),
      'quotation untouched': doc => doc.includes("``every mesurement counts''"),
    },
  },
  {
    id: 'add-citation',
    request:
      'At the end of the first sentence of the Methods section, cite the original Kalman filter paper (it is already in the bibliography). Also add a bibliography entry for Welch and Bishop, "An Introduction to the Kalman Filter", 1995, and cite it right after the Kalman citation.',
    gold: ['par:3', 'env:thebibliography:1'],
    checks: {
      'cites kalman1960 in methods': doc => /\\cite\{[^}]*kalman1960/.test(region(doc, 'sec:2')),
      'new bibitem added': doc => /\\bibitem\{[^}]+\}[^\n]*Welch/.test(doc),
      'new item cited': doc => {
        const key = /\\bibitem\{([^}]+)\}[^\n]*Welch/.exec(doc)?.[1]
        return !!key && new RegExp(`\\\\cite\\{[^}]*${key}`).test(doc)
      },
    },
  },
  {
    id: 'insert-section',
    request: 'Add a new section "Limitations" with one short paragraph between Results and Conclusion.',
    gold: ['after:sec:3'],
    checks: {
      'section is there, in its place': doc => /\\section\{Results\}[\s\S]*\\section\{Limitations\}\s*\S[\s\S]*\\section\{Conclusion\}/.test(doc),
      'it compiles': (_, { errors }) => errors === 0,
    },
  },
  {
    id: 'add-file',
    request: 'Create a file sections/ethics.tex with a section "Ethics" of two short paragraphs, and include it in the paper between Results and Conclusion.',
    gold: ['after:sec:3'],
    checks: {
      'file has the section': (_, { files }) => /\\section\{Ethics\}/.test(files['sections/ethics.tex'] ?? ''),
      'it is included in its place': doc => /\\section\{Results\}[\s\S]*\\(input|include)\{sections\/ethics(\.tex)?\}[\s\S]*\\section\{Conclusion\}/.test(doc),
      'it compiles': (_, { errors }) => errors === 0,
    },
  },
  {
    id: 'three-files',
    request:
      'Add three long sections between Results and Conclusion, each in its own file and about one page long: sections/related.tex "Related Systems" with a comparison table of four systems, sections/hardware.tex "Hardware Platform" with a TikZ block diagram, and sections/discussion.tex "Discussion", which must discuss the systems of the comparison table by name and the parts of the block diagram.',
    gold: ['preamble', 'after:sec:3'],
    checks: {
      'three files, included in order': (doc, { files }) =>
        ['related', 'hardware', 'discussion'].every(f => /\\section\{/.test(files[`sections/${f}.tex`] ?? '')) &&
        /Results[\s\S]*sections\/related[\s\S]*sections\/hardware[\s\S]*sections\/discussion[\s\S]*\\section\{Conclusion\}/.test(doc),
      'table and diagram': (_, { files }) => /\\begin\{tabular/.test(files['sections/related.tex'] ?? '') && /\\begin\{tikzpicture/.test(files['sections/hardware.tex'] ?? ''),
      'references resolve': (_, { log }) => !/(Reference|Citation) .* undefined/.test(log),
      'it fits': (_, { log }) => tooWide(log) === 0,
      'it compiles': (_, { errors }) => errors === 0,
    },
  },
  {
    id: 'first-citation',
    seed: NO_BIBLIOGRAPHY,
    request: 'At the end of the first sentence of the Methods section, cite R. E. Kalman, "A New Approach to Linear Filtering and Prediction Problems", Journal of Basic Engineering, 1960.',
    gold: ['preamble', 'par:3', 'after:par:7'],
    checks: {
      'methods cites it': doc => /\\cite\{/.test(region(doc, 'sec:2')),
      'the citation resolves': (doc, { log }) => /\\cite\{/.test(doc) && !/Citation .* undefined/.test(log),
      'there is an entry': (_, { files }) => /Kalman/.test(Object.values(files).join('').match(/(\\bibitem|@\w+\{)[\s\S]*/)?.[0] ?? ''),
      'it compiles': (_, { errors }) => errors === 0,
    },
  },
  {
    id: 'fix-package',
    seed: SEED.replaceAll('\\hline', '\\midrule'),
    request: 'Fix the compile errors.',
    gold: ['preamble'],
    checks: { 'it compiles': (_, { errors }) => errors === 0, 'table kept': doc => region(doc, 'env:table:1').includes('\\midrule') },
  },
  {
    id: 'fix-unclosed',
    seed: UNCLOSED,
    request: 'Fix the compile errors.',
    gold: ['preamble', 'sec:2'],
    checks: {
      'it compiles': (_, { errors }) => errors === 0,
      'text kept': doc => ['The filter has two steps', 'prediction', 'correction', 'weighted by its estimated noise'].every(t => region(doc, 'sec:2').includes(t)),
    },
  },
  {
    id: 'fit-image',
    seed: IMAGE,
    request: 'The figure in the Results section goes off the page. Fix it.',
    gold: ['env:figure:1'],
    checks: { 'it fits': (_, { log }) => tooWide(log) === 0, 'image kept': doc => /\\includegraphics.*example-image-a/.test(doc), 'it compiles': (_, { errors }) => errors === 0 },
  },
  {
    id: 'fit-table',
    seed: WIDE,
    request: 'The table in the Results section goes off the margins. Fix it.',
    gold: ['preamble', 'env:table:1'],
    checks: {
      'it fits': (_, { log }) => tooWide(log) === 0,
      'no value lost': doc => ['2.4', '9.7', '310', '420', '36', '14.2', '95', '4.3', '130', 'Survey', 'Devices'].every(v => region(doc, 'env:table:1').includes(v)),
      'it compiles': (_, { errors }) => errors === 0,
    },
  },
]

/**
 * Text outside the gold regions must survive intact and in order. Returns the
 * number of fixed segments that did not.
 *
 * @param {string} seed
 * @param {string} final
 * @param {string[]} gold
 */
function outsideViolations(seed, final, gold) {
  const spans = gold
    .map(id => goldSpan(seed, id))
    .filter(a => a != null)
    .sort((x, y) => x[0] - y[0])
  const fixed = []
  let cursor = 0
  for (const [from, to] of spans) {
    if (from > cursor) fixed.push(seed.slice(cursor, from))
    cursor = Math.max(cursor, to)
  }
  fixed.push(seed.slice(cursor))
  let at = 0
  let bad = 0
  for (const seg of fixed) {
    const s = seg.trim()
    if (!s) continue
    const found = final.indexOf(s, at)
    if (found === -1) bad++
    else at = found + s.length
  }
  return bad
}

/** @returns {[number, number] | null} */
function goldSpan(seed, id) {
  const a = resolveAnchor(seed, id.replace(/^after:/, ''))
  return a && [id.startsWith('after:') ? a.to : a.from, a.to]
}

async function ownerId() {
  if (process.env.BENCHMARK_USER_ID) return process.env.BENCHMARK_USER_ID
  const user = await mongoClient
    .db()
    .collection('users')
    .findOne({}, { projection: { _id: 1 }, sort: { _id: 1 } })
  if (!user) throw new Error('no users; create an admin at /launchpad first')
  return user._id.toString()
}

async function main() {
  // sanity: gold anchors exist in the seed
  for (const s of SCENARIOS) {
    for (const g of s.gold) {
      if (!goldSpan(s.seed ?? SEED, g)) throw new Error(`${s.id}: gold anchor ${g} not in seed`)
    }
  }
  const userId = await ownerId()
  const compiler = new CompileEvaluator({ clsiUrl: Settings.apis?.clsi?.url })
  const agents = String(argv.agents).split(',')
  const scenarios = SCENARIOS.filter(s => !argv.only || String(argv.only).split(',').includes(s.id))
  const rows = []

  for (let rep = 0; rep < Number(argv.reps); rep++) {
    for (const scenario of scenarios) {
      for (const agentName of agents) {
        const seed = scenario.seed ?? SEED
        const pipeline = new AgentPipeline({ agentName, userId, model: argv.model, temperature: 0 })
        const started = Date.now()
        const out = await cacheRun(() =>
          pipeline.run({
            prompt: scenario.request,
            metadata: { taskId: scenario.id, seedDocLines: seed.split('\n') },
          })
        )
        const wallMs = Date.now() - started
        const main = out.files.find(f => f.path === 'main.tex')?.content ?? ''
        const compile = await compiler.evaluate({ files: out.files, entrypoint: 'main.tex' })
        const log = compile.outputLogUrl ? await (await fetch(compile.outputLogUrl)).text() : ''
        const result = { log, errors: compile.compileSuccess ? compile.errorCount : -1, files: Object.fromEntries(out.files.map(f => [f.path, f.content])) }
        const checks = Object.fromEntries(
          Object.entries(scenario.checks).map(([name, fn]) => [name, !!fn(main, result)])
        )
        // every step that spent tokens is one LLM call (agent loop or planner)
        const llmSteps = out.steps.filter(s => (s.metadata?.inputTokens ?? 0) > 0).length
        const costUsd = out.steps.reduce((a, s) => a + (s.metadata?.costUsd ?? 0), 0)
        const row = {
          scenario: scenario.id,
          agent: agentName,
          rep,
          outsideViolations: outsideViolations(seed, main, scenario.gold),
          checksPassed: Object.values(checks).filter(Boolean).length,
          checksTotal: Object.keys(checks).length,
          checks,
          compileErrors: compile.errorCount ?? null,
          compileSuccess: compile.compileSuccess ?? null,
          inputTokens: out.totals.inputTokens,
          outputTokens: out.totals.outputTokens,
          costUsd: Number(costUsd.toFixed(5)),
          latencyMs: out.totals.latencyMs,
          wallMs,
          llmSteps,
          error: out.error ?? null,
          projectId: out.steps[0]?.metadata?.projectId,
        }
        rows.push(row)
        console.log(
          `${scenario.id.padEnd(22)} ${agentName.padEnd(8)} outside=${row.outsideViolations} checks=${row.checksPassed}/${row.checksTotal} errors=${row.compileErrors} steps=${llmSteps} in=${row.inputTokens} $=${row.costUsd} ${Math.round(wallMs / 1000)}s`
        )
      }
    }
  }

  const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../benchmark/runs')
  const file = path.join(dir, `scoped-edits-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.jsonl`)
  fs.writeFileSync(file, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  console.log(`\nwrote ${rows.length} rows to ${file}`)
  for (const agentName of agents) {
    const mine = rows.filter(r => r.agent === agentName)
    const avg = k => (mine.reduce((a, r) => a + (r[k] ?? 0), 0) / mine.length).toFixed(k === 'costUsd' ? 5 : 0)
    console.log(
      `${agentName.padEnd(8)} runs=${mine.length} clean=${mine.filter(r => r.outsideViolations === 0).length} allChecks=${mine.filter(r => r.checksPassed === r.checksTotal).length} meanIn=${avg('inputTokens')} meanCost=${avg('costUsd')} meanWallMs=${avg('wallMs')}`
    )
  }
  if (isCacheOn()) console.log(`llm cache: ${cacheStats.hits} answers from the cache, ${cacheStats.misses} paid`)
  await mongoClient.close()
}

await main()
