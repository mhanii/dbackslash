// @ts-check
import { expect } from 'chai'
import { isPeak, nextOffPeak } from '../../../app/js/benchmark/offPeak.js'

describe('benchmark/offPeak', function () {
  it("knows DeepSeek's peak hours: 01-04 and 06-10 UTC on weekdays", function () {
    // 2026-12-14 is a Monday
    expect(isPeak(new Date('2026-12-14T02:30:00Z'))).to.equal(true)
    expect(isPeak(new Date('2026-12-14T09:59:00Z'))).to.equal(true)
    expect(isPeak(new Date('2026-12-14T04:00:00Z'))).to.equal(false)
    expect(isPeak(new Date('2026-12-14T10:00:00Z'))).to.equal(false)
    expect(isPeak(new Date('2026-12-12T02:30:00Z'))).to.equal(false) // a Saturday
  })

  it('gives the next off-peak hour', function () {
    expect(nextOffPeak(new Date('2026-12-14T06:20:00Z')).toISOString()).to.equal('2026-12-14T10:00:00.000Z')
    expect(nextOffPeak(new Date('2026-12-14T02:20:00Z')).toISOString()).to.equal('2026-12-14T04:00:00.000Z')
  })
})
