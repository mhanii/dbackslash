// @ts-check
import { maskComments, matchBrace } from './structure.js'

/**
 * Where a LaTeX construct cannot go. Each rule is a fact pdflatex states
 * when the construct sits in that container (a fatal error, not a style
 * choice), checked by compiling every construct in every container
 * (scripts/placement-matrix.mjs). Nothing here is a heuristic: a
 * construct outside the rules is never reported.
 *
 * The source is read as a tree of environments and command arguments
 * (comments masked, verbatim bodies skipped), so a construct's containers
 * are exactly the frames open around it.
 *
 * @typedef {{kind: 'env', name: string, at: number, body: number, cell?: number, align?: number|null, multi?: boolean, lastAligned?: number|null}} EnvFrame
 *   a tabular frame tracks the current cell's index, a \centering-like
 *   declaration in it, and the column (if any) whose >{..} prefix has one
 * @typedef {(EnvFrame | {kind: 'arg', cmd: string, at: number} | {kind: 'group', at: number}) & {captype?: boolean}} Frame
 *   captype: a caption type was set inside the frame
 * @typedef {{rule: string, construct: string, container: string, at: number, line: number, message: string}} Violation
 */

const FLOAT = /^(?:figure|table|algorithm|sidewaysfigure|sidewaystable)\*?$/
const TABULAR = /^(?:tabular\*?|tabularx|tabulary|longtable|xltabular|tblr|longtblr)$/
const LONG = /^(?:longtable|xltabular)$/
const BOX_ENV = /^(?:minipage|tikzpicture|varwidth|lrbox)$/
// commands that set their argument in a box: \parbox, \makebox, \fbox,
// \colorbox, \resizebox, ... and notes
const BOX_CMD = /^(?:[a-zA-Z]*box|footnote|footnotetext|tablefootnote|marginpar)$/
const MULTICOL = /^multicols\*?$/
const SUB = /^(?:subfigure|subtable)$/
// environments \caption works in: the floats, wrapfig's, threeparttable
const CAPTIONED = /^(?:figure|table|algorithm|sidewaysfigure|sidewaystable|wrapfigure|wraptable|threeparttable)\*?$/
// commands whose arguments define something: nothing in them is placed there
const DEFINES = /^(?:(?:re)?newcommand|providecommand|DeclareRobustCommand|(?:New|Renew|Provide|Declare)Document(?:Command|Environment)|(?:re)?newenvironment|[gex]?def|AtBeginDocument|AtEndDocument|AtBeginEnvironment|AtEndEnvironment|(?:ap|pre)tocmd|patchcmd)$/
// environments the document defines or redefines: their meaning is its own
const DEFINED_ENV = /\\(?:(?:re)?newenvironment\*?|(?:New|Renew|Provide|Declare)DocumentEnvironment|newfloat|DeclareFloatingEnvironment|newtcolorbox|newtheorem\*?)\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/g
const VERBATIM_ENV = /^(?:verbatim\*?|Verbatim\*?|lstlisting|minted)$/
// commands that read their argument as a whole, then typeset it: the body
// of tabularx is one too
const COLLECTS = /^(?:tabularx)$/

const isEnv = (f, re) => f.kind === 'env' && re.test(f.name)
const describe = f => (f.kind === 'env' ? `\\begin{${f.name}}` : f.kind === 'arg' ? `the argument of \\${f.cmd}` : 'a group')

