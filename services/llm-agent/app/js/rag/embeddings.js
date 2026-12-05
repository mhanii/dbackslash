// @ts-check
import settings from '@overleaf/settings'

// bge models are trained with this instruction prefix on the query side only.
const QUERY_PREFIX = 'Represent this sentence for searching relevant passages: '
const BATCH_SIZE = 16

/** @type {Promise<any> | null} */
let pipelinePromise = null

/**
 * Lazily load the local sentence-embedding model (transformers.js + ONNX,
 * CPU). The heavy import is deferred so that merely importing the tool
 * registry stays cheap. Weights are downloaded from the HF hub on first use
 * and cached under settings.rag.modelCacheDir.
 */
function getPipeline() {
  if (!pipelinePromise) {
    pipelinePromise = import('@huggingface/transformers').then(
      ({ pipeline, env }) => {
        env.cacheDir = settings.rag.modelCacheDir
        return pipeline('feature-extraction', settings.rag.embeddingModel)
      }
    )
  }
  return pipelinePromise
}

/**
 * @param {string[]} texts
 * @returns {Promise<number[][]>}  L2-normalised vectors, one per text
 */
export async function embedDocuments(texts) {
  const pipe = await getPipeline()
  /** @type {number[][]} */
  const out = []
  for (let i = 0; i < texts.length; i += BATCH_SIZE) {
    const tensor = await pipe(texts.slice(i, i + BATCH_SIZE), {
      pooling: 'cls',
      normalize: true,
    })
    out.push(...tensor.tolist())
  }
  return out
}

/**
 * @param {string} text
 * @returns {Promise<number[]>}
 */
export async function embedQuery(text) {
  const [vector] = await embedDocuments([QUERY_PREFIX + text])
  return vector
}
