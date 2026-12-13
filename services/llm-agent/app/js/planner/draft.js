// @ts-check

import { graphicsFolders } from '../latex/ops.js'
import { maskComments } from '../latex/structure.js'
import { createFile } from '../tools/create_file.js'
import { sendEdit } from '../tools/edit_file.js'
import { fetchDocContent, fetchDocs } from '../tools/utils.js'
import { autoAcceptTrackChangesBeforeEdit } from '../tools/auto_accept_track_changes.js'

/**
 * The project while a plan runs, in memory. A file is a list of segments: the
 * regions that may change (with an id: an order's, or "preamble:<file>") and the text
 * between them. Changing the project means changing a segment's text; nothing
 * reaches the user's document until save(), which sends every changed segment
 * as a tracked change.
 *
 * @typedef {{id: string|null, text: string, saved: string, original: string, written?: boolean}} Segment  original: before the plan
 * @typedef {{path: string, docId: string|null, original: string, segments: Segment[]}} DraftFile  original: before the run
 */

/** Characters before an insertion that must still be there. */
const CONTEXT = 200
const SOURCE = /\.(tex|bib|sty|cls|bst)$/i

/** @param {DraftFile} f */
export const contentOf = f => f.segments.map(s => s.text).join('')

/** A document with nothing between \begin{document} and \end{document}. @param {string} text */
export const hasNoText = text => /\\begin\{document\}\s*\\end\{document\}/.test(maskComments(text))

/** @param {Draft} draft */
export const textsOf = draft => draft.files.map(f => ({ file: f, path: f.path, text: contentOf(f) }))

/** What says which image a name is (latex/ops.js renameReferences). @param {Draft} draft */
export const imagePlaces = draft => ({
  folders: graphicsFolders(textsOf(draft).map(f => f.text).join('\n')),
  files: (draft.ctx.context?.files ?? []).map(f => f.path),
})

export class Draft {
  /**
   * @param {import('../types.js').RunContext} ctx
   * @param {Array<{path: string, docId: string|null, content: string}>} files
   */
  constructor(ctx, files) {
    this.ctx = ctx
    /** @type {Promise<any>} the last save */
    this.saving = Promise.resolve()
    /** @type {DraftFile[]} */
    this.files = files.map(({ path, docId, content }) => ({ path, docId, original: content, segments: [{ id: null, text: content, saved: content, original: content }] }))
  }

  /**
   * @param {import('../types.js').RunContext} ctx
   * @param {Draft} [before]  the draft of an earlier plan of the run
   */
  static async load(ctx, before) {
    const draft = new Draft(ctx, (await fetchDocs(ctx)).filter(f => SOURCE.test(f.path)))
    if (before) for (const f of draft.files) f.original = before.file(f.path)?.original ?? ''
    return draft
  }

  /** @param {string} path */
  file(path) {
    return this.files.find(f => f.path === path)
  }

  /** @returns {Segment[]} */
  get segments() {
    return this.files.flatMap(f => f.segments)
  }

  /** The segment with the document's \documentclass: where packages go. */
  get root() {
    return this.segments.find(s => /^[^%\n]*\\documentclass/m.test(s.text))
  }

  /**
   * Split a file so that each range is a segment with its id.
   * @param {DraftFile} file
   * @param {Array<{id: string, from: number, to: number}>} ranges  disjoint; an empty one is a place to insert at
   */
  cut(file, ranges) {
    const content = contentOf(file)
    const segment = (id, from, to) => ({ id, text: content.slice(from, to), saved: content.slice(from, to), original: content.slice(from, to) })
    let at = 0
    file.segments = []
    for (const r of [...ranges].sort((a, b) => a.from - b.from || a.to - b.to)) {
      if (r.from > at) file.segments.push(segment(null, at, r.from))
      file.segments.push(segment(r.id, r.from, r.to))
      at = r.to
    }
    // an empty file has a segment too, for code to write in
    if (at < content.length || !file.segments.length) file.segments.push(segment(null, at, content.length))
  }

  /** @param {string} path @param {string|null} id  null: code writes it */
  addFile(path, id) {
    this.files.push({ path, docId: null, original: '', segments: [{ id, text: '', saved: '', original: '' }] })
  }

  /** The text of every segment, to go back to with restore(). */
  snapshot() {
    return this.segments.map(s => ({ segment: s, text: s.text, written: s.written }))
  }

  /** @param {ReturnType<Draft['snapshot']>} snapshot */
  restore(snapshot) {
    for (const { segment, ...state } of snapshot) Object.assign(segment, state)
  }

  /**
   * Send what changed since the last save to the project. Text that someone
   * else edited meanwhile is never overwritten: it is reported instead.
   * Regions are written at the same time, but saved one after the other.
   * @returns {Promise<string[]>} what could not be saved
   */
  save() {
    const result = this.saving.then(() => this.send())
    this.saving = result.catch(() => {})
    return result
  }

  async send() {
    const problems = []
    /** the parts that could not be created: nothing may load them */
    const missing = new Set()
    // new files first: a file that loads one must find it
    for (const f of [...this.files].sort((a, b) => Number(a.docId != null) - Number(b.docId != null))) {
      const changed = f.segments.filter(s => s.text !== s.saved)
      if (!changed.length) continue
      if (!f.docId) {
        // another writer may change the text while this is sent
        const sent = f.segments.map(s => s.text)
        const created = await createFile({ path: f.path, content: sent.join('') }, this.ctx)
        if (typeof created === 'string') {
          problems.push(`${f.path}: ${created}`)
          for (const s of f.segments) missing.add(`load:${s.id}`)
        } else {
          f.docId = created.docId
          f.segments.forEach((s, i) => (s.saved = sent[i]))
        }
        continue
      }
      const refused = await autoAcceptTrackChangesBeforeEdit({ path: f.path }, this.ctx)
      let live = refused ? null : await fetchDocContent(this.ctx, f.docId)
      if (live == null) {
        problems.push(`${f.path}: ${refused ?? 'could not be read'}`)
        continue
      }
      // end to start: the segments before this one are still as saved
      let offset = f.segments.reduce((n, s) => n + s.saved.length, 0)
      for (const [i, s] of [...f.segments.entries()].reverse()) {
        offset -= s.saved.length
        const sent = s.text
        if (sent === s.saved || missing.has(s.id)) continue
        // an insertion replaces nothing: the text before it says where it goes
        const before = s.saved ? '' : f.segments.slice(0, i).map(x => x.saved).join('').slice(-CONTEXT)
        const [old, text] = [before + s.saved, before + sent]
        const pos = locate(live, old, offset - before.length)
        const result = pos === -1 ? 'someone else changed this text meanwhile' : await sendEdit(f.path, f.docId, old, text, this.ctx, pos)
        if (result !== 'Change applied.') {
          problems.push(`${f.path}${s.id ? ` (${s.id})` : ''}: ${result}`)
          continue
        }
        live = live.slice(0, pos) + text + live.slice(pos + old.length)
        s.saved = sent
      }
    }
    return problems
  }
}

/** Where `text` is: at `expected`, else at its only occurrence, else -1. */
function locate(content, text, expected) {
  if (content.startsWith(text, expected)) return expected
  const at = text ? content.indexOf(text) : -1
  return at !== -1 && content.indexOf(text, at + 1) === -1 ? at : -1
}
