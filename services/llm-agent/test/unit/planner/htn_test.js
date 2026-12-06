// @ts-check
import { expect } from 'chai'
import { latexDomain, parseDomain } from '../../../app/js/planner/hddl.js'
import { decompose, networkOf } from '../../../app/js/planner/htn.js'

const MAIN =
  '\\documentclass{article}\n\\usepackage{amsmath}\n\\begin{document}\n\\input{intro}\nText.\n\\begin{thebibliography}{9}\n\\bibitem{a} A.\n\\end{thebibliography}\n\\end{document}'

function world(over = {}) {
  return {
    files: { 'main.tex': MAIN, 'intro.tex': 'Intro.', 'old.tex': 'Old.' },
    paths: new Set(['main.tex', 'intro.tex', 'old.tex', 'fig.png']),
    regions: { w1: { path: 'main.tex' }, w2: { path: 'notes.tex' } },
    root: 'main.tex',
    bibEntries: {},
    packageOptions: {},
    ...over,
  }
}
const names = r => (r.ok ? r.primitives.map(p => `${p.name} ${p.args.join(' ')}`) : r.error)
const call = (name, ...args) => ({ name, args })

describe('planner/hddl', function () {
  it('parses the shipped domain and checks it', function () {
    const d = latexDomain()
    expect(Object.keys(d.tasks)).to.include.members(['edit', 'cite', 'rename-file'])
    expect(d.methods.find(m => m.name === 'm-cite-new').pre.map(l => l.name)).to.deep.equal(['bib-has', 'entry-given', 'bib-target'])
  })

  it('rejects a method with an unbound variable or a wrong arity', function () {
    const base = '(define (domain d) (:predicates (p ?x)) (:task t :parameters (?a)) (:action a :parameters (?x))'
    expect(() => parseDomain(`${base} (:method m :parameters (?a) :task (t ?a) :ordered-subtasks (and (t1 (a ?b)))))`)).to.throw(
      /unbound \?b/
    )
    expect(() => parseDomain(`${base} (:method m :parameters (?a) :task (t ?a) :ordered-subtasks (and (t1 (a ?a ?a)))))`)).to.throw(
      /takes 1/
    )
  })
})

describe('planner/htn', function () {
  it('edits write the region and then ensure its dependencies', function () {
    expect(names(decompose([call('edit', 'w1')], world()))).to.deep.equal(['write-region w1', 'ensure-dependencies w1'])
  })

  it('loads a package once, and not at all when already loaded', function () {
    const r = decompose([call('use-package', 'booktabs'), call('use-package', 'booktabs'), call('use-package', 'amsmath')], world())
    expect(names(r)).to.deep.equal(['insert-package booktabs'])
  })

  it('treats a package loaded without a required option as missing', function () {
    const w = world({
      files: { 'main.tex': MAIN.replace('{amsmath}', '{xcolor}') },
      packageOptions: { xcolor: 'table' },
    })
    expect(names(decompose([call('use-package', 'xcolor')], w))).to.deep.equal(['insert-package xcolor'])
  })

  it('cites a known key with an edit, a new key with its entry first', function () {
    expect(names(decompose([call('cite', 'a', 'w1')], world()))).to.deep.equal(['write-region w1', 'ensure-dependencies w1'])
    const r = decompose([call('cite', 'b', 'w1')], world({ bibEntries: { b: '\\bibitem{b} B.' } }))
    expect(names(r)).to.deep.equal(['insert-bib-entry b', 'write-region w1', 'ensure-dependencies w1'])
  })

  it('adds every given entry, cited or not, and creates the bibliography once it is needed', function () {
    const plan = {
      tasks: [['cite', 'k1', 'w1']],
      orders: [{ id: 'w1', anchor: 'body' }],
      bibEntries: { k1: '@article{k1, title={A}}', k2: '@article{k2, title={B}}', a: '\\bibitem{a} A.' },
    }
    const net = networkOf(plan, () => false, { entries: true })
    expect(net).to.deep.equal([call('cite', 'k1', 'w1'), call('add-entry', 'k2'), call('add-entry', 'a')])
    expect(networkOf(plan, () => false)).to.deep.equal([call('cite', 'k1', 'w1')])
    const r = decompose(net, world({ bibEntries: plan.bibEntries }))
    // no .bib yet: each BibTeX entry may create it (code re-checks the live project); a is known
    expect(names(r)).to.deep.equal(['create-bibliography k1', 'write-region w1', 'ensure-dependencies w1', 'create-bibliography k2'])
  })

  it('explains why a new key cannot be cited', function () {
    expect(names(decompose([call('cite', 'b', 'w1')], world()))).to.match(/m-cite-new needs \(entry-given b\)/)
  })

  it('renames with reference updates; refuses to remove a referenced file', function () {
    expect(names(decompose([call('rename-file', 'intro.tex', 'introduction.tex')], world()))).to.deep.equal([
      'move-file intro.tex introduction.tex',
      'update-references intro.tex introduction.tex',
    ])
    expect(names(decompose([call('remove-file', 'intro.tex')], world()))).to.match(/needs not \(referenced intro.tex\)/)
    expect(names(decompose([call('remove-file', 'old.tex')], world()))).to.deep.equal(['delete-file old.tex'])
    expect(names(decompose([call('remove-file', 'gone.tex')], world()))).to.deep.equal([])
  })

  it('sees the effects of earlier steps (rename, then the old name is free)', function () {
    const r = decompose([call('rename-file', 'old.tex', 'new.tex'), call('rename-file', 'intro.tex', 'old.tex')], world())
    expect(names(r)).to.deep.equal([
      'move-file old.tex new.tex',
      'update-references old.tex new.tex',
      'move-file intro.tex old.tex',
      'update-references intro.tex old.tex',
    ])
  })

  it('creates new files and rejects unknown tasks', function () {
    expect(names(decompose([call('new-file', 'w2')], world()))).to.deep.equal(['write-new-file w2', 'ensure-dependencies w2'])
    expect(names(decompose([call('fly', 'w1')], world()))).to.match(/unknown task "fly"/)
  })

  it('adds an edit for every order no task mentions', function () {
    const net = networkOf(
      {
        tasks: [['cite', 'a', 'w1']],
        orders: [
          { id: 'w1', anchor: 'par:1' },
          { id: 'w2', anchor: 'new' },
        ],
      },
      id => id === 'w2'
    )
    expect(net).to.deep.equal([call('cite', 'a', 'w1'), call('new-file', 'w2')])
  })

  it('reads package options given as a third element of use-package (from benchmark runs)', function () {
    const plan = { tasks: [['use-package', 'xcolor', 'table']], orders: [], packageOptions: {} }
    expect(networkOf(plan, () => false)).to.deep.equal([call('use-package', 'xcolor')])
    expect(plan.packageOptions).to.deep.equal({ xcolor: 'table' })
    const both = { tasks: [['use-package', 'xcolor', 'table,svgnames']], orders: [], packageOptions: { xcolor: 'dvipsnames, table' } }
    networkOf(both, () => false)
    expect(both.packageOptions).to.deep.equal({ xcolor: 'dvipsnames,table,svgnames' })
  })

  it('sets a class option once, and not at all when the class already passes it', function () {
    expect(names(decompose([call('use-class-option', 'twoside'), call('use-class-option', 'twoside')], world()))).to.deep.equal(['insert-class-option twoside'])
    const w = world({ files: { 'main.tex': MAIN.replace('\\documentclass{article}', '\\documentclass[twoside]{article}') } })
    expect(names(decompose([call('use-class-option', 'twoside')], w))).to.deep.equal([])
  })
})
