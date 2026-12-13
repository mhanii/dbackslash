#!/usr/bin/env node
// @ts-check

// Benchmark CLI — runs a pipeline over a dataset and writes JSONL + summary.
//
// Examples:
//   node app/js/benchmark/cli.mjs run \
//     --pipeline direct-llm --dataset texpert --model gpt-4o \
//     --difficulty Simple --limit 5
//     (writes to runs/YYYY-MM-DDTHH-mm-ss.jsonl)
//
//   node app/js/benchmark/cli.mjs run --output runs/smoke.jsonl \
//     --pipeline direct-llm --dataset texpert --model gpt-4o
//
//   node app/js/benchmark/cli.mjs judge --input runs/smoke.jsonl --output runs/smoke-again.jsonl
//     (judges the saved documents again: no agent runs, nothing is compiled)
//
//   node app/js/benchmark/cli.mjs summarise --input runs/smoke.jsonl

import fs from 'node:fs'
import path from 'node:path'
import minimist from 'minimist'
import Settings from '@overleaf/settings'

import { providerFromEnv } from '../providers/index.js'
import { cacheStats, isCacheOn } from '../providers/cache.js'
import { datasetFromName, listDatasets } from './datasets/index.js'
import { pipelineFromName, listPipelines } from './pipelines/index.js'
import { benchmarkOwner } from './pipelines/AgentPipeline.js'
import { CompileEvaluator } from './evaluator/CompileEvaluator.js'
import { JudgeEvaluator } from './evaluator/JudgeEvaluator.js'
import { BenchmarkRunner } from './runner/BenchmarkRunner.js'
import { ResultWriter, summarise } from './runner/ResultWriter.js'
import { isPeak, nextOffPeak } from '../cost/offPeak.js'
import { isDeepSeek } from '../providers/vercelPortkey.js'

const argv = minimist(process.argv.slice(2), {
  string: ['pipeline', 'dataset', 'model', 'judge-model', 'difficulty', 'output', 'input', 'ids', 'agent', 'user-id'],
  boolean: ['no-judge', 'allow-peak'],
  default: { pipeline: 'direct-llm', dataset: 'texpert' },
  alias: { 'batch-size': 'batchSize' },
})

const subcommand = argv._[0]

async function main() {
  if (subcommand === 'run') return await cmdRun()
  if (subcommand === 'judge') return await cmdJudge()
  if (subcommand === 'summarise' || subcommand === 'summarize') {
    return await cmdSummarise()
  }
  if (subcommand === 'list') return cmdList()
  printUsage()
  process.exit(subcommand ? 1 : 0)
}

async function cmdRun() {
  const model = argv.model || Settings.llm?.defaultModel
  if (!model) throw new Error('--model is required (or set LLM_MODEL)')
  const output = argv.output || defaultOutputPath()

  const provider = providerFromEnv()
  const dataset = datasetFromName(argv.dataset)
  const pipeline = pipelineFromName(argv.pipeline, {
    provider,
    model,
    temperature: argv.temperature != null ? Number(argv.temperature) : undefined,
    maxTokens: argv.maxTokens != null ? Number(argv.maxTokens) : undefined,
    agentName: argv.agent,
    features: argv.features != null ? Number(argv.features) : undefined,
    userId:
      argv.pipeline === 'agent' ? await benchmarkOwner(argv['user-id'] || undefined) : undefined,
  })
  const evaluator = new CompileEvaluator({
    clsiUrl: Settings.apis?.clsi?.url,
    timeoutSec: argv.timeout != null ? Number(argv.timeout) : 60,
  })

  // minimist turns `--no-judge` into `{ judge: false }`, not `{ 'no-judge': true }`,
  // so checking only the latter silently kept the judge (and its cost) enabled.
  const noJudge = argv['no-judge'] === true || argv.judge === false
  const judge = noJudge ? null : judgeFromArgs(provider, process.env.LLM_JUDGE_MODEL || model)
  refusePeak([model, judge?.model])

  const filter = {}
  if (argv.difficulty) filter.difficulty = argv.difficulty
  if (argv.limit != null) filter.limit = Number(argv.limit)
  const ids = idsFromArgs()
  if (ids) filter.ids = ids

  const runner = new BenchmarkRunner({
    dataset,
    pipeline,
    evaluator,
    judge,
    config: {
      model,
      judgeModel: judge?.model ?? null,
      ...(argv.agent ? { agentName: argv.agent } : {}),
      ...(argv.features != null ? { features: Number(argv.features) } : {}),
    },
    log: msg => process.stderr.write(msg + '\n'),
    batchSize: batchSizeFromArgs(),
  })

  const startedAt = Date.now()
  const { summary, outputPath, summaryPath } = await runner.run({
    filter,
    outputPath: output,
  })
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1)

  process.stderr.write(`\nDone in ${elapsed}s\n`)
  process.stderr.write(`  rows:    ${outputPath}\n`)
  process.stderr.write(`  summary: ${summaryPath}\n`)
  if (isCacheOn()) process.stderr.write(`  llm cache: ${cacheStats.hits} answers from the cache, ${cacheStats.misses} paid\n`)
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
}

