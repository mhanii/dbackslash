// @ts-check

import { maskComments, matchBrace } from './structure.js'
import { AFTER_HYPERREF, CLASS_LOADS, OPTION_REQUIREMENTS, PACKAGE_LOADS, REQUIREMENTS } from './packageData.js'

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
  for (const p of loadedPackages(root)) for (const n of [p.name, ...[...p.options, ...passedOptions(root, p.name)].map(o => `${p.name}[${o}]`)]) for (const q of PACKAGE_LOADS[n] ?? []) found.add(q)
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
 * Class options `text` needs that `root` does not pass (packageData.js).
 * @param {string} text
 * @param {string} root
 */
export function missingClassOptions(text, root) {
  const masked = maskComments(text)
  // also the ones the preamble passes to the class itself
  const given = [...classOptions(root), ...[...maskComments(root).matchAll(/\\PassOptionsToClass\s*\{([^}]*)\}/g)].flatMap(m => list(m[1]))]
  return OPTION_REQUIREMENTS.filter(r => r.test.test(masked) && !given.includes(r.option) && !r.unless.some(o => given.includes(o))).map(r => r.option)
}

const KEEP_CAPTIONOF = '\\AtBeginDocument{\\let\\floatcaption\\caption\\let\\floatcaptionof\\captionof\\def\\captionof{\\let\\caption\\floatcaption\\floatcaptionof}}'

/** The commands the document defines, each with the groups after its name: what it takes, and its body. @param {string} text */
function definitions(text) {
  return [...text.matchAll(/\\(?:(?:(?:new|renew|provide)command\*?|NewDocumentCommand)\s*\{?\s*\\([a-zA-Z]+)\s*\}?|def\s*\\([a-zA-Z]+)[^{}]*)/g)].map(m => {
    const start = m.index + m[0].length
    let at = start
    for (let next; (next = /^\s*(?:\[[^\]]*\]|\{)/.exec(text.slice(at))); ) {
      const end = next[0].endsWith('{') ? matchBrace(text, at + next[0].length - 1) : at + next[0].length
      if (end === -1) break
      at = end
    }
    return { name: m[1] ?? m[2], text: text.slice(start, at) }
  })
}

/**
 * The line `root` needs for \captionof in the cells of a longtable: longtable
 * gives \caption another meaning there, and \captionof uses it.
 * @param {string} text @param {string} root @returns {string[]}
 */
export function missingSetup(text, root) {
  const all = maskComments(`${root}\n${text}`)
  // written there, or by a command of the document's own
  const commands = ['captionof', ...definitions(all).filter(d => d.text.includes('\\captionof')).map(d => d.name)]
  const used = new RegExp(`\\\\(?:${commands.join('|')})(?![a-zA-Z])`)
  const inTable = [...maskComments(text).matchAll(/\\begin\{(longtable|xltabular)\}([\s\S]*?)\\end\{\1\}/g)].some(m => used.test(m[2]))
  return inTable && !root.includes(KEEP_CAPTIONOF) ? [KEEP_CAPTIONOF] : []
}

/** At the end of the preamble; `root` may be the preamble alone. @param {string} root @param {string} line */
export const addSetup = (root, line) => (root.includes('\\begin{document}') ? root.replace('\\begin{document}', () => `${line}\n\\begin{document}`) : `${root.trimEnd()}\n${line}\n`)

