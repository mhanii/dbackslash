// @ts-check

import { generateText } from 'ai'

/**
 * Parse a JSON object out of a model reply, tolerating code fences, prose
 * around the object and LaTeX backslashes that are not valid JSON escapes.
 *
 * @param {string} text
 * @returns {any|null}
 */
export function extractJson(text) {
  if (!text) return null
  const trimmed = text.trim()
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const candidate = fence ? fence[1] : trimmed
  const direct = tolerantParse(candidate)
  if (direct) return direct
  const start = candidate.indexOf('{')
  const end = candidate.lastIndexOf('}')
  if (start === -1 || end <= start) return null
  return tolerantParse(candidate.slice(start, end + 1))
}

/** @param {string} s */
function tolerantParse(s) {
  try {
    return JSON.parse(s)
  } catch {}
  const escaped = s.replace(/\\\\|\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})/g, m =>
    m === '\\\\' ? m : '\\\\'
  )
  try {
    return JSON.parse(escaped)
  } catch {
    return null
  }
}

/**
 * @typedef {Object} JsonCallResult
 * @property {any} value
 * @property {number} inputTokens
 * @property {number} outputTokens
 * @property {number} latencyMs
 * @property {{system: string, prompt: string, replies: string[]}} trace  the full exchange
 */

/**
 * One planner LLM call that must return JSON matching `schema` (zod).
 * Retries with a firmer instruction when the reply does not parse or
 * validate. Token usage of every attempt is summed so the planner's cost is
 * charged to the run.
 *
 * @param {{ model: any, system: string, prompt: string, schema: import('zod').ZodTypeAny, temperature?: number, abortSignal?: AbortSignal, maxOutputTokens?: number, attempts?: number, generate?: typeof generateText }} opts
 * @returns {Promise<JsonCallResult>}
 */
export async function callJson({
  model,
  system,
  prompt,
  schema,
  temperature,
  abortSignal,
  maxOutputTokens,
  attempts = 3,
  generate = generateText,
}) {
  const started = Date.now()
  let inputTokens = 0
  let outputTokens = 0
  let lastError = 'no reply'
  const replies = []
  for (let attempt = 0; attempt < attempts; attempt++) {
    const nudge =
      attempt === 0
        ? ''
        : `\n\nYour previous reply was invalid (${lastError}). Reply with ONLY the JSON object.`
    const result = await generate({
      model,
      system,
      prompt: prompt + nudge,
      abortSignal,
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
      ...(temperature != null ? { temperature } : {}),
    })
    inputTokens += result.usage?.inputTokens ?? 0
    outputTokens += result.usage?.outputTokens ?? 0
    replies.push(result.text ?? '')
    const parsed = extractJson(result.text ?? '')
    if (!parsed) {
      lastError = 'not JSON'
      continue
    }
    const checked = schema.safeParse(parsed)
    if (checked.success) {
      return {
        value: checked.data,
        inputTokens,
        outputTokens,
        latencyMs: Date.now() - started,
        // full exchange, stored on the run step for inspection
        trace: { system, prompt, replies },
      }
    }
    lastError = checked.error.issues
      .slice(0, 3)
      .map(i => `${i.path.join('.')}: ${i.message}`)
      .join('; ')
  }
  // the attempts were paid for: the caller charges them before falling back
  throw Object.assign(new Error(`planner reply invalid after ${attempts} attempts: ${lastError}`), {
    usage: { inputTokens, outputTokens, latencyMs: Date.now() - started },
  })
}
