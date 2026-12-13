// @ts-check
//
// Per-model token prices in USD per 1M tokens.
//
// Keys must match the model slugs passed to createModel() in
// providers/vercelPortkey.js — typically Portkey virtual-key slugs
// (`@<provider>/<model>`) or bare OpenAI model names.
//
// Add a price entry for every model an agent might use. Unknown models
// contribute 0 USD to cost-cap accounting (with a logged warning) so a
// missing entry never breaks the run — only the cost-cap enforcement
// for that model becomes a no-op.

import logger from '@overleaf/logger'
import { isPeak } from './offPeak.js'

const PRICES = {
  // DeepSeek, peak prices (api-docs.deepseek.com/quick_start/pricing, December 2026): input is
  // a cache miss, cachedInput a hit; offPeakHalf: half outside its peak hours (offPeak.js).
  // deepseek-v4-flash is served by DeepSeek-V4.1-Flash-1017 at the flash price.
  '@deepseek/deepseek-v4-flash': { input: 0.3, cachedInput: 0.006, output: 1.2, offPeakHalf: true },
  '@deepseek/deepseek-v4-pro': { input: 1.32, cachedInput: 0.044, output: 3.96, offPeakHalf: true },
  '@deepseek/deepseek-r1': { input: 0.55, output: 2.19 },

  // OpenAI (bare names or via Portkey virtual key)
  'gpt-4o': { input: 2.5, output: 10.0 },
  'gpt-4o-mini': { input: 0.15, output: 0.6 },
  '@openai/gpt-4o': { input: 2.5, output: 10.0 },
  '@openai/gpt-4o-mini': { input: 0.15, output: 0.6 },
}

const warnedUnknownModels = new Set()

/**
 * @param {string|undefined} model
 * @param {number|undefined} inputTokens
 * @param {number|undefined} outputTokens
 * @param {number} [cachedInputTokens]  the part of inputTokens read from the provider's cache
 * @param {Date} [at]  when the call was made: some providers charge less off-peak
 * @returns {number} cost in USD
 */
export function calcCostUsd(model, inputTokens, outputTokens, cachedInputTokens = 0, at = new Date()) {
  if (!model) return 0
  const p = PRICES[model]
  if (!p) {
    if (!warnedUnknownModels.has(model)) {
      warnedUnknownModels.add(model)
      logger.warn(
        { model },
        'no price entry for model — cost-cap accounting will report 0 for this model. Add it to services/llm-agent/app/js/cost/priceTable.js'
      )
    }
    return 0
  }
  const cached = Math.min(cachedInputTokens, inputTokens ?? 0)
  const missed = (inputTokens ?? 0) - cached
  const rate = p.offPeakHalf && !isPeak(at) ? 0.5 : 1
  return (rate * (missed * p.input + cached * (p.cachedInput ?? p.input) + (outputTokens ?? 0) * p.output)) / 1_000_000
}
