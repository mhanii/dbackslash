#!/usr/bin/env node
// @ts-check

/**
 * Put every LLM call that was recorded in the LLM cache (providers/cache.js),
 * so that a run that sends one of these prompts again pays nothing:
 *   - every step of agent_runs with its messages and its answer (agents,
 *     planner, writers), oldest first: the n-th recording of a prompt is its
 *     n-th answer;
 *   - the judge's verdicts in the benchmark rows (benchmark/runs/*.jsonl). Its
 *     request was not recorded: it is made again here with the judge as it
 *     was on the day of the run, from --judges, a folder per version named by
 *     the time of its commit, with its JudgeEvaluator.js and prompts/:
 *       for c in $(git log --format=%h -- app/js/benchmark/evaluator); do
 *         d=judges/$(date -u -d "$(git log -1 --format=%cI $c)" +%FT%TZ); mkdir -p $d/prompts
 *         git show $c:./app/js/benchmark/evaluator/JudgeEvaluator.js > $d/JudgeEvaluator.js
 *         for f in $(git ls-tree --name-only $c app/js/benchmark/evaluator/prompts/); do git show $c:$f > $d/prompts/$(basename $f); done
 *       done
 * The answers of the direct-llm pipeline are not in it: its rows keep the
 * files taken from the answer, not the answer (new runs store every answer
 * themselves). It only adds: an answer stored for that prompt already is not
 * stored again, a new one comes after the others, and nothing is removed, so it
 * may run at any time. Nothing is sent to a provider.
 *
 *   node app/js/scripts/fill-llm-cache.mjs --judges <folder> [--runs app/js/benchmark/runs]
 */

import fs from 'node:fs'
import path from 'node:path'
import minimist from 'minimist'
import { generateText } from 'ai'
import { MockLanguageModelV3 } from 'ai/test'
import { createHash } from 'node:crypto'
import { mongoClient, db } from '../mongodb.js'
import { stepMessages } from '../AgentStore.js'
import { cacheHash, completionInput } from '../providers/cache.js'

const argv = minimist(process.argv.slice(2), { string: ['runs', 'judges'], default: { runs: 'app/js/benchmark/runs' } })
if (!argv.judges) throw new Error('--judges <folder> is required')

/** The versions of the judge, oldest first. */
const judges = await Promise.all(
  fs.readdirSync(argv.judges).sort().map(async at => ({ since: new Date(at), JudgeEvaluator: (await import(path.resolve(argv.judges, at, 'JudgeEvaluator.js'))).JudgeEvaluator }))
)
/** The judge as it was at that time; before its first commit, as it was then. @param {Date} at */
const judgeAt = at => judges.filter(j => j.since <= at).at(-1) ?? judges[0]

/** The prompt a model gets for these messages, as the SDK converts them. @param {any[]} messages */
async function promptOf(messages) {
  let prompt
  const model = new MockLanguageModelV3({
    doGenerate: async options => {
      prompt = options.prompt
      return { content: [], finishReason: { unified: 'stop', raw: 'stop' }, usage: { inputTokens: { total: 0 }, outputTokens: { total: 0 } }, warnings: [] }
    },
  })
  await generateText({ model, messages })
  return prompt
}

const RAW_FINISH = { 'tool-calls': 'tool_calls', stop: 'stop', length: 'length', 'content-filter': 'content_filter' }

/** A recorded step's answer, as the cache middleware keeps it. */
function answerOf({ output, metadata, finishedAt }) {
  return {
    content: [
      ...(output.reasoning ?? []).filter(r => r.text).map(r => ({ type: 'reasoning', text: r.text, ...(r.providerOptions ? { providerMetadata: r.providerOptions } : {}) })),
      ...(output.text ? [{ type: 'text', text: output.text }] : []),
      ...output.toolCalls.map(c => ({ type: 'tool-call', toolCallId: c.toolCallId, toolName: c.toolName, input: JSON.stringify(c.input ?? c.args ?? {}) })),
    ],
    finishReason: { unified: output.finishReason, raw: RAW_FINISH[output.finishReason] },
    usage: { inputTokens: { total: metadata.inputTokens ?? 0 }, outputTokens: { total: metadata.outputTokens ?? 0 } },
    warnings: [],
    response: { modelId: metadata.model, timestamp: finishedAt },
  }
}

