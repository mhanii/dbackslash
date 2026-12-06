// @ts-check

import { readFileSync } from 'fs'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { z } from 'zod'
import { listFiles } from './list_files.js'
import { readFile } from './read_file.js'
import { createFile } from './create_file.js'
import { editFile } from './edit_file.js'
import { deleteFile } from './delete_file.js'
import { moveFile } from './move_file.js'
import { getOutline } from './get_outline.js'
import { checkSyntax } from './check_syntax.js'
import { compileAndCheck } from './compile_and_check.js'
import { getPdfPage } from './get_pdf_page.js'
import { listSkills } from './list_skills.js'
import { readSkill } from './read_skill.js'
import { grep } from './grep.js'
import { askQuestion } from './ask_question.js'
import { searchDocs } from './search_docs.js'
import { autoAcceptTrackChangesBeforeEdit } from './auto_accept_track_changes.js'
import { requestScope } from './request_scope.js'
import { listAnchorsTool } from './scope.js'
import { pdfFacts } from './pdf_facts.js'
import { markDone } from './mark_done.js'

const __dirname = dirname(fileURLToPath(import.meta.url))

/**
 * @param {string} name
 * @returns {string}
 */
function loadPrompt(name) {
  return readFileSync(join(__dirname, 'prompts', `${name}.txt`), 'utf8').trim()
}

/**
 * @typedef {Object} ToolDefinition
 * @property {string} description      - full per-tool spec sent to the LLM as the tool schema description
 * @property {string} usagePrompt      - one-line "when to use this" hint composed into the agent system prompt for agents that allow this tool
 * @property {z.ZodTypeAny} inputSchema
 * @property {(input: any, ctx: import('../types.js').RunContext) => Promise<unknown>} execute
 * @property {(input: any, ctx: import('../types.js').RunContext) => Promise<unknown>} [preExecute]  Optional pre-step. If it returns a non-null value, that value becomes the tool output and `execute` is skipped — used e.g. by edit_file to auto-accept pending agent track-changes before editing.
 */

/**
 * Canonical catalog of all tools. Single source of truth — descriptions live
 * in tools/prompts/<name>.txt, schemas + execute functions are wired here.
 *
 * @type {Record<string, ToolDefinition>}
 */
