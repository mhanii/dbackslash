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
//   node app/js/benchmark/cli.mjs summarise --input runs/smoke.jsonl

import fs from 'node:fs'
import path from 'node:path'
import minimist from 'minimist'
import Settings from '@overleaf/settings'

import { providerFromEnv } from '../providers/index.js'
import { cacheStats, isCacheOn } from '../providers/cache.js'
import { seedCacheFrom } from './seedCache.js'
import { datasetFromName, listDatasets } from './datasets/index.js'
import { pipelineFromName, listPipelines } from './pipelines/index.js'
import { CompileEvaluator } from './evaluator/CompileEvaluator.js'
import { JudgeEvaluator } from './evaluator/JudgeEvaluator.js'
import { BenchmarkRunner } from './runner/BenchmarkRunner.js'
import { summarise } from './runner/ResultWriter.js'

const argv = minimist(process.argv.slice(2), {
  string: ['pipeline', 'dataset', 'model', 'judge-model', 'difficulty', 'output', 'input', 'ids', 'agent', 'user-id', 'seed-cache'],
  boolean: ['no-judge'],
  default: { pipeline: 'direct-llm', dataset: 'texpert' },
  alias: { 'batch-size': 'batchSize' },
})

const subcommand = argv._[0]

async function main() {
  if (subcommand === 'run') return await cmdRun()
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
      argv.pipeline === 'agent' ? await resolveBenchmarkUserId() : undefined,
  })
  const evaluator = new CompileEvaluator({
    clsiUrl: Settings.apis?.clsi?.url,
    timeoutSec: argv.timeout != null ? Number(argv.timeout) : 60,
  })

  const judgeModel =
    argv['judge-model'] || process.env.LLM_JUDGE_MODEL || model
  const judgeMaxTokens =
    argv['judge-max-tokens'] != null ? Number(argv['judge-max-tokens']) : undefined
  if (judgeMaxTokens != null && (!Number.isFinite(judgeMaxTokens) || judgeMaxTokens < 1)) {
    throw new Error('--judge-max-tokens must be a positive integer')
  }
  // minimist turns `--no-judge` into `{ judge: false }`, not `{ 'no-judge': true }`,
  // so checking only the latter silently kept the judge (and its cost) enabled.
  const noJudge = argv['no-judge'] === true || argv.judge === false
  const judge = noJudge
    ? null
    : new JudgeEvaluator({ provider, model: judgeModel, maxTokens: judgeMaxTokens })

  /** @type {Awaited<ReturnType<typeof seedCacheFrom>> | null} */
  let seeded = null
  if (argv['seed-cache']) {
    // no call is paid: every one is answered from the recorded runs, or fails
    if (!isCacheOn()) throw new Error('--seed-cache needs LLM_CACHE=1')
    const rows = String(argv['seed-cache']).split(',').flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)))
    seeded = await seedCacheFrom(rows, { model: judgeModel, maxTokens: judgeMaxTokens })
    process.stderr.write(`seeding the llm cache from ${rows.length} rows: ${seeded.recorded.llm} llm answers, ${seeded.recorded.judge} verdicts\n`)
  }

  const filter = {}
  if (argv.difficulty) filter.difficulty = argv.difficulty
  if (argv.limit != null) filter.limit = Number(argv.limit)
  if (argv.ids) filter.ids = String(argv.ids).split(',').map(s => s.trim()).filter(Boolean)

  const batchSize =
    argv['batch-size'] != null ? Number(argv['batch-size']) : 1
  if (!Number.isFinite(batchSize) || batchSize < 1) {
    throw new Error('--batch-size must be a positive integer')
  }

  const runner = new BenchmarkRunner({
    dataset,
    pipeline,
    evaluator,
    judge,
    config: {
      model,
      judgeModel: judge ? judgeModel : null,
      ...(argv.agent ? { agentName: argv.agent } : {}),
      ...(argv.features != null ? { features: Number(argv.features) } : {}),
    },
    log: msg => process.stderr.write(msg + '\n'),
    batchSize,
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
  if (seeded) process.stderr.write(`  llm cache: ${cacheStats.hits} were there already, ${seeded.stored} stored from the recording, ${seeded.missing} not recorded (nothing paid)\n`)
  else if (isCacheOn()) process.stderr.write(`  llm cache: ${cacheStats.hits} answers from the cache, ${cacheStats.misses} paid\n`)
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
}

async function cmdSummarise() {
  if (!argv.input) throw new Error('--input is required')
  const text = await fs.promises.readFile(argv.input, 'utf8')
  const rows = text
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
  const summary = summarise(rows, { source: path.resolve(argv.input) })
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n')
}

function cmdList() {
  process.stdout.write('Datasets:  ' + listDatasets().join(', ') + '\n')
  process.stdout.write('Pipelines: ' + listPipelines().join(', ') + '\n')
}

/**
 * Owner of the throwaway benchmark projects (agent pipeline only).
 * Precedence: --user-id flag, BENCHMARK_USER_ID env, else the first user in
 * the users collection (fine in dev where there is usually exactly one).
 */
async function resolveBenchmarkUserId() {
  const explicit = argv['user-id'] || process.env.BENCHMARK_USER_ID
  if (explicit) return explicit
  const { mongoClient } = await import('../mongodb.js')
  const user = await mongoClient
    .db()
    .collection('users')
    .findOne({}, { projection: { _id: 1, email: 1 }, sort: { _id: 1 } })
  if (!user) {
    throw new Error(
      'no users found — pass --user-id or set BENCHMARK_USER_ID (create an admin at /launchpad first)'
    )
  }
  process.stderr.write(
    `benchmark projects owner: ${user.email} (${user._id})\n`
  )
  return user._id.toString()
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
              [--temperature N] [--maxTokens N] [--timeout sec]
              [--agent <bench-base|bench-cot|bench-react|bench-refine|bench-selfcritique|bench-multi|bench-rag|bench-rag-refine|bench-htn>]
              [--features N]   (bench-htn: how many features the planner knows, default 50)
              [--user-id <mongo user id>]   (agent pipeline only; needs full dev stack up)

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
