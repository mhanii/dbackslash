// @ts-check
import { expect } from 'chai'
import { latexDomain, parseDomain, readProblem, writeProblem } from '../../../app/js/planner/hddl.js'
import { decompose, solve } from '../../../app/js/planner/htn.js'
import { outdated, regionFacts } from '../../../app/js/planner/checks.js'

const facts = (...true_) => new Proxy({}, { get: (_, name) => (...args) => true_.includes([name, ...args].join(' ')) })
const task = (name, ...args) => ({ name, args })
const actions = r => r.actions?.map(a => [a.name, ...a.args].join(' '))

describe('planner/htn', function () {
  it('does only what the project needs', function () {
    const r = decompose([task('use-package', 'tikz', ''), task('use-package', 'xcolor', 'table'), task('edit', 'w1')], facts('package-loaded tikz '))
    expect(actions(r)).to.deep.equal(['load-package xcolor table', 'write w1'])
  })

  it('counts the effects of earlier actions', function () {
    const r = decompose([task('use-package', 'tikz', ''), task('use-package', 'tikz', ''), task('rename-file', 'a', 'b'), task('remove-file', 'b'), task('edit', 'w1'), task('edit', 'w1')], facts('file-exists a'))
    expect(actions(r)).to.deep.equal(['load-package tikz ', 'move-file a b', 'update-references a b', 'delete-file b', 'write w1'])
  })

  it('sets a bibliography up once, for the entries that need it', function () {
    const entries = [task('add-entry', 'a', 'bibitem'), task('add-entry', 'b', 'bibitem')]
    expect(actions(decompose(entries, facts('has-document')))).to.deep.equal(['set-up-bibliography bibitem', 'insert-entry a', 'insert-entry b'])
    expect(actions(decompose(entries, facts('has-document', 'has-bibliography', 'bib-takes bibitem', 'bib-has a')))).to.deep.equal(['insert-entry b'])
  })

  it('writes again what builds on a text that is rewritten for its content, and not for an error', function () {
    const order = (id, ...on) => /** @type {any} */ ({ id, deps: on.map(o => ({ read: o, why: '', order: o })) })
    const orders = [order('w1'), order('w2'), order('w3', 'w1')]
    const edits = orders.map(o => task('edit', o.id))
    const after = fact => {
      const failures = [{ fact, id: 'w1', text: '' }]
      return actions(decompose(edits, regionFacts([...failures, ...outdated(failures, orders)], orders)))
    }
    expect(after('meets-checks')).to.deep.equal(['write w1', 'write w3'])
    expect(after('fits')).to.deep.equal([])
    expect(outdated([{ fact: 'kept', id: 'w1', text: '' }], orders)[0].text).to.include('w3: w1, whose new text it builds on')
  })

  it('writes again the whole chain that builds on a rewritten text', function () {
    const order = (id, ...on) => /** @type {any} */ ({ id, deps: on.map(o => ({ read: o, why: '', order: o })) })
    const orders = [order('w3', 'w2'), order('w2', 'w1'), order('w1'), order('w4')]
    const failures = [{ fact: 'changed', id: 'w1', text: '' }]
    expect(outdated(failures, orders).map(f => f.text.split(',')[0])).to.deep.equal(['w3: w2', 'w2: w1'])
    expect(actions(decompose(orders.map(o => task('edit', o.id)), regionFacts([...failures, ...outdated(failures, orders)], orders))).sort()).to.deep.equal(['write w1', 'write w2', 'write w3'])
  })

  it('says why a task cannot be done', function () {
    expect(decompose([task('rename-file', 'a', 'b')], facts('file-exists a', 'file-exists b')).error).to.include('(rename-file a b) cannot be done: m-rename needs not (file-exists b)')
    expect(decompose([task('add-entry', 'k', 'bibtex')], facts('has-bibliography')).error).to.include('(bib-takes bibtex)')
    expect(decompose([task('dance')], facts()).error).to.include('unknown task "dance"')
    expect(decompose([task('edit')], facts()).error).to.include('takes 1 argument')
  })

  it('backtracks to another method when the rest of the plan fails', function () {
    const domain = parseDomain(`(define (domain d) (:predicates (p) (q))
      (:task t :parameters ()) (:task u :parameters ())
      (:method m1 :parameters () :task (t) :precondition (and) :ordered-subtasks (and (s1 (a))))
      (:method m2 :parameters () :task (t) :precondition (and) :ordered-subtasks (and (s1 (b))))
      (:method m3 :parameters () :task (u) :precondition (q) :ordered-subtasks (and))
      (:action a :parameters () :effect (p)) (:action b :parameters () :effect (q)))`)
    expect(actions(decompose([task('t'), task('u')], facts(), domain))).to.deep.equal(['b'])
  })

  it('writes a network as an HDDL problem, with the facts that hold', function () {
    const tasks = [task('use-package', 'tikz', ''), task('edit', 'w1'), task('edit', 'w2')]
    const { text, values } = writeProblem(latexDomain(), tasks, [[0, 1], [0, 2], [1, 2]], facts('package-loaded tikz ', 'has-document'))
    expect(text).to.include('package1 - package ; "tikz"').and.include('(t2 (edit region3))').and.include(':ordering (and (< t1 t2) (< t1 t3) (< t2 t3))')
    expect(text).to.include('(package-loaded package1 option2)').and.include('(has-document)').and.not.include('(written')
    expect(values.get('region3')).to.equal('w1')
    expect(readProblem(text)).to.deep.include({ tasks: [task('use-package', 'package1', 'option2'), task('edit', 'region3'), task('edit', 'region4')] })
    expect(readProblem(text).init).to.include('(package-loaded package1 option2)').and.include('(has-document)')
  })

  it('reads no ordering that goes against the order of the subtasks', function () {
    const { text } = writeProblem(latexDomain(), [task('edit', 'w1'), task('edit', 'w2')], [[1, 0]], facts())
    expect(() => readProblem(text)).to.throw('does not follow the order of the subtasks')
  })

  it('solves the problem it writes, and names the actions as the project does', function () {
    const tasks = [task('use-package', 'tikz', ''), task('use-package', 'xcolor', 'table'), task('add-entry', 'k', 'bibitem'), task('edit', 'w1')]
    const now = facts('package-loaded tikz ', 'has-document')
    const r = solve(tasks, [[0, 1], [1, 2], [2, 3]], now)
    expect(actions(r)).to.deep.equal(actions(decompose(tasks, now)))
    expect(actions(r)).to.deep.equal(['load-package xcolor table', 'set-up-bibliography bibitem', 'insert-entry k', 'write w1'])
    expect(r.steps?.[0]).to.match(/^\(load-package package\d+ option\d+\)$/)
    expect(r.problem).to.include('(:init')
    expect(solve([task('rename-file', 'a', 'b')], [], facts('file-exists a', 'file-exists b')).error).to.include('(rename-file a b) cannot be done: m-rename needs not (file-exists b)')
  })

  it('rejects a domain that is not well formed', function () {
    expect(() => parseDomain('(define (domain d) (:task t :parameters ()) (:method m :parameters () :task (t) :ordered-subtasks (and (s (x)))))')).to.throw('unknown subtask x')
  })
})