/** @type {Array<{id: string, what: string, error: string, instead: string}>} */
export const RULES = [
  {
    id: 'float',
    what: 'a float (figure, table, algorithm environment)',
    error: 'Not in outer par mode / Float(s) lost',
    instead: 'a float only goes in running text: inside a table cell, a minipage, a box, a note or another float, put its content without the float (\\includegraphics, and a caption line)',
  },
  {
    id: 'subfloat',
    what: 'a sub-figure (subfigure, subtable, \\subcaptionbox)',
    error: 'subfigure outside float / \\setcaptionsubtype outside float',
    instead: 'a sub-figure needs a figure or table float around it, or \\captionsetup{type=figure} earlier in the same minipage or environment',
  },
  {
    id: 'caption',
    what: 'a \\caption outside a float',
    error: '\\caption outside float',
    instead: 'outside a figure or table float, a caption is \\captionof{figure}{..} (caption package), or \\captionsetup{type=figure} earlier in the same minipage or environment',
  },
  {
    id: 'longtable-caption',
    what: 'a caption inside a longtable cell (\\caption, \\captionof, \\captionsetup, sub-figures)',
    error: 'Misplaced \\noalign',
    instead:
      'longtable redefines \\caption: the table caption is \\caption{..}\\\\ as a row of its own; a caption inside a cell is text, e.g. \\refstepcounter{figure}\\label{..}\\textbf{Figure~\\thefigure: ..}; \\captionsetup goes before the longtable',
  },
  {
    id: 'longtable-place',
    what: 'a longtable',
    error: 'longtable not in 1-column mode (or a crash inside a cell)',
    instead: 'a longtable only goes in one-column running text: inside columns or a table cell use tabular, or end the columns before it',
  },
  {
    id: 'cell-alignment',
    what: '\\centering, \\raggedright or \\raggedleft in the last cell of a table row ended by \\\\',
    error: "Misplaced \\noalign / There's no line here to end",
    instead:
      'these declarations redefine \\\\, so it no longer ends the row: add \\arraybackslash after them (>{\\centering\\arraybackslash}p{..}), end the row with \\tabularnewline, or put the cell content in a group or minipage',
  },
  {
    id: 'verbatim',
    what: 'verbatim text (\\verb, verbatim, lstlisting, minted)',
    error: 'Missing $ inserted / Paragraph ended before ... was complete',
    instead: 'verbatim text cannot go inside a command argument (\\footnote, \\parbox, \\textbf, a tabularx body): use \\texttt{..} with special characters escaped (\\_, \\#, \\%), or move it out of the argument',
  },
]
const RULE = Object.fromEntries(RULES.map(r => [r.id, r]))

/**
 * Every construct of the source placed where pdflatex cannot typeset it.
 *
 * @param {string} content  a whole file
 * @returns {Violation[]}
 */
