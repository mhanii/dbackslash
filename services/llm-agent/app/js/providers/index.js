// @ts-check

import Settings from '@overleaf/settings'
import { LlmProvider } from './LlmProvider.js'
import { PortkeyProvider } from './PortkeyProvider.js'
import { DeepSeekProvider } from './DeepSeekProvider.js'
import { isDeepSeek } from './vercelPortkey.js'
import { cached, completionInput, isCacheUsed } from './cache.js'

export { LlmProvider, PortkeyProvider, DeepSeekProvider }

/**
 * Build the provider configured for the current environment, routing each
 * call by its model as createModel() does: @deepseek/... models go straight
 * to DeepSeek when DEEPSEEK_API_KEY is set, everything else to Portkey.
 *
 * @returns {LlmProvider}
 */
export function providerFromEnv() {
  const deepseek = Settings.llm?.deepseek
  const portkey = Settings.llm?.portkey
  if (!deepseek?.apiKey && !portkey?.apiKey) {
    throw new Error(
      'No LLM provider configured. Set DEEPSEEK_API_KEY, or PORTKEY_API_KEY (and PORTKEY_VIRTUAL_KEY or PORTKEY_CONFIG).'
    )
  }
  const direct = deepseek?.apiKey ? new DeepSeekProvider(deepseek) : null
  const gateway = portkey?.apiKey
    ? new PortkeyProvider({ apiKey: portkey.apiKey, virtualKey: portkey.virtualKey, config: portkey.config, baseURL: portkey.baseURL })
    : null
  return new RoutedProvider(direct, gateway)
}

/** Sends each completion to DeepSeek or Portkey by its model. */
class RoutedProvider extends LlmProvider {
  /**
   * @param {LlmProvider|null} direct
   * @param {LlmProvider|null} gateway
   */
  constructor(direct, gateway) {
    super()
    this.direct = direct
    this.gateway = gateway
  }

  /** @param {import('./LlmProvider.js').CompletionRequest} request */
  async complete(request) {
    const provider = this.direct && isDeepSeek(request.model) ? this.direct : this.gateway
    if (!provider) throw new Error(`no provider for model ${request.model}: set PORTKEY_API_KEY for models other than DeepSeek`)
    return isCacheUsed() ? cached(completionInput(request), () => provider.complete(request)) : provider.complete(request)
  }
}
