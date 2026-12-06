// @ts-check

/**
 * The larger feature domains (planner/features.js), for the domain-size
 * experiment (doc/htn-llm-research.md). Each feature has a tier:
 *   core      the original 8 (features.js), what the htn arm uses
 *   essential +12 here (20 in all)
 *   extended  +30 (50)
 *   large     +25 (75): the full-tier features of general documents (the
 *             ones htn-100's plans used, and their kind); leaves out document
 *             types and special domains (slides, letters, chemistry, circuits,
 *             forms, animation ...)
 *   full      +25 (100)
 *
 * Same rules as the core features: packages only where the construct
 * certainly needs one, hints that name the LaTeX way to build it, and checks
 * that are NECESSARY conditions. A presence check lists every usual way to
 * write the construct; where it can be written too many ways, the feature
 * gives a hint and no check.
 *
 * Built by a function so this module does not import features.js (which
 * imports it).
 */

/**
 * @param {{empty: () => any, has: (t: string, p: string) => any, atLeast: (t: string, p: string, n: number) => any, int: (v: any) => number|null, yes: (v: any) => boolean, text: (v: any) => string|null, oneOf: (v: any, xs: string[]) => string|null}} h
 * @returns {Record<string, import('./features.js').FeatureDef>}
 */
export function extraFeatures(h) {
  const { empty, has, atLeast, int, yes, text, oneOf, need, crossColored } = h
  /**
   * A feature whose presence means its construct is built: packages, hints,
   * presence checks on the region / the project, and `more` for slots.
   * @param {string} tier
   * @param {string} slots
   * @param {{packages?: Array<string|[string, string]>, hints?: string[], region?: Array<[string, string]>, project?: Array<[string, string]>, more?: (f: any, d: any, order: any[]) => void}} spec
   */
  const simple = (tier, slots, spec) => ({
    tier,
    slots,
    derive(f, order = []) {
      const d = empty()
      for (const p of spec.packages ?? []) d.packages.push(typeof p === 'string' ? [p, ''] : p)
      d.hints.push(...(spec.hints ?? []))
      for (const [t, p] of spec.region ?? []) d.region.push(has(t, p))
      for (const [t, p] of spec.project ?? []) d.project.push(has(t, p))
      spec.more?.(f, d, order)
      return d
    },
  })
  const docclass = name => String.raw`\\documentclass\s*(\[[^\]]*\])?\s*\{` + name + String.raw`\}`

  return {
    // ── essential (+12) ──
    bibliography: simple('essential', 'style ("thebibliography"|"bibtex"|"biblatex"; a thebibliography has no style, so when the request asks for a bibliography style, also a custom one, use bibtex or biblatex), bibStyle (a bibliography style the request names, e.g. "plain", "ieee")', {
      hints: ['a bibliography: thebibliography with \\bibitem, or \\bibliography{file} with \\bibliographystyle (BibTeX), or \\printbibliography (biblatex); never a hand-made list styled to look like one'],
      project: [['has a bibliography', String.raw`\\begin\{thebibliography\}|\\bibliography\{|\\printbibliography`]],
      more(f, d) {
        // biblatex is a package: code loads it, so the bibliography code
        // step sees it and writes \addbibresource, not BibTeX commands
        const s = text(f.bibStyle)
        // the requested style is biblatex's style option
        if (text(f.style) === 'biblatex') d.packages.push(['biblatex', /^[\w-]+$/.test(s ?? '') ? `style=${s}` : ''])
        if (s) d.project.push(has(`bibliography style ${s}`, String.raw`\\bibliographystyle\{[^}]*` + s.replace(/[^\w-]/g, '') + String.raw`|style\s*=\s*[^,\]]*` + s.replace(/[^\w-]/g, '')))
      },
    }),
    'cross-references': simple('essential', 'labels (true when the request asks for references between parts), clever (true when references must name the kind, "Figure 2"), pageRefs (true)', {
      hints: ['cross-references: \\label right after the \\caption or the sectioning command, then \\ref / \\eqref / \\pageref; never a typed number'],
      region: [['references something', String.raw`\\(?:ref|eqref|pageref|autoref|cref|Cref|nameref|vref|vpageref|crefrange|Crefrange|cpageref|Cpageref|labelcref|namecref)\*?\{`]],
      more(f, d) {
        if (yes(f.clever)) {
          // cleveref must load after hyperref: hyperref goes first here, so a
          // later links feature cannot add it after cleveref
          d.packages.push(['hyperref', ''], ['cleveref', ''])
          d.hints.push('\\cref{..} from cleveref (loaded after hyperref) names the kind for you; or \\autoref with hyperref')
        }
        if (yes(f.pageRefs)) d.region.push(has('a page reference', String.raw`\\(?:pageref|vpageref|vref|cpageref|Cpageref)\*?\{`))
      },
    }),
    footnotes: simple('essential', 'count (how many the request asks for), inTable (true when notes belong to cells of a table)', {
      hints: ['footnotes with \\footnote{..}; inside a table: \\footnotemark in the cell and \\footnotetext after the tabular, \\tablefootnote (tablefootnote), or threeparttable notes'],
      more(f, d) {
        d.region.push(h.atLeast('footnotes', String.raw`\\footnote(?:mark|text)?\b|\\tablefootnote|\\tnote\b`, int(f.count) ?? 1))
        if (yes(f.inTable)) d.region.push(has('a note inside the table', String.raw`\\begin\{(tabular[x*]?|longtable|xltabular|tblr|longtblr|threeparttable)\}(?:(?!\\end\{\1\})[\s\S])*?(?:\\footnote|\\tablefootnote|\\tnote)`))
      },
    }),
    sections: simple('essential', 'level ("chapter"|"section"|"subsection"|"subsubsection"), count (how many of that level the request asks for), unnumbered (true)', {
      hints: ['sectioning commands (\\section{..}, \\subsection{..}); starred forms (\\section*) are unnumbered and stay out of the table of contents unless \\addcontentsline'],
      more(f, d) {
        const level = oneOf(f.level, ['chapter', 'section', 'subsection', 'subsubsection']) ?? 'section'
        d.region.push(atLeast(`${int(f.count) ?? 1} ${level}(s)`, String.raw`\\` + level + String.raw`\*?\s*(\[[^\]]*\])?\s*\{`, int(f.count) ?? 1))
        if (level === 'chapter') d.hints.push('\\chapter needs a report or book class (or memoir)')
      },
    }),
    theorem: simple('essential', 'envs (the environments the request names, e.g. ["theorem", "lemma", "definition", "proof"]), sharedCounter (true when they number together), style ("plain"|"definition"|"remark", when the request sets one)', {
      packages: ['amsthm'],
      hints: [
        'theorem-like environments: \\newtheorem{theorem}{Theorem} in the preamble (amsthm), \\newtheorem{lemma}[theorem]{Lemma} to share a counter; proofs with \\begin{proof}...\\end{proof}',
      ],
      more(f, d) {
        const envs = Array.isArray(f.envs) ? f.envs.filter(e => typeof e === 'string' && /^\w+$/.test(e)) : []
        for (const e of envs) d.region.push(has(`a ${e} environment`, String.raw`\\begin\{` + e + String.raw`\*?\}`))
        // plain is the default: nothing to check
        const style = oneOf(f.style, ['definition', 'remark'])
        if (style) {
          d.hints.push('a theorem style with \\theoremstyle{definition} before the \\newtheorem it applies to; a custom one with \\newtheoremstyle')
          d.project.push(has(`the ${style} theorem style`, String.raw`\\theoremstyle\{` + style + String.raw`\}|\\newtheoremstyle|\\declaretheoremstyle|\\declaretheorem\[[^\]]*style`))
        }
      },
    }),
    'code-listing': simple('essential', 'language (the programming language), lineNumbers (true), highlighted (true when keywords are coloured)', {
      hints: ['code with the listings package: \\begin{lstlisting}[language=..., numbers=left]...\\end{lstlisting}, styled with \\lstset; minted needs -shell-escape, avoid it'],
      region: [['a code listing', String.raw`\\begin\{(?:lstlisting|minted|verbatim|Verbatim)\}|\\lstinputlisting|\\inputminted`]],
      more(f, d) {
        if (yes(f.lineNumbers) || yes(f.highlighted) || text(f.language)) d.packages.push(['listings', ''])
      },
    }),
    columns: simple('essential', 'count (2 or 3), wholeDocument (true when every page is in columns)', {
      hints: ['columns: the twocolumn class option or \\twocolumn for the whole document; \\begin{multicols}{n} (multicol) for a part or for three columns'],
      more(f, d) {
        const n = int(f.count) ?? 2
        if (n > 2 || !yes(f.wholeDocument)) d.packages.push(['multicol', ''])
        d.project.push(has(`${n} columns`, n === 2 ? String.raw`twocolumn|\\begin\{multicols\*?\}\{2\}|\\begin\{paracol\}\{2\}` : String.raw`\\begin\{multicols\*?\}\{` + n + String.raw`\}|\\begin\{paracol\}\{` + n + String.raw`\}`))
      },
    }),
    'page-layout': simple('essential', 'margins (as the request gives them, e.g. "2cm"), paper ("a4paper"|"letterpaper"|"a5paper"), landscape (true)', {
      packages: ['geometry'],
      hints: ['page size and margins with geometry: \\usepackage[a4paper,margin=2cm]{geometry} or \\geometry{..}; landscape with the landscape option'],
      // a grouped load (\\usepackage{geometry,graphicx}) counts too
      project: [['the layout is set with geometry', String.raw`\\usepackage\s*(\[[^\]]*\])?\s*\{[^}]*\bgeometry\b[^}]*\}|\\geometry\{|\\newgeometry\{`]],
      more(f, d) {
        if (yes(f.landscape)) d.project.push(has('landscape pages', String.raw`landscape`))
      },
    }),
    // depth for the most common construct: what the table feature's
    // dimensions and rules do not say about the cells themselves
    'table-detail': simple('essential', 'headerRow (true when the first row is a styled header), columnColors (true when columns have background colours), cellContents (what cells hold besides text: any of "figures", "lists", "math")', {
      more(f, d, order) {
        if (yes(f.headerRow)) d.hints.push('a header row is styled as one: bold labels (\\textbf or \\bfseries), its own colour if rows are coloured, a rule under it')
        // with rowColors on the same table, the table feature colours both
        if (yes(f.columnColors) && !crossColored(order)) {
          d.packages.push(['xcolor', 'table'])
          d.hints.push('column colours go in the column spec: >{\\columncolor{name}}c (xcolor with the table option); \\rowcolors and \\rowcolor paint over column colours, so do not combine them on the same cells')
          d.region.push(has('coloured columns', String.raw`\\columncolor`))
        }
        const cells = Array.isArray(f.cellContents) ? f.cellContents : []
        const inTable = inner => String.raw`\\begin\{(tabular[x*]?|longtable|xltabular|tblr|longtblr)\}(?:(?!\\end\{\1\})[\s\S])*?` + inner
        if (cells.includes('figures')) {
          d.packages.push(['graphicx', ''])
          d.hints.push('an image in a cell: \\includegraphics[width=\\linewidth]{..} in a p{..} column (or a fixed width)')
          need(d, 'hints', 'a caption for an image in a cell: \\captionof{figure}{..} (caption package) inside a minipage', 'captionof', true)
          d.region.push(has('images inside table cells', inTable(String.raw`\\includegraphics`)))
        }
        if (cells.includes('lists')) {
          d.hints.push('a list in a cell needs a paragraph column: p{..}/X/m{..}, never l/c/r; put the list in a minipage or use enumitem with nosep, and end the row with \\\\ after \\end{itemize}')
          d.region.push(has('lists inside table cells', inTable(String.raw`\\begin\{(?:itemize|enumerate|description)\}`)))
        }
        if (cells.includes('math')) d.hints.push('math in cells: $...$ inline; a display inside a cell needs a p{..} column and \\[ ... \\] or a minipage')
      },
    }),
    'tikz-diagram': simple('essential', 'type ("flowchart"|"graph"|"tree"|"timeline"|"mindmap"|"venn"|"diagram"), nodes (how many, when given)', {
      packages: ['tikz'],
      hints: ['drawings with TikZ: \\begin{tikzpicture} with \\node and \\draw; flowcharts use \\usetikzlibrary{shapes.geometric,arrows.meta,positioning} and nodes placed with right=of'],
      region: [['a drawing', String.raw`\\begin\{(?:tikzpicture|forest|circuitikz|chronology|venndiagram\w*)\}|\\tikz\b|\\Tree\s*\[`]],
      more(f, d) {
        const hint = {
          tree: 'trees with forest (\\begin{forest} [root [a] [b]] \\end{forest}) or TikZ child nodes',
          timeline: 'a timeline: an axis \\draw[->] with a \\node at each date, or the chronology package',
          mindmap: 'mind maps with \\usetikzlibrary{mindmap}: \\begin{tikzpicture}[mindmap] \\node[concept] {..} child {node[concept] {..}}',
          venn: 'Venn diagrams: overlapping \\draw circles with fill opacity, \\clip for the intersections',
          graph: 'graphs of nodes and edges: \\node (a) at (0,0) {..}; \\draw[->] (a) -- (b); the graphs library for compact syntax',
        }[f.type]
        if (hint) d.hints.push(hint)
      },
    }),
    algorithm: simple('essential', 'lineNumbers (true), caption (true)', {
      hints: ['pseudocode: \\begin{algorithm} float with \\caption, inside it \\begin{algorithmic}[1] (algpseudocode) with \\State, \\If, \\For; or algorithm2e alone. Never load algorithmic and algpseudocode together'],
      region: [['an algorithm', String.raw`\\begin\{(?:algorithmic|algorithm2e|algorithm|pseudocode)\}`]],
    }),
    boxes: simple('essential', 'count (how many boxes), colored (true), title (true when boxes carry a title)', {
      hints: [
        'framed or coloured boxes with tcolorbox: \\begin{tcolorbox}[colback=..,colframe=..,title=..]; options like enhanced, shadow or watermarks need \\tcbuselibrary{skins} in the preamble; a simple frame is \\fbox / \\colorbox',
      ],
      region: [['a box', String.raw`\\begin\{(?:tcolorbox|mdframed|framed|shaded)\}|\\(?:fbox|colorbox|fcolorbox|framebox|tcbox|newtcolorbox|tcbset)\b`]],
    }),

    // ── extended (+30) ──
    units: simple('extended', 'quantities (true)', { packages: ['siunitx'], hints: ['quantities with siunitx: \\qty{9.81}{\\metre\\per\\second\\squared}, numbers with \\num{..}, units alone with \\unit{..}'], region: [['siunitx quantities', String.raw`\\(?:qty|SI|si|unit|num|SIrange|qtyrange|ang|SIlist|qtylist|numlist|numrange|qtyproduct|numproduct|tablenum)\b`]] }),
    chemistry: simple('extended', 'formulas (true), reactions (true)', { packages: [['mhchem', 'version=4']], hints: ['chemical formulas and reactions with mhchem: \\ce{H2O}, \\ce{A + B -> C}'], region: [['chemical formulas', String.raw`\\ce\{|\\chemfig\{|\\ch\{`]] }),
    matrix: simple('extended', 'delimiters ("parentheses"|"brackets"|"bars"|"none"), size (e.g. "3x3")', { packages: ['amsmath'], hints: ['matrices with amsmath: pmatrix (parentheses), bmatrix (brackets), vmatrix (bars), matrix (none); rows end with \\\\'], region: [['a matrix', String.raw`\\begin\{(?:[pbvBV]?matrix|smallmatrix|array)\*?\}`]] }),
    cases: simple('extended', 'branches (how many)', { packages: ['amsmath'], hints: ['piecewise definitions with \\begin{cases} value & condition \\\\ ... \\end{cases} (amsmath)'], region: [['a cases environment', String.raw`\\begin\{(?:cases|dcases|rcases|numcases)\*?\}`]] }),
    'equation-numbering': simple('extended', 'bySection (true when numbers read 2.1, 2.2)', { hints: ['equations numbered by section: \\numberwithin{equation}{section} (amsmath) or \\counterwithin'], project: [['numbering within sections', String.raw`\\numberwithin\{equation\}|\\counterwithin\*?\{equation\}|\\renewcommand\{?\\theequation`]] }),
    macros: simple('extended', 'names (the command names the request asks to define, without the backslash)', {
      hints: ['new commands with \\newcommand{\\name}[n]{..} in the preamble; operators with \\DeclareMathOperator{\\name}{text}'],
      more(f, d) {
        const names = Array.isArray(f.names) ? f.names.filter(n => typeof n === 'string' && /^[A-Za-z]+$/.test(n)) : []
        for (const n of names) d.project.push(has(`defines \\${n}`, String.raw`\\(?:newcommand|renewcommand|providecommand|DeclareMathOperator|DeclareRobustCommand|NewDocumentCommand)\*?\s*\{?\\` + n + String.raw`\b|\\def\\` + n + String.raw`\b`))
      },
    }),
    urls: simple('extended', 'count (links the request asks for)', { hints: ['URLs with \\url{..} or \\href{url}{text} (hyperref, or the url package for \\url alone)'], more: (f, d) => d.region.push(h.atLeast('URLs', String.raw`\\(?:url|href)\{`, int(f.count) ?? 1)) }),
    index: simple('extended', 'entries (true)', { packages: ['imakeidx'], hints: ['an index: \\makeindex in the preamble (imakeidx), \\index{term} in the text, \\printindex at the end'], project: [['an index', String.raw`\\printindex`]], region: [['index entries', String.raw`\\index\{`]] }),
    glossary: simple('extended', 'acronyms (true), terms (true)', { hints: ['acronyms and glossaries: glossaries (\\newacronym, \\gls, \\printglossaries, needs makeglossaries) or the lighter acro / acronym packages (\\ac{..})'], project: [['glossary or acronym entries', String.raw`\\newacronym|\\newglossaryentry|\\DeclareAcronym|\\acro\{|\\begin\{acronym\}`]] }),
    'margin-notes': simple('extended', 'todo (true when they are to-do notes), figures (true when figures or tables sit in the margin)', {
      hints: ['margin notes with \\marginpar{..} or \\marginnote{..} (marginnote), \\todo{..} (todonotes) for to-do notes; figures in the margin with marginfigure/margintable (sidenotes) or a \\marginpar holding \\includegraphics'],
      region: [['a margin note', String.raw`\\marginpar|\\marginnote|\\todo\b|\\sidenote|\\begin\{margin(?:figure|table)\}`]],
    }),
    watermark: simple('extended', 'text (the watermark text, when given)', {
      hints: ['a watermark: draftwatermark (\\SetWatermarkText{..}), the background package, or \\AddToHook{shipout/background}{..}'],
      project: [['a watermark', String.raw`\\SetWatermark|\\DraftwatermarkOptions|\\backgroundsetup|\\usepackage\s*(\[[^\]]*\])?\s*\{(?:draftwatermark|background|xwatermark)\}|\\AddToHook\{shipout|\\AddToShipoutPicture|\\AddEverypageHook|watermark`]],
      more(f, d) {
        const t = text(f.text)
        if (t) d.project.push({ text: `watermark "${t}"`, kind: 'source_contains', params: { text: t } })
      },
    }),
    'line-spacing': simple('extended', 'spacing ("onehalf"|"double"|a number)', { hints: ['line spacing with setspace: \\onehalfspacing, \\doublespacing, \\setstretch{1.3}, or the spacing environment'], project: [['line spacing is set', String.raw`\\(?:onehalfspacing|doublespacing|setstretch|linespread|singlespacing)\b|\\begin\{(?:spacing|onehalfspace|doublespace)\}|\\usepackage\s*\[[^\]]*(?:onehalf|double)spacing`]] }),
    'paragraph-format': simple('extended', 'noIndent (true), spaceBetween (true when paragraphs are separated by space)', { hints: ['paragraph format: \\setlength{\\parindent}{0pt}, \\setlength{\\parskip}{..} or the parskip package'], project: [['paragraph format is set', String.raw`\\setlength\s*\{?\\par(?:indent|skip)|\\usepackage\s*(\[[^\]]*\])?\s*\{parskip\}|\\noindent`]] }),
    'heading-format': simple('extended', 'style (what the request asks: colour, size, font, rule)', { hints: ['heading formats with titlesec: \\titleformat{\\section}{\\Large\\bfseries\\color{..}}{\\thesection}{1em}{}; or sectsty (\\sectionfont{..})'], project: [['headings are restyled', String.raw`\\titleformat|\\titlespacing|\\(?:all)?sectionfont|\\(?:sub)*sectionfont|\\renewcommand\s*\{?\\(?:the)?(?:sub)*section|\\@startsection|\\setkomafont|\\addtokomafont|\\setsecnumformat`]] }),
    'toc-depth': simple('extended', 'depth (a number: 1 sections, 2 subsections, 3 subsubsections)', { hints: ['table of contents depth with \\setcounter{tocdepth}{n}'], project: [['tocdepth is set', String.raw`\\setcounter\{tocdepth\}|tocdepth`]] }),
    'caption-format': simple('extended', 'labelBold (true), textItalic (true), position ("above"|"below")', { packages: ['caption'], hints: ['caption format with the caption package: \\captionsetup{labelfont=bf, textfont=it} (font values: bf, it, sf, sc, small, ...; never itshape or italic)'], project: [['captions are formatted', String.raw`\\captionsetup|\\usepackage\s*\[[^\]]*\]\s*\{caption\}|\\DeclareCaption`]] }),
    rotated: simple('extended', 'what ("table"|"figure"|"page")', { hints: ['rotated floats with rotating (sidewaystable, sidewaysfigure), a landscape page with pdflscape (\\begin{landscape}), or \\rotatebox (graphicx)'], region: [['a rotated element', String.raw`\\begin\{(?:sidewaystable|sidewaysfigure|landscape|turn|rotate)\}|\\rotatebox|\\adjustbox\{[^}]*angle`]] }),
    'wrap-figure': simple('extended', 'side ("left"|"right")', { packages: ['wrapfig'], hints: ['text flowing around a figure or table: \\begin{wrapfigure}{r}{0.4\\textwidth} (wrapfig), not inside lists'], region: [['a wrapped float', String.raw`\\begin\{(?:wrapfigure|wraptable)\}`]] }),
    'drop-cap': simple('extended', 'lines (how many lines it spans)', { packages: ['lettrine'], hints: ['drop caps with \\lettrine{T}{he} (lettrine)'], region: [['a drop cap', String.raw`\\lettrine`]] }),
    // inline quotes have too many valid forms (``..'', \enquote, \textquote):
    // only block quotations and epigraphs are checked
    quotes: simple('extended', 'display (true for block quotations), epigraph (true)', {
      hints: ['quotations: the quote or quotation environment for blocks, ``..\'\' or \\enquote (csquotes) inline, \\epigraph{..}{..} (epigraph)'],
      more(f, d) {
        if (yes(f.display)) d.region.push(has('a block quotation', String.raw`\\begin\{(?:quote|quotation|displayquote|verse)\}|\\blockquote`))
        if (yes(f.epigraph)) d.region.push(has('an epigraph', String.raw`\\epigraph|\\begin\{epigraphs\}`))
      },
    }),
    'inline-code': simple('extended', 'monospace (true)', { hints: ['inline code with \\texttt{..} or \\lstinline|..| (listings); \\verb cannot go inside other commands'], region: [['inline code', String.raw`\\texttt|\\verb|\\lstinline|\\mintinline|\\code\b`]] }),
    appendix: simple('extended', 'count (appendix sections the request asks for)', {
      hints: ['appendices: \\appendix, then \\section (or \\chapter) commands, lettered A, B, ...; or the appendices environment (appendix package)'],
      project: [['has appendices', String.raw`\\appendix\b|\\begin\{appendices\}`]],
    }),
    plot: simple('extended', 'type ("function"|"data"|"scatter"|"bar"|"3d"), stacked (true, bars), axisLabels (true), legend (true)', {
      packages: ['pgfplots'],
      hints: ['plots with pgfplots: \\begin{tikzpicture}\\begin{axis}[xlabel=.., ylabel=.., legend pos=..]\\addplot ...; \\pgfplotsset{compat=1.18} in the preamble'],
      region: [['a plot', String.raw`\\begin\{(?:axis|semilogxaxis|semilogyaxis|loglogaxis|polaraxis)\}|\\addplot`]],
      more(f, d) {
        if (f.type === 'bar') {
          d.hints.push('bar charts: \\begin{axis}[ybar (or xbar), symbolic x coords={..}, xtick=data] with \\addplot coordinates {..}; ybar stacked for stacked bars')
          d.region.push(has('bars', String.raw`\b[xy]bar\b`))
        }
        if (f.type === '3d') {
          d.hints.push('3D plots: \\addplot3[surf] {f(x,y)} with view={azimuth}{elevation}')
          d.region.push(has('a 3D plot', String.raw`\\addplot3`))
        }
        if (yes(f.legend)) d.region.push(has('a legend', String.raw`legend|\\addlegendentry`))
        if (yes(f.axisLabels)) d.region.push(has('axis labels', String.raw`xlabel|ylabel`))
      },
    }),
    counters: simple('extended', 'custom (true when numbering is changed: roman sections, letters, ...)', { hints: ['custom numbering: \\renewcommand{\\thesection}{\\Roman{section}}, \\setcounter{..}{..}, \\newcounter'], project: [['numbering is customised', String.raw`\\renewcommand\s*\{?\\the\w+|\\newcounter|\\counterwithin|\\numberwithin|\\pagenumbering|\\setcounter\{(?!tocdepth|secnumdepth)\w+\}`]] }),
    'page-numbering': simple('extended', 'style ("arabic"|"roman"|"Roman"|"alph"), position ("top"|"bottom"), none (true when pages carry no number)', {
      hints: ['page numbers: \\pagenumbering{roman} for the style, the page style (plain, empty, fancyhdr) for the position; \\thispagestyle{empty} for one page'],
      more(f, d) {
        const s = oneOf(f.style, ['arabic', 'roman', 'Roman', 'alph', 'Alph'])
        if (s && s !== 'arabic') d.project.push(has(`${s} page numbers`, String.raw`\\pagenumbering\{` + s + String.raw`\}|\\` + s + String.raw`\{page\}`))
        if (yes(f.none)) d.project.push(has('pages without numbers', String.raw`\\pagestyle\{empty\}|\\thispagestyle\{empty\}|\\pagenumbering\{gobble\}|\\fancyfoot\[[^\]]*\]\{\}|\\fancyhf\{\}`))
      },
    }),
    'document-class': simple('extended', 'class ("article"|"report"|"book"|"memoir"|"scrartcl"|"scrreprt"|"scrbook"|"beamer"|"letter"), options (the class options the request names)', {
      more(f, d) {
        const c = oneOf(f.class, ['article', 'report', 'book', 'memoir', 'scrartcl', 'scrreprt', 'scrbook', 'beamer', 'letter', 'amsart', 'revtex4-2', 'IEEEtran'])
        if (c) d.project.push(has(`the ${c} class`, docclass(c)))
        const opts = Array.isArray(f.options) ? f.options.filter(o => typeof o === 'string' && /^[\w=.-]+$/.test(o)) : []
        for (const o of opts) d.classOptions.push(o)
      },
    }),
    language: simple('extended', 'name (the document language, e.g. "spanish", "german")', {
      hints: ['the document language with babel: \\usepackage[spanish]{babel} (pdflatex), or polyglossia under xelatex/lualatex'],
      more(f, d) {
        const l = text(f.name)?.toLowerCase().replace(/[^a-z]/g, '')
        if (l) d.project.push(has(`${l} language`, String.raw`\\usepackage\s*\[[^\]]*` + l + String.raw`[^\]]*\]\s*\{babel\}|\\documentclass\s*\[[^\]]*` + l + String.raw`|\\set(?:main|default)language(?:\[[^\]]*\])?\{` + l + String.raw`|\\babelprovide[^\n]*` + l))
      },
    }),
    'custom-colors': simple('extended', 'names (colour names the request defines)', { packages: ['xcolor'], hints: ['custom colours with \\definecolor{name}{RGB}{r,g,b} or \\definecolor{name}{HTML}{RRGGBB} (xcolor), \\colorlet for mixes'], project: [['colours are defined', String.raw`\\definecolor|\\colorlet|\\providecolor`]] }),
    'hyperref-setup': simple('extended', 'colorlinks (true), metadata (true when PDF title/author are set), bookmarks (true when the PDF bookmark panel is configured)', {
      packages: ['hyperref'],
      hints: ['hyperref setup with \\hypersetup{colorlinks=true, linkcolor=.., pdftitle={..}, pdfauthor={..}, bookmarksopen=true}; the bookmark package refines bookmarks'],
      project: [['hyperref is configured', String.raw`\\hypersetup|\\usepackage\s*\[[^\]]+\]\s*\{hyperref\}`]],
    }),
    'float-placement': simple('extended', 'where ("here"|"top"|"bottom"|"page")', {
      hints: ['float placement: [t] top, [b] bottom, [p] own page, [!htbp] permissive; [H] (float package) pins it exactly here'],
      more(f, d) {
        const w = oneOf(f.where, ['here', 'top', 'bottom', 'page'])
        const letter = { here: '[hH]', top: 't', bottom: 'b', page: 'p' }[w ?? '']
        if (letter) d.region.push(has(`placed ${w}`, String.raw`\\begin\{(?:figure|table)\*?\}\s*\[[^\]]*` + letter))
        if (w === 'here') d.hints.push('[H] needs \\usepackage{float}')
      },
    }),

    // ── full (+50) ──
    // document types
    slides: simple('full', 'count (frames), theme (a beamer theme the request names)', { hints: ['slides with beamer: \\documentclass{beamer}, \\usetheme{..}, one \\begin{frame}{Title} per slide'], project: [['beamer frames', String.raw`\\begin\{frame\}|\\frame\{`]], more: (f, d) => d.project.push(has('the beamer class', docclass('beamer'))) }),
    // no presence check: a large-paper article with multicols is a poster too
    poster: simple('full', 'columns (how many)', { hints: ['posters with tikzposter (\\block{..}{..}) or beamerposter, or a large-paper article with multicols'] }),
    letter: simple('full', 'opening (the salutation), closing (the sign-off)', { hints: ['letters with the letter class: \\begin{letter}{address} \\opening{..} ... \\closing{..}, or scrlttr2'], project: [['a letter', String.raw`\\begin\{letter\}|\\opening|scrlttr2|\\documentclass\s*(\[[^\]]*\])?\s*\{letter\}`]] }),
    cv: simple('full', 'sections (true)', { hints: ['a CV with moderncv (\\cventry, \\section) or a plain article with tabular entries'] }),
    // no check: an enumerate of questions is as valid as the exam class
    exam: simple('full', 'questions (how many), points (true)', { hints: ['exams with the exam class: \\begin{questions} \\question[points] ..., \\begin{parts}, \\begin{solution}; or an enumerate of questions'] }),
    'title-page': simple('large', 'logo (true when an image is on it), separatePage (true)', {
      hints: ['a designed title page: \\begin{titlepage} ... \\end{titlepage} (its own page, no number), or \\maketitle with \\title/\\author/\\date; a logo with \\includegraphics inside it'],
      project: [['a title page', String.raw`\\begin\{titlepage\}|\\maketitle`]],
    }),
    // science and diagrams
    'chem-structure': simple('full', 'molecules (true)', { packages: ['chemfig'], hints: ['structural formulas with chemfig: \\chemfig{C(-[2]H)(-[6]H)=O}'], region: [['a structural formula', String.raw`\\chemfig`]] }),
    circuit: simple('full', 'components (true)', { packages: ['circuitikz'], hints: ['circuits with circuitikz: \\begin{circuitikz} \\draw (0,0) to[R=$R_1$] (2,0) ...'], region: [['a circuit', String.raw`\\begin\{circuitikz\}|\\begin\{tikzpicture\}[\s\S]*to\[`]] }),
    feynman: simple('full', 'diagrams (true)', { hints: ['Feynman diagrams with tikz-feynman (\\feynmandiagram under lualatex, or \\begin{feynman} in a tikzpicture) or TikZ by hand'], region: [['a Feynman diagram', String.raw`\\feynmandiagram|\\begin\{feynman\}|\\begin\{tikzpicture\}|\\begin\{fmfgraph`]] }),
    gantt: simple('full', 'tasks (how many)', { packages: ['pgfgantt'], hints: ['Gantt charts with pgfgantt: \\begin{ganttchart}{1}{12} \\gantttitle .. \\ganttbar{Task}{1}{4}'], region: [['a Gantt chart', String.raw`\\begin\{ganttchart\}|\\begin\{tikzpicture\}`]] }),
    'pie-chart': simple('large', 'slices (how many)', { hints: ['pie charts with pgf-pie (\\pie{30/A, 70/B}) or TikZ arcs'], region: [['a pie chart', String.raw`\\pie\b|\\begin\{tikzpicture\}`]] }),
    'commutative-diagram': simple('full', 'objects (how many)', { packages: ['tikz-cd'], hints: ['commutative diagrams with tikz-cd: \\begin{tikzcd} A \\arrow[r, "f"] & B \\end{tikzcd}'], region: [['a commutative diagram', String.raw`\\begin\{(?:tikzcd|tikzpicture|CD|xy)\}|\\xymatrix`]] }),
    'proof-tree': simple('full', 'rules (true)', { packages: ['bussproofs'], hints: ['natural-deduction proof trees with bussproofs: \\begin{prooftree} \\AxiomC{..} \\UnaryInfC{..} \\end{prooftree}'], region: [['a proof tree', String.raw`\\begin\{prooftree\}|\\infer|\\inferrule|\\AxiomC`]] }),
    'physics-notation': simple('full', 'braket (true), derivatives (true)', { hints: ['physics notation: \\ket, \\bra, \\braket (braket or physics), derivatives \\dv, \\pdv (physics) or \\frac{d}{dx} by hand'] }),
    // mathematics
    subequations: simple('large', 'count (sub-numbered equations)', { packages: ['amsmath'], hints: ['equations numbered (1a), (1b) with \\begin{subequations} around an align or several equation environments'], region: [['sub-numbered equations', String.raw`\\begin\{subequations\}|\\tag\{|\\begin\{subnumcases\}`]] }),
    'boxed-math': simple('large', 'present (true)', { hints: ['framed equations: \\boxed{..} inside the math (amsmath), or empheq / tcolorbox for a whole display'], region: [['a framed equation', String.raw`\\boxed\{|\\begin\{empheq\}|\\tcbhighmath|\\begin\{tcolorbox\}|\\tcbox|\\(?:f|color|fcolor|frame)box\s*(?:\{[^}]*\}\s*)*\{\s*\$`]] }),
    'math-symbols': simple('large', 'blackboard (true, \\mathbb), calligraphic (true, \\mathcal), boldVectors (true)', {
      hints: ['math alphabets: \\mathbb{R} (amssymb), \\mathcal{L}, \\mathfrak{g} (amssymb), bold vectors with \\bm{v} (bm) or \\mathbf{v}'],
      more(f, d) {
        if (yes(f.blackboard)) {
          d.packages.push(['amssymb', ''])
          d.region.push(has('blackboard-bold letters', String.raw`\\mathbb\{|\\varmathbb\{`))
        }
        if (yes(f.calligraphic)) d.region.push(has('calligraphic letters', String.raw`\\mathcal\{|\\mathscr\{`))
        if (yes(f.boldVectors)) d.region.push(has('bold vectors', String.raw`\\bm\{|\\mathbf\{|\\boldsymbol\{|\\vb\{`))
      },
    }),
    // programming in LaTeX
    'custom-environment': simple('full', 'names (environment names the request defines)', {
      hints: ['new environments with \\newenvironment{name}{begin code}{end code} (or \\NewDocumentEnvironment, \\newtcolorbox)'],
      more(f, d) {
        const names = Array.isArray(f.names) ? f.names.filter(n => typeof n === 'string' && /^\w+$/.test(n)) : []
        for (const n of names) d.project.push(has(`defines ${n}`, String.raw`\\(?:newenvironment|renewenvironment|NewDocumentEnvironment|newtcolorbox|newtheorem|newtcbtheorem|newmdenv|DeclareTColorBox)\*?\s*(\[[^\]]*\])?\s*\{` + n + String.raw`\}|\\declaretheorem(?:\[[^\]]*\])?\{` + n + String.raw`\}`))
      },
    }),
    conditional: simple('large', 'on ("page parity"|"counter"|"value")', { hints: ['conditional formatting computed by LaTeX: \\ifodd\\value{page}, \\ifthenelse{\\isodd{..}}{..}{..} (ifthen), \\ifnum, \\ifcase, \\IfValueTF; odd/even pages also via \\checkoddpage (changepage) or the shipout hook'], project: [['a conditional', String.raw`\\ifodd|\\ifthenelse|\\ifnum|\\ifcase|\\ifdim|\\IfValueTF|\\checkoddpage|\\ifoddpage|\\ifboolexpr|\\iftoggle|\\ifbool`]] }),
    loop: simple('full', 'count (repetitions)', { hints: ['repetition computed by LaTeX: \\foreach (pgffor), \\multido, \\loop ... \\repeat, \\forloop'], project: [['a loop', String.raw`\\foreach|\\multido|\\loop\b|\\forloop|\\whiledo|\\pgfplotsinvokeforeach|\\int_step`]] }),
    'computed-values': simple('full', 'what (what the document computes)', { hints: ['values computed by LaTeX: \\fpeval{..} (xfp), \\pgfmathparse{..}\\pgfmathresult, \\numexpr, \\FPeval (fp), calc for lengths'], project: [['a computation', String.raw`\\fpeval|\\pgfmathparse|\\pgfmathsetmacro|\\numexpr|\\FPeval|\\FPadd|\\fp_eval|\\inteval|\\pgfmathtruncatemacro|\\calc`]] }),
    'per-page-counters': simple('large', 'counter (what restarts on every page, e.g. "footnote", "equation")', {
      hints: ['a counter that restarts on every page: \\MakePerPage{footnote} (perpage), or \\counterwithin*{..}{page}; a per-page count read back in the header needs zref-perpage or a value saved at shipout'],
      project: [['a per-page counter', String.raw`\\MakePerPage|\\MakeSortedPerPage|perpage|zref|\\counterwithin\*?\{\w+\}\{page\}|\\AddToHook\{shipout|\\AtBeginShipout|\\AddEverypageHook`]],
    }),
    'date-format': simple('full', 'format (as the request gives it)', { hints: ['dates: \\today, or datetime2 (\\DTMsetdatestyle, \\DTMdate, \\DTMnow) for a custom format'], project: [['a date', String.raw`\\today|\\DTM\w+|\\date\{|\\formatdate|\\usdate|\\currenttime`]] }),
    // references and notes
    'bibliography-filter': simple('large', 'by ("type"|"keyword"|"category"), groups (the groups the request separates, e.g. ["journal", "conference"])', {
      hints: [
        'a bibliography split into groups: biblatex \\printbibliography[type=article, heading=subbibliography, title={Journal papers}] once per group (or keyword=/category=); with BibTeX, separate thebibliography lists or the multibib package',
      ],
      project: [['a split bibliography', String.raw`\\printbibliography\s*\[[^\]]*(?:type|keyword|category|nottype|notkeyword)\s*=|\\newcites|\\defbibfilter|\\DeclareBibliographyCategory|\\begin\{thebibliography\}[\s\S]*\\begin\{thebibliography\}`]],
    }),
    'citation-style': simple('large', 'style ("author-year"|"numeric"|"alphabetic"), parenthetical (true when citations read (Author, 2020))', {
      hints: ['citation styles: natbib with \\citep{..} / \\citet{..} for author-year, or biblatex with style=authoryear / numeric / alphabetic; \\bibliographystyle{plainnat} for natbib author-year'],
      more(f, d) {
        if (f.style === 'author-year')
          d.project.push(has('author-year citations', String.raw`\\cite[pt]\*?\{|\\(?:paren|text|auto)cite\{|style\s*=\s*(?:authoryear|apa|chicago)|\\bibliographystyle\{(?:plainnat|abbrvnat|unsrtnat|apalike|apa\w*|chicago\w*|agsm|harvard\w*)\}|\\usepackage\s*(\[[^\]]*\])?\s*\{(?:natbib|apacite|harvard|chicago)\}`))
      },
    }),
    'cross-file-refs': simple('full', 'document (the other document)', { hints: ['references into another document with xr (\\externaldocument{other}) or xr-hyper'] }),
    endnotes: simple('full', 'count (notes)', { hints: ['endnotes with the endnotes package (\\endnote{..}, \\theendnotes) or enotez'], project: [['endnotes', String.raw`\\endnote|\\theendnotes|\\printendnotes|\\enote`]] }),
    'lists-of': simple('large', 'algorithms (true), listings (true), localToc (true when a part has its own table of contents)', {
      hints: ['lists beyond figures and tables: \\listofalgorithms (algorithm) or \\listofalgorithmes (algorithm2e), \\lstlistoflistings (listings), \\localtableofcontents (etoc) or \\minitoc'],
      more(f, d) {
        if (yes(f.algorithms)) d.project.push(has('a list of algorithms', String.raw`\\listofalgorithm`))
        if (yes(f.listings)) d.project.push(has('a list of listings', String.raw`\\lstlistoflistings|\\listoflistings`))
        if (yes(f.localToc)) d.project.push(has('a local table of contents', String.raw`\\localtableofcontents|\\minitoc|\\secttoc|\\etocsettocstyle|\\startcontents`))
      },
    }),
    // no check: a description list or a table of symbols is as valid
    nomenclature: simple('full', 'symbols (true)', { hints: ['a list of symbols with nomencl (\\makenomenclature, \\nomenclature{$x$}{..}, \\printnomenclature), glossaries symbols, or a description list'] }),
    // page and layout
    'page-background': simple('large', 'color (the page colour), border (true when every page is framed)', {
      packages: ['xcolor'],
      hints: ['page backgrounds: \\pagecolor{..} for one colour; frames and per-page backgrounds with \\AddToHook{shipout/background}{..} or eso-pic, drawing a TikZ rectangle from current page.north west to current page.south east'],
      project: [['a page background', String.raw`\\pagecolor|\\AddToHook\{shipout|\\AddToShipoutPicture|\\backgroundsetup|eso-pic|current page|\\fancypagestyle`]],
    }),
    'page-x-of-y': simple('large', 'where ("header"|"footer")', {
      hints: ['"Page X of Y": \\thepage of \\pageref{LastPage} (lastpage), or \\pageref*{LastPage} with hyperref; zref-totpages for a counter'],
      project: [['a total page count', String.raw`LastPage|\\totalpages|\\ztotpages|\\pageref\*?\{TotPages\}|lastpage`]],
    }),
    'page-breaks': simple('large', 'minPages (the least number of pages the request asks for), newPageFor (what starts on a new page)', {
      hints: ['page breaks with \\newpage / \\clearpage (\\cleardoublepage for a right-hand page); enough content for the pages the request asks for'],
      more(f, d) {
        const n = int(f.minPages)
        if (n && n > 1) d.project.push({ text: `at least ${n} pages`, kind: 'pdf_page_count', params: { min: n } })
      },
    }),
    'spanning-float': simple('large', 'what ("figure"|"table")', {
      hints: ['in two-column documents a float spans both columns with the starred environment: \\begin{figure*} / \\begin{table*} (placed at the top of a page)'],
      region: [['a float spanning both columns', String.raw`\\begin\{(?:figure|table)\*\}|\\begin\{strip\}`]],
    }),
    'qr-code': simple('full', 'content (what it encodes)', { packages: ['qrcode'], hints: ['QR codes with the qrcode package: \\qrcode{https://...}'], region: [['a QR code', String.raw`\\qrcode`]] }),
    'pdf-form': simple('full', 'fields (how many)', { packages: ['hyperref'], hints: ['PDF form fields with hyperref: \\begin{Form} \\TextField{Name} \\CheckBox{..} \\end{Form}'], region: [['form fields', String.raw`\\TextField|\\CheckBox|\\ChoiceMenu|\\PushButton|\\begin\{Form\}`]] }),
    animation: simple('full', 'frames (how many)', { packages: ['animate'], hints: ['animations with the animate package: \\begin{animateinline}[controls]{12} ... \\newframe ... \\end{animateinline}'], region: [['an animation', String.raw`\\begin\{animateinline\}|\\animategraphics`]] }),
    'line-numbers': simple('large', 'modulo (number every n lines)', { packages: ['lineno'], hints: ['line numbers with lineno: \\linenumbers (or \\begin{linenumbers})'], project: [['line numbers', String.raw`\\linenumbers|\\begin\{linenumbers\}|\\usepackage\s*\[[^\]]*\]\s*\{lineno\}`]] }),
    // tables
    'aligned-numbers': simple('large', 'decimal (true when numbers align at the decimal point)', {
      packages: ['siunitx'],
      hints: ['numbers aligned at the decimal point: the S column type of siunitx (\\begin{tabular}{l S[table-format=2.3]}), headers in braces; or dcolumn'],
      region: [['decimal alignment', String.raw`\\begin\{(?:tabular|tabularx|longtable|tblr)\*?\}(?:\{[^{}]*\})?\{[^{}]*S(?:\[[^\]]*\])?|D\{\.\}|\\tablenum|si\{`]],
    }),
    'table-width': simple('large', 'full (true when the table spans the text width)', {
      hints: ['tables as wide as the text: tabularx (\\begin{tabularx}{\\textwidth}{l X X}) or tabular* with @{\\extracolsep{\\fill}}; \\resizebox only as a last resort'],
      region: [['a width-filling table', String.raw`\\begin\{(?:tabularx|xltabular|tabulary|tblr|longtblr)\}|\\begin\{tabular\*\}\s*\{\\(?:text|line|column)width\}|\\resizebox\s*\{\\(?:text|line|column)width\}|\\adjustbox\{[^}]*width\s*=\s*\\(?:text|line|column)width`]],
    }),
    'table-rules': simple('large', 'thickness (true when some rules are thicker), color (true when rules are coloured), around ("row"|"cell", what a frame encloses)', {
      hints: [
        'rule weight and colour: \\specialrule{1.5pt}{0pt}{0pt} or \\toprule[1.5pt] (booktabs), \\Xhline{2pt} (makecell), \\setlength{\\arrayrulewidth}{..}; colours with \\arrayrulecolor{..} (colortbl). A frame around a row needs vertical rules on its cells (|c|) as well as rules above and below',
      ],
      more(f, d) {
        if (yes(f.thickness)) d.region.push(has('thicker rules', String.raw`\\specialrule|\\Xhline|\\Xcline|\\(?:top|mid|bottom)rule\[|\\arrayrulewidth|\\heavyrulewidth|\\hlinewd|hline\{[^}]*\}\s*=\s*\{[^}]*pt|\\hhline|\\noalign\{\\hrule height`))
        if (yes(f.color)) d.region.push(has('coloured rules', String.raw`\\arrayrulecolor|\\doublerulesepcolor|\\cline\s*\[|rulecolor|hline\{[^}]*\}\s*=\s*\{[^}]*(?:fg|color)`))
      },
    }),
    // no check: a borderless tabular aligns text as validly as tabbing
    tabbing: simple('full', 'stops (how many tab stops)', { hints: ['text aligned at tab stops without a table: \\begin{tabbing} with \\= to set stops and \\> to move, rows ending in \\\\'] }),
    // images
    'image-overlay': simple('large', 'labels (true when text or arrows sit on the image)', { hints: ['annotations over an image: a TikZ node holding the \\includegraphics and nodes placed relative to it, or overpic'], region: [['an overlay', String.raw`\\begin\{(?:tikzpicture|overpic|picture)\}|\\put\(`]] }),
    'image-crop': simple('large', 'trim (true)', { hints: ['cropping an image: \\includegraphics[trim=l b r t, clip]{..} or viewport'], region: [['a cropped image', String.raw`\\includegraphics\s*\[[^\]]*(?:trim|viewport|\bclip\b)|\\adjincludegraphics`]] }),
    // typography
    'font-size': simple('large', 'base (the body size the request names, e.g. "11pt"), relative (true when parts use \\large, \\small ...)', {
      hints: ['font sizes: the body size as a class option ([11pt], [12pt]; extsizes for others), parts with \\small, \\large, \\Large ..., an exact size with \\fontsize{11}{13}\\selectfont'],
      more(f, d) {
        const base = typeof f.base === 'string' && /^\d+(\.\d+)?pt$/.test(f.base) ? f.base : null
        // 10pt is the default of the standard classes: nothing to check
        if (base && base !== '10pt') d.project.push(has(`${base} type`, String.raw`\\documentclass\s*\[[^\]]*\b` + base.replace('.', '\\.') + String.raw`\b|\\fontsize\{` + base.replace('pt', '') + String.raw`(?:pt)?\}|fontsize\s*=\s*` + base.replace('.', '\\.')))
      },
    }),
    'list-layout': simple('large', 'inline (true when items run in a sentence), spacing (true when item spacing is set), levelStyles (true when each nesting level has its own label or font)', {
      packages: ['enumitem'],
      hints: ['list layout with enumitem: \\begin{itemize}[itemsep=2pt, leftmargin=*], inline lists with \\begin{enumerate*} (the inline option), a style per level with \\setlist[enumerate,2]{label=\\textit{\\alph*)}}'],
      more(f, d) {
        if (yes(f.inline)) {
          d.packages.splice(0, 1, ['enumitem', 'inline'])
          d.region.push(has('an inline list', String.raw`\\begin\{(?:enumerate|itemize|description)\*\}|\\begin\{inparaenum\}|\\begin\{inparaitem\}`))
        }
        if (yes(f.levelStyles)) d.project.push(has('a style per list level', String.raw`\\setlist\s*\[[^\]]*\d|\\renewcommand\s*\{?\\(?:labelenum|labelitem|theenum)(?:i{1,3}|iv)\b|\\begin\{(?:enumerate|itemize)\}\s*\[`))
      },
    }),
    'horizontal-rules': simple('large', 'between (what the rule separates)', { hints: ['a horizontal line between blocks: \\noindent\\rule{\\linewidth}{0.4pt}, \\hrule, or \\hrulefill'], region: [['a horizontal rule', String.raw`\\rule\s*(\[[^\]]*\])?\s*\{[^{}]+\}\s*\{\s*\d*\.?\d+\s*(?:pt|mm|bp|em|ex|px)\s*\}|\\hrule\b|\\hrulefill|\\HRule|\\titlerule|\\draw\b[^;]*--`]] }),
    'text-decoration': simple('large', 'underline (true), strikeout (true), highlight (true)', { hints: ['underline with \\underline or \\uline (ulem, breaks across lines), strike-out with \\sout (ulem) or \\st (soul), highlight with \\hl (soul) or \\colorbox'], region: [['decorated text', String.raw`\\underline|\\uline|\\uuline|\\uwave|\\sout|\\xout|\\st\{|\\hl\{|\\ul\{|\\colorbox|\\highLight|\\hlc\b`]] }),
    multilingual: simple('large', 'languages (the languages the document mixes)', {
      hints: ['several languages: babel with all of them (\\usepackage[english,spanish]{babel}, last is main) and \\foreignlanguage{..}{..} / \\begin{otherlanguage}{..}'],
      project: [['language switching', String.raw`\\foreignlanguage|\\begin\{otherlanguage\*?\}|\\selectlanguage|\\usepackage\s*\[[^\]]*,[^\]]*\]\s*\{babel\}|\\setotherlanguages?|\\babeltags`]],
    }),
    hyphenation: simple('full', 'words (true)', { hints: ['hyphenation exceptions with \\hyphenation{in-ter-est-ing}, discretionary breaks with \\-'] }),
    microtype: simple('full', 'present (true)', { packages: ['microtype'], hints: ['finer typography with microtype (protrusion and expansion), loaded in the preamble'] }),
  }
}
