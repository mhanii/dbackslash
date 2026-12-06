#!/usr/bin/env node
// @ts-check

// Scope / checkability pass over real user requests (HTN research line, see
// doc/htn-llm-research.md). For every user turn in the qualitative sample it
// asks the judge which part of the document the request targets and which of
// its requirements a program could verify. Answers the question: how much of
// real usage would plan-scoped tools and hard requirement checks cover?
//
// Reads  doc/llatex_export/all_conversations.json (developer excluded)
// Writes doc/llatex_export/analysis/scope_check.jsonl and prints a summary.
//
// Usage (from services/llm-agent):
//   node --env-file=../../develop/.env app/js/scripts/qualitative/scope.mjs
//     [--limit N] [--model <slug>] [--concurrency N]

import path from 'node:path'
import minimist from 'minimist'

import {
  ANALYSIS_DIR,
  ensureAnalysisDir,
  extractJson,
  judgeComplete,
  judgeModel,
  loadSample,
  writeJsonl,
} from './lib.mjs'
import {
  CHECK_KINDS,
  SCOPE_KINDS,
  SCOPE_SYSTEM,
  scopeUserPrompt,
} from './prompts.mjs'

const argv = minimist(process.argv.slice(2), {
  string: ['model'],
  default: { concurrency: 4 },
})
if (argv.model) process.env.LLM_JUDGE_MODEL = argv.model

const OUT_FILE = path.join(ANALYSIS_DIR, 'scope_check.jsonl')

async function classify(previousAssistant, current) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const nudge =
      attempt === 0 ? '' : '\n\nIMPORTANTE: responde ÚNICAMENTE con el objeto JSON.'
    const result = await judgeComplete({
      system: SCOPE_SYSTEM,
      user: scopeUserPrompt({ previousAssistant, current }) + nudge,
      maxTokens: 2000,
    })
    const parsed = extractJson(result.text)
    if (parsed && SCOPE_KINDS.includes(parsed.scope_kind)) {
      parsed.checkable = (parsed.checkable ?? []).filter(c =>
        CHECK_KINDS.includes(c?.kind)
      )
      return parsed
    }
  }
  return null
}

async function main() {
  ensureAnalysisDir()
  const units = []
  for (const conversation of loadSample()) {
    let previousAssistant = null
    for (const [index, message] of conversation.messages.entries()) {
      if (message.role === 'assistant') previousAssistant = message.content
      else
        units.push({
          conversationId: conversation.id,
          messageIndex: index,
          previousAssistant,
          current: message.content ?? '',
        })
    }
  }
  const targets = argv.limit != null ? units.slice(0, Number(argv.limit)) : units
  console.log(`classifying ${targets.length} user requests with ${judgeModel()}`)

  const rows = new Array(targets.length)
  let next = 0
  const concurrency = Math.max(1, Number(argv.concurrency) || 4)
  await Promise.all(
    Array.from({ length: Math.min(concurrency, targets.length) }, async () => {
      while (next < targets.length) {
        const i = next++
        const unit = targets[i]
        const parsed = await classify(unit.previousAssistant, unit.current).catch(
          () => null
        )
        rows[i] = {
          conversationId: unit.conversationId,
          messageIndex: unit.messageIndex,
          userText: unit.current,
          ...(parsed ?? { scope_kind: null }),
        }
      }
    })
  )
  writeJsonl(OUT_FILE, rows)
  printSummary(rows)
}

function printSummary(rows) {
  const ok = rows.filter(r => r.scope_kind)
  const edits = ok.filter(r => r.scope_kind !== 'no_edicion')
  const pct = (n, d) => (d ? `${((100 * n) / d).toFixed(0)}%` : '-')
  console.log(`\nfailed: ${rows.length - ok.length}/${rows.length}`)
  for (const kind of SCOPE_KINDS) {
    const n = ok.filter(r => r.scope_kind === kind).length
    console.log(`${kind.padEnd(20)} ${String(n).padStart(4)}  ${pct(n, ok.length)}`)
  }
  const withCheck = edits.filter(r => r.checkable.length > 0).length
  const onlyCheck = edits.filter(
    r => r.checkable.length > 0 && (r.n_uncheckable ?? 0) === 0
  ).length
  const multi = edits.filter(r => (r.n_regions ?? 0) >= 2).length
  console.log(`\nedit requests: ${edits.length}`)
  console.log(`  with >=1 checkable requirement: ${withCheck} (${pct(withCheck, edits.length)})`)
  console.log(`  fully checkable:                ${onlyCheck} (${pct(onlyCheck, edits.length)})`)
  console.log(`  targeting >=2 regions:          ${multi} (${pct(multi, edits.length)})`)
  for (const kind of ['fuente', 'compilacion', 'pdf']) {
    const n = edits.reduce(
      (a, r) => a + r.checkable.filter(c => c.kind === kind).length,
      0
    )
    console.log(`  checkable requirements of kind ${kind}: ${n}`)
  }
}

await main()
