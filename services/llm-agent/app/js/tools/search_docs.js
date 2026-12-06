// @ts-check
import * as embeddings from '../rag/embeddings.js'
import * as store from '../rag/store.js'

const DEFAULT_RESULTS = 5
const MAX_RESULTS = 10

/**
 * Build the tool with injectable embedding + vector-store functions (tests
 * pass fakes; production uses the rag/ modules).
 *
 * @param {{ embedQuery?: typeof embeddings.embedQuery, queryChunks?: typeof store.queryChunks }} [deps]
 */
export function createSearchDocs({
  embedQuery = embeddings.embedQuery,
  queryChunks = store.queryChunks,
} = {}) {
  /**
   * @param {{ query: string, maxResults?: number }} input
   * @returns {Promise<string>}
   */
  return async function searchDocs({ query, maxResults }, _ctx) {
    const q = typeof query === 'string' ? query.trim() : ''
    if (!q) return 'Query must be a non-empty string.'
    const k = Math.min(
      MAX_RESULTS,
      Math.max(1, Math.trunc(maxResults ?? DEFAULT_RESULTS))
    )

    let hits
    try {
      hits = await queryChunks(await embedQuery(q), k)
    } catch (err) {
      return (
        `Documentation search is unavailable (${err?.message ?? err}). ` +
        'The chroma service must be running and the manual indexed with ' +
        'app/js/rag/scripts/index-docs.mjs.'
      )
    }
    if (hits.length === 0) return `No documentation matched "${q}".`

    return hits
      .map((hit, i) => {
        const { title, breadcrumb, url } = hit.metadata
        const body = hit.text.startsWith(`# ${title}\n`)
          ? hit.text.slice(`# ${title}\n`.length).trimStart()
          : hit.text
        return `## ${i + 1}. ${title}\n${breadcrumb} — ${url}\n\n${body}`
      })
      .join('\n\n---\n\n')
  }
}

export const searchDocs = createSearchDocs()