/** Only the judge: the documents of a saved run, with what the compile said then. */
async function cmdJudge() {
  const ids = idsFromArgs()
  const rows = (await readRows()).filter(r => !ids || ids.includes(r.taskId))
  const output = argv.output || defaultOutputPath()
  if (path.resolve(output) === path.resolve(argv.input)) throw new Error('--output must be another file than --input')
  // the judge of that run, unless another is named
  const judge = judgeFromArgs(providerFromEnv(), rows.find(r => r.config.judgeModel)?.config.judgeModel ?? process.env.LLM_JUDGE_MODEL)
  refusePeak([judge.model])

  const batchSize = batchSizeFromArgs()
  const writer = new ResultWriter({ outputPath: output })
  for (let i = 0; i < rows.length; i += batchSize) {
    const judged = await Promise.all(rows.slice(i, i + batchSize).map(r => judge.evaluate({ task: r, output: r.output, compileResult: r.compile })))
    judged.forEach((verdict, k) => {
      const row = rows[i + k]
      process.stderr.write(`${row.taskId} ${row.judge?.score ?? '-'} -> ${verdict.judgeFailed ? 'failed' : verdict.score}\n`)
      writer.write({ ...row, config: { ...row.config, judgeModel: judge.model }, judge: verdict })
    })
  }
  const { summary } = await writer.finalize({ judgedFrom: path.resolve(argv.input), judgeModel: judge.model })
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
}

async function cmdSummarise() {
  const rows = await readRows()
  const summary = summarise(rows, { source: path.resolve(argv.input) })
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
}

async function readRows() {
  if (!argv.input) throw new Error('--input is required')
  const text = await fs.promises.readFile(argv.input, 'utf8')
  return text
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

/** @param {import('../providers/LlmProvider.js').LlmProvider} provider @param {string} [fallback]  the model when --judge-model names none */
function judgeFromArgs(provider, fallback) {
  const model = argv['judge-model'] || fallback
  const maxTokens = argv['judge-max-tokens'] != null ? Number(argv['judge-max-tokens']) : undefined
  if (maxTokens != null && (!Number.isFinite(maxTokens) || maxTokens < 1)) {
    throw new Error('--judge-max-tokens must be a positive integer')
  }
  return new JudgeEvaluator({ provider, model, maxTokens })
}

/** DeepSeek charges twice as much in its peak hours; an LLM cache does not make a run free, since a miss calls the API. */
function refusePeak(models) {
  if (isPeak() && models.some(m => m && isDeepSeek(m)) && !argv['allow-peak']) {
    throw new Error(`DeepSeek's peak hours: this run would cost twice as much. Off-peak starts at ${nextOffPeak().toISOString()}; pass --allow-peak to run now anyway.`)
  }
}

function batchSizeFromArgs() {
  const batchSize = argv['batch-size'] != null ? Number(argv['batch-size']) : 1
  if (!Number.isFinite(batchSize) || batchSize < 1) {
    throw new Error('--batch-size must be a positive integer')
  }
  return Math.floor(batchSize)
}

const idsFromArgs = () => (argv.ids ? String(argv.ids).split(',').map(s => s.trim()).filter(Boolean) : undefined)

function cmdList() {
  process.stdout.write('Datasets:  ' + listDatasets().join(', ') + '\n')
  process.stdout.write('Pipelines: ' + listPipelines().join(', ') + '\n')
}


function defaultOutputPath() {
  const now = new Date()
  const ts = now.toISOString().replace(/[:.]/g, '-').slice(0, 19)
  return `runs/${ts}.jsonl`
}

function printUsage() {
  process.stderr.write(`Usage:
  cli.mjs run --pipeline <name> --dataset <name> --model <id> [--output <path.jsonl>]
              [--judge-model <id>] [--judge-max-tokens N] [--no-judge] [--batch-size N]
              [--difficulty <Simple|Average|Hard>] [--limit N] [--ids id1,id2]
              [--temperature N] [--maxTokens N] [--timeout sec] [--allow-peak]
              [--agent <bench-base|bench-cot|bench-react|bench-refine|bench-selfcritique|bench-multi|bench-rag|bench-rag-refine|bench-htn>]
              [--features N]   (bench-htn: how many features the planner knows, default 50)
              [--user-id <mongo user id>]   (agent pipeline only; needs full dev stack up)

  cli.mjs judge --input <path.jsonl> [--output <path.jsonl>] [--judge-model <id>] [--ids id1,id2] [--batch-size N]
              (only the judge, on the documents of a saved run)

  cli.mjs summarise --input <path.jsonl>

  cli.mjs list

Env:
  DEEPSEEK_API_KEY     DeepSeek API key: @deepseek/... models go straight to DeepSeek
  PORTKEY_API_KEY      Portkey gateway API key (when DEEPSEEK_API_KEY is not set)
  PORTKEY_VIRTUAL_KEY  optional virtual-key route
  PORTKEY_CONFIG       optional Portkey config id
  LLM_MODEL            default model if --model is omitted
  LLM_JUDGE_MODEL      default judge model if --judge-model is omitted (falls back to LLM_MODEL)
  CLSI_HOST/CLSI_PORT  CLSI host (default clsi:3013)
`)
}

main()
  .then(() => {
    // The agent pipeline opens a MongoDB connection that would otherwise
    // keep the event loop (and the process) alive after the run completes.
    process.exit(0)
  })
  .catch(err => {
    process.stderr.write(`benchmark cli failed: ${err.stack || err.message || err}\n`)
    process.exit(1)
  })