const PAGE_PACKAGES = ['geometry', 'fullpage', 'a4wide', 'vmargin', 'typearea']
const SETS_PAGE = /\\(?:set|addto)length\s*\{?\s*\\(?:textwidth|oddsidemargin|hoffset)\b|\\textwidth\s*=?\s*\d/
const CAPTION_ABOVE = /\\begin\{table\*?\}(?:(?!\\end\{table)[\s\S])*?\\caption\b(?:(?!\\end\{table)[\s\S])*?\\begin\{tabular/

/**
 * The page of a new document, where its text says nothing about it. LaTeX's own
 * has margins of 4.5cm, and no space between a table and the caption above it.
 * @param {string} root
 * @param {string} text  of the whole document
 */
export function addPageDefaults(root, text) {
  const masked = maskComments(root)
  if (!/^(article|report|book)$/.test(CLASS.exec(masked)?.[2].trim() ?? '')) return root
  const paged = SETS_PAGE.test(masked) || PAGE_PACKAGES.some(p => hasPackage(root, p)) ? root : addPackage(root, 'geometry', 'margin=1in')
  const isTight = CAPTION_ABOVE.test(maskComments(text)) && !hasPackage(root, 'caption') && !masked.includes('\\belowcaptionskip')
  return isTight ? addPackage(paged, 'caption', 'tableposition=top') : paged
}

// \renewcommand is not one: what it changes has to be there
const OWN = /\\(?:(?:new|provide)command\*?|NewDocumentCommand|DeclareRobustCommand\*?|def|let|newenvironment\*?|NewDocumentEnvironment)\s*\{?\s*(?:\\([a-zA-Z]+)|([a-zA-Z]+\*?)\s*\})/g

/**
 * Packages `text` needs that `root` does not load (packageData.js).
 * @param {string} text
 * @param {string} root
 * @param {string} [project]  where it may define commands itself; '' when LaTeX says that one is undefined
 * @returns {Array<[name: string, options: string]>}
 */
export function missingPackages(text, root, project = `${root}\n${text}`) {
  const masked = maskComments(text)
  // what the document defines itself comes from no package, and would clash with the one that has it too
  const own = new Set([...maskComments(project).matchAll(OWN)].map(m => m[1] ?? m[2]))
  const commands = new Set([...masked.matchAll(/\\([a-zA-Z]+)/g)].map(m => m[1]).filter(c => !own.has(c)))
  const envs = new Set([...masked.matchAll(/\\begin\s*\{([^}]+)\}/g)].map(m => m[1].trim()).filter(e => !own.has(e)))
  return REQUIREMENTS.filter(r => r.commands?.some(c => commands.has(c)) || r.envs?.some(e => envs.has(e)) || r.test?.test(masked))
    .filter(r => !r.providers?.some(p => hasPackage(root, p)) && !hasPackage(root, r.pkg, r.options))
    .map(r => [r.pkg, r.options ?? ''])
}

/** TikZ libraries, by what only they define. @type {Array<[name: string, test: RegExp]>} */
const TIKZ_LIBRARIES = [
  ['arrows.meta', /\b(Latex|Stealth|Triangle|Circle)\b(?=[^;\]]*[\]}])|-\{?(Latex|Stealth)/],
  ['positioning', /\b(above|below|left|right)( (left|right))?\s*=[^,\]]*\bof\b/],
  ['calc', /\(\s*\$/],
  ['shapes.geometric', /\b(diamond|ellipse|trapezium|regular polygon|cylinder)\b(?=[^;\]]*\])/],
  ['fit', /\bfit\s*=/],
  ['backgrounds', /on background layer/],
]

/**
 * The TikZ libraries the pictures in `text` need and `all` does not load.
 * @param {string} text
 * @param {string} all
 */
export function missingTikzLibraries(text, all) {
  const pictures = [...maskComments(text).matchAll(/\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\}/g)].map(m => m[0]).join('\n')
  const loaded = [...maskComments(all).matchAll(/\\usetikzlibrary\s*\{([^}]*)\}/g)].flatMap(m => list(m[1]))
  return TIKZ_LIBRARIES.filter(([name, test]) => test.test(pictures) && !loaded.includes(name)).map(([name]) => name)
}

/** @param {string} root @param {string} library */
export function addTikzLibrary(root, library) {
  const text = addPackage(root, 'tikz')
  const at = beforeDocument(text)
  return `${text.slice(0, at).trimEnd()}\n\\usetikzlibrary{${library}}\n${text.slice(at)}`
}

/**
 * Take \usepackage lines out of text that is not the preamble.
 * @param {string} text
 * @returns {{text: string, packages: Array<[name: string, options: string]>}}
 */
export function takePackages(text) {
  const packages = []
  const masked = maskComments(text)
  const rest = text.replace(/^[ \t]*\\usepackage\s*(?:\[([^\]]*)\])?\s*\{([^}]*)\}[ \t]*\n?/gm, (line, options, names, /** @type {number} */ at) => {
    // in a listing it is an example
    if (!masked.slice(at, at + line.length).trim()) return line
    for (const name of list(names)) packages.push([name, options ?? ''])
    return ''
  })
  return { text: rest, packages }
}

