// @ts-check

import { maskComments } from '../latex/structure.js'
import { AFTER_HYPERREF, CLASS_LOADS, PACKAGE_LOADS, REQUIREMENTS } from './domain/packages.js'

/**
 * Deterministic LaTeX operations behind the HTN primitives (no LLM). Each
 * edit-producing function returns {pos, oldText, newText} against the given
 * content (oldText never empty, so document-updater can verify the slice),
 * or null when nothing needs to change.
 *
 * @typedef {{pos: number, oldText: string, newText: string}} Edit
 */

const USE_RE = /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g
const CLASS_RE = /\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/

/** @param {string} s */
const splitList = s =>
  (s ?? '')
    .split(',')
    .map(x => x.trim())
    .filter(Boolean)

/** Offset of \begin{document} in masked content, or -1. */
const beginDocument = masked => masked.indexOf('\\begin{document}')

/**
 * Packages the preamble loads explicitly, with their options.
 *
 * @param {string} content
 * @returns {Array<{name: string, options: string[], index: number, text: string, single: boolean}>}
 */
export function loadedPackages(content) {
  const masked = maskComments(content)
  const end = beginDocument(masked)
  const pre = end === -1 ? masked : masked.slice(0, end)
  const out = []
  for (const m of pre.matchAll(USE_RE)) {
    const names = splitList(m[2])
    for (const name of names) {
      out.push({
        name,
        options: splitList(m[1]),
        index: m.index,
        // the source text (comments masked to spaces keep their length):
        // callers replace it, so it must match the document
        text: content.slice(m.index, m.index + m[0].length),
        single: names.length === 1,
      })
    }
  }
  return out
}

/** @param {string} content */
export function documentClass(content) {
  return CLASS_RE.exec(maskComments(content))?.[1]?.trim() ?? null
}

/** Options passed with \PassOptionsToPackage{opts}{pkg}. */
function passedOptions(content, name) {
  const re = /\\PassOptionsToPackage\s*\{([^}]*)\}\s*\{([^}]*)\}/g
  const out = []
  for (const m of maskComments(content).matchAll(re)) if (splitList(m[2]).includes(name)) out.push(...splitList(m[1]))
  return out
}

/** Options of the root \documentclass ([] without one). @param {string} content */
export function classOptions(content) {
  const m = /\\documentclass\s*\[([^\]]*)\]/.exec(maskComments(content ?? ''))
  return m ? splitList(m[1]) : []
}

/**
 * Pass `option` to the root \documentclass (null when it already does, or
 * the file has no \documentclass).
 *
 * @param {string} content
 * @param {string} option
 * @returns {Edit|null}
 */
export function insertClassOption(content, option) {
  if (classOptions(content).includes(option)) return null
  const m = CLASS_RE.exec(maskComments(content))
  if (!m) return null
  const old = content.slice(m.index, m.index + m[0].length)
  const withOpt = /\[([^\]]*)\]/.test(old)
    ? old.replace(/\[([^\]]*)\]/, (_, opts) => `[${[...splitList(opts), option].join(',')}]`)
    : old.replace(/^\\documentclass/, `\\documentclass[${option}]`)
  return { pos: m.index, oldText: old, newText: withOpt }
}

/**
 * Is `name` available in this root file (loaded explicitly, by the class, or
 * by another loaded package), with every option in `options`?
 *
 * @param {string} content  root file (the one with \documentclass)
 * @param {string} name
 * @param {string} [options]
 */
export function packageAvailable(content, name, options = '') {
  const want = splitList(options)
  const loaded = loadedPackages(content)
  const explicit = loaded.filter(p => p.name === name)
  const passed = passedOptions(content, name)
  const has = opts => want.every(o => opts.includes(o) || passed.includes(o))
  if (explicit.length) return explicit.some(p => has(p.options))
  const cls = documentClass(content)
  const implied = new Set(CLASS_LOADS[cls ?? ''] ?? [])
  const queue = loaded.map(p => p.name)
  while (queue.length) {
    const p = /** @type {string} */ (queue.pop())
    for (const q of PACKAGE_LOADS[p] ?? []) {
      if (!implied.has(q)) {
        implied.add(q)
        queue.push(q)
      }
    }
  }
  if (!implied.has(name)) return false
  // loaded implicitly: an option can only arrive through \PassOptionsToPackage
  return want.every(o => passed.includes(o))
}

