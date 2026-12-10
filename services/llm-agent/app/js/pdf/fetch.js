// @ts-check
import { basicAuth, webUrl } from '../tools/utils.js'

/**
 * Layout of the last compiled PDF (CLSI pdf-text through the web proxy), or
 * null when there is no PDF yet. On the pages of `ink`, each span says whether
 * something is drawn under it (drawnUnder).
 *
 * @param {import('../types.js').RunContext} ctx
 * @param {number[]} [ink]
 * @returns {Promise<import('./facts.js').PdfText | null>}
 */
export async function fetchPdfText(ctx, ink = []) {
  const res = await fetch(
    `${webUrl()}/internal/project/${ctx.projectId}/agent/pdf-text?userId=${encodeURIComponent(ctx.userId)}${ink.length ? `&ink=${ink.join(',')}` : ''}`,
    { headers: { Authorization: basicAuth() }, signal: AbortSignal.timeout(30_000) }
  )
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`pdf-text failed with HTTP ${res.status}`)
  return await res.json()
}
