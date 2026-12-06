// @ts-check

import { maskComments } from './structure.js'
import { AFTER_HYPERREF, CLASS_LOADS, PACKAGE_LOADS, REQUIREMENTS } from './packageData.js'

/**
 * What code does to LaTeX without an LLM. Every operation takes text and
 * returns text (the same text when there is nothing to do).
 */

const USE = /\\(?:usepackage|RequirePackage)\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/g
const CLASS = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}/

/** @param {string} [s] */
const list = s => (s ?? '').split(',').map(x => x.trim()).filter(Boolean)
const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const splice = (s, at, length, text) => s.slice(0, at) + text + s.slice(at + length)

// ── packages and class options (root: the text with \documentclass) ──

/** The packages `root` loads itself, in order. @param {string} root */
export function loadedPackages(root) {
  const preamble = maskComments(root).split('\\begin{document}')[0]
  return [...preamble.matchAll(USE)].flatMap(m =>
    list(m[2]).map((name, _, names) => ({ name, options: list(m[1]), at: m.index, length: m[0].length, alone: names.length === 1 }))
  )
}

/** @param {string} root */
export const classOptions = root => list(CLASS.exec(maskComments(root))?.[1])

/** Options given to a package with \PassOptionsToPackage. */
const passedOptions = (root, name) =>
  [...maskComments(root).matchAll(/\\PassOptionsToPackage\s*\{([^}]*)\}\s*\{([^}]*)\}/g)].filter(m => list(m[2]).includes(name)).flatMap(m => list(m[1]))

/** Is `name` loaded by the class or by another loaded package? */
function implied(root, name) {
  const found = new Set(CLASS_LOADS[CLASS.exec(maskComments(root))?.[2].trim() ?? ''] ?? [])
  for (const p of loadedPackages(root)) for (const q of PACKAGE_LOADS[p.name] ?? []) found.add(q)
  for (const p of found) for (const q of PACKAGE_LOADS[p] ?? []) found.add(q) // a Set visits what is added while iterating
  return found.has(name)
}

/**
 * Is the package loaded, with these options?
 * @param {string} root
 * @param {string} name
 * @param {string} [options]
 */
export function hasPackage(root, name, options = '') {
  const own = loadedPackages(root).filter(p => p.name === name)
  if (!own.length && !implied(root, name)) return false
  const have = [...own.flatMap(p => p.options), ...passedOptions(root, name)]
  return list(options).every(o => have.includes(o))
}

/**
 * @param {string} root
 * @param {string} name
 * @param {string} [options]
 */
export function addPackage(root, name, options = '') {
  if (hasPackage(root, name, options)) return root
  const loaded = loadedPackages(root)
  const own = loaded.find(p => p.name === name)
  const cls = CLASS.exec(maskComments(root))
  if (!cls) return root
  if (own?.alone) return splice(root, own.at, own.length, `\\usepackage[${[...new Set([...own.options, ...list(options)])].join(',')}]{${name}}`)
  // loaded by something else: its options must be given before that
  if (own || implied(root, name)) return splice(root, cls.index, 0, `\\PassOptionsToPackage{${options}}{${name}}\n`)
  const line = `\\usepackage${options ? `[${options}]` : ''}{${name}}`
  // hyperref comes last, except for the few packages that must follow it
  const next = loaded.find(p => (name === 'hyperref' ? AFTER_HYPERREF.has(p.name) : p.name === 'hyperref' && !AFTER_HYPERREF.has(name)))
  if (next) return splice(root, next.at, 0, `${line}\n`)
  const last = loaded.at(-1)
  const end = last ? last.at + last.length : cls.index + cls[0].length
  // on its own line, after the rest of that one
  const rest = root.slice(end).search(/\n|\\begin\{document\}/)
  const at = rest === -1 ? root.length : end + rest
  return splice(root, at, 0, `\n${line}${root[at] === '\n' ? '' : '\n'}`)
}

/** @param {string} root @param {string} option */
export function addClassOption(root, option) {
  const m = CLASS.exec(maskComments(root))
  if (!m || classOptions(root).includes(option)) return root
  return splice(root, m.index, m[0].length, `\\documentclass[${[...classOptions(root), option].join(',')}]{${m[2]}}`)
}

/**
 * Packages `text` needs that `root` does not load (packageData.js).
 * @param {string} text
 * @param {string} root
 * @returns {Array<[name: string, options: string]>}
 */
export function missingPackages(text, root) {
  const masked = maskComments(text)
  const commands = new Set([...masked.matchAll(/\\([a-zA-Z]+)/g)].map(m => m[1]))
  const envs = new Set([...masked.matchAll(/\\begin\s*\{([^}]+)\}/g)].map(m => m[1].trim()))
  return REQUIREMENTS.filter(r => r.commands?.some(c => commands.has(c)) || r.envs?.some(e => envs.has(e)) || r.test?.test(masked))
    .filter(r => !r.providers?.some(p => hasPackage(root, p)) && !hasPackage(root, r.pkg, r.options))
    .map(r => [r.pkg, r.options ?? ''])
}

/**
 * Take \usepackage lines out of text that is not the preamble.
 * @param {string} text
 * @returns {{text: string, packages: Array<[name: string, options: string]>}}
 */
export function takePackages(text) {
  const packages = []
  const rest = text.replace(/^[ \t]*\\usepackage\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}[ \t]*\n?/gm, (_, options, names) => {
    for (const name of list(names)) packages.push([name, options ?? ''])
    return ''
  })
  return { text: rest, packages }
}

// ── bibliography ──

/** @param {string} text @param {string} key */
export const hasEntry = (text, key) => new RegExp(`\\\\bibitem\\s*(\\[[^\\]]*\\])?\\s*\\{${escape(key)}\\}|@\\w+\\s*\\{\\s*${escape(key)}\\s*,`).test(text)

/**
 * Can this text of `path` take the entry: a .bib file for a BibTeX entry, a
 * thebibliography environment for a \bibitem?
 * @param {string} path
 * @param {string} text
 * @param {string} entry
 */
export const takesEntry = (path, text, entry) => (/^\s*@/.test(entry) ? path.endsWith('.bib') : maskComments(text).includes('\\end{thebibliography}'))

/** @param {string} text @param {string} key @param {string} entry  BibTeX, or a \bibitem, which may be only its text */
export function addEntry(text, key, entry) {
  if (/^\s*@/.test(entry)) return `${text.trimEnd()}\n\n${entry.trim()}\n`.trimStart()
  return splice(text, maskComments(text).lastIndexOf('\\end{thebibliography}'), 0, `${entry.includes('\\bibitem') ? '' : `\\bibitem{${key}} `}${entry.trim()}\n`)
}

// ── references to files ──

const FILE_REF = /(\\(?:input|include|subfile|includegraphics|bibliography|addbibresource|lstinputlisting)\s*(?:\[[^\]]*\])?\s*\{)([^}]*)(?=\})/g
const stem = path => path.replace(/\.(tex|bib|png|jpe?g|pdf|eps|svg)$/i, '')

/**
 * Point every reference to the file `from` at `to`, with or without extension
 * as it was written.
 * @param {string} text
 * @param {string} from
 * @param {string} to
 */
export const renameReferences = (text, from, to) =>
  text.replace(FILE_REF, (_, command, names) => command + names.split(',').map(n => (n.trim() === from ? to : n.trim() === stem(from) ? stem(to) : n)).join(','))