/**
 * Edit for "Option clash for package `name`": the package was loaded before
 * (by another package, or by an earlier \\usepackage) without options a
 * later \\usepackage asks for. Passing every requested option before
 * \\documentclass gives the first load all of them. Null when no explicit
 * load asks for options, or they are all passed already.
 *
 * @param {string} content
 * @param {string} name
 * @returns {Edit|null}
 */
export function optionClashFix(content, name) {
  const asked = [...new Set(loadedPackages(content).filter(p => p.name === name).flatMap(p => p.options))]
  const passed = passedOptions(content, name)
  const missing = asked.filter(o => !passed.includes(o))
  const docclass = CLASS_RE.exec(maskComments(content))
  if (!missing.length || !docclass) return null
  return {
    pos: docclass.index,
    oldText: '\\documentclass',
    newText: `\\PassOptionsToPackage{${missing.join(',')}}{${name}}\n\\documentclass`,
  }
}

/**
 * Edit that makes `name` (with `options`) available in the root file.
 *
 * @param {string} content
 * @param {string} name
 * @param {string} [options]
 * @returns {Edit|null}
 */
export function insertPackage(content, name, options = '') {
  if (packageAvailable(content, name, options)) return null
  const masked = maskComments(content)
  const end = beginDocument(masked)
  if (end === -1) return null // not a root file
  const want = splitList(options)
  const loaded = loadedPackages(content)
  const explicit = loaded.find(p => p.name === name)
  const docclass = CLASS_RE.exec(masked)

  if (explicit || (!explicit && packageAvailable(content, name))) {
    // present without the option
    const missing = want.filter(o => !(explicit?.options ?? []).includes(o))
    if (explicit?.single) {
      // \usepackage[a]{xcolor} → \usepackage[a,table]{xcolor}
      const newText = `\\usepackage[${[...explicit.options, ...missing].join(',')}]{${name}}`
      return { pos: explicit.index, oldText: explicit.text, newText }
    }
    // loaded implicitly or in a list: options must be passed before it loads
    if (!docclass) return null
    return {
      pos: docclass.index,
      oldText: '\\documentclass',
      newText: `\\PassOptionsToPackage{${missing.join(',')}}{${name}}\n\\documentclass`,
    }
  }

  const line = `\\usepackage${want.length ? `[${want.join(',')}]` : ''}{${name}}`
  const hyperref = loaded.find(p => p.name === 'hyperref')
  // hyperref itself goes before the packages that must follow it (cleveref)
  const follower = name === 'hyperref' ? loaded.filter(p => AFTER_HYPERREF.has(p.name)).sort((x, y) => x.index - y.index)[0] : null
  const before = follower ?? (hyperref && !AFTER_HYPERREF.has(name) ? hyperref : null)
  if (before) {
    // load before hyperref, which should come (almost) last; right before
    // the \usepackage command itself, not its line (it can share a line
    // with \documentclass)
    return { pos: before.index, oldText: before.text, newText: `${line}\n${before.text}` }
  }
  // after the last \usepackage, else right after \documentclass
  // end of the last \usepackage (it may span lines), else of \documentclass
  const last = loaded.length ? loaded.reduce((a, p) => (p.index > a.index ? p : a)) : null
  const after = last ? last.index + last.text.length : docclass ? docclass.index + docclass[0].length : -1
  if (after === -1) return null
  const eol = content.indexOf('\n', after)
  if (eol === -1 || eol >= end) {
    return {
      pos: end,
      oldText: '\\begin{document}',
      newText: `${line}\n\\begin{document}`,
    }
  }
  return { pos: eol, oldText: '\n', newText: `\n${line}\n` }
}

/** @param {string} key */
const keyRe = key => key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** @param {Record<string, string>} files @param {string} key */
export function bibHas(files, key) {
  const k = keyRe(key)
  const re = new RegExp(`\\\\bibitem\\s*(\\[[^\\]]*\\])?\\s*\\{${k}\\}|@\\w+\\s*\\{\\s*${k}\\s*,`)
  return Object.values(files).some(c => re.test(c))
}

