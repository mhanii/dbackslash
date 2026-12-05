// @ts-check

import { Pipeline } from './Pipeline.js'
import { DirectLLMPipeline } from './DirectLLMPipeline.js'
import { AgentPipeline } from './AgentPipeline.js'

export { Pipeline, DirectLLMPipeline, AgentPipeline }

const REGISTRY = {
  'direct-llm': opts => new DirectLLMPipeline(opts),
  agent: opts => new AgentPipeline(opts),
}

/**
 * @param {string} name
 * @param {Object} opts
 * @returns {Pipeline}
 */
export function pipelineFromName(name, opts) {
  const factory = REGISTRY[name]
  if (!factory) {
    throw new Error(
      `Unknown pipeline "${name}". Registered: ${Object.keys(REGISTRY).join(', ')}`
    )
  }
  return factory(opts)
}

export function listPipelines() {
  return Object.keys(REGISTRY)
}
