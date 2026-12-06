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
const BENCH_RAG_TOOLS = [...BENCH_SINGLE_FILE_TOOLS, 'search_docs']

const BENCH_RAG_COMPILE_TOOLS = [...BENCH_COMPILE_TOOLS, 'search_docs']

// Plan-scoped editing (doc/htn-llm-research.md): a planner fixes the editable
// regions before the loop; the agent can ask it for more via request_scope.
const SCOPE_TOOLS = ['list_anchors', 'request_scope']
const SCOPED_ALLOWED_TOOLS = [...DEFAULT_ALLOWED_TOOLS, ...SCOPE_TOOLS]
const BENCH_SCOPED_TOOLS = [...BENCH_COMPILE_TOOLS, ...SCOPE_TOOLS]
// create_file: new-file objectives; the objective's scope still decides which files
const BENCH_AGENDA_TOOLS = [...BENCH_SCOPED_TOOLS, 'create_file', 'mark_done']

const BENCH_MULTI_FILE_TOOLS = [
  'list_files',
  'read_file',
  'edit_file',
  'create_file',
  'delete_file',
  'move_file',
  'compile_and_check',
]

// Agents that run a planner strategy (planner/strategies.js) differ only in
// the strategy; this is what they run with when the plan does not fit.
const PLANNED_PRODUCT = {
  systemPrompt: withAllowedTools(`${loadPrompt('default')}\n\n${loadPrompt('scoping')}`, SCOPED_ALLOWED_TOOLS),
  allowedTools: SCOPED_ALLOWED_TOOLS,
  maxSteps: 25,
}
const PLANNED_BENCH = {
  systemPrompt: withAllowedTools(loadPrompt('bench-refine'), BENCH_COMPILE_TOOLS),
  allowedTools: BENCH_COMPILE_TOOLS,
  temperature: 0,
  maxSteps: 40,
}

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

  scoped: {
    name: 'scoped',
    description:
      'Default assistant with plan-scoped tools: a planner fixes which regions may change and the agent asks it for more.',
    systemPrompt: withAllowedTools(
      `${loadPrompt('default')}\n\n${loadPrompt('scoping')}`,
      SCOPED_ALLOWED_TOOLS
    ),
    allowedTools: SCOPED_ALLOWED_TOOLS,
    maxSteps: 25,
    planner: 'scoped',
  },

  orders: {
    ...PLANNED_PRODUCT,
    name: 'orders',
    description:
      'Planned assistant, work orders: one planner call writes per-region orders with exact checks, one executor call fills them, code applies/compiles/checks and repairs only failures.',
    planner: 'orders',
  },

  htn: {
    ...PLANNED_PRODUCT,
    name: 'htn',
    description:
      'Planned assistant, HTN: work orders inside a task network decomposed over the LaTeX domain; packages, bibliography entries, file operations and reference updates run in code, with symbolic repair before LLM repair.',
    planner: 'htn',
  },

  'bench-scoped': {
    name: 'bench-scoped',
    description:
      'Benchmark plan-scoped: bench-refine (draft → compile → fix) with planner-fixed edit regions and request_scope.',
    systemPrompt: withAllowedTools(
      `${loadPrompt('bench-refine')}\n\n${loadPrompt('scoping')}`,
      BENCH_SCOPED_TOOLS
    ),
    allowedTools: BENCH_SCOPED_TOOLS,
    temperature: 0,
    maxSteps: 40,
    planner: 'scoped',
  },

  'bench-orders': {
    ...PLANNED_BENCH,
    name: 'bench-orders',
    description: 'Benchmark work orders (see `orders`), falling back to bench-refine tools if the plan does not fit.',
    planner: 'orders',
  },

  'bench-hybrid': {
    ...PLANNED_BENCH,
    name: 'bench-hybrid',
    description: 'Benchmark htn with the planner writing the preamble itself (see `hybrid`), falling back to bench-refine tools if the plan does not fit.',
    planner: 'hybrid',
  },

  'bench-htn': {
    ...PLANNED_BENCH,
    name: 'bench-htn',
    description: 'Benchmark HTN (see `htn`), falling back to bench-refine tools if the plan does not fit.',
    planner: 'htn',
  },

  // the domain-size experiment: bench-htn with 20, 40, 50, 75, 100 features
  ...Object.fromEntries(
    ['20', '40', '50', '75', '100'].map(n => [
      `bench-htn-${n}`,
      { ...PLANNED_BENCH, name: `bench-htn-${n}`, description: `bench-htn with the ${n}-feature domain (planner/featureCatalog.js).`, planner: `htn-${n}` },
    ])
  ),
  ...Object.fromEntries(
    ['20', '40', '50', '75', '100'].map(n => [
      `bench-hybrid-${n}`,
      { ...PLANNED_BENCH, name: `bench-hybrid-${n}`, description: `bench-hybrid with the ${n}-feature domain (planner/featureCatalog.js).`, planner: `hybrid-${n}` },
    ])
  ),

  'bench-htn-agent': {
    ...PLANNED_BENCH,
    name: 'bench-htn-agent',
    description:
      'Benchmark HTN agent: the htn plan as a to-do list worked through by the agent loop, one objective at a time, with that objective\'s regions and tools only; mark_done runs its checks. Code runs file operations only.',
    systemPrompt: withAllowedTools(`${loadPrompt('bench-refine')}\n\n${loadPrompt('agenda')}`, BENCH_AGENDA_TOOLS),
    allowedTools: BENCH_AGENDA_TOOLS,
    planner: 'htn-agent',
  },

  'bench-req': {
    name: 'bench-req',
    description:
      'Benchmark requirement checks: bench-refine plus a planner-extracted tree of hard requirements, verified symbolically when the agent stops.',
    systemPrompt: withAllowedTools(loadPrompt('bench-refine'), BENCH_COMPILE_TOOLS),
    allowedTools: BENCH_COMPILE_TOOLS,
    temperature: 0,
    maxSteps: 40,
    planner: 'req',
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
