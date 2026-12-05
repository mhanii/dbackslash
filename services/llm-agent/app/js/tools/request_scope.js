// @ts-check
import { resolveFile } from './utils.js'
import { describeRegions, fetchDocContent, grantRegion } from './scope.js'

/**
 * Ask the planner to widen the edit scope. The executor never widens its own
 * scope: the request (anchor + reason) goes to the run's arbiter (the planner,
 * see planner/scoper.js), and every request is logged on ctx.scope.log as the
 * scope-creep metric.
 *
 * anchor "new" asks to create `path`; any other value is an anchor id from
 * list_anchors (e.g. "par:3", "preamble", "file").
 *
 * @param {{ path: string, anchor: string, reason: string }} input
 * @param {import('../types.js').RunContext} ctx
 */
export async function requestScope({ path, anchor, reason }, ctx) {
  const scope = ctx.scope
  if (!scope) return 'This run is not scoped; no request needed.'
  const decision = scope.arbiter
    ? await scope.arbiter({ path, anchor, reason }).catch(err => ({
        approved: false,
        note: `planner error: ${err.message}`,
      }))
    : { approved: false, note: 'no planner available to approve' }
  scope.log.push({ path, anchor, reason, ...decision })
  if (!decision.approved) {
    return `Request denied${decision.note ? `: ${decision.note}` : ''}. Stay within:\n${describeRegions(scope)}`
  }
  if (anchor === 'new') {
    if (!scope.newFiles.includes(path)) scope.newFiles.push(path)
    return `Approved: you may create ${path}.`
  }
  const file = resolveFile(path, ctx)
  if (!file || 'binary' in file) return `Approved, but ${path} is not an editable text file.`
  const content = await fetchDocContent(ctx, file.docId)
  if (content == null) return `Approved, but ${path} could not be read.`
  const region = grantRegion(scope, path, content, anchor)
  if (!region) return `Approved, but anchor "${anchor}" does not exist in ${path}. Call list_anchors.`
  return `Approved. Allowed regions now:\n${describeRegions(scope, { [path]: content })}`
}
