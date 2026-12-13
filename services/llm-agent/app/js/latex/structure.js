// @ts-check

/**
 * Structural anchors over a LaTeX source, used to scope agent edits
 * (doc/htn-llm-research.md). Anchors are recomputed from the current content
 * on every call, so they never refer to stale line numbers.
 *
 * Anchor ids:
 *   file                 whole file
 *   preamble             before \begin{document}
 *   body                 between \begin{document} and \end{document}
 *   sec:<k>              k-th heading (\part … \subsubsection), up to the next
 *                        heading of the same or a higher level
 *   env:<name>:<k>       k-th \begin{name}…\end{name} (any depth; not document)
 *   par:<k>              k-th text paragraph: a run of non-blank lines in the
 *                        body that is outside any environment and is not a
 *                        heading line or a lone command line (\maketitle)
 *
 * A deliberately small hand parser (no full LaTeX grammar): comments are
 * masked, environments are matched with a stack, headings take their first
 * balanced {...} argument as title.
 */

const HEADING_LEVELS = /** @type {const} */ ({
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
})

/**
 * @typedef {Object} Anchor
 * @property {string} id
 * @property {'file'|'preamble'|'body'|'section'|'env'|'paragraph'} kind
 * @property {string} title       short human label
 * @property {number} from        char offset (inclusive)
 * @property {number} to          char offset (exclusive)
 * @property {number} fromLine    1-based
 * @property {number} toLine      1-based, inclusive
 */

// what follows \begin on its line may be options, and stays
const LISTING = /(\\begin\s*\{(verbatim\*?|[BL]?Verbatim|lstlisting|minted)\}[^\n]*\n)([\s\S]*?)(?=\\end\s*\{\2\})/g

/**
 * Replace what LaTeX does not run, %-comments and the lines of code listings,
 * with spaces (same length) so offsets stay valid.
 * `\%` is an escaped percent, not a comment.
 *
 * @param {string} content
 */
export function maskComments(content) {
  return content
    .replace(/(^|[^\\])(%[^\n]*)/g, (m, pre, comment) => pre + ' '.repeat(comment.length))
    .replace(LISTING, (_, begin, _name, code) => begin + code.replace(/[^\n]/g, ' '))
}

/**
 * Offset of the end of a balanced {...} group starting at `open` (which must
 * be '{'), or -1.
 *
 * @param {string} s
 * @param {number} open
 */
export function matchBrace(s, open) {
  let depth = 0
  for (let i = open; i < s.length; i++) {
    const c = s[i]
    if (c === '\\') {
      i++
      continue
    }
    if (c === '{') depth++
    else if (c === '}') {
      depth--
      if (depth === 0) return i + 1
    }
  }
  return -1
}

/** @param {string} content */
function lineIndex(content) {
  const starts = [0]
  for (let i = 0; i < content.length; i++) {
    if (content[i] === '\n') starts.push(i + 1)
  }
  /** @param {number} offset */
  return offset => {
    let lo = 0
    let hi = starts.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (starts[mid] <= offset) lo = mid
      else hi = mid - 1
    }
    return lo + 1
  }
}

/** @param {string} s */
function preview(s) {
  const one = s.replace(/\s+/g, ' ').trim()
  return one.length > 60 ? one.slice(0, 57) + '...' : one
}

/**
 * @param {string} content
 * @returns {Anchor[]}
 */