/**
 * Where a bibliography entry goes: a .bib file for BibTeX entries, the
 * thebibliography environment for \bibitem. Null if the kind has no target.
 *
 * @param {Record<string, string>} files
 * @param {string} entry
 */
export function bibTargetFor(files, entry) {
  const bibtex = /^\s*@\w+\s*\{/.test(entry)
  for (const [path, content] of Object.entries(files)) {
    if (bibtex && path.endsWith('.bib')) return path
    if (!bibtex && maskComments(content).includes('\\end{thebibliography}')) return path
  }
  return null
}

/** @param {Record<string, string>} files */
export function hasBibTarget(files) {
  return Object.entries(files).some(([p, c]) => p.endsWith('.bib') || maskComments(c).includes('\\end{thebibliography}'))
}

/**
 * @param {string} content
 * @param {string} path
 * @param {string} entry
 * @returns {Edit|null}
 */
export function insertBibEntry(content, path, entry) {
  const text = entry.trim()
  if (path.endsWith('.bib')) {
    // blank: replace it whole (an empty oldText at pos 0 fills an empty doc;
    // document-updater refuses it if the doc gained text meanwhile)
    if (content.trim() === '') return { pos: 0, oldText: content, newText: `${text}\n` }
    const last = content.length - 1
    return {
      pos: last,
      oldText: content[last],
      newText: `${content[last]}${content.endsWith('\n') ? '' : '\n'}\n${text}\n`,
    }
  }
  const end = maskComments(content).lastIndexOf('\\end{thebibliography}')
  if (end === -1) return null
  return {
    pos: end,
    oldText: '\\end{thebibliography}',
    newText: `${text}\n\\end{thebibliography}`,
  }
}

/**
 * A bibliography holding `entry`, for a project that has none of its kind:
 * a thebibliography environment before \end{document} for \bibitem, a
 * references.bib file plus the commands that print it for BibTeX (biblatex
 * when the root loads it, \bibliography otherwise).
 *
 * @param {string} root  root file content
 * @param {string} entry
 * @param {{style?: string}} [opts] the BibTeX style the plan asks for (default plain)
 * @returns {{file: {path: string, content: string}|null, edits: Edit[]}|null}  edits against root, end to start
 */
export function createBibliography(root, entry, { style } = {}) {
  const masked = maskComments(root)
  const end = masked.lastIndexOf('\\end{document}')
  if (end === -1) return null
  const text = entry.trim()
  const atEnd = insert => ({ pos: end, oldText: '\\end{document}', newText: `${insert}\n\\end{document}` })
  if (!/^\s*@\w+\s*\{/.test(text)) {
    return { file: null, edits: [atEnd(`\\begin{thebibliography}{99}\n${text}\n\\end{thebibliography}`)] }
  }
  // the document may already name its .bib file (written by the executor,
  // or a dangling reference): create that one, the commands are in place
  const named = /\\(?:bibliography|addbibresource)\s*(?:\[[^\]]*\])?\s*\{([^},]+)/.exec(masked)?.[1]?.trim()
  if (named) return { file: { path: named.endsWith('.bib') ? named : `${named}.bib`, content: `${text}\n` }, edits: [] }
  const file = { path: 'references.bib', content: `${text}\n` }
  // a body that prints with \printbibliography is biblatex, loaded or not
  const biblatex = loadedPackages(root).some(p => p.name === 'biblatex')
  if (!biblatex && !masked.includes('\\printbibliography')) {
    const bst = /^[\w-]+$/.test(String(style ?? '')) ? style : 'plain'
    return { file, edits: [atEnd(`\\bibliographystyle{${bst}}\n\\bibliography{references}`)] }
  }
  const begin = beginDocument(masked)
  const load = biblatex ? '' : '\\usepackage{biblatex}\n'
  const edits = [{ pos: begin, oldText: '\\begin{document}', newText: `${load}\\addbibresource{references.bib}\n\\begin{document}` }]
  if (!masked.includes('\\printbibliography')) edits.unshift(atEnd('\\printbibliography'))
  return { file, edits }
}

const REF_RE = /\\(input|include|subfile|includegraphics|bibliography|addbibresource|lstinputlisting)\s*(\[[^\]]*\])?\s*\{([^}]*)\}/g