const cache = mongoClient.db().collection('llm_cache')
/** What an answer says, to know it again. */
const fingerprint = answer => createHash('sha256').update(JSON.stringify(answer.content ?? answer.text)).digest('hex')
/** The answers stored for each prompt: one that is there already is not stored again. @type {Map<string, Set<string>>} */
const answers = new Map()
/** The next free index of each prompt: runs store an answer each time, the same one too. @type {Map<string, number>} */
const next = new Map()
for await (const { _id, answer } of cache.find({})) {
  const [hash, n] = String(_id).split(':')
  answers.set(hash, (answers.get(hash) ?? new Set()).add(fingerprint(answer)))
  next.set(hash, Math.max(next.get(hash) ?? 0, Number(n) + 1))
}
let added = 0
/** @type {any[]} */
let batch = []
const put = async (input, answer, createdAt) => {
  const hash = cacheHash(input)
  const known = answers.get(hash) ?? new Set()
  answers.set(hash, known)
  const same = fingerprint(answer)
  if (known.has(same)) return
  const n = next.get(hash) ?? 0
  next.set(hash, n + 1)
  known.add(same)
  added++
  batch.push({ _id: `${hash}:${n}`, answer, createdAt })
  if (batch.length >= 200) await flush()
}
const flush = async () => {
  if (batch.length) await cache.insertMany(batch)
  batch = []
}

const stats = { runs: 0, steps: 0, skipped: 0, verdicts: 0 }
/** @type {Map<string, Date>} */
const runDates = new Map()
for await (const run of db.agentRuns.find({}, { projection: { createdAt: 1, steps: 1 } }).sort({ createdAt: 1 })) {
  stats.runs++
  runDates.set(String(run._id), run.createdAt)
  for (const step of run.steps ?? []) {
    if (!Array.isArray(step.output?.toolCalls)) continue
    const messages = await stepMessages(step)
    if (!messages) continue
    try {
      if (!step.metadata?.model) throw new Error('no model')
      await put({ kind: 'model', model: step.metadata.model, prompt: await promptOf(messages) }, answerOf(step), run.createdAt)
      stats.steps++
    } catch {
      stats.skipped++
    }
  }
}

const files = fs.readdirSync(argv.runs).filter(f => f.endsWith('.jsonl')).map(f => path.join(argv.runs, f))
const rows = files.flatMap(f => fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)))
/** When a row was made: its run, or its first step. */
const dateOf = row => runDates.get(row.steps?.find(s => s.name === 'create-project')?.metadata?.runId) ?? (row.steps?.[0]?.startedAt ? new Date(row.steps[0].startedAt) : undefined)
const dated = rows
  .map(row => ({ row, at: dateOf(row) }))
  .filter(({ row, at }) => at && judgeAt(at) && row.judge?.rawText != null && row.config?.judgeModel)
  .sort((a, b) => a.at - b.at)
for (const { row, at } of dated) {
  let request
  const capture = { complete: async r => ((request = r), { text: '{"score": 0}' }) }
  const { JudgeEvaluator } = /** @type {any} */ (judgeAt(at))
  await new JudgeEvaluator({ provider: /** @type {any} */ (capture), model: row.config.judgeModel }).evaluate({ task: { prompt: row.prompt, reference: row.reference }, output: row.output, compileResult: { compileSuccess: true } })
  if (!request) continue
  const { rawText, reasoningText, model, inputTokens, outputTokens, latencyMs } = row.judge
  await put(completionInput(request), { text: rawText, reasoningText, model, inputTokens, outputTokens, latencyMs, finishReason: 'stop' }, at)
  stats.verdicts++
}
await flush()
console.log(`llm cache: ${stats.steps} answers read from ${stats.runs} runs (${stats.skipped} steps skipped), ${stats.verdicts} verdicts; ${added} new, for ${answers.size} different prompts`)
await mongoClient.close()