export function placementViolations(content) {
  // code switched off with \iffalse ... \fi is not typeset
  const masked = maskComments(content).replace(/\\iffalse\b[\s\S]*?\\fi\b/g, m => m.replace(/[^\n]/g, ' '))
  // the document's own commands are judged where they are used: each use
  // is replaced by the command's body, mapped back to the use
  const { text: s, origin } = expandOwnCommands(masked)
  const ownEnvs = new Set([...s.matchAll(DEFINED_ENV)].map(m => m[1].trim()))
  // \let\caption.. / \renewcommand\captionof..: where the document rebinds a caption command
  const captionRebound = [...s.matchAll(/\\(?:let|[gex]?def|(?:re|provide)?newcommand\*?|renewcommand\*?)\s*\{?\s*\\(?:caption|captionof|subcaptionbox)(?![a-zA-Z@])/g)].map(m => m.index ?? 0)
  // \let\X\caption: \X is \caption under another name
  const captionAliases = new Set([...s.matchAll(/\\let\s*\\([a-zA-Z@]+)\s*=?\s*\\caption(?![a-zA-Z@])/g)].map(m => m[1]).filter(n => n !== 'caption'))
  const floatPackage = /\\usepackage\s*(?:\[[^\]]*\])?\s*\{[^}]*\bfloat\b/.test(s)
  /** @type {Frame[]} */
  const stack = []
  /** @type {Violation[]} */
  const out = []
  // column mode switches: the class option, then \twocolumn / \onecolumn
  const columnSwitches = [{ at: 0, two: /\\documentclass\s*\[[^\]]*\btwocolumn\b/.test(s) }]
  const twoColumnAt = at => columnSwitches.filter(c => c.at <= at).pop()?.two ?? false
  const lineAt = i => masked.slice(0, i).split('\n').length
  const report = (rule, construct, container, x) => {
    const at = origin(x)
    if (out.some(v => v.at === at && v.rule === rule)) return
    out.push({
      rule,
      construct,
      container,
      at,
      line: lineAt(at),
      message: `line ${lineAt(at)}: ${construct} inside ${container}: pdflatex fails (${RULE[rule].error}). Instead: ${RULE[rule].instead}`,
    })
  }
  const inside = test => [...stack].reverse().find(test)
  const inDefinition = () => !!inside(f => f.kind === 'arg' && DEFINES.test(f.cmd))
  // \captionsetup{type=..} / \def\@captype: a caption type for the rest of
  // the innermost open frame (the document, outside any)
  let docCaptype = false
  const setCaptype = () => {
    if (stack.length) stack[stack.length - 1].captype = true
    else docCaptype = true
  }

  /** a construct starting at `at`; `name` is the environment or command */
  const place = (construct, name, at) => {
    // in a definition nothing is placed
    if (inDefinition()) return
    // an environment the document defines (or is) may be a float, a box or
    // collect its body: the rules that depend on that say nothing there
    const own = ownEnvs.has(name) || !!inside(f => f.kind === 'env' && ownEnvs.has(f.name))
    const real = (f, re) => isEnv(f, re) && !ownEnvs.has(f.name)
    // once the document rebinds \caption, its meaning is the document's
    const captionKnown = !captionRebound.some(r => r < at)
    // [H] (float package) typesets the environment in place, not as a float
    if (construct === 'float' && floatPackage && /^\s*\[[^\]]*H/.test(s.slice(at).replace(/^\\begin\s*\{[^}]*\}/, ''))) construct = 'here'
    if (construct === 'float' && !own) {
      const f = inside(f => real(f, FLOAT) || real(f, TABULAR) || real(f, BOX_ENV) || (f.kind === 'arg' && BOX_CMD.test(f.cmd)))
      if (f) report('float', `\\begin{${name}}`, describe(f), at)
    }
    const shown = name === 'caption' || name === 'captionof' || name === 'subcaptionbox' || construct === 'alias' ? `\\${name}` : `\\begin{${name}}`
    // \captionsetup inside a longtable cell fails whatever \caption is
    if (construct === 'setup') {
      const long = inside(f => real(f, LONG) || real(f, FLOAT))
      if (long && isEnv(long, LONG) && !atRowStart(long, at)) report('longtable-caption', '\\captionsetup', describe(long), at)
      return
    }
    if ((construct === 'sub' || construct === 'caption' || construct === 'alias') && captionKnown) {
      // nothing inside a longtable cell takes \caption back from longtable
      const long = inside(f => real(f, LONG) || real(f, FLOAT))
      if (long && isEnv(long, LONG) && !(construct === 'caption' && name === 'caption' && atRowStart(long, at))) {
        report('longtable-caption', shown, describe(long), at)
        return
      }
    }
    if (construct === 'longtable') {
      const f = inside(f => isEnv(f, MULTICOL) || isEnv(f, TABULAR))
      if (f) report('longtable-place', `\\begin{${name}}`, describe(f), at)
      else if (twoColumnAt(at)) report('longtable-place', `\\begin{${name}}`, 'a two-column page', at)
    }
    if (own || !captionKnown) return
    // \captionsetup{type=..} earlier in the innermost environment or
    // argument gives what follows a caption type, as a float does
    const typed = () => ({ scope: inside(f => f.kind !== 'group'), ok: docCaptype || stack.some(f => f.captype) })
    if (construct === 'sub' && !inside(f => isEnv(f, FLOAT))) {
      const t = typed()
      if (!t.ok) report('subfloat', shown, t.scope ? describe(t.scope) : 'running text', at)
    }
    if (((construct === 'caption' && name === 'caption') || construct === 'alias') && !inside(f => isEnv(f, CAPTIONED) || isEnv(f, LONG))) {
      const t = typed()
      if (!t.ok) report('caption', shown, t.scope ? describe(t.scope) : 'running text', at)
    }
    if (construct === 'verbatim') {
      const f = inside(f => f.kind === 'arg' || isEnv(f, COLLECTS))
      if (f) report('verbatim', name === 'verb' ? '\\verb' : `\\begin{${name}}`, describe(f), at)
    }
  }

  /** only rules (\hline, \toprule, ...) since the last row end of this longtable */
  const atRowStart = (long, at) => {
    let from = long.body
    const between = s.slice(from, at)
    const ends = [...between.matchAll(/\\\\\*?(?:\[[^\]]*\])?|\\tabularnewline|\\end(?:first)?(?:head|foot)|\\endlastfoot/g)]
    const last = ends.length ? ends[ends.length - 1] : null
    const tail = last ? between.slice(last.index + last[0].length) : between
    return /^(?:\s|\\(?:hline|toprule|midrule|bottomrule|cline\s*\{[^}]*\}))*$/.test(tail)
  }

  // after a control word, its arguments: {..} (and [..], *) with nothing between
  let argsOf = null
  let i = 0
  while (i < s.length) {
    const c = s[i]
    if (c === '\\') {
      const m = /^\\([a-zA-Z@]+)(\*?)/.exec(s.slice(i, i + 64)) ?? /^\\(.)/.exec(s.slice(i, i + 2))
      if (!m) break
      const name = m[1]
      const top = stack[stack.length - 1]
      const table = top && top.kind === 'env' && ALIGNABLE.test(top.name) ? top : null
      if (table && (name === '\\' || name === 'tabularnewline')) {
        const rowEnd = /^\\(?:\\\*?(?:\s*\[[^\]]*\])?|tabularnewline)/.exec(s.slice(i, i + 40))?.[0] ?? m[0]
        const next = s.slice(i + rowEnd.length).match(/^\s*(\S)/)
        const more = next && !s.slice(i + rowEnd.length).trimStart().startsWith('\\end')
        if (name === '\\' && more) {
          const at = table.align ?? (!table.multi && table.lastAligned === table.cell ? i : null)
          if (at != null) report('cell-alignment', table.align != null ? `\\${/^\\([a-zA-Z]+)/.exec(s.slice(at))?.[1]}` : 'the last column\'s >{..} declaration', `the last cell of a row of \\begin{${table.name}}`, at)
        }
        Object.assign(table, { cell: 0, align: null, multi: false })
        i += rowEnd.length
        argsOf = null
        continue
      }
      if (table && /^(?:centering|raggedright|raggedleft)$/.test(name)) table.align = i
      if (table && name === 'arraybackslash') table.align = null
      if (table && name === 'multicolumn') table.multi = true
      if (name === 'verb' || name === 'lstinline') {
        if (name === 'verb') place('verbatim', 'verb', i)
        // \verb|..| / \verb*|..|: skip to the closing delimiter
        let j = i + m[0].length
        const d = s[j]
        if (d === '{' && name === 'lstinline') {
          const e = matchBrace(s, j)
          i = e < 0 ? s.length : e
        } else {
          const e = d ? s.indexOf(d, j + 1) : -1
          i = e < 0 ? s.length : e + 1
        }
        argsOf = null
        continue
      }
      if (name === 'begin' || name === 'end') {
        const b = /^\\(?:begin|end)\s*\{([^}]*)\}/.exec(s.slice(i, i + 80))
        if (!b) {
          i += m[0].length
          continue
        }
        const env = b[1].trim()
        const after = i + b[0].length
        if (name === 'begin') {
          if (VERBATIM_ENV.test(env)) {
            place('verbatim', env, i)
            const e = s.indexOf(`\\end{${env}}`, after)
            i = e < 0 ? s.length : e + `\\end{${env}}`.length
            argsOf = null
            continue
          }
          if (FLOAT.test(env)) place('float', env, i)
          if (SUB.test(env)) place('sub', env, i)
          if (LONG.test(env)) place('longtable', env, i)
          const body = bodyStart(s, after, env)
          /** @type {EnvFrame} */
          const frame = { kind: 'env', name: env, at: i, body }
          if (ALIGNABLE.test(env)) Object.assign(frame, { cell: 0, align: null, multi: false, lastAligned: lastColumnAligned(s.slice(after, body)) })
          stack.push(frame)
        } else {
          // close the environment (and anything left open inside it)
          const k = stack.map(f => f.kind === 'env' && f.name === env).lastIndexOf(true)
          if (k >= 0) stack.length = k
        }
        i = after
        argsOf = null
        continue
      }
      if ((name === 'twocolumn' || name === 'onecolumn') && !inDefinition()) columnSwitches.push({ at: i, two: name === 'twocolumn' })
      // a caption type set here holds until this frame closes
      if (!inDefinition() && ((name === 'captionsetup' && /^\\captionsetup\s*\{[^}]*\btype\s*=/.test(s.slice(i, i + 120))) || (name === 'csname' && /^\\csname\s*@captype\s*\\endcsname/.test(s.slice(i, i + 60))))) setCaptype()
      // \let\a\b: both are names, nothing is placed
      if (name === 'let') {
        const l = /^\\let\s*\\(?:[a-zA-Z@]+|.)\s*=?\s*(?:\\(?:[a-zA-Z@]+|.)|.)/.exec(s.slice(i, i + 120))
        if (l) {
          i += l[0].length
          argsOf = null
          continue
        }
      }
      // \def\name#1#2{body}: the body is the definition's argument
      if (/^[gex]?def$/.test(name)) {
        const d = /^\\[gex]?def\s*\\(?:[a-zA-Z@]+|.)[^{]*/.exec(s.slice(i, i + 200))
        // \def\@captype{..}, also as \def\csname @captype\endcsname{..}
        if (d && /@captype/.test(d[0]) && !inDefinition()) setCaptype()
        if (d) {
          i += d[0].length
          argsOf = name
          continue
        }
      }
      // the command a definition names (\renewcommand\caption) is not placed
      if (DEFINES.test(name)) {
        const n = /^\s*\{?\s*\\(?:[a-zA-Z@]+|.)\s*\}?/.exec(s.slice(i + m[0].length, i + m[0].length + 80))
        if (n) {
          i += m[0].length + n[0].length
          argsOf = name
          continue
        }
      }
      if (name === 'caption' || name === 'captionof') place('caption', name, i)
      if (captionAliases.has(name)) place('alias', name, i)
      if (name === 'captionsetup') place('setup', name, i)
      if (name === 'subcaptionbox') place('sub', name, i)
      i += m[0].length
      // in a tikzpicture, braces belong to tikz's path syntax (node text is
      // typeset as a box, not read as a macro argument)
      argsOf = /^[a-zA-Z@]+$/.test(name) && !inside(f => isEnv(f, /^tikzpicture$/)) ? name : null
      continue
    }
    if (c === '&') {
      const top = stack[stack.length - 1]
      if (top && top.kind === 'env' && ALIGNABLE.test(top.name)) Object.assign(top, { cell: (top.cell ?? 0) + 1, align: null })
    }
    if (c === '[' && argsOf) {
      const e = s.indexOf(']', i)
      i = e < 0 ? s.length : e + 1
      continue
    }
    if (c === '{') {
      stack.push(argsOf ? { kind: 'arg', cmd: argsOf, at: i } : { kind: 'group', at: i })
      i++
      argsOf = null
      continue
    }
    if (c === '}') {
      const top = stack[stack.length - 1]
      if (top && top.kind !== 'env') {
        stack.pop()
        // a further argument of the same command may follow
        argsOf = top.kind === 'arg' ? top.cmd : null
      } else argsOf = null
      i++
      continue
    }
    argsOf = null
    i++
  }
  return out
}

