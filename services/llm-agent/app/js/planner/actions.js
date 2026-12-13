// @ts-check

import { addBibliography, addBibResource, addClassOption, addEntry, addPackage, addSetup, entryKind, fitBox, fitFloat, fitImages, hasEntry, loadedBibFiles, missingPackages, missingSetup, renameReferences, stem, takesItem } from '../latex/ops.js'
import { repair } from '../latex/repairs.js'
import { breakTable } from '../latex/tables.js'
import { maskComments } from '../latex/structure.js'
import { deleteFile } from '../tools/delete_file.js'
import { moveFile } from '../tools/move_file.js'
import { contentOf, imagePlaces, textsOf } from './draft.js'

const LOOSE = '\\setlength{\\emergencystretch}{3em}'

/**
 * @typedef {{draft: import('./draft.js').Draft, plan: import('./plan.js').Plan, failures: import('./checks.js').Failure[]}} Project  failures: what the actions are for
 */

const BIB_FILE = 'references.bib'

/**
 * The actions of latex.hddl that code does. `write` is a writer's (writer.js).
 * @type {Record<string, (project: Project, ...args: string[]) => void|Promise<void>>}
 */
export const ACTIONS = {
  'load-part': ({ draft, plan }, id, path) => {
    const file = draft.file(path)
    const place = file?.segments.find(s => s.id === `load:${id}`)
    const part = plan.orders.find(o => o.id === id)
    if (!file || !place || !part) return
    // like the other parts of that file
    const command = /^[^%\n]*\\include\{/m.test(contentOf(file)) ? 'include' : 'input'
    place.text = apart(file, place, `\\${command}{${stem(part.path)}}`)
  },
  'load-package': ({ draft }, name, options) => onRoot(draft, text => addPackage(text, name, options)),
  'set-class-option': ({ draft }, option) => onRoot(draft, text => addClassOption(text, option)),
  'load-missing': ({ draft, failures }, id) => {
    for (const [name, options] of failures.flatMap(f => (f.id === id && f.packages) || [])) onRoot(draft, text => addPackage(text, name, options))
  },
  // the next compile tells whether it helped (execute.js)
  repair: ({ draft, failures }, id) => {
    const segment = draft.segments.find(s => s.id === id)
    const found = segment && repair(failures.flatMap(f => (f.id === id && f.message) || []), segment.text, draft.root?.text ?? '')
    if (!found) return
    segment.text = found.text
    for (const line of found.setup) onRoot(draft, text => addSetup(text, line))
  },
  'break-table': ({ draft, failures }, id) => {
    const segment = draft.segments.find(s => s.id === id)
    if (!segment) return
    for (const table of new Set(failures.flatMap(f => (f.id === id && f.table) || []))) segment.text = segment.text.replace(table, () => breakTable(table) ?? table)
    for (const [name, options] of missingPackages(segment.text, draft.root?.text ?? '', draft.files.map(contentOf).join('\n'))) onRoot(draft, text => addPackage(text, name, options))
    for (const line of missingSetup(segment.text, draft.root?.text ?? '')) onRoot(draft, text => addSetup(text, line))
  },
  scale: ({ draft, failures }, id) => {
    const segment = draft.segments.find(s => s.id === id)
    if (!segment) return
    const boxes = [...new Set(failures.flatMap(f => (f.id === id && f.box) || []))]
    // what is inside a figure that is scaled is scaled with it
    for (const box of boxes.filter(b => !boxes.some(o => o !== b && o.includes(b)))) {
      const isImage = box.startsWith('\\includegraphics')
      const scaled = isImage ? fitImages(box) : /^\\begin\{(figure|table)/.test(box) ? fitFloat(box) : fitBox(box)
      segment.text = segment.text.replaceAll(box, () => scaled)
      if (!isImage) onRoot(draft, text => addPackage(text, 'adjustbox'))
    }
  },
  // only what would be too wide looks different; its text stays
  'loosen-lines': ({ draft, failures }, id) => {
    const segment = draft.segments.find(s => s.id === id)
    for (const { loose } of failures.filter(f => f.id === id && f.loose)) {
      if (loose === true) onRoot(draft, text => (text.includes(LOOSE) ? text : addSetup(text, LOOSE)))
      else if (loose && segment) segment.text = segment.text.split('\n').map(l => (l === loose.from ? loose.to : l)).join('\n')
    }
  },
  'delete-region': ({ draft }, id) => {
    const segment = draft.segments.find(s => s.id === id)
    if (segment) Object.assign(segment, { text: '', written: true })
  },
  'set-up-bibliography': ({ draft }, kind) => {
    const end = draft.segments.filter(s => maskComments(s.text).includes('\\end{document}')).at(0)
    if (!end) return
    // a .bib file that nothing loads yet is the one to load
    const bibs = draft.files.filter(f => f.path.endsWith('.bib'))
    const path = bibs.length === 1 ? bibs[0].path : BIB_FILE
    end.text = addBibliography(end.text, draft.root?.text ?? '', kind, path)
    if (kind !== 'bibtex') return
    if (!draft.file(path)) draft.addFile(path, null)
    onRoot(draft, text => addBibResource(text, path))
  },
  'insert-entry': ({ draft, plan }, key) => {
    const entry = plan.bibEntries[key]
    const bibs = loadedBibFiles(textsOf(draft))
    const target = entryKind(entry) === 'bibtex' ? bibs.at(-1)?.file.segments.at(-1) : draft.segments.findLast(s => takesItem(s.text))
    // a file that was only just loaded may have it
    if (target && !bibs.some(f => hasEntry(f.text, key))) target.text = addEntry(target.text, key, entry)
  },
  'update-references': ({ draft }, from, to) => {
    const places = imagePlaces(draft)
    for (const s of draft.segments) s.text = renameReferences(s.text, from, to, places)
  },
  'move-file': async ({ draft }, from, to) => {
    const result = await moveFile({ oldPath: from, newPath: to }, draft.ctx)
    if (result !== 'Moved.') throw new Error(result)
    const file = draft.file(from)
    if (file) file.path = to
  },
  'delete-file': async ({ draft }, path) => {
    const result = await deleteFile({ path }, draft.ctx)
    if (result !== 'Deleted.') throw new Error(result)
    draft.files = draft.files.filter(f => f.path !== path)
  },
}

/**
 * Text for an empty segment, with a blank line between it and its neighbours.
 * @param {import('./draft.js').DraftFile} file
 * @param {import('./draft.js').Segment} segment
 * @param {string} text
 */
export function apart(file, segment, text) {
  const i = file.segments.indexOf(segment)
  const join = segments => segments.map(s => s.text).join('')
  const [before, after] = [join(file.segments.slice(0, i)), join(file.segments.slice(i + 1))]
  const start = !before.trim() || /\n[ \t]*\n[ \t]*$/.test(before) ? '' : before.endsWith('\n') ? '\n' : '\n\n'
  return `${start}${text.trim()}\n${!after.trim() || /^\s*\n/.test(after) || /^\s*\\end\{document\}/.test(after) ? '' : '\n'}`
}

export function onRoot(draft, change) {
  if (draft.root) draft.root.text = change(draft.root.text)
}
