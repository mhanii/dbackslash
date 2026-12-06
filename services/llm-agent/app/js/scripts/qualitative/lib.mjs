// @ts-check

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import Settings from '@overleaf/settings'
import { providerFromEnv } from '../../providers/index.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '../../../../../../')
export const EXPORT_DIR = path.join(REPO_ROOT, 'doc', 'llatex_export')
export const ANALYSIS_DIR = path.join(EXPORT_DIR, 'analysis')
export const CONVERSATIONS_FILE = path.join(
  EXPORT_DIR,
  'all_conversations.json'
)

export const EXCLUDED_USERS = new Set(['mhani@correo.ugr.es'])

export function ensureAnalysisDir() {
  fs.mkdirSync(ANALYSIS_DIR, { recursive: true })
}

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

export function readJsonl(file) {
  if (!fs.existsSync(file)) return []
  return fs
    .readFileSync(file, 'utf8')
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line))
}

export function appendJsonl(file, record) {
  fs.appendFileSync(file, JSON.stringify(record) + '\n')
}

export function writeJsonl(file, records) {
  fs.writeFileSync(
    file,
    records.map(r => JSON.stringify(r)).join('\n') + (records.length ? '\n' : '')
  )
}

export function writeJson(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
}

export function writeCsv(file, rows, columns) {
  const escape = value => {
    const s = value == null ? '' : String(value)
    return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s
  }
  const lines = [
    columns.join(','),
    ...rows.map(row => columns.map(c => escape(row[c])).join(',')),
  ]
  fs.writeFileSync(file, lines.join('\n') + '\n')
}

/**
 * Load the qualitative sample: non-empty conversations not authored by the
 * developer account. Returns conversations in the export's shape, sorted by
 * creation date.
 */
export function loadSample({ includeDeveloper = false } = {}) {
  const data = readJson(CONVERSATIONS_FILE)
  const conversations = data.agent_conversations
    .filter(c => includeDeveloper || !EXCLUDED_USERS.has(c.created_by.email))
    .filter(c => Array.isArray(c.messages) && c.messages.length > 0)
    .sort((a, b) => a.created.localeCompare(b.created))
  return conversations
}

export function isReactionTurn(messages, index) {
  return (
    index > 0 &&
    messages[index].role === 'user' &&
    messages[index - 1].role === 'assistant'
  )
}

/**
 * Number of user turns that follow an assistant turn — the reaction-codable
 * unit of analysis.
 */
export function countReactionTurns(conversation) {
  let count = 0
  for (let i = 0; i < conversation.messages.length; i++) {
    if (isReactionTurn(conversation.messages, i)) count++
  }
  return count
}

export function provider() {
  return providerFromEnv()
}

export function judgeModel() {
  return process.env.LLM_JUDGE_MODEL || Settings.llm.defaultModel
}

/**
 * Extract a JSON object from a model response, tolerating code fences and
 * surrounding prose. Mirrors the tolerant parsing used by JudgeEvaluator.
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
  if (start === -1 || end === -1 || end <= start) return null
  return tolerantParse(candidate.slice(start, end + 1))
}

function tolerantParse(s) {
  try {
    return JSON.parse(s)
  } catch {}
  // Double every backslash that is not part of a valid JSON escape. `\u`
  // only counts as valid when followed by four hex digits — LaTeX text like
  // `\usepackage` otherwise looks like a broken unicode escape.
  const escaped = s.replace(
    /\\\\|\\(?!["\\/bfnrt]|u[0-9a-fA-F]{4})/g,
    m => (m === '\\\\' ? m : '\\\\')
  )
  try {
    return JSON.parse(escaped)
  } catch {
    return null
  }
}

/**
 * Call the judge with retries. Returns { text, model, inputTokens,
 * outputTokens, latencyMs } or throws after the final attempt.
 */
export async function judgeComplete(
  { system, user, maxTokens = 8000, temperature = 0 },
  { retries = 2, retryDelayMs = 2000 } = {}
) {
  const client = provider()
  const model = judgeModel()
  let lastError
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const result = await client.complete({
        system,
        messages: [{ role: 'user', content: user }],
        model,
        temperature,
        maxTokens,
      })
      return result
    } catch (err) {
      lastError = err
      if (attempt < retries) {
        await new Promise(resolve => setTimeout(resolve, retryDelayMs))
      }
    }
  }
  throw lastError
}

/**
 * Render a conversation as an indexed transcript for the judge:
 * `[0] USER: ...`, `[1] ASSISTANT: ...`. Full text is preserved.
 */
export function renderTranscript(messages) {
  return messages
    .map((m, i) => {
      const role = m.role === 'user' ? 'USER' : 'ASSISTANT'
      return `[${i}] ${role}: ${m.content ?? ''}`
    })
    .join('\n\n')
}

export function conversationMeta(conversation) {
  return {
    id: conversation.id,
    title: conversation.title,
    project: conversation.project?.name ?? null,
    projectId: conversation.project?.id ?? null,
    author: conversation.created_by?.email ?? null,
    authorName: conversation.created_by?.name ?? null,
    created: conversation.created,
    messageCount: conversation.messages.length,
    userTurns: conversation.messages.filter(m => m.role === 'user').length,
    assistantTurns: conversation.messages.filter(m => m.role === 'assistant')
      .length,
    reactionTurns: countReactionTurns(conversation),
  }
}

export function slugify(s) {
  return (s ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
}