// tables whose rows end with \\ and whose cells \centering can break
// (tabularray's tblr is configured by keys, not by these declarations)
const ALIGNABLE = /^(?:tabular\*?|tabularx|longtable|xltabular)$/

/**
 * The index of the last column when its >{..} prefix holds \centering,
 * \raggedright or \raggedleft without \arraybackslash, else null. Column
 * types the document defines itself are unknown: null.
 *
 * @param {string} args  the environment's arguments, the column spec last
 */
export function lastColumnAligned(args) {
  const groups = []
  for (let j = 0; j < args.length; ) {
    if (args[j] === '{') {
      const e = matchBrace(args, j)
      if (e < 0) return null
      groups.push(args.slice(j + 1, e - 1))
      j = e
    } else j++
  }
  let spec = groups[groups.length - 1] ?? ''
  // *{n}{cols}
  for (let k = 0; k < 5 && /\*\s*\{/.test(spec); k++) {
    spec = spec.replace(/\*\s*\{(\d+)\}\s*\{((?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*)\}/, (_, n, cols) => cols.repeat(Math.min(Number(n), 50)))
  }
  const cols = []
  let prefix = ''
  for (let j = 0; j < spec.length; ) {
    const c = spec[j]
    const group = () => {
      const k = spec.indexOf('{', j)
      const e = k < 0 ? -1 : matchBrace(spec, k)
      return e < 0 ? null : { text: spec.slice(k + 1, e - 1), end: e }
    }
    if (c === '>' || c === '<' || c === '@' || c === '!') {
      const g = group()
      if (!g) return null
      if (c === '>') prefix += g.text
      j = g.end
    } else if (/[lcrX]/.test(c)) {
      cols.push(prefix)
      prefix = ''
      j++
    } else if (/[pmb]/.test(c)) {
      const g = group()
      if (!g) return null
      cols.push(prefix)
      prefix = ''
      j = g.end
    } else if (/\s|\|/.test(c)) j++
    else return null // a column type the document or a package defines
  }
  const last = cols[cols.length - 1]
  return last != null && /\\(?:centering|raggedright|raggedleft)(?![a-zA-Z])/.test(last) && !/\\arraybackslash/.test(last) ? cols.length - 1 : null
}

// what a command body must hold to matter here
const RELEVANT = /\\(?:caption|captionof|captionsetup|subcaptionbox|verb|centering|raggedright|raggedleft|twocolumn|onecolumn)(?![a-zA-Z@])|\\begin\s*\{(?:figure|table|algorithm|sidewaysfigure|sidewaystable|subfigure|subtable|longtable|xltabular|verbatim|Verbatim|lstlisting|minted)\*?\}/

/**
 * The source with each use of a command the document defines (\newcommand,
 * \renewcommand, \providecommand, \def) replaced by its body, two levels
 * deep, and origin(i): the position in the source of position i (a use's
 * whole body maps to the use). Only commands whose body holds a construct of
 * the rules are expanded; arguments are left as they are (#1 stays).
 *
 * @param {string} s
 */
function expandOwnCommands(s) {
  /** @type {Map<string, Array<{body: string, params: number, optional: string|null, from: number, to: number}>>} */
  const defs = new Map()
  const DEF = /\\(?:(?:re)?newcommand|providecommand|DeclareRobustCommand)\*?\s*\{?\s*\\([a-zA-Z@]+)\s*\}?\s*(?:\[(\d)\]\s*)?(?:\[([^\]]*)\]\s*)?(?=\{)|\\[gex]?def\s*\\([a-zA-Z@]+)((?:#\d)*)(?=\{)/g
  for (const m of s.matchAll(DEF)) {
    const open = (m.index ?? 0) + m[0].length
    const end = matchBrace(s, open)
    if (end < 0) continue
    const name = m[1] ?? m[4]
    const params = m[1] ? Number(m[2] ?? 0) : (m[5] ?? '').length / 2
    const list = defs.get(name) ?? []
    list.push({ body: s.slice(open + 1, end - 1), params, optional: m[1] && m[3] != null ? m[3] : null, from: m.index ?? 0, to: end })
    defs.set(name, list)
  }
  // only commands one of whose definitions holds a construct of the rules
  for (const [name, list] of defs) if (/^(?:caption|captionof|subcaptionbox)$/.test(name) || !list.some(d => RELEVANT.test(d.body))) defs.delete(name)
  let text = s
  /** @type {Array<{at: number, len: number, orig: number, use: boolean}>} pieces of text: copied (use false) or a use's expansion (use true) */
  let pieces = [{ at: 0, len: s.length, orig: 0, use: false }]
  const inAnyDefinition = o => [...defs.values()].some(list => list.some(d => o >= d.from && o < d.to))
  for (let round = 0; round < 2 && defs.size; round++) {
    const names = [...defs.keys()].sort((a, b) => b.length - a.length).map(n => n.replace(/[$@]/g, '\\$&'))
    const USE = new RegExp(String.raw`\\(${names.join('|')})(?![a-zA-Z@])`, 'g')
    let out = ''
    const next = []
    let last = 0
    for (const m of text.matchAll(USE)) {
      const i = m.index ?? 0
      if (i < last) continue
      const o = originIn(pieces, i)
      if (inAnyDefinition(o)) continue
      // the definition in force at this use; none yet, or one without the
      // rules' constructs: left as it is
      const def = defs.get(m[1]).filter(d => d.to <= o).pop()
      if (!def || !RELEVANT.test(def.body)) continue
      const call = readArgs(text, i + m[0].length, def)
      if (!call) continue // arguments that cannot be read: not expanded
      copy(text, last, i, out.length, pieces, next)
      out += text.slice(last, i)
      const body = ` ${def.body.replace(/#(\d)/g, (_, k) => call.args[Number(k) - 1] ?? '').replace(/\n/g, ' ')} `
      next.push({ at: out.length, len: body.length, orig: o, use: true })
      out += body
      last = call.end
    }
    copy(text, last, text.length, out.length, pieces, next)
    out += text.slice(last)
    text = out
    pieces = next
  }
  return { text, origin: i => originIn(pieces, i) }
}

/**
 * The arguments of a use of a document command: an optional [..] when the
 * definition has a default, then the rest as {..} groups (or one token).
 * Null when they cannot be read.
 */
function readArgs(text, from, def) {
  const args = []
  let j = from
  const skip = () => {
    while (/\s/.test(text[j] ?? '')) j++
  }
  let n = def.params
  if (def.optional != null) {
    skip()
    if (text[j] === '[') {
      const e = text.indexOf(']', j)
      if (e < 0) return null
      args.push(text.slice(j + 1, e))
      j = e + 1
    } else {
      args.push(def.optional)
      j = from
    }
    n--
  }
  for (let k = 0; k < n; k++) {
    skip()
    if (text[j] === '{') {
      const e = matchBrace(text, j)
      if (e < 0) return null
      args.push(text.slice(j + 1, e - 1))
      j = e
    } else if (text[j] && text[j] !== '}') {
      const t = /^\\(?:[a-zA-Z@]+|.)|^./.exec(text.slice(j))?.[0] ?? ''
      args.push(t)
      j += t.length
    } else return null
  }
  return { args, end: n + (def.optional != null ? 1 : 0) ? j : from }
}

/** Copy pieces of [from, to) of the old text, placed at `at` in the new. */
function copy(text, from, to, at, pieces, next) {
  for (const p of pieces) {
    const a = Math.max(from, p.at)
    const b = Math.min(to, p.at + p.len)
    if (a >= b) continue
    next.push({ at: at + (a - from), len: b - a, orig: p.use ? p.orig : p.orig + (a - p.at), use: p.use })
  }
}

/** The source position of position i of a text made of `pieces`. */
function originIn(pieces, i) {
  for (const p of pieces) if (i >= p.at && i < p.at + p.len) return p.use ? p.orig : p.orig + (i - p.at)
  return pieces.length ? pieces[pieces.length - 1].orig : i
}

/** Where an environment's body starts: after its [..] and {..} arguments. */
function bodyStart(s, from, env = '') {
  // environments whose mandatory arguments are known: TeX skips spaces
  // before each, so a {..} after a space is still an argument; for others
  // only arguments written right after \begin{..} are taken
  const required = ENV_ARGS[env]
  let j = from
  let taken = 0
  for (;;) {
    const k = required != null && taken < required ? j + (/^\s*/.exec(s.slice(j))?.[0].length ?? 0) : j
    if (s[k] === '[' && (required == null || taken < required)) {
      const e = s.indexOf(']', k)
      if (e < 0) return j
      j = e + 1
    } else if (s[k] === '{' && (required == null || taken < required)) {
      const e = matchBrace(s, k)
      if (e < 0) return j
      j = e
      taken++
    } else return j
  }
}
/** mandatory {..} arguments of environments with a column spec or a width */
const ENV_ARGS = { tabular: 1, 'tabular*': 2, tabularx: 2, tabulary: 2, longtable: 1, xltabular: 2, minipage: 1, multicols: 1, 'multicols*': 1, subfigure: 1, subtable: 1, wrapfigure: 2, wraptable: 2 }

/**
 * Container snippets, as the placement rules read them: where a feature's
 * content goes. An order's features say it (figures in table cells, a
 * multipage table, columns).
 */
const CONTAINERS = {
  cell: ['\\begin{tabular}{p{5cm}}x ', ' \\end{tabular}'],
  'longtable cell': ['\\begin{longtable}{p{5cm}}x ', ' \\end{longtable}'],
  columns: ['\\begin{multicols}{2}x ', ' \\end{multicols}'],
  argument: ['\\footnote{x ', '}'],
}
/** One construct of each kind a feature hint or check can require. */
const SAMPLES = {
  float: '\\begin{figure}x\\end{figure}',
  subfigure: '\\begin{figure}\\begin{subfigure}{1cm}x\\end{subfigure}\\end{figure}',
  // a feature's caption sits in its own float
  caption: '\\begin{figure}\\caption{x}\\end{figure}',
  captionof: '\\captionof{figure}{x}',
  longtable: '\\begin{longtable}{c}x\\end{longtable}',
  verbatim: '\\verb|x|',
}

/**
 * Whether a construct (a SAMPLES key) compiles in a container (a CONTAINERS
 * key), decided by the same rules as the source check.
 *
 * @param {string} construct
 * @param {string} container
 * @returns {{ok: boolean, rule?: typeof RULES[number]}}
 */
export function allowedIn(construct, container) {
  const [open, close] = CONTAINERS[container] ?? ['', '']
  const v = placementViolations(`${open}${SAMPLES[construct] ?? ''}${close}`)
  return v.length ? { ok: false, rule: RULE[v[0].rule] } : { ok: true }
}
export const CONSTRUCTS = Object.keys(SAMPLES)
export const CONTAINER_NAMES = Object.keys(CONTAINERS)
