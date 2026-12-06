// @ts-check

/**
 * Finish the current objective of an htn-agent run (planner/agenda.js). The
 * objective's checks and a compile run first; failing checks refuse it.
 *
 * @param {{ id: string }} input
 * @param {import('../types.js').RunContext} ctx
 */
export async function markDone({ id }, ctx) {
  if (!ctx.agenda) return 'This run has no to-do list.'
  return ctx.agenda.markDone(id)
}