// ── what is too wide ──

/** Make the images as wide as the text around them. @param {string} text */
export const fitImages = text => text.replace(/\\includegraphics\s*(?:\[([^\]]*)\])?\s*\{/g, (_, options) => `\\includegraphics[${['width=\\linewidth', ...list(options).filter(o => !/^(width|height|totalheight|scale|keepaspectratio)\b/.test(o))].join(',')}]{`)

const BOX = /\\(begin|end)\s*\{(?:tabular|tikzpicture|circuitikz)\}/g

/**
 * The one table or drawing that is too wide as a whole, when the log reports
 * these lines: a report about the box has its first or last line, one about a
 * cell has neither. Null when there is none, or scaling it would not help.
 * @param {string} text
 * @param {number} fromLine
 * @param {number} toLine
 */
export function wideBox(text, fromLine, toLine) {
  const masked = maskComments(text)
  const lineAt = at => masked.slice(0, at).split('\n').length
  const reported = at => fromLine <= lineAt(at) && lineAt(at) <= toLine
  const found = []
  let depth = 0
  let from = 0
  for (const m of masked.matchAll(BOX)) {
    if (m[1] === 'begin' && depth++ === 0) from = m.index
    if (m[1] === 'end' && --depth === 0 && (reported(from) || reported(m.index))) found.push([from, m.index + m[0].length])
  }
  if (found.length !== 1) return null
  const before = masked.slice(0, found[0][0])
  const isScaled = /\\(begin\s*\{adjustbox\}|adjustbox|resizebox|scalebox)[^\n]*\s*$/.test(before)
  // it measures its table itself
  const hasNotes = before.lastIndexOf('\\begin{threeparttable}') > before.lastIndexOf('\\end{threeparttable}')
  // one cannot be nested in another (see fitFloat)
  const isInside = /^begin/.test(before.match(/\\(?:begin|end)\s*\{adjustbox\}/g)?.at(-1)?.slice(1) ?? '')
  return isScaled || hasNotes || isInside ? null : text.slice(...found[0])
}

// what is in there is a name, not text
const NAME = /\\(?:verb|lstinline)\*?([^\sa-zA-Z{*])[^\n]*?\1|\\(?:label|[a-zA-Z]*ref|[a-zA-Z]*cite[a-zA-Z]*|includegraphics|url|nolinkurl|path|href|detokenize|lstinline|input|begin|end|[a-zA-Z]*color)\*?\s*(?:\[[^\]]*\]\s*)*\{[^{}]*\}/g

/**
 * Let LaTeX break a word: it never breaks the first one of a paragraph, such as
 * a cell, unless something comes before it. Null when the line does not have
 * the word, or has that already.
 * @param {string} line @param {string} word
 */
export function letBreak(line, word) {
  const text = maskComments(line).replace(NAME, name => ' '.repeat(name.length))
  const at = text.search(new RegExp(`(?<![\\p{L}\\\\-])(?<!\\\\hspace\\{0pt\\})${escape(word)}`, 'u'))
  return at === -1 ? null : `${line.slice(0, at)}\\hspace{0pt}${line.slice(at)}`
}

/** Scale a table or drawing down to the text width. It needs the package adjustbox. @param {string} box */
export const fitBox = box => `\\begin{adjustbox}{max width=\\linewidth}\n${box}\n\\end{adjustbox}`

const FLOAT = /^(\\begin\{(figure|table)\*?\}(?:\[[^\]]*\])?)([\s\S]*)(\\end\{\2\*?\})$/

/** Scale a figure or table, with its caption, to the height of the page. One with an adjustbox stays: they cannot be nested. @param {string} float */
export const fitFloat = float =>
  /\\begin\s*\{adjustbox\}/.test(float) ? float : float.replace(FLOAT, (_, begin, _name, body, end) => `${begin}\n\\begin{adjustbox}{minipage=\\linewidth,max totalheight=.98\\textheight,center}${body.trimEnd()}\n\\end{adjustbox}\n${end}`)

// ── bibliography ──

/** @param {string} text @param {string} key */
export const hasLabel = (text, key) => new RegExp(`\\\\label\\s*\\{${escape(key)}\\}|\\blabel\\s*=\\s*\\{?${escape(key)}\\s*[,}\\]]`).test(text)

