// @ts-check

import { addBibliography, addBibResource, addClassOption, addEntry, addPackage, entryKind, fitBox, fitImages, renameReferences, stem, takesEntry } from '../latex/ops.js'
import { maskComments } from '../latex/structure.js'
import { deleteFile } from '../tools/delete_file.js'
import { moveFile } from '../tools/move_file.js'
import { contentOf } from './draft.js'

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
  // one at a time: the next compile tells whether it was right (execute.js)
  repair: ({ draft, failures }, id) => {
    const repair = failures.flatMap(f => (f.id === id && f.repairs) || [])[0]
    const segment = draft.segments.find(s => s.id === id)
    if (!repair || !segment) return
    draft.tried.add(repair.setup ?? repair.text)
    if (repair.text != null) segment.text = repair.text
    else onRoot(draft, text => text.replace('\\begin{document}', () => `${repair.setup}\n\\begin{document}`))
  },
  scale: ({ draft, failures }, id) => {
    const segment = draft.segments.find(s => s.id === id)
    if (!segment) return
    for (const box of new Set(failures.flatMap(f => (f.id === id && f.box) || []))) {
      const isImage = box.startsWith('\\includegraphics')
      segment.text = segment.text.replaceAll(box, () => (isImage ? fitImages(box) : fitBox(box)))
      if (!isImage) onRoot(draft, text => addPackage(text, 'adjustbox'))
    }
  },
  'delete-region': ({ draft }, id) => {
    const segment = draft.segments.find(s => s.id === id)
    if (segment) Object.assign(segment, { text: '', written: true })
  },
  'set-up-bibliography': ({ draft }, kind) => {
    const end = draft.segments.filter(s => maskComments(s.text).includes('\\end{document}')).at(0)
    if (!end) return
    end.text = addBibliography(end.text, draft.root?.text ?? '', kind, BIB_FILE)
    if (kind !== 'bibtex') return
    draft.addFile(BIB_FILE, null)
    onRoot(draft, text => addBibResource(text, BIB_FILE))
  },
  'insert-entry': ({ draft, plan }, key) => {
    const entry = plan.bibEntries[key]
    const target = draft.files.flatMap(f => f.segments.filter(s => takesEntry(f.path, s.text, entryKind(entry)))).at(-1)
    if (target) target.text = addEntry(target.text, key, entry)
  },
  'update-references': ({ draft }, from, to) => {
    for (const s of draft.segments) s.text = renameReferences(s.text, from, to)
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
