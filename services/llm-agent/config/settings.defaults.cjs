const http = require('node:http')
const https = require('node:https')

http.globalAgent.keepAlive = false
https.globalAgent.keepAlive = false

module.exports = {
  internal: {
    llmAgent: {
      host: process.env.LISTEN_ADDRESS || '127.0.0.1',
      port: 3055,
    },
  },

  mongo: {
    url:
      process.env.MONGO_CONNECTION_STRING ||
      `mongodb://${process.env.MONGO_HOST || '127.0.0.1'}/sharelatex`,
    options: {
      monitorCommands: true,
    },
  },

  apis: {
    documentUpdater: {
      url: `http://${process.env.DOCUMENT_UPDATER_HOST || '127.0.0.1'}:3003`,
    },
    chat: {
      url: `http://${process.env.CHAT_HOST || '127.0.0.1'}:3010`,
    },
    web: {
      url: `http://${process.env.WEB_HOST || '127.0.0.1'}:3000`,
    },
    clsi: {
      url: `http://${process.env.CLSI_HOST || '127.0.0.1'}:${process.env.CLSI_PORT || 3013}`,
    },
    chroma: {
      url: `http://${process.env.CHROMA_HOST || '127.0.0.1'}:${process.env.CHROMA_PORT || 8000}`,
    },
  },

  // search_docs tool: local embedding model (transformers.js, CPU) + Chroma.
  rag: {
    collection: 'latex-docs',
    embeddingModel: process.env.RAG_EMBEDDING_MODEL || 'Xenova/bge-small-en-v1.5',
    // Model weights are fetched from the HF hub on first use; node_modules is
    // read-only in the container, so cache outside it.
    modelCacheDir: process.env.RAG_MODEL_CACHE_DIR || '/tmp/llm-agent-hf-cache',
  },

  llm: {
    defaultModel: process.env.LLM_MODEL || '@deepseek/deepseek-v4-flash',
    // every LLM answer is stored in the llm_cache collection (providers/cache.js);
    // tests and benchmarks (LLM_CACHE=1) also take a prompt sent before from it
    cache: process.env.LLM_CACHE === '1',
    cacheStore: process.env.LLM_CACHE_STORE !== '0',
    // with a key, @deepseek/... models go straight to the DeepSeek API, not Portkey
    deepseek: {
      apiKey: process.env.DEEPSEEK_API_KEY || '',
      // the beta endpoint: the planner's submit_plan is a strict tool, which only it enforces
      baseURL: process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com/beta',
    },
    portkey: {
      apiKey: process.env.PORTKEY_API_KEY || '',
      virtualKey: process.env.PORTKEY_VIRTUAL_KEY || '',
      config: process.env.PORTKEY_CONFIG || '',
      baseURL: process.env.PORTKEY_BASE_URL || undefined,
    },
  },

  httpAuthUser: process.env.WEB_API_USER || 'overleaf',
  httpAuthPass: process.env.WEB_API_PASSWORD || 'overleaf',
}