/** @param {string} text @param {string} key */
export const hasEntry = (text, key) => new RegExp(`\\\\bibitem\\s*(\\[[^\\]]*\\])?\\s*\\{${escape(key)}\\}|@\\w+\\s*\\{\\s*${escape(key)}\\s*,`).test(text)

/** @typedef {'bibtex'|'bibitem'} EntryKind */

/** @param {string} entry @returns {EntryKind} */
export const entryKind = entry => (/^\s*@/.test(entry) ? 'bibtex' : 'bibitem')

/** Can this text take a \bibitem? @param {string} text */
export const takesItem = text => maskComments(text).includes('\\end{thebibliography}')

/** Does the text print a bibliography, or name its files? @param {string} text */
export const hasBibliography = text => /\\(begin\s*\{thebibliography\}|(bibliography|addbibresource|printbibliography)(?![a-zA-Z]))/.test(maskComments(text))

/**
 * Print an empty bibliography at the end of the document.
 * @param {string} text  with \end{document}
 * @param {string} root
 * @param {string} kind
 * @param {string} file  where BibTeX entries are
 */
export function addBibliography(text, root, kind, file) {
  const at = maskComments(text).lastIndexOf('\\end{document}')
  const lines =
    kind === 'bibitem'
      ? '\\begin{thebibliography}{99}\n\\end{thebibliography}'
      : hasPackage(root, 'biblatex')
        ? '\\printbibliography'
        : `\\bibliographystyle{${hasPackage(root, 'natbib') ? 'plainnat' : 'plain'}}\n\\bibliography{${stem(file)}}`
  return splice(text, at, 0, `\n${lines}\n\n`)
}

/** Name the file with the entries in the preamble, as biblatex wants. @param {string} root @param {string} file */
export const addBibResource = (root, file) => (hasPackage(root, 'biblatex') ? `${root.slice(0, beforeDocument(root)).trimEnd()}\n\\addbibresource{${file}}\n${root.slice(beforeDocument(root))}` : root)
const beforeDocument = root => {
  const at = maskComments(root).indexOf('\\begin{document}')
  return at === -1 ? root.length : at
}

/**
 * natbib drops the author and year of every citation when one \bibitem has no
 * [Author(Year)] label. Does this one need it, and not have it?
 * @param {string} root @param {string} entry
 */
export const lacksLabel = (root, entry) =>
  entryKind(entry) === 'bibitem' &&
  hasPackage(root, 'natbib') &&
  !['numbers', 'super'].some(o => hasPackage(root, 'natbib', o) || new RegExp(`\\\\setcitestyle\\s*\\{[^}]*\\b${o}\\b`).test(maskComments(root))) &&
  !/\\bibitem\s*\[[^\]]*\([^)]*\)/.test(entry)

/** @param {string} text @param {string} key @param {string} entry  BibTeX, or a \bibitem, which may be only its text */
export function addEntry(text, key, entry) {
  if (entryKind(entry) === 'bibtex') return `${text.trimEnd()}\n\n${entry.trim()}\n`.trimStart()
  return splice(text, maskComments(text).lastIndexOf('\\end{thebibliography}'), 0, `${entry.includes('\\bibitem') ? '' : `\\bibitem{${key}} `}${entry.trim()}\n`)
}

// ── references to files ──

const FILE_REF = /(\\(?:input|include|subfile|includegraphics|bibliography|addbibresource|lstinputlisting)\s*(?:\[[^\]]*\])?\s*\{)([^}]*)(?=\})/g
export const stem = path => path.replace(/\.(tex|bib|png|jpe?g|pdf|eps|svg)$/i, '')

