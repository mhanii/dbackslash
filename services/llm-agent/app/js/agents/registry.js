// @ts-check

import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { TOOL_REGISTRY } from '../tools/registry.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * @param {string} name
 * @returns {string}
 */
function loadPrompt(name) {
  return readFileSync(join(__dirname, 'prompts', `${name}.txt`), 'utf8').trim()
}

/**
 * Compose the final system prompt: agent's base personality + a "## Your tools"
 * section listing only the tools this agent is allowed to call. Keeps the
 * prompt honest — agents never see tools they cannot invoke.
 *
 * @param {string} basePrompt
 * @param {string[]} allowedTools
 * @returns {string}
 */
function withAllowedTools(basePrompt, allowedTools) {
  const lines = []
  for (const name of allowedTools) {
    const tool = TOOL_REGISTRY[name]
    if (!tool) continue
    lines.push(`- \`${name}\` — ${tool.usagePrompt}`)
  }
  return `${basePrompt}\n\n## Your tools\n\n${lines.join('\n')}`
}

/**
 * Canonical catalog of all agents. Single source of truth — no caller defines
 * system prompts or tool selections anywhere else.
 *
 * @type {Record<string, import('./types.js').AgentInfo>}
 */
const DEFAULT_ALLOWED_TOOLS = [
  'list_files',
  'read_file',
  'grep',
  'create_file',
  'edit_file',
  'delete_file',
  'move_file',
  'get_outline',
  'check_syntax',
  'compile_and_check',
  'pdf_facts',
  'list_skills',
  'read_skill',
  'search_docs',
  'ask_question',
]

const READONLY_ALLOWED_TOOLS = [
  'list_files',
  'read_file',
  'grep',
  'get_outline',
  'check_syntax',
  'compile_and_check',
  'get_pdf_page',
  'pdf_facts',
  'list_skills',
  'read_skill',
  'search_docs',
  'ask_question',
]

// Benchmark agents (OP2a): each is one reasoning technique expressed as a
// prompt + tool subset, driven by the `agent` benchmark pipeline against a
// throwaway project. Single-file variants exclude create/delete/move so the
// model is forced to produce everything in main.tex; ask_question and skills
// are excluded everywhere — there is no user, and skills would confound the
// technique comparison. search_docs appears only in the bench-rag* arms (OP2b).
const BENCH_SINGLE_FILE_TOOLS = ['list_files', 'read_file', 'edit_file']

const BENCH_COMPILE_TOOLS = [...BENCH_SINGLE_FILE_TOOLS, 'compile_and_check']

// OP2b: retrieval over the LaTeX2e manual, layered on the no-compiler
// baseline and on the best OP2a arm so its effect can be isolated in both.
// bench-refine with the PDF facts the htn arm's checks read
const BENCH_PDF_TOOLS = [...BENCH_COMPILE_TOOLS, 'pdf_facts']

const BENCH_RAG_TOOLS = [...BENCH_SINGLE_FILE_TOOLS, 'search_docs']

const BENCH_RAG_COMPILE_TOOLS = [...BENCH_COMPILE_TOOLS, 'search_docs']

const BENCH_MULTI_FILE_TOOLS = [
  'list_files',
  'read_file',
  'edit_file',
  'create_file',
  'delete_file',
  'move_file',
  'compile_and_check',
]

// What the htn planner reads the project with: its map lists every file with
// its size and parts (no list_files, get_outline); pdf_facts says what is on a
// page (get_pdf_page sends an image as text). It writes no LaTeX: how to write
// it (skills, the manual) is for the writers.
// the planner is told whether the result compiled, so it needs no compile tool of its own (6 uses in 269 calls
// of TeXpert and the edit scenarios, for ~1k tokens in each)
const PLANNER_TOOLS = ['read_file', 'grep', 'pdf_facts', 'ask_question']
const WRITER_TOOLS = ['read_file', 'grep', 'get_outline', 'list_skills', 'read_skill', 'search_docs']

// No user, skills or manual in the benchmark (see above).
const BENCH_PLANNER_TOOLS = PLANNER_TOOLS.filter(t => t !== 'ask_question')
const BENCH_WRITER_TOOLS = WRITER_TOOLS.filter(t => !['list_skills', 'read_skill', 'search_docs'].includes(t))

