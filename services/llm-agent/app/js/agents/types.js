// @ts-check

/**
 * Agent metadata. Agents are pure data — the runtime that consumes them
 * (e.g. AgentManager once wired) interprets these fields. No `run` method
 * is defined here so that experimenting with new agents is a pure config
 * change: add an entry to the registry, ship a system prompt, and choose
 * which tool names from TOOL_REGISTRY are allowed.
 *
 * @typedef {Object} AgentInfo
 * @property {string} name             - unique identifier, e.g. 'default'
 * @property {string} description      - human-readable, shown in pickers
 * @property {string} systemPrompt     - prepended as the system message
 * @property {string[]} allowedTools   - subset of names from TOOL_REGISTRY
 * @property {string} [model]          - optional model slug; falls back to Settings.llm.defaultModel
 * @property {number} [temperature]
 * @property {number} [maxSteps]       - tool-call iterations cap
 * @property {number} [features]      - plan instead of looping (planner/index.js), with the first n features of planner/features.js
 * @property {string[]} [plannerTools] - what the planner may read the project with
 * @property {string[]} [writerTools]  - what its writers may read with
 * @property {string} [image]          - the only image file its writers use (the benchmark has none)
 * @property {boolean} [noPlanner]     - htn without its planner: one order for the whole root file (planner/plan.js wholeFilePlan), to measure what the planner adds
 * @property {boolean} [soloWhenEmpty]  - htn that writes a document with no text yet with one writer for the whole root file, and plans the edits of an existing one
 * @property {boolean} [replyByCode]   - code writes the reply when nothing is left for the planner (the benchmark has no user to read it)
 */

export {}