/** Does the text load the file, with or without its extension? @param {string} text @param {string} path */
export const loadsFile = (text, path) => [...maskComments(text).matchAll(FILE_REF)].some(m => list(m[2]).some(n => [path, stem(path)].includes(n.replace(/^\.\//, ''))))

/**
 * The .bib files the project loads: an entry in another one is never printed.
 * All of them, when it loads one by a name that is none of theirs (a macro, a
 * path from another folder).
 * @template {{path: string, text: string}} F
 * @param {F[]} files
 * @returns {F[]}
 */
export function loadedBibFiles(files) {
  const bibs = files.filter(f => f.path.endsWith('.bib'))
  const names = files.flatMap(f => [...maskComments(f.text).matchAll(/\\(?:bibliography|addbibresource)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/g)].flatMap(m => list(m[1]).map(n => n.replace(/^\.\//, ''))))
  const loaded = bibs.filter(b => names.includes(b.path) || names.includes(stem(b.path)))
  return loaded.length || !names.length ? loaded : bibs
}

const IMAGE = /\.(png|jpe?g|pdf|eps|svg)$/i
/** The commands that name a file without its extension, by that extension. @type {Array<[ext: RegExp, commands: string]>} */
const SHORT_REFS = [
  [/\.tex$/i, 'input|include|includeonly|subfile'],
  [IMAGE, 'includegraphics|includesvg'],
  [/\.bib$/i, 'bibliography'],
  [/\.sty$/i, 'usepackage|RequirePackage'],
  [/\.cls$/i, 'documentclass|LoadClass'],
]
/** Text that shows a file's name, and does not load it. */
const SHOWS = /\\(?:text\w+|emph|url|path|nolinkurl|label|\w*ref)\s*$/

/**
 * Point every reference to the file `from` at `to`, with or without extension
 * as it was written. A full name in braces is the file, whatever the command;
 * a name without its extension is, for the commands that load that kind.
 * @param {string} text
 * @param {string} from
 * @param {string} to
 * @param {{folders?: string[], files?: string[]}} [project]  where \includegraphics looks after the main folder (graphicsFolders), and every path
 */
export function renameReferences(text, from, to, { folders = [], files = [] } = {}) {
  const [, commands] = SHORT_REFS.find(([ext]) => ext.test(from)) ?? []
  const noExt = path => path.replace(/\.\w+$/, '')
  const short = commands && new RegExp(`\\\\(?:${commands})\\s*(?:\\[[^\\]]*\\])?\\s*$`)
  const isImage = /\\include(?:graphics|svg)\s*(?:\[[^\]]*\])?\s*$/
  // the two arguments of \import belong together: see below
  const isImport = /\\(?:sub)?(?:import|inputfrom|includefrom)\*?\s*(?:\{[^{}]*\}\s*)?$/
  const isThere = path => files.some(f => f !== from && f !== to && (f === path || (IMAGE.test(f) && noExt(f) === path)))
  /** @param {string} name @param {string} before  the text in front of its brace */
  const renamed = (name, before) => {
    const n = name.trim().replace(/^\.\//, '')
    for (const folder of isImage.test(before) ? ['', ...folders] : ['']) {
      const isFull = folder + n === from && !SHOWS.test(before)
      if (isFull || (short?.test(before) && folder + n === noExt(from))) {
        const path = isFull ? to : noExt(to)
        const rest = path.slice(folder.length)
        // without the folder, unless that would find another file
        return folder && path.startsWith(folder) && !isThere(rest) ? rest : path
      }
      // LaTeX takes the first it finds
      if (isThere(folder + n)) return name
    }
    return name
  }
  return text
    .replace(/\{([^{}]+)\}/g, (all, names, at) => {
      const before = text.slice(Math.max(0, at - 300), at)
      if (isImport.test(before)) return all
      return `{${names.split(',').map(n => renamed(n, before)).join(',')}}`
    })
    .replace(/(\\input\s+)([^\s{}\\%]+)/g, (_, command, name) => command + renamed(name, '\\input'))
    .replace(/(\\(?:sub)?(?:import|inputfrom|includefrom)\*?\s*)\{([^{}]*)\}\s*\{([^{}]*)\}/g, (all, command, folder, name) => {
      const path = folder.replace(/^\.\//, '') + name
      if (path !== from && !(/\.tex$/i.test(from) && path === noExt(from))) return all
      const slash = to.lastIndexOf('/') + 1
      return `${command}{${to.slice(0, slash)}}{${path === from ? to.slice(slash) : noExt(to.slice(slash))}}`
    })
}

/** The folders of \graphicspath{{a/}{b/}}. @param {string} text */
export const graphicsFolders = text =>
  [...maskComments(text).matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})*)\s*\}/g)].flatMap(m => [...m[1].matchAll(/\{([^{}]*)\}/g)].map(f => f[1].replace(/^\.\//, '')))
