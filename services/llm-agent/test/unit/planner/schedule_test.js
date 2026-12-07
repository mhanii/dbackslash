// @ts-check
import { expect } from 'chai'
import { groupWrites, sortWrites } from '../../../app/js/planner/schedule.js'

const write = (id, after = [], more = {}) => ({ id, after, size: 100, ...more })
const groups = (...writes) => groupWrites(/** @type {any} */ (sortWrites(writes).sorted)).map(g => `${g.ids.join('+')}${g.after.length ? ` after ${g.after.map(a => a.ids.join('+')).join(', ')}` : ''}`)

describe('planner/schedule', function () {
  it('sorts writes after the ones they need, and names a circle', function () {
    expect(sortWrites([write('a', ['c']), write('b'), write('c', ['b'])]).sorted?.map(w => w.id)).to.deep.equal(['b', 'c', 'a'])
    expect(sortWrites([write('x', ['a']), write('a', ['b']), write('b', ['a'])]).circle).to.deep.equal(['a', 'b', 'a'])
  })

  it('writes small regions together, also when one needs the other', function () {
    expect(groups(write('a'), write('b', ['a']), write('c'))).to.deep.equal(['a+b+c'])
  })

  it('gives a long piece, and one that shares too little, a call of its own', function () {
    expect(groups(write('a'), write('b', [], { solo: true }), write('c'))).to.deep.equal(['a+c', 'b'])
    expect(groups(write('a', [], { size: 20_000 }), write('b'), write('c'))).to.deep.equal(['a', 'b+c'])
  })

  it('never makes two groups wait for each other', function () {
    expect(groups(write('a'), write('b', ['a'], { solo: true }), write('c', ['b']))).to.deep.equal(['a', 'b after a', 'c after b'])
  })
})
