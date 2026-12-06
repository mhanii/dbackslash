// @ts-check

import { PortkeyProvider } from './PortkeyProvider.js'
import { deepSeekModel } from './vercelPortkey.js'

/**
 * The DeepSeek API called directly (OpenAI-compatible chat completions), for
 * the judge and the other LlmProvider users. Same request and result shapes
 * as PortkeyProvider; only the client differs.
 */
export class DeepSeekProvider extends PortkeyProvider {
  /**
   * @param {{apiKey: string, baseURL?: string}} opts
   */
  constructor({ apiKey, baseURL = 'https://api.deepseek.com' }) {
    super({ apiKey })
    const url = `${baseURL.replace(/\/$/, '')}/chat/completions`
    this.client = {
      chat: {
        completions: {
          /** @param {any} body */
          create: async body => {
            const res = await fetch(url, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
              body: JSON.stringify({ ...body, model: deepSeekModel(body.model) }),
              signal: AbortSignal.timeout(300_000),
            })
            if (!res.ok) throw new Error(`DeepSeek ${res.status}: ${(await res.text()).slice(0, 300)}`)
            return res.json()
          },
        },
      },
    }
  }
}
