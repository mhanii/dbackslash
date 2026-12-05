#!/usr/bin/env node
// @ts-check

// Qualitative coding of real user conversations (OP4b).
//
// Three judge passes, all on full text (no truncation):
//   1. conversation level: outcome, task type, staged flag  (1 call/conv)
//   2. reaction level: category + evidence per reaction turn (1 call/turn)
//   3. clarity level: 0-10 clarity score per assistant turn  (1 call/turn)
//
// Per-turn calls avoid the index-drift problem of a single whole-conversation
// call when users send several messages in a row (no assistant turn between).
//
// Reads  doc/llatex_export/all_conversations.json (developer excluded)
// Writes doc/llatex_export/analysis/{conversation_coding,reactions,assistant_clarity}.jsonl
//
// Usage (from services/llm-agent):
//   node --env-file=../../develop/.env app/js/scripts/qualitative/code.mjs
//     [--limit N] [--only <conversationId>] [--model <slug>] [--concurrency N]

import path from 'node:path'
import minimist from 'minimist'

import {
  ANALYSIS_DIR,
  ensureAnalysisDir,
  isReactionTurn,
  judgeComplete,
  judgeModel,
  loadSample,
  renderTranscript,
  conversationMeta,
  extractJson,
  writeJson,
  writeJsonl,
} from './lib.mjs'
import {
  CONVERSATION_SYSTEM,
  REACTION_SYSTEM,
  CLARITY_SYSTEM,
  REACTIONS,
  TASK_TYPES,
  OUTCOMES,
  conversationUserPrompt,
  reactionUserPrompt,
  clarityUserPrompt,
} from './prompts.mjs'

const argv = minimist(process.argv.slice(2), {
  string: ['only', 'model'],
  default: { concurrency: 4 },
})

if (argv.model) {
  process.env.LLM_JUDGE_MODEL = argv.model
}

const CODING_FILE = path.join(ANALYSIS_DIR, 'conversation_coding.jsonl')
const REACTIONS_FILE = path.join(ANALYSIS_DIR, 'reactions.jsonl')
const CLARITY_FILE = path.join(ANALYSIS_DIR, 'assistant_clarity.jsonl')

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  async function worker() {
    while (true) {
      const index = next++
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  }
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    () => worker()
  )
  await Promise.all(workers)
  return results
}

function findPreviousUser(messages, index) {
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i].role === 'user') return messages[i]
  }
  return null
}

function findPreviousAssistant(messages, index) {
  for (let i = index - 1; i >= 0; i--) {
    if (messages[i].role === 'assistant') return messages[i]
  }
  return null
}

function judgeMeta(result) {
  return {
    model: result.model,
    inputTokens: result.inputTokens,
    outputTokens: result.outputTokens,
    latencyMs: result.latencyMs,
  }
}

// Small models occasionally answer with prose or markdown instead of JSON.
// Retry the call with a firmer instruction before giving up.
async function judgeJson({ system, user, maxTokens, attempts = 3 }) {
  let lastRaw = null
  for (let attempt = 0; attempt < attempts; attempt++) {
    const nudge =
      attempt === 0
        ? ''
        : '\n\nIMPORTANTE: responde ÚNICAMENTE con el objeto JSON, sin texto adicional ni markdown.'
    const result = await judgeComplete({
      system,
      user: user + nudge,
      maxTokens,
    })
    lastRaw = result.text
    const parsed = extractJson(result.text)
    if (parsed) return { parsed, result }
  }
  const err = new Error('unparseable judge response')
  err.raw = lastRaw
  throw err
}

async function codeConversation(conversation) {
  const { parsed: coding, result } = await judgeJson({
    system: CONVERSATION_SYSTEM,
    user: conversationUserPrompt(
      conversation,
      renderTranscript(conversation.messages)
    ),
    maxTokens: 4000,
  })
  const problems = []
  if (!OUTCOMES.includes(coding.outcome)) {
    problems.push(`outcome inválido: ${coding.outcome}`)
  }
  if (!TASK_TYPES.includes(coding.task_type)) {
    problems.push(`task_type inválido: ${coding.task_type}`)
  }
  return { coding, problems, judge: result }
}

async function codeReaction(conversation, index) {
  const messages = conversation.messages
  const { parsed, result } = await judgeJson({
    system: REACTION_SYSTEM,
    user: reactionUserPrompt(conversation, {
      previousUser: findPreviousUser(messages, index)?.content,
      previousAssistant: findPreviousAssistant(messages, index)?.content,
      current: messages[index].content,
    }),
    maxTokens: 2000,
  })
  const problems = []
  if (!REACTIONS.includes(parsed.reaction)) {
    problems.push(`reaction inválida: ${parsed.reaction}`)
  }
  return { parsed, problems, judge: result }
}

async function codeClarity(conversation, index) {
  const messages = conversation.messages
  const { parsed, result } = await judgeJson({
    system: CLARITY_SYSTEM,
    user: clarityUserPrompt(conversation, {
      previousUser: findPreviousUser(messages, index)?.content,
      current: messages[index].content,
    }),
    maxTokens: 2000,
  })
  const problems = []
  if (
    typeof parsed.score !== 'number' ||
    !Number.isFinite(parsed.score) ||
    parsed.score < 0 ||
    parsed.score > 10
  ) {
    problems.push(`score inválido: ${parsed.score}`)
  }
  return { parsed, problems, judge: result }
}