export const TOOL_REGISTRY = {
  list_files: {
    description: loadPrompt('list_files'),
    usagePrompt: 'List every file in the project.',
    inputSchema: z.object({}),
    execute: listFiles,
  },

  read_file: {
    description: loadPrompt('read_file'),
    usagePrompt:
      'Read the contents of a project file. Optionally limit to a line range.',
    inputSchema: z.object({
      path: z.string().describe('File path relative to project root'),
      fromLine: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('First line to read (1-indexed)'),
      toLine: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Last line to read (1-indexed, inclusive)'),
    }),
    execute: readFile,
  },

  create_file: {
    description: loadPrompt('create_file'),
    usagePrompt: 'Create a new file at the given path with optional initial content.',
    inputSchema: z.object({
      path: z.string().describe('File path relative to project root'),
      content: z.string().optional().describe('Initial file content'),
    }),
    execute: createFile,
  },

  edit_file: {
    description: loadPrompt('edit_file'),
    usagePrompt:
      'Replace a verbatim snippet in an existing file. Always read_file first to get the exact text.',
    inputSchema: z.object({
      path: z.string().describe('File path'),
      oldText: z.string().describe('Exact text to replace (must match verbatim)'),
      newText: z.string().describe('Replacement text'),
    }),
    preExecute: autoAcceptTrackChangesBeforeEdit,
    execute: editFile,
  },

  delete_file: {
    description: loadPrompt('delete_file'),
    usagePrompt: 'Delete a file from the project.',
    inputSchema: z.object({
      path: z.string().describe('File path to delete'),
    }),
    execute: deleteFile,
  },

  move_file: {
    description: loadPrompt('move_file'),
    usagePrompt: 'Rename or move a file within the project.',
    inputSchema: z.object({
      oldPath: z.string().describe('Current file path'),
      newPath: z.string().describe('New file path'),
    }),
    execute: moveFile,
  },

  get_outline: {
    description: loadPrompt('get_outline'),
    usagePrompt:
      'List section headings, labels, and structural markers in a .tex file.',
    inputSchema: z.object({
      path: z.string().describe('File path'),
    }),
    execute: getOutline,
  },

  check_syntax: {
    description: loadPrompt('check_syntax'),
    usagePrompt:
      'Static LaTeX syntax check (undefined refs, duplicate labels, unbalanced environments).',
    inputSchema: z.object({
      path: z
        .string()
        .optional()
        .describe('Scope check to a single file, or omit for the whole project'),
    }),
    execute: checkSyntax,
  },

  compile_and_check: {
    description: loadPrompt('compile_and_check'),
    usagePrompt:
      'Compile the project (or a given root file) and return any errors.',
    inputSchema: z.object({
      path: z
        .string()
        .optional()
        .describe('Root document to compile. Omit to use the project default.'),
    }),
    execute: compileAndCheck,
  },

  get_pdf_page: {
    description: loadPrompt('get_pdf_page'),
    usagePrompt: 'Render a page from the compiled PDF as an image.',
    inputSchema: z.object({
      page: z.number().int().positive().describe('1-indexed page number'),
    }),
    execute: getPdfPage,
  },

  list_skills: {
    description: loadPrompt('list_skills'),
    usagePrompt:
      'List available expert skills (guides + reusable LaTeX templates).',
    inputSchema: z.object({}),
    execute: listSkills,
  },

  read_skill: {
    description: loadPrompt('read_skill'),
    usagePrompt:
      'Read a skill guide or one of its templates. Call without `template` first to see the template index.',
    inputSchema: z.object({
      name: z.string().describe('Skill name as returned by list_skills'),
      template: z
        .string()
        .optional()
        .describe(
          'Template filename (e.g. "tcp_state_machine.tex"). Omit to get the guide and template index with descriptions.'
        ),
    }),
    execute: readSkill,
  },

  grep: {
    description: loadPrompt('grep'),
    usagePrompt:
      'Regex search across project files. Prefer over read_file when you only need to know where something appears.',
    inputSchema: z.object({
      pattern: z
        .string()
        .min(1)
        .describe('JavaScript-flavored regular expression to search for'),
      pathGlob: z
        .string()
        .optional()
        .describe(
          'Glob filter for which files to search (e.g. "*.tex", "chapters/*.tex", "**/*.bib"). Omit to search all files.'
        ),
      caseSensitive: z
        .boolean()
        .optional()
        .describe('Match case exactly. Defaults to false (case-insensitive).'),
      maxResults: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Maximum number of matches to return (default 100, max 500).'),
    }),
    execute: grep,
  },

  ask_question: {
    description: loadPrompt('ask_question'),
    usagePrompt:
      'Ask the user a multi-choice clarifying question when a request has 2-4 reasonable interpretations and files cannot disambiguate. Calling this ends your turn.',
    inputSchema: z.object({
      questions: z
        .array(
          z.object({
            question: z
              .string()
              .min(1)
              .describe('The full question text, ending with a question mark.'),
            header: z
              .string()
              .optional()
              .describe(
                'Optional short label (~12 chars) displayed as a chip when multiple questions are shown side by side.'
              ),
            multiSelect: z
              .boolean()
              .optional()
              .describe('Allow more than one option to be selected.'),
            options: z
              .array(
                z.object({
                  label: z
                    .string()
                    .min(1)
                    .describe('Short choice text (1-5 words) shown to the user.'),
                  description: z
                    .string()
                    .optional()
                    .describe('One-sentence context for this option.'),
                })
              )
              .min(2)
              .max(4)
              .describe('2-4 mutually-exclusive choices.'),
          })
        )
        .min(1)
        .max(4)
        .describe('1-4 questions to present to the user at once.'),
    }),
    execute: askQuestion,
  },

  search_docs: {
    description: loadPrompt('search_docs'),
    usagePrompt:
      'Semantic search over the LaTeX2e reference manual. Use it to check command syntax and arguments before writing unfamiliar LaTeX.',
    inputSchema: z.object({
      query: z
        .string()
        .min(1)
        .describe('Natural-language question or command name, e.g. "\\multiput syntax"'),
      maxResults: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('Number of manual sections to return (default 5, max 10).'),
    }),
    execute: searchDocs,
  },

  pdf_facts: {
    description: loadPrompt('pdf_facts'),
    usagePrompt:
      'Compile and get deterministic layout facts about the PDF (overflow, stranded headings, float placement, page count, fonts), for one page or the whole document.',
    inputSchema: z.object({
      page: z
        .number()
        .int()
        .positive()
        .optional()
        .describe('1-indexed page; omit for the whole document'),
    }),
    execute: pdfFacts,
  },

  list_anchors: {
    description: loadPrompt('list_anchors'),
    usagePrompt:
      'List the anchors (preamble, sec:k, env:<name>:k, par:k) of a LaTeX file with their current line ranges.',
    inputSchema: z.object({
      path: z.string().describe('File path'),
    }),
    execute: listAnchorsTool,
  },

  request_scope: {
    description: loadPrompt('request_scope'),
    usagePrompt:
      'Ask the planner to let you edit a region outside your current scope (give the anchor and why).',
    inputSchema: z.object({
      path: z.string().describe('File path'),
      anchor: z
        .string()
        .describe('Anchor id from list_anchors, "file" for the whole file, or "new" to create the file'),
      reason: z.string().describe('One sentence: why the task needs this region'),
    }),
    execute: requestScope,
  },

  mark_done: {
    description: loadPrompt('mark_done'),
    usagePrompt: 'Finish the current to-do objective (its checks and a compile run first).',
    inputSchema: z.object({
      id: z.string().describe('Id of the current objective, from the plan step'),
    }),
    execute: markDone,
  },
}

/**
 * Look up a tool definition by name.
 * @param {string} name
 * @returns {ToolDefinition | undefined}
 */
export function getTool(name) {
  return TOOL_REGISTRY[name]
}

/**
 * @returns {string[]}
 */
export function listTools() {
  return Object.keys(TOOL_REGISTRY)
}
