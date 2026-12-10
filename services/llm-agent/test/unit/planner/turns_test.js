// @ts-check
import { expect } from 'chai'
import { Turns } from '../../../app/js/planner/turns.js'

/** @param {number} place @param {any[]} [after] */
const writer = (place, after = []) => ({ place, after })

describe('planner/turns', function () {
  it('waits until the other one has submitted', async function () {
    const [a, b] = [writer(1), writer(2)]
    const turns = new Turns()
    turns.begin(a)
    turns.begin(b)
    const read = turns.wait(a, b)
    turns.end(b)
    expect(await read).to.equal(true)
    expect(await turns.wait(a, b)).to.equal(true)
  })

  it('lets the first one in the document go on when they wait for each other', async function () {
    for (const [p, q] of [[1, 2], [2, 1]]) {
      const [a, b] = [writer(p), writer(q)]
      const turns = new Turns()
      turns.begin(a)
      turns.begin(b)
      const reads = [turns.wait(a, b), turns.wait(b, a)]
      const first = p < q ? 0 : 1
      expect(await reads[first]).to.equal(false)
      turns.end([a, b][first])
      expect(await reads[1 - first]).to.equal(true)
    }
  })

  it('does not wait for one that starts after it, also through others', async function () {
    const a = writer(3)
    const b = writer(1, [a])
    const c = writer(2)
    const turns = new Turns()
    for (const w of [a, b, c]) turns.begin(w)
    expect(await turns.wait(a, b)).to.equal(false)
    const read = turns.wait(c, b)
    expect(await Promise.race([turns.wait(a, c), new Promise(resolve => setTimeout(() => resolve('waits'), 20))])).to.equal('waits')
    expect(await read).to.equal(false)
  })
})
