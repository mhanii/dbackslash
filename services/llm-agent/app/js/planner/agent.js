// @ts-check

import { generateText } from 'ai'
import { runAgentLoop } from '../agentLoop.js'
import { ContextManager } from '../context/ContextManager.js'
import { extractJson } from '../llmJson.js'

/**
 * An LLM with tools that remembers its conversation: the planner, and every
 * writer.
 *
 * @typedef {{model: any, temperature?: number, abortSignal: AbortSignal, generate?: any}} Llm
 */
export class Agent {
  /**
   * @param {{name: string, system: string, ctx: import('../types.js').RunContext, llm: Llm, recordStep: import('../agentLoop.js').RecordStep, maxOutputTokens?: number}} p
   *   maxOutputTokens: reasoning and answer of one call; a reply cut off there is not taken
   */
  constructor({ name, system, ctx, llm, recordStep, maxOutputTokens = 64_000 }) {
    this.name = name
    this.maxOutputTokens = maxOutputTokens
    /** the last answer reached maxOutputTokens */
    this.cutOff = false
    this.system = system
    this.llm = llm
    this.recordStep = recordStep
    this.cm = new ContextManager({
      runId: ctx.runId,
      projectId: ctx.projectId,
      // the steps of the run hold every message
      store: { appendContextItem: async () => {}, markContextItemReplaced: async () => {} },
    })
  }

  /**
   * Tell it something, and let it work until it answers.
   * @param {string} message
   * @param {{tools: Record<string, any>, maxSteps: number, shouldStop?: () => boolean}} options
   * @returns {Promise<string>} its answer; '' when it stopped, or ran out of steps, before it had one
   */
  async say(message, { tools, maxSteps, shouldStop }) {
    const add = (kind, role, content) => this.cm.add({ kind, role, source: { kind: 'agent', ref: this.name }, content, addedBy: 'planner' })
    if (!this.cm.items.length) await add('system_prompt', 'system', this.system)
    // the reasoning of earlier answers is not sent again: only their result counts. One cut off at the
    // limit has no result: its reasoning holds the draft, which the next answer can write instead of redoing
    if (!this.cutOff) for (const item of this.cm.list({ kind: 'reasoning' })) item.replacedBy = 'answered'
    await add('user_message', 'user', message)
    const { model, temperature, abortSignal, generate = generateText } = this.llm
    let answered = false
    const text = await runAgentLoop({
      cm: this.cm,
      agentName: this.name,
      model,
      tools,
      temperature,
      maxSteps,
      signal: abortSignal,
      generate: options => generate({ ...options, maxOutputTokens: this.maxOutputTokens, experimental_repairToolCall: repairToolCall }),
      recordStep: async step => {
        // text next to a tool call is a remark, not the answer
        answered = !(/** @type {any} */ (step.output).toolCalls.length)
        this.cutOff = /** @type {any} */ (step.output).finishReason === 'length'
        await this.recordStep({ ...step, name: `planner.${this.name}` })
      },
      shouldStop,
    })
    return answered ? text : ''
  }
}

/** LaTeX in the arguments of a call often has backslashes that are not valid JSON. */
async function repairToolCall({ toolCall }) {
  const input = extractJson(toolCall.input)
  return input && { ...toolCall, input: JSON.stringify(input) }
}

/** Nobody means only the files at the top with "*.tex". @param {Record<string, any>} tools */
export function searchEverywhere(tools) {
  const { grep } = tools
  if (grep) tools.grep = { ...grep, execute: (input, options) => grep.execute({ ...input, ...(input.pathGlob && !input.pathGlob.includes('/') ? { pathGlob: `**/${input.pathGlob}` } : {}) }, options) }
  return tools
}
