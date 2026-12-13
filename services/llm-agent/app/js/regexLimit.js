// @ts-check

import vm from 'node:vm'

const LIMIT_MS = 500
const MATCHING = new vm.Script('texts.flatMap((t, i) => (re.test(t) ? [i] : []))')

/**
 * Which of the texts match. A pattern an LLM wrote can backtrack for minutes,
 * and would stop the whole service: it is given up after LIMIT_MS.
 * @param {RegExp} re  without the flag g @param {string[]} texts
 * @returns {number[]} their indexes
 * @throws {Error} when it takes too long
 */
export function matching(re, texts) {
  return MATCHING.runInNewContext({ re, texts }, { timeout: LIMIT_MS })
}
