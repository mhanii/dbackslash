// @ts-check

import { hasPackage } from './ops.js'
import { maskComments } from './structure.js'

const LENGTH = /\\(linewidth|textwidth|columnwidth|textheight|parindent|parskip|tabcolsep|baselineskip)\b/g

/**
 * Repairs of compile errors, without an LLM. Each keeps what the document says.
 * TeX names where it stopped, not what is wrong, so an error allows several:
 * all are made together, and the next compile tells whether they helped
 * (planner/execute.js). Trying them one by one repaired no more documents.
 *
 * `fix` gives the text of the region with the error, changed; or `setup` the
 * line the end of the preamble needs, unless `unless` is in the document.
 * @type {Array<{on: RegExp, fix?: (text: string, document: string, found: RegExpExecArray) => string, setup?: string, unless?: RegExp, test?: RegExp}>}
 */
const REPAIRS = [
  {
    // a caption is first set on one line, to measure it: a list cannot be
    on: /missing \\item|Lonely \\item/,
    setup: '\\captionsetup{singlelinecheck=false}',
    test: /\\caption/,
    unless: /singlelinecheck/,
  },
  {
    // \centering and the like take \\ over
    on: /Misplaced \\(noalign|omit|crcr)|Extra alignment tab|no line here to end/,
    fix: text =>
      text
        .replace(/\\\\(\[[^\]]*\])?(?=\s*(?:%.*\n\s*)?\\(?:hline|midrule|toprule|bottomrule|rowcolor|cmidrule|end\{(?:tabular|longtable|xltabular)))/g, '\\tabularnewline$1')
        .replace(/\\(centering|raggedright|raggedleft)(?=\s*\}\s*[pmbX])/g, '\\$1\\arraybackslash')
        .replace(/(&\s*\\(?:centering|raggedright|raggedleft))(?![a-zA-Z]|\s*\\arraybackslash)/g, '$1\\arraybackslash'),
  },
  {
    // nothing is left to end after a paragraph; in a table it ends the row
    on: /no line here to end/,
    fix: text => outsideTables(text, t => t.replace(/(\\par\s*\}?|\\end\{(?:center|itemize|enumerate|tabular|minipage)\})\s*\\\\(?:\[([^\]]*)\])?/g, (_, before, space) => before + (space ? `\\vspace{${space}}` : ''))),
  },
  {
    // "the table is \linewidth wide": a length named in a sentence is read as one
    on: /Missing number|Illegal unit|after \\the|in (vertical|horizontal) mode/,
    fix: text =>
      text
        .replace(/\\texttt\{((?:[^{}]|\{[^{}]*\})*)\}/g, (_, t) => `\\texttt{${t.replace(LENGTH, '\\textbackslash{}$1')}}`)
        .replace(new RegExp(`(?<=[a-z,;:(]\\s)${LENGTH.source}(?!\\s*[}=+*/-])`, 'g'), '\\texttt{\\textbackslash{}$1}'),
  },
  {
    // \ref is no number yet when the mark needs one
    on: /Missing number/,
    fix: text => text.replace(/\\footnotemark\[\\ref\{([^}]*)\}\]/g, '\\textsuperscript{\\ref{$1}}'),
  },
  {
    // fragile commands in what LaTeX writes to a file
    on: /has an extra \}|Paragraph ended before|Runaway|Use of \\\S+ doesn't match/,
    fix: text => inArguments(text, /\\(?:caption|captionof\{\w+\}|section|subsection|title)\*?(?:\[[^\]]*\])?\{/g, a => a.replace(/(?<!\\protect)\\(footnotemark|footnote|rule|newline|url|includegraphics|linebreak|\\)(?![a-zA-Z])/g, '\\protect\\$1')),
  },
  {
    // [..[1pt]]: the first ] ends the outer argument
    on: /Missing \\begin\{document\}|Runaway|has an extra \}|Paragraph ended|Illegal unit|Missing number/,
    fix: text => text.replace(/\[((?:[^[\]\n{}]|\{[^{}\n]*\})*\[[^[\]\n]*\](?:[^[\]\n{}]|\{[^{}\n]*\})*)\]/g, (all, inner) => (/\\[a-zA-Z]+\*?\s*\[/.test(inner) ? `[{${inner}}]` : all)),
  },
  {
    // \definecolor{x}{blue!7} names no model: it is \colorlet
    on: /Undefined color model|XC@definec@lor/,
    fix: text => text.replace(/\\definecolor\{([^}]*)\}\{([^}]*![^}]*|[a-z]+)\}(?!\s*\{)/g, '\\colorlet{$1}{$2}'),
  },
  {
    // the names of the caption package, not the commands
    on: /Package (caption|xkeyval|keyval) Error: .*undefined/,
    fix: text => inArguments(text, /\\captionsetup(?:\[[^\]]*\])?\{/g, a => a.replace(/(font\s*=\s*\{?|,\s*)(\w+)(?!\w|\s*=)/g, (_, before, font) => before + (CAPTION_FONTS.get(font) ?? font))),
  },
  {
    // pgf-pie defines \pie in a picture only
    on: /Undefined control sequence/,
    fix: (text, document) => (hasPackage(document, 'pgf-pie') ? text.replace(/(\\begin\{tikzpicture\}[\s\S]*?\\end\{tikzpicture\})|\\pie\s*(?:\[[^\]]*\])?\s*\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\}/g, (all, picture) => picture ?? `\\begin{tikzpicture}${all}\\end{tikzpicture}`) : text),
  },
  {
    // a command defined inside another one
    on: /Illegal parameter number in definition of \\(\w+)/,
    fix: (text, _, [, command]) => inArguments(text, new RegExp(`\\\\(?:new|renew|provide)command\\*?\\{?\\\\${command}\\}?(?:\\[\\d\\])?\\{`, 'g'), a => a.replace(/(?<!#)#(\d)/g, '##$1')),
  },
  {
    on: /enumitem Error: Undefined label/,
    fix: (text, document) =>
      text.replace(/\\setlist\[(\w+)\]\{/g, (all, list) => {
        const kind = new RegExp(`\\\\newlist\\{${list}\\}\\{(\\w+)`).exec(document)?.[1]
        return kind ? `\\setlist[${list}]{label=${kind.startsWith('itemize') ? '\\textbullet' : '\\arabic*.'},` : all
      }),
  },
  {
    // the package is loaded twice, or by another one before: its options are passed ahead of all
    on: /Option clash for package ([\w-]+)/,
    fix: (text, _, [, name]) => {
      const loads = [...text.matchAll(new RegExp(`\\\\usepackage\\s*\\[([^\\]]*)\\]\\s*\\{${name}\\}`, 'g'))]
      const plain = loads.reduce((t, m) => t.replace(m[0], `\\usepackage{${name}}`), text)
      return loads.length ? plain.replace('\\documentclass', () => `\\PassOptionsToPackage{${loads.map(m => m[1]).join(',')}}{${name}}\n\\documentclass`) : text
    },
  },
]

const CAPTION_FONTS = new Map([['itshape', 'it'], ['italic', 'it'], ['bfseries', 'bf'], ['bold', 'bf'], ['scshape', 'sc'], ['sffamily', 'sf'], ['ttfamily', 'tt']])

/** Change what is in no table; the \end of one goes with what follows it. @param {string} text @param {(text: string) => string} change */
function outsideTables(text, change) {
  let out = ''
  let at = 0
  let depth = 0
  for (const m of maskComments(text).matchAll(/\\(begin|end)\{(?:tabularx|tabular|longtable|xltabular)\}/g)) {
    if (m[1] === 'begin' ? depth++ === 0 : --depth === 0) {
      const part = text.slice(at, m.index)
      out += m[1] === 'begin' ? change(part) : part
      at = m.index
    }
  }
  return out + (depth ? text.slice(at) : change(text.slice(at)))
}

/** Change the argument that begins where each match ends. @param {string} text @param {RegExp} opening @param {(argument: string) => string} change */
function inArguments(text, opening, change) {
  let out = ''
  let at = 0
  for (const m of text.matchAll(opening)) {
    if (m.index < at) continue
    const from = m.index + m[0].length
    let to = from
    for (let depth = 1; to < text.length; to++) {
      if (text[to] === '\\') to++
      else if (text[to] === '{') depth++
      else if (text[to] === '}' && --depth === 0) break
    }
    out += text.slice(at, from) + change(text.slice(from, to))
    at = to
  }
  return out + text.slice(at)
}

/**
 * All that code can repair of these errors.
 * @param {string[]} messages @param {string} text  the region with the errors @param {string} document  the text with the preamble
 * @returns {{text: string, setup: string[]}|null} null: nothing
 */
export function repair(messages, text, document) {
  let now = text
  /** @type {Set<string>} */
  const lines = new Set()
  for (const { on, fix, setup, test, unless } of REPAIRS) {
    const found = messages.map(m => on.exec(m)).find(Boolean)
    if (!found) continue
    if (fix) now = fix(now, document, found)
    else if (setup && (!test || test.test(text)) && !unless?.test(document)) lines.add(setup)
  }
  return now !== text || lines.size ? { text: now, setup: [...lines] } : null
}