async function main() {
  ensureAnalysisDir()
  const concurrency = Math.max(1, Number(argv.concurrency) || 4)
  const sample = loadSample()

  let targets = sample
  if (argv.only) targets = targets.filter(c => c.id === argv.only)
  if (argv.limit != null) targets = targets.slice(0, Number(argv.limit))

  console.log(
    `sample: ${sample.length} conversations, coding ${targets.length} with ${argv.model || judgeModel()} (concurrency ${concurrency})`
  )

  const codingRows = []
  const reactionRows = []
  const clarityRows = []
  const failures = []

  await mapWithConcurrency(targets, concurrency, async conversation => {
    const meta = conversationMeta(conversation)

    let conversationCoding = null
    try {
      const { coding, problems, judge } = await codeConversation(conversation)
      conversationCoding = { coding, problems, judge: judgeMeta(judge) }
    } catch (err) {
      failures.push({
        conversationId: conversation.id,
        pass: 'conversation',
        error: err.message,
        raw: err.raw ?? null,
      })
    }

    const taskType = conversationCoding?.coding?.task_type ?? null
    const outcome = conversationCoding?.coding?.outcome ?? null
    const staged = conversationCoding?.coding?.appears_staged === true

    const reactionIndices = []
    const assistantIndices = []
    for (let i = 0; i < conversation.messages.length; i++) {
      if (isReactionTurn(conversation.messages, i)) reactionIndices.push(i)
      if (conversation.messages[i].role === 'assistant') assistantIndices.push(i)
    }

    const reactions = await mapWithConcurrency(
      reactionIndices,
      concurrency,
      async index => {
        try {
          const { parsed, problems, judge } = await codeReaction(
            conversation,
            index
          )
          return { index, parsed, problems, judge: judgeMeta(judge) }
        } catch (err) {
          failures.push({
            conversationId: conversation.id,
            pass: `reaction:${index}`,
            error: err.message,
            raw: err.raw ?? null,
          })
          return { index, parsed: null, problems: ['call-failed'] }
        }
      }
    )

    const clarity = await mapWithConcurrency(
      assistantIndices,
      concurrency,
      async index => {
        try {
          const { parsed, problems, judge } = await codeClarity(
            conversation,
            index
          )
          return { index, parsed, problems, judge: judgeMeta(judge) }
        } catch (err) {
          failures.push({
            conversationId: conversation.id,
            pass: `clarity:${index}`,
            error: err.message,
            raw: err.raw ?? null,
          })
          return { index, parsed: null, problems: ['call-failed'] }
        }
      }
    )

    codingRows.push({
      conversationId: conversation.id,
      ...meta,
      coding: conversationCoding?.coding ?? null,
      problems: conversationCoding?.problems ?? [],
      judge: conversationCoding?.judge ?? null,
    })

    for (const entry of reactions) {
      const message = conversation.messages[entry.index]
      reactionRows.push({
        conversationId: conversation.id,
        conversationTitle: conversation.title,
        project: meta.project,
        author: meta.author,
        messageIndex: entry.index,
        messageCreated: message.created,
        reaction: entry.parsed?.reaction ?? null,
        evidence: entry.parsed?.evidence ?? '',
        userText: message.content,
        previousAssistantText:
          findPreviousAssistant(conversation.messages, entry.index)?.content ??
          '',
        previousUserText:
          findPreviousUser(conversation.messages, entry.index - 1)?.content ??
          '',
        taskType,
        outcome,
        appearsStaged: staged,
        problems: entry.problems,
        judge: entry.judge ?? null,
      })
    }

    for (const entry of clarity) {
      const message = conversation.messages[entry.index]
      clarityRows.push({
        conversationId: conversation.id,
        conversationTitle: conversation.title,
        project: meta.project,
        author: meta.author,
        messageIndex: entry.index,
        messageCreated: message.created,
        score: entry.parsed?.score ?? null,
        notes: entry.parsed?.notes ?? '',
        taskType,
        outcome,
        appearsStaged: staged,
        problems: entry.problems,
        judge: entry.judge ?? null,
      })
    }

    console.log(
      `  ${meta.id} ${meta.title.slice(0, 45)} → ${outcome}/${taskType} ` +
        `(${reactions.length} reacciones, ${clarity.length} respuestas)`
    )
  })

  codingRows.sort((a, b) => a.created.localeCompare(b.created))
  writeJsonl(CODING_FILE, codingRows)
  writeJsonl(REACTIONS_FILE, reactionRows)
  writeJsonl(CLARITY_FILE, clarityRows)
  writeJson(path.join(ANALYSIS_DIR, 'coding_run.json'), {
    codedAt: new Date().toISOString(),
    judgeModel: argv.model || judgeModel(),
    conversations: codingRows.length,
    reactionTurns: reactionRows.length,
    assistantTurns: clarityRows.length,
    failures,
  })

  console.log(
    `wrote ${codingRows.length} conversations, ${reactionRows.length} reactions, ${clarityRows.length} clarity rows, ${failures.length} failures`
  )
}

await main()
