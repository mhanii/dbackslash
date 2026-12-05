// @ts-check
import { expect } from 'chai'
import { resolveConflicts } from '../../../app/js/requirements/conflicts.js'

const DOC = '\\begin{document}\nPara one.\n\nPara two.\n\\end{document}'
const files = { 'main.tex': DOC }
const font = (id, value, anchor) => ({
  id,
  text: `${value} font`,
  property: { key: 'font', value },
  scope: anchor ? { path: 'main.tex', anchor } : null,
  check: { kind: 'pdf_font', params: { family: value } },
})

describe('requirements/conflicts', function () {
  it('treats different values on disjoint scopes as compatible', function () {
    const r = resolveConflicts([font('a', 'Calibri', 'par:1'), font('b', 'Times', 'par:2')], files)
    expect(r.conflicts).to.deep.equal([])
  })

  it('lets the more specific scope win over a document-wide one', function () {
    const r = resolveConflicts([font('all', 'Times', null), font('p1', 'Calibri', 'par:1')], files)
    expect(r.conflicts[0]).to.include({ resolution: 'specific_wins', winner: 'p1' })
    expect(r.dropped.size).to.equal(0)
  })

  it('asks (and drops both checks) at equal specificity', function () {
    const r = resolveConflicts([font('x', 'Times', 'par:1'), font('y', 'Calibri', 'par:1')], files)
    expect(r.conflicts[0].resolution).to.equal('ask')
    expect([...r.dropped].sort()).to.deep.equal(['x', 'y'])
  })

  it('ignores same values and different properties', function () {
    const r = resolveConflicts(
      [font('a', 'Times', null), font('b', 'times', 'par:1'), { ...font('c', 'red', null), property: { key: 'color', value: 'red' } }],
      files
    )
    expect(r.conflicts).to.deep.equal([])
  })
})
