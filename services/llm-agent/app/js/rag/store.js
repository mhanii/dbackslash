// @ts-check
import settings from '@overleaf/settings'

const UPSERT_BATCH = 100

/**
 * @typedef {Object} Hit
 * @property {string} id
 * @property {string} text
 * @property {Record<string, string | number>} metadata
 * @property {number} score  cosine similarity in [-1, 1]
 */

async function getClient() {
  const { ChromaClient } = await import('chromadb')
  const url = new URL(settings.apis.chroma.url)
  return new ChromaClient({
    host: url.hostname,
    port: Number(url.port) || 8000,
    ssl: url.protocol === 'https:',
  })
}

/**
 * Embeddings are computed by rag/embeddings.js, so the collection is created
 * without an embedding function (null stops the client from trying to load
 * @chroma-core/default-embed) and with cosine distance to match the
 * normalised vectors.
 */
async function getCollection() {
  const client = await getClient()
  return client.getOrCreateCollection({
    name: settings.rag.collection,
    configuration: { hnsw: { space: 'cosine' } },
    embeddingFunction: null,
  })
}

/** Drop the collection so a re-index never leaves stale chunks behind. */
export async function resetCollection() {
  const client = await getClient()
  try {
    await client.deleteCollection({ name: settings.rag.collection })
  } catch (err) {
    if (err?.name !== 'ChromaNotFoundError') throw err
  }
}

/**
 * @param {import('./chunkLatex2e.js').Chunk[]} chunks
 * @param {number[][]} embeddings
 */
export async function upsertChunks(chunks, embeddings) {
  const collection = await getCollection()
  for (let i = 0; i < chunks.length; i += UPSERT_BATCH) {
    const batch = chunks.slice(i, i + UPSERT_BATCH)
    await collection.upsert({
      ids: batch.map(c => c.id),
      embeddings: embeddings.slice(i, i + UPSERT_BATCH),
      documents: batch.map(c => c.text),
      metadatas: batch.map(c => ({
        source: c.source,
        anchor: c.anchor,
        title: c.title,
        breadcrumb: c.breadcrumb,
        url: c.url,
      })),
    })
  }
}

/**
 * @param {number[]} embedding
 * @param {number} k
 * @returns {Promise<Hit[]>}
 */
export async function queryChunks(embedding, k) {
  const collection = await getCollection()
  const res = await collection.query({
    queryEmbeddings: [embedding],
    nResults: k,
    include: ['documents', 'metadatas', 'distances'],
  })
  return res.ids[0].map((id, i) => ({
    id,
    text: res.documents[0][i] ?? '',
    metadata: /** @type {any} */ (res.metadatas[0][i] ?? {}),
    score: 1 - (res.distances[0][i] ?? 1),
  }))
}

/** @returns {Promise<number>} */
export async function countChunks() {
  const collection = await getCollection()
  return collection.count()
}
