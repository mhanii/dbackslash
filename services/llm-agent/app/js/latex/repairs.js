// @ts-check

/**
 * Repairs of compile errors, without an LLM. TeX says where it stopped, not
 * what is wrong, so one error allows several repairs, and only the next
 * compile tells which one was right: the planner's loop tries them one by one
 * (planner/latex.hddl, m-fix-repair). Each keeps what the document says.
 *
 * `fix` gives the text of the region with the error, changed, or `setup`: a
 * line for the end of the preamble.
 * @typedef {{text?: string, setup?: string}} Repair
 * @type {Array<{name: string, on: RegExp, fix: (text: string, document: string, found: RegExpExecArray) => Array<Repair|null>}>}
 */
const REPAIRS = [
  {
    // longtable gives \caption another meaning in its cells, and \captionof uses it
    name: 'caption-in-cell',
    on: /Misplaced \\(noalign|omit)|no line here to end|Extra alignment tab/,
    fix: (text, document) =>
      /\\begin\{(longtable|xltabular)\}/.test(text) && /\\captionof/.test(text) && !document.includes('\\floatcaption')
        ? [{ setup: '\\AtBeginDocument{\\let\\floatcaption\\caption\\let\\floatcaptionof\\captionof\\def\\captionof{\\let\\caption\\floatcaption\\floatcaptionof}}' }]
        : [],
  },
  {
    // a caption is first set on one line, to measure it: a list cannot be
    name: 'list-in-caption',
    on: /missing \\item|Lonely \\item/,
    fix: (text, document) => (/\\caption/.test(text) && !document.includes('singlelinecheck') ? [{ setup: '\\captionsetup{singlelinecheck=false}' }] : []),
  },
  {
    // \centering and the like take \\ over
    name: 'row-end',
    on: /Misplaced \\(noalign|omit|crcr)|Extra alignment tab|no line here to end/,
    fix: text => [
      { text: text.replace(/\\\\(\[[^\]]*\])?(?=[ \t]*(?:%.*)?\n\s*\\(?:hline|midrule|toprule|bottomrule|rowcolor|cmidrule|end\{(?:tabular|longtable|xltabular)))/g, '\\tabularnewline$1') },
      { text: text.replace(/\\(centering|raggedright|raggedleft)(?=\s*\}\s*[pmbX])/g, '\\$1\\arraybackslash') },
    ],
  },
  {
    name: 'line-end-after-paragraph',
    on: /no line here to end/,
    fix: text => [{ text: text.replace(/(\\par\s*\}?|\\end\{(?:center|itemize|enumerate|tabular|minipage)\})\s*\\\\(?:\[([^\]]*)\])?/g, (_, before, space) => before + (space ? `\\vspace{${space}}` : '')) }],
  },
  {
    // "the table is \linewidth wide": a length named in a sentence is read as one
    name: 'length-in-prose',
    on: /Missing number|Illegal unit|after \\the|in (vertical|horizontal) mode/,
    fix: text => {
      const typed = text.replace(/\\texttt\{((?:[^{}]|\{[^{}]*\})*)\}/g, (_, t) => `\\texttt{${t.replace(/\\([a-zA-Z]+)/g, '\\textbackslash{}$1')}}`)
      return [{ text: typed }, { text: typed.replace(/(?<=[a-z,;:(]\s)\\(linewidth|textwidth|columnwidth|textheight|parindent|parskip|tabcolsep|baselineskip)\b(?!\s*[}=+*/-])/g, '\\texttt{\\textbackslash{}$1}') }]
    },
  },
  {
    name: 'note-number',
    on: /Missing number/,
    fix: text => [{ text: text.replace(/\\footnotemark\[\\ref\{([^}]*)\}\]/g, '\\textsuperscript{\\ref{$1}}') }],
  },
  {
    name: 'protect',
    on: /has an extra \}|Paragraph ended before|Runaway|Use of \\\S+ doesn't match/,
    fix: text => [{ text: inArguments(text, /\\(?:caption|captionof\{\w+\}|section|subsection|title)\*?(?:\[[^\]]*\])?\{/g, a => a.replace(/(?<!\\protect)\\(footnotemark|footnote|rule|newline|url|includegraphics|linebreak|\\)(?![a-zA-Z])/g, '\\protect\\$1')) }],
  },
  {
    // [..[1pt]]: the first ] ends the outer argument
    name: 'bracket-in-brackets',
    on: /Missing \\begin\{document\}|Runaway|has an extra \}|Paragraph ended|Illegal unit|Missing number/,
    fix: text => [{ text: text.replace(/\[((?:[^[\]\n{}]|\{[^{}\n]*\})*\[[^[\]\n]*\](?:[^[\]\n{}]|\{[^{}\n]*\})*)\]/g, (all, inner) => (/\\[a-zA-Z]+\*?\s*\[/.test(inner) ? `[{${inner}}]` : all)) }],
  },
  {
    // \definecolor{x}{blue!7} names no model: it is \colorlet
    name: 'colour-of-colours',
    on: /Undefined color model|XC@definec@lor/,
    fix: text => [{ text: text.replace(/\\definecolor\{([^}]*)\}\{([^}]*![^}]*|[a-z]+)\}(?!\s*\{)/g, '\\colorlet{$1}{$2}') }],
  },
  {
    name: 'caption-font',
    on: /Package (caption|xkeyval|keyval) Error: .*undefined/,
    fix: text => [{ text: inArguments(text, /\\captionsetup(?:\[[^\]]*\])?\{/g, a => a.replace(/(font\s*=\s*\{?|,\s*)(\w+)(?!\w|\s*=)/g, (_, before, font) => before + (CAPTION_FONTS.get(font) ?? font))) }],
  },
  {
    // a command defined inside another one
    name: 'parameter-in-definition',
    on: /Illegal parameter number in definition of \\(\w+)/,
    fix: (text, _, [, command]) => [{ text: inArguments(text, new RegExp(`\\\\(?:new|renew|provide)command\\*?\\{?\\\\${command}\\}?(?:\\[\\d\\])?\\{`, 'g'), a => a.replace(/(?<!#)#(\d)/g, '##$1')) }],
  },
  {
    name: 'label-of-own-list',
    on: /enumitem Error: Undefined label/,
    fix: (text, document) => [
      {
        text: text.replace(/\\setlist\[(\w+)\]\{/g, (all, list) => {
          const kind = new RegExp(`\\\\newlist\\{${list}\\}\\{(\\w+)`).exec(document)?.[1]
          return kind ? `\\setlist[${list}]{label=${kind.startsWith('itemize') ? '\\textbullet' : '\\arabic*.'},` : all
        }),
      },
    ],
  },
  { name: 'numeric-citations', on: /natbib Error: Bibliography not compatible with author-year/, fix: () => [{ setup: '\\setcitestyle{numbers,square}' }] },
]

const CAPTION_FONTS = new Map([['itshape', 'it'], ['italic', 'it'], ['bfseries', 'bf'], ['bold', 'bf'], ['scshape', 'sc'], ['sffamily', 'sf'], ['ttfamily', 'tt']])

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
 * The repairs a compile error allows that would change something, in order.
 * @param {string} message @param {string} text  the region with the error @param {string} document  the text with the preamble
 * @returns {Array<Repair & {name: string}>}
 */
export function repairsOf(message, text, document) {
  return REPAIRS.flatMap(({ name, on, fix }) => {
    const found = on.exec(message)
    return found ? fix(text, document, found).flatMap(r => (r && (r.setup || r.text !== text) ? [{ name, ...r }] : [])) : []
  })
}
