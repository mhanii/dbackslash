// @ts-check

/**
 * DeepSeek's peak hours: 01:00-04:00 and 06:00-10:00 UTC, Monday to Friday
 * (api-docs.deepseek.com/quick_start/pricing, December 2026). Every other hour
 * costs half. Chinese public holidays are off-peak too; they are not listed
 * here, so on them a run is refused that would have been cheap.
 *
 * @param {Date} [at]
 */
export function isPeak(at = new Date()) {
  const day = at.getUTCDay()
  const hour = at.getUTCHours()
  return day >= 1 && day <= 5 && ((hour >= 1 && hour < 4) || (hour >= 6 && hour < 10))
}

/** When the next off-peak hour starts. @param {Date} [at] */
export function nextOffPeak(at = new Date()) {
  const next = new Date(at)
  next.setUTCMinutes(0, 0, 0)
  while (isPeak(next)) next.setUTCHours(next.getUTCHours() + 1)
  return next
}