export const AGENT_REGISTRY = {
  default: {
    name: 'default',
    description:
      'Full-access LaTeX editing assistant. Can read, edit, create, delete, and move files; check syntax; compile; view PDF pages.',
    systemPrompt: withAllowedTools(loadPrompt('default'), DEFAULT_ALLOWED_TOOLS),
    allowedTools: DEFAULT_ALLOWED_TOOLS,
    maxSteps: 25,
  },

  readonly: {
    name: 'readonly',
    description:
      'Read-only LaTeX explorer. Cannot mutate files, but can read, outline, syntax-check, compile and inspect PDF pages.',
    systemPrompt: withAllowedTools(
      loadPrompt('readonly'),
      READONLY_ALLOWED_TOOLS
    ),
    allowedTools: READONLY_ALLOWED_TOOLS,
    maxSteps: 10,
  },

  'bench-base': {
    name: 'bench-base',
    description:
      'Benchmark baseline: single-file, no reasoning scaffold, no compiler feedback.',
    systemPrompt: withAllowedTools(
      loadPrompt('bench-base'),
      BENCH_SINGLE_FILE_TOOLS
    ),
    allowedTools: BENCH_SINGLE_FILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-cot': {
    name: 'bench-cot',
    description:
      'Benchmark CoT: single-file, explicit plan-first prompting, no compiler feedback.',
    systemPrompt: withAllowedTools(
      loadPrompt('bench-cot'),
      BENCH_SINGLE_FILE_TOOLS
    ),
    allowedTools: BENCH_SINGLE_FILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-selfcritique': {
    name: 'bench-selfcritique',
    description:
      'Benchmark Self-Refine: single-file, draft → self-critique → revise loop, no compiler feedback.',
    systemPrompt: withAllowedTools(
      loadPrompt('bench-selfcritique'),
      BENCH_SINGLE_FILE_TOOLS
    ),
    allowedTools: BENCH_SINGLE_FILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-react': {
    name: 'bench-react',
    description:
      'Benchmark ReAct: single-file, explicit reason–act–observe cycles with compiler feedback.',
    systemPrompt: withAllowedTools(
      loadPrompt('bench-react'),
      BENCH_COMPILE_TOOLS
    ),
    allowedTools: BENCH_COMPILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-refine': {
    name: 'bench-refine',
    description:
      'Benchmark Reflexion-style: single-file, draft → compile → fix loop driven by compiler errors.',
    systemPrompt: withAllowedTools(
      loadPrompt('bench-refine'),
      BENCH_COMPILE_TOOLS
    ),
    allowedTools: BENCH_COMPILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-rag': {
    name: 'bench-rag',
    description:
      'Benchmark RAG (OP2b): single-file, manual lookup via search_docs before drafting, no compiler feedback.',
    systemPrompt: withAllowedTools(loadPrompt('bench-rag'), BENCH_RAG_TOOLS),
    allowedTools: BENCH_RAG_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-rag-refine': {
    name: 'bench-rag-refine',
    description:
      'Benchmark RAG + Reflexion (OP2b): single-file, manual lookup via search_docs, draft → compile → fix loop.',
    systemPrompt: withAllowedTools(
      loadPrompt('bench-rag-refine'),
      BENCH_RAG_COMPILE_TOOLS
    ),
    allowedTools: BENCH_RAG_COMPILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-multi': {
    name: 'bench-multi',
    description:
      'Benchmark multi-file: decompose the document into \\input parts, with compiler feedback.',
    systemPrompt: withAllowedTools(
      loadPrompt('bench-multi'),
      BENCH_MULTI_FILE_TOOLS
    ),
    allowedTools: BENCH_MULTI_FILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  // The planner (planner/index.js) instead of the agent loop; the rest of the
  // entry is the agent that takes over when no plan fits.
  htn: {
    name: 'htn',
    description:
      'Planned assistant: a planner reads the project and plans the change, code does what needs no LLM, writers do the text at the same time, and the plan is tested on the compiled result and decomposed again until it holds. A new document is written by one writer, unless one answer cannot hold it.',
    systemPrompt: withAllowedTools(loadPrompt('default'), DEFAULT_ALLOWED_TOOLS),
    allowedTools: DEFAULT_ALLOWED_TOOLS,
    maxSteps: 25,
    features: 50,
    plannerTools: PLANNER_TOOLS,
    writerTools: WRITER_TOOLS,
    soloWhenEmpty: true,
  },

  'bench-pdf': {
    name: 'bench-pdf',
    description: 'Benchmark bench-refine with pdf_facts: the same prompt, and the PDF facts bench-htn checks on.',
    systemPrompt: withAllowedTools(loadPrompt('bench-refine'), BENCH_PDF_TOOLS),
    allowedTools: BENCH_PDF_TOOLS,
    temperature: 0,
    maxSteps: 40,
  },

  'bench-htn': {
    name: 'bench-htn',
    description: 'Benchmark htn; the number of features is set with --features.',
    systemPrompt: withAllowedTools(loadPrompt('bench-refine'), BENCH_COMPILE_TOOLS),
    allowedTools: BENCH_COMPILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
    features: 50,
    plannerTools: BENCH_PLANNER_TOOLS,
    writerTools: BENCH_WRITER_TOOLS,
    // its projects have no image files
    image: 'example-image',
    replyByCode: true,
  },
  'bench-htn-auto': {
    name: 'bench-htn-auto',
    description: 'Benchmark htn: one writer for a new document (the planner when one answer cannot hold it), the planner for an existing one.',
    systemPrompt: withAllowedTools(loadPrompt('bench-refine'), BENCH_COMPILE_TOOLS),
    allowedTools: BENCH_COMPILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
    features: 50,
    plannerTools: BENCH_PLANNER_TOOLS,
    writerTools: BENCH_WRITER_TOOLS,
    // its projects have no image files
    image: 'example-image',
    replyByCode: true,
    soloWhenEmpty: true,
  },
  'bench-htn-solo': {
    name: 'bench-htn-solo',
    description: 'Benchmark htn without its planner: one writer for the whole file, with all of the htn code.',
    systemPrompt: withAllowedTools(loadPrompt('bench-refine'), BENCH_COMPILE_TOOLS),
    allowedTools: BENCH_COMPILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
    features: 50,
    writerTools: BENCH_WRITER_TOOLS,
    // its projects have no image files
    image: 'example-image',
    replyByCode: true,
    noPlanner: true,
  },
}

/**
 * Look up an agent by name.
 * @param {string} name
 * @returns {import('./types.js').AgentInfo | undefined}
 */
export function getAgent(name) {
  return AGENT_REGISTRY[name]
}

/**
 * @returns {import('./types.js').AgentInfo[]}
 */
export function listAgents() {
  return Object.values(AGENT_REGISTRY)
}

/**
 * @returns {import('./types.js').AgentInfo}
 */
export function defaultAgent() {
  const a = AGENT_REGISTRY.default
  if (!a) throw new Error('default agent not registered')
  return a
}