const stripExt = p => p.replace(/\.(tex|bib|png|jpe?g|pdf|eps|svg)$/i, '')

/**
 * References to `target` in `content`: {pos, text} of each argument.
 *
 * @param {string} content
 * @param {string} target
 */
export function referencesTo(content, target) {
  const out = []
  for (const m of maskComments(content).matchAll(REF_RE)) {
    const argStart = m.index + m[0].lastIndexOf('{') + 1
    const names = m[3].split(',')
    let offset = argStart
    for (const raw of names) {
      const name = raw.trim()
      const at = offset + raw.indexOf(name)
      if (name === target || stripExt(name) === stripExt(target)) out.push({ pos: at, text: name })
      offset += raw.length + 1
    }
  }
  return out
}

/**
 * Edits (end to start) renaming references to `from` into `to`, keeping
 * whether the reference had an extension.
 *
 * @param {string} content
 * @param {string} from
 * @param {string} to
 * @returns {Edit[]}
 */
export function updateReferences(content, from, to) {
  return referencesTo(content, from)
    .sort((a, b) => b.pos - a.pos)
    .map(r => ({
      pos: r.pos,
      oldText: r.text,
      newText: r.text === stripExt(r.text) ? stripExt(to) : to,
    }))
}

/**
 * Packages the text needs that the root file does not make available.
 *
 * @param {string} text
 * @param {string} root
 * @returns {Array<{name: string, options: string}>}
 */
export function missingPackages(text, root) {
  const masked = maskComments(text)
  const cmds = new Set([...masked.matchAll(/\\([a-zA-Z]+)\*?/g)].map(m => m[1]))
  const envs = new Set([...masked.matchAll(/\\begin\s*\{([^}]+)\}/g)].map(m => m[1].trim()))
  const loadedNames = loadedPackages(root).map(p => p.name)
  /** @type {Map<string, string[]>} */
  const need = new Map()
  for (const r of REQUIREMENTS) {
    const hit = (r.commands ?? []).some(c => cmds.has(c)) || (r.envs ?? []).some(e => envs.has(e)) || (r.test?.test(masked) ?? false)
    if (!hit) continue
    if ((r.providers ?? []).some(p => loadedNames.includes(p))) continue
    const opts = need.get(r.pkg) ?? []
    need.set(r.pkg, [...new Set([...opts, ...splitList(r.options ?? '')])])
  }
  const out = []
  for (const [name, opts] of need) {
    const options = opts.join(',')
    if (!packageAvailable(root, name, options)) out.push({ name, options })
  }
  return out
}

/**
 * \usepackage lines placed after \begin{document} (LaTeX error "Can be used
 * only in preamble"): their positions, and the packages to load instead.
 *
 * @param {string} content
 */
export function strayPackageLines(content) {
  const masked = maskComments(content)
  const begin = beginDocument(masked)
  if (begin === -1) return []
  const out = []
  const re = /^[ \t]*\\usepackage\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}[ \t]*\n?/gm
  re.lastIndex = begin
  for (let m; (m = re.exec(masked)); ) {
    out.push({
      pos: m.index,
      text: content.slice(m.index, m.index + m[0].length),
      packages: splitList(m[2]).map(name => ({ name, options: m[1] ?? '' })),
    })
  }
  return out
}

/**
 * Commands/environments named by compile errors at their line, for the
 * symbolic repair: "Undefined control sequence" → commands on the line,
 * "Environment X undefined" → X.
 *
 * @param {Array<{message: string, line?: any, file?: string}>} errors
 * @param {(file: string|undefined) => string} contentOf
 */
export function errorSnippets(errors, contentOf) {
  const out = []
  for (const e of errors) {
    const msg = String(e.message ?? '')
    const env = /Environment ([^\s]+) undefined/.exec(msg)
    if (env) {
      out.push(`\\begin{${env[1]}}`)
      continue
    }
    if (/Undefined control sequence/i.test(msg) && e.line) {
      const line = contentOf(e.file).split('\n')[Number(e.line) - 1]
      if (line) out.push(line)
    }
  }
  return out.join('\n')
}
