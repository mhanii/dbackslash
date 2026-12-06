// @ts-check

import Settings from '@overleaf/settings'
import { LlmProvider } from './LlmProvider.js'
import { PortkeyProvider } from './PortkeyProvider.js'
import { DeepSeekProvider } from './DeepSeekProvider.js'

export { LlmProvider, PortkeyProvider, DeepSeekProvider }

/**
 * Build the provider configured for the current environment.
 * With DEEPSEEK_API_KEY set, DeepSeek is called directly; otherwise Portkey.
 *
 * @returns {LlmProvider}
 */
export function providerFromEnv() {
  const deepseek = Settings.llm?.deepseek
  if (deepseek?.apiKey) return new DeepSeekProvider(deepseek)
  const portkey = Settings.llm?.portkey
  if (!portkey?.apiKey) {
    throw new Error(
      'No LLM provider configured. Set DEEPSEEK_API_KEY, or PORTKEY_API_KEY (and PORTKEY_VIRTUAL_KEY or PORTKEY_CONFIG).'
    )
  }
  return new PortkeyProvider({
    apiKey: portkey.apiKey,
    virtualKey: portkey.virtualKey,
    config: portkey.config,
    baseURL: portkey.baseURL,
  })
}