export function listAnchors(content) {
  const masked = maskComments(content)
  const lineOf = lineIndex(content)
  /** @type {Anchor[]} */
  const anchors = []
  /**
   * @param {string} id
   * @param {Anchor['kind']} kind
   * @param {string} title
   * @param {number} from
   * @param {number} to
   */
  const push = (id, kind, title, from, to) => {
    anchors.push({
      id,
      kind,
      title,
      from,
      to,
      fromLine: lineOf(from),
      toLine: lineOf(Math.max(from, to - 1)),
    })
  }

  push('file', 'file', 'whole file', 0, content.length)

  const beginDoc = masked.indexOf('\\begin{document}')
  const endDoc = masked.lastIndexOf('\\end{document}')
  let bodyFrom = 0
  let bodyTo = content.length
  if (beginDoc !== -1) {
    push('preamble', 'preamble', 'preamble', 0, beginDoc)
    bodyFrom = beginDoc + '\\begin{document}'.length
    bodyTo = endDoc > bodyFrom ? endDoc : content.length
    push('body', 'body', 'document body', bodyFrom, bodyTo)
  }

  // Environments (stack-matched).
  /** @type {Array<{name: string, from: number, to: number}>} */
  const envs = []
  /** @type {Array<{name: string, from: number}>} */
  const stack = []
  const envRe = /\\(begin|end)\s*\{([^}]+)\}/g
  for (let m; (m = envRe.exec(masked)); ) {
    const [, kind, name] = m
    if (name === 'document') continue
    if (kind === 'begin') stack.push({ name, from: m.index })
    else {
      for (let j = stack.length - 1; j >= 0; j--) {
        if (stack[j].name === name) {
          envs.push({ name, from: stack[j].from, to: m.index + m[0].length })
          stack.length = j
          break
        }
      }
    }
  }
  envs.sort((a, b) => a.from - b.from)
  /** @type {Record<string, number>} */
  const envCount = {}
  for (const env of envs) {
    envCount[env.name] = (envCount[env.name] ?? 0) + 1
    const inner = content.slice(env.from, env.to)
    const frameTitle = /\\frametitle\s*\{([^}]*)\}/.exec(inner)
    push(
      `env:${env.name}:${envCount[env.name]}`,
      'env',
      frameTitle ? frameTitle[1] : preview(inner),
      env.from,
      env.to
    )
  }
  /** @param {number} offset */
  const insideEnv = offset => envs.some(e => e.from <= offset && offset < e.to)

  // Headings (only outside environments, in the body).
  const headRe = /\\(part|chapter|section|subsection|subsubsection)\*?\s*(\[[^\]]*\])?\s*\{/g
  /** @type {Array<{from: number, level: number, title: string, lineEnd: number}>} */
  const heads = []
  for (let m; (m = headRe.exec(masked)); ) {
    if (m.index < bodyFrom || m.index >= bodyTo || insideEnv(m.index)) continue
    const open = m.index + m[0].length - 1
    const close = matchBrace(masked, open)
    const title = close === -1 ? '' : content.slice(open + 1, close - 1)
    heads.push({
      from: m.index,
      level: HEADING_LEVELS[/** @type {keyof typeof HEADING_LEVELS} */ (m[1])],
      title: preview(title),
      lineEnd: close === -1 ? m.index + m[0].length : close,
    })
  }
  heads.forEach((h, k) => {
    const next = heads.slice(k + 1).find(o => o.level <= h.level)
    push(`sec:${k + 1}`, 'section', h.title, h.from, next ? next.from : bodyTo)
  })

  // Paragraphs: runs of non-blank body lines outside environments, excluding
  // heading lines.
  let par = 0
  let runFrom = -1
  let runTo = -1
  const flush = () => {
    if (runFrom !== -1) {
      par++
      push(`par:${par}`, 'paragraph', preview(content.slice(runFrom, runTo)), runFrom, runTo)
    }
    runFrom = -1
  }
  let pos = bodyFrom
  while (pos < bodyTo) {
    let eol = content.indexOf('\n', pos)
    if (eol === -1 || eol > bodyTo) eol = bodyTo
    const line = masked.slice(pos, eol)
    const trimmed = line.trim()
    const firstNonSpace = pos + (line.length - line.trimStart().length)
    const isHeading = heads.some(h => h.from === firstNonSpace)
    const env = envs.find(e => e.from <= firstNonSpace && firstNonSpace < e.to)
    // A line that is one standalone command (\maketitle, \newpage,
    // \bibliography{refs}) is layout, not a paragraph.
    const isCommandLine = /^\\[a-zA-Z@]+\*?(\[[^\]]*\])?(\{[^{}]*\})*$/.test(trimmed)
    if (trimmed === '' || isHeading || isCommandLine) {
      flush()
    } else if (env) {
      flush()
      // skip to the end of this environment
      const envEnd = content.indexOf('\n', env.to)
      pos = envEnd === -1 || envEnd > bodyTo ? bodyTo : envEnd + 1
      continue
    } else {
      if (runFrom === -1) runFrom = firstNonSpace
      runTo = pos + line.trimEnd().length
    }
    pos = eol + 1
  }
  flush()

  return anchors
}

/**
 * @param {string} content
 * @param {string} id
 * @returns {Anchor | null}
 */
export function resolveAnchor(content, id) {
  return listAnchors(content).find(a => a.id === id) ?? null
}
