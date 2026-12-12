// @ts-check

/**
 * Document features: what the system knows about building things in LaTeX, as
 * data. A plan names the features of each order, with the slots the request
 * fixes: {"kind": "table", "rows": 5, "multipage": true} (submit_plan takes the
 * slots as a list of {name, value}: plan.js fromWire). Every feature and
 * every slot may say
 *   is       what it means, and any fact the planner needs to decide well
 *            (the planner reads this)
 *   how      how to build it (the writer reads this when it is used)
 *   use      packages it needs, "name" or "name[options]"
 *   options  class options it needs
 * A slot that is only a string has just the meaning.
 *
 * Features advise, they never check: whether the result is right is judged on
 * the document (planner/checks.js), however it was built. So a feature cannot
 * contradict another one, or a construct the writer had good reason to use.
 * When two things need a third construct together, that is one more slot.
 *
 * The list is ordered by how often plans used each feature on TeXpert Hard;
 * an agent's `features: n` gives the planner the first n.
 *
 * @typedef {{is?: string, how?: string, use?: string[], options?: string[]}} Knowledge
 * @typedef {Knowledge & {kind: string, slots?: Record<string, string | Knowledge>}} Feature
 */

// longtable typesets its header once: keep a second one for even pages and
// pick one as each page starts
const EVEN_HEAD = String.raw`\makeatletter \ifdefined\LTevenhead\else \newsavebox\LTevenhead \def\endevenhead{\LT@end@hd@ft\LTevenhead} \patchcmd{\LT@output}{\copy\LT@head}{\copy\ifodd\value{page}\LT@head\else\ifvoid\LTevenhead\LT@head\else\LTevenhead\fi\fi}{}{} \fi \makeatother`

const caption = { is: 'true when the float or table as a whole has a caption', how: String.raw`a real \caption inside the float (or the longtable), not text styled to look like one` }

/** @type {Feature[]} */
export const FEATURES = [
  {
    kind: 'table',
    slots: {
      rows: 'the total number of rows, the header row included: "10 rows, the first one a header" is 10, "a header and 10 data rows" is 11',
      cols: 'how many',
      multipage: { is: 'spans pages', use: ['longtable'], how: String.raw`a table that spans pages is a longtable (never inside a table float): its caption goes in it, its header before \endfirsthead and \endhead` },
      repeatHeader: 'on every page',
      oddEvenHeader: {
        is: 'the repeated header of the table itself differs on odd and even pages; a page header that differs is page-style',
        use: ['longtable', 'etoolbox'],
        how: String.raw`a table header that differs on odd and even pages: longtable typesets its header once, so \ifodd\value{page} in it shows the same text everywhere. Before the table write ${EVEN_HEAD} and give the longtable three headers: the first page's, \endfirsthead, the even pages', \endevenhead, the odd pages', \endhead`,
      },
      headerRow: { is: 'the first row is a styled header', how: String.raw`a header row has bold labels, its own colour if rows are coloured, and a rule under it` },
      rowColors: { is: 'alternating row colours', use: ['xcolor[table]'], how: String.raw`alternating row colours with \rowcolors{<first row>}{<colour 1>}{<colour 2>}` },
      rowFonts: { is: 'rows have their own font style (bold, italic), the whole row', how: String.raw`a font style for a row: \bfseries or \itshape in a cell ends with that cell, so the style goes in every cell of the row (\textbf{..} or \textit{..} around each cell's text)` },
      columnColors: { is: 'columns have background colours', use: ['xcolor[table]'], how: String.raw`column colours in the column spec: >{\columncolor{name}}c` },
      rowAndColumnColors: {
        is: 'both at once, instead of rowColors and columnColors',
        use: ['xcolor[table]', 'array'],
        how: String.raw`row and column colours together: \rowcolors and \rowcolor paint over \columncolor, so colour each cell from its column and the row number. Put \rowcolors{1}{}{} before the table (it only counts rows) and give every column >{\ifodd\rownum\cellcolor{<light shade>}\else\cellcolor{<darker shade>}\fi}p{..} with its own colour; a header or highlighted row sets \cellcolor{..} in each of its cells`,
      },
      valueColors: {
        is: 'a cell colour depends on its value',
        use: ['xcolor[table]'],
        how: String.raw`value-dependent cell colours: one macro that picks the colour from its argument with thresholds (\ifdim #1pt<30pt \cellcolor{..}\else ...\fi) and prints the value, used in every value cell`,
      },
      mergedCells: {
        is: 'true',
        use: ['multirow'],
        how: String.raw`merged cells with \multicolumn{n}{spec}{text} and \multirow{n}{*}{text}; in coloured rows or columns a \multirow goes in the last of its rows with a negative count (\multirow{-2}{*}{text}) and the cells above it stay empty, because the colour of a later row paints over earlier text`,
      },
      verticalRules: 'true or false',
      horizontalRules: { is: '"none", "all" or "booktabs"', how: String.raw`booktabs rules are \toprule, \midrule and \bottomrule, without \hline or vertical rules` },
      computed: {
        is: 'the document itself must calculate a value, as in "a row that calculates the average"; not for a total that is only shown',
        use: ['xfp'],
        how: String.raw`a calculated value comes from the cell values with \fpeval{...} (xfp), never a number worked out by hand`,
      },
      figuresInCells: {
        is: 'cells hold images',
        use: ['graphicx', 'array', 'caption'],
        how: String.raw`an image in a cell: \includegraphics[width=\linewidth]{..} in a p{..} or m{..} column, never a figure float. Its caption is a real numbered one: in a tabular or tabularx, \captionof{figure}{text}\label{..} under it; a longtable takes \caption over, so \captionof breaks there, and its cells need \refstepcounter{figure}\addcontentsline{lof}{figure}{\protect\numberline{\thefigure}text}\label{..}\textbf{Figure~\thefigure:} text`,
      },
      listsInCells: { is: 'cells hold lists', use: ['enumitem', 'array'], how: String.raw`a list in a cell needs a paragraph column (p{..}, m{..} or X, never l, c, r) and the nosep option` },
      caption,
      label: 'the one the request gives',
    },
  },
  {
    kind: 'figure',
    is: 'images',
    use: ['graphicx'],
    how: String.raw`every image is a real \includegraphics, never a box, rule or drawing as a stand-in, and never the draft option`,
    slots: {
      images: 'how many',
      layout: { is: '"single", "side-by-side" or "grid"', how: String.raw`images side by side share one figure: subfigures or minipages separated by \hfill, widths summing below \linewidth` },
      subCaptions: {
        is: 'each image has its own caption, title or description',
        use: ['subcaption'],
        how: String.raw`images with their own captions are subfigure environments (subcaption) inside one figure, each with \includegraphics[width=\linewidth] and a \caption holding all the text the request gives for that image. A caption the request gives parts or styles (a title in a large font, a rule, a description in a smaller one) is still one real \caption holding those parts, never text styled to look like a caption`,
      },
      caption,
      label: 'the one the request gives',
    },
  },
  {
    kind: 'page-style',
    use: ['fancyhdr'],
    how: String.raw`headers and footers with fancyhdr: \pagestyle{fancy}, \fancyhf{}, then \fancyhead[..]{..} and \fancyfoot[..]{..} with positions L, C, R; the current section title is \leftmark`,
    slots: {
      header: 'its text, when the request gives it',
      footer: 'its text, when the request gives it',
      oddEven: { is: 'odd and even pages differ in any way', options: ['twoside'], how: String.raw`different odd and even pages use the selectors O and E (\fancyhead[LE,RO]{..}) and need the twoside class option` },
      timestamp: { is: 'a date and time is shown', use: ['datetime2'], how: String.raw`a timestamp is the date and the time: \DTMnow (datetime2), not \today alone` },
      alternatingBackground: {
        is: 'odd and even pages have different background colours',
        use: ['xcolor'],
        how: String.raw`odd and even page backgrounds: \AddToHook{shipout/background}{\put(0,-\paperheight){\ifodd\value{page}\color{..}\else\color{..}\fi\rule{\paperwidth}{\paperheight}}}, and a text colour that stays readable on each`,
      },
    },
  },
  {
    kind: 'list',
    slots: {
      type: '"itemize", "enumerate" or "description"',
      depth: 'nesting levels',
      labelStyle: { is: 'custom labels', use: ['enumitem'], how: String.raw`custom item labels with enumitem: \begin{enumerate}[label=...], a style per level with \setlist[enumerate,2]{label=..}` },
    },
  },
  {
    kind: 'text-style',
    slots: {
      fontFamily: {
        is: 'a font the request names',
        how: String.raw`fonts under pdflatex come from packages: Times → newtxtext,newtxmath; Helvetica/Arial → helvet with \renewcommand{\familydefault}{\sfdefault}; Palatino → newpxtext; Calibri → carlito. \setmainfont (fontspec) only under xelatex or lualatex`,
      },
      color: { is: 'text is coloured', use: ['xcolor'], how: String.raw`coloured text with \textcolor{name}{..}, \definecolor for custom colours` },
    },
  },
  {
    kind: 'links',
    use: ['hyperref'],
    how: String.raw`clickable references, citations and URLs come from hyperref: \ref, \cite and \url become links on their own`,
    slots: { clickable: 'references, citations or URLs must be clickable or "linked"' },
  },
  {
    kind: 'math',
    use: ['amsmath'],
    slots: {
      numbered: { is: 'true', how: String.raw`numbered equations: equation or align (not the starred forms), \label{eq:..}, referenced with \eqref` },
      aligned: { is: 'multi-line', how: String.raw`aligned equations with align, & at the alignment point` },
    },
  },
  {
    kind: 'front-matter',
    slots: {
      title: { is: 'true', how: String.raw`the title with \maketitle (or a titlepage)` },
      abstract: { is: 'true', how: 'the abstract environment' },
      toc: { is: 'true', how: String.raw`\tableofcontents` },
      listOfFigures: { is: 'true', how: String.raw`\listoffigures` },
      listOfTables: { is: 'true', how: String.raw`\listoftables` },
    },
  },
  {
    kind: 'sections',
    how: String.raw`sectioning commands (\section{..}, \subsection{..}); starred forms are unnumbered and stay out of the table of contents unless \addcontentsline; \chapter needs a report or book class`,
    slots: { level: '"chapter", "section", "subsection" or "subsubsection"', count: 'how many of that level', unnumbered: 'true' },
  },
  {
    kind: 'cross-references',
    how: String.raw`cross-references: \label right after the \caption or the sectioning command, then \ref, \eqref or \pageref; never a typed number`,
    slots: {
      clever: { is: 'references must name the kind, "Figure 2"', use: ['hyperref', 'cleveref'], how: String.raw`\cref{..} (cleveref) names the kind for you` },
      pageRefs: 'true',
    },
  },
  {
    kind: 'caption-format',
    use: ['caption'],
    how: String.raw`caption format with \captionsetup{labelfont=.., textfont=..} (font values: bf, it, sf, sc, small, ...; never itshape or italic)`,
    slots: { labelBold: 'true', textBold: 'true', textItalic: 'true', position: '"above" or "below"' },
  },
  {
    kind: 'bibliography',
    how: String.raw`a bibliography is a thebibliography with \bibitem; or a .bib file with \bibliographystyle{..} and \bibliography{file} (BibTeX); or a .bib file with \usepackage[style=..]{biblatex} and \addbibresource{file.bib} in the preamble and \printbibliography (biblatex). Use one of them only, never a list styled to look like one`,
    slots: {
      style: '"thebibliography", "bibtex" or "biblatex"; a thebibliography has no style, so when the request asks for one, also a custom one, use bibtex or biblatex',
      bibStyle: 'the style the request names, e.g. "plain", "ieee"; for biblatex also the task ["use-package", "biblatex", "style=ieee"]',
    },
  },
  {
    kind: 'appendix',
    how: String.raw`appendices: \appendix, then \section (or \chapter) commands, lettered A, B, ...`,
    slots: { count: 'appendix sections the request asks for' },
  },
  {
    kind: 'tikz-diagram',
    use: ['tikz'],
    how: String.raw`drawings with \begin{tikzpicture}, \node and \draw. Flowcharts: \usetikzlibrary{shapes.geometric,arrows.meta,positioning} and nodes placed with right=of. Trees: forest, or TikZ child nodes. Mind maps: \usetikzlibrary{mindmap}. Venn diagrams: overlapping circles with fill opacity. Timelines: an axis \draw[->] with a \node at each date`,
    slots: { type: '"flowchart", "graph", "tree", "timeline", "mindmap", "venn" or "diagram"', nodes: 'how many, when given' },
  },
  {
    kind: 'footnotes',
    how: String.raw`footnotes with \footnote{..}`,
    slots: {
      count: 'how many',
      inTable: { is: 'notes belong to cells of a table', how: String.raw`notes in a table: \footnotemark in the cell and \footnotetext after the tabular, or threeparttable notes; a longtable takes \footnote` },
    },
  },
  {
    kind: 'heading-format',
    use: ['titlesec'],
    how: String.raw`heading formats with \titleformat{\section}{\Large\bfseries\color{..}}{\thesection}{1em}{}`,
    slots: { style: 'what the request asks: colour, size, font, rule' },
  },
  {
    kind: 'hyperref-setup',
    use: ['hyperref'],
    how: String.raw`\hypersetup{colorlinks=true, linkcolor=.., pdftitle={..}, pdfauthor={..}, bookmarksopen=true}`,
    slots: { colorlinks: 'true', metadata: 'the PDF title or author is set', bookmarks: 'the PDF bookmark panel is configured' },
  },
  {
    kind: 'float-placement',
    how: String.raw`float placement: [t] top, [b] bottom, [p] own page, [!htbp] permissive; [H] (float package) pins it exactly here`,
    slots: { where: '"here", "top", "bottom" or "page"' },
  },
  {
    kind: 'page-breaks',
    how: String.raw`page breaks with \newpage or \clearpage (\cleardoublepage for a right-hand page), and enough content for the pages the request asks for`,
    slots: { minPages: 'the least number of pages', newPageFor: 'what starts on a new page' },
  },
  {
    kind: 'table-width',
    how: String.raw`a table as wide as the text: tabularx (\begin{tabularx}{\linewidth}{l X X}) or tabular* with @{\extracolsep{\fill}}; \resizebox only as a last resort`,
    slots: { full: 'the table spans the text width' },
  },
  { kind: 'document-class', slots: { class: 'the class the request names', options: 'the class options it names' } },
  {
    kind: 'font-size',
    how: String.raw`the body size is a class option ([11pt], [12pt]; the extsizes classes for others); parts with \small, \large, ...; an exact size with \fontsize{11}{13}\selectfont`,
    slots: { base: 'the body size, e.g. "11pt"', relative: 'parts are larger or smaller' },
  },
  {
    kind: 'page-numbering',
    how: String.raw`page numbers: \pagenumbering{roman} for the style, the page style (plain, empty, fancyhdr) for the position; \thispagestyle{empty} for one page without`,
    slots: { style: '"arabic", "roman", "Roman" or "alph"', position: '"top" or "bottom"', none: 'pages carry no number' },
  },
  {
    kind: 'conditional',
    how: String.raw`formatting decided by LaTeX: \ifodd\value{page}, \ifnum, \ifcase, \ifthenelse{\isodd{..}}{..}{..} (ifthen); for odd and even pages inside the text \checkoddpage (changepage), or the shipout hook`,
    slots: { on: '"page parity", "counter" or "value"' },
  },
  {
    kind: 'page-layout',
    use: ['geometry'],
    how: String.raw`page size and margins with \geometry{a4paper, margin=2cm}; landscape pages with its landscape option`,
    slots: { margins: 'as the request gives them, e.g. "2cm"', paper: '"a4paper", "letterpaper" or "a5paper"', landscape: 'true' },
  },
  {
    kind: 'table-rules',
    how: String.raw`rule weight and colour: \toprule[1.5pt] or \specialrule{1.5pt}{0pt}{0pt} (booktabs), \Xhline{2pt} (makecell), \arrayrulecolor{..} (colortbl). A frame around a row needs vertical rules on its cells as well as rules above and below`,
    slots: { thickness: 'some rules are thicker', color: 'rules are coloured', around: '"row" or "cell", what a frame encloses' },
  },
  {
    kind: 'theorem',
    use: ['amsthm'],
    how: String.raw`theorem-like environments: \newtheorem{theorem}{Theorem} in the preamble, \newtheorem{lemma}[theorem]{Lemma} to share a counter, \theoremstyle{definition} before the ones it applies to; proofs with \begin{proof}`,
    slots: { envs: 'the environments, e.g. ["theorem", "proof"]', sharedCounter: 'they number together', style: '"plain", "definition" or "remark"' },
  },
  { kind: 'urls', use: ['hyperref'], how: String.raw`URLs with \url{..} or \href{url}{text}`, slots: { count: 'how many' } },
  {
    kind: 'custom-colors',
    use: ['xcolor'],
    how: String.raw`custom colours with \definecolor{name}{RGB}{r,g,b} or \definecolor{name}{HTML}{RRGGBB}`,
    slots: { names: 'colour names the request defines' },
  },
  {
    kind: 'macros',
    how: String.raw`new commands with \newcommand{\name}[n]{..} in the preamble; operators with \DeclareMathOperator{\name}{text}; environments with \newenvironment`,
    slots: { names: 'the names the request asks to define' },
  },
  {
    kind: 'plot',
    use: ['pgfplots'],
    how: String.raw`plots with \pgfplotsset{compat=1.18} and \begin{tikzpicture}\begin{axis}[xlabel=.., ylabel=.., legend pos=..]\addplot ...; bars with [ybar, symbolic x coords={..}, xtick=data]; 3D with \addplot3[surf]`,
    slots: { type: '"function", "data", "scatter", "bar" or "3d"', axisLabels: 'true', legend: 'true' },
  },
  {
    kind: 'columns',
    how: String.raw`columns: the twocolumn class option for a whole document in two; \begin{multicols}{n} (multicol) for a part, or for three. Inside multicols a float is figure* or has [H] (float), and a longtable cannot be in columns at all`,
    slots: { count: '2 or 3', wholeDocument: 'every page is in columns' },
  },
  { kind: 'equation-numbering', use: ['amsmath'], how: String.raw`equations numbered by section: \numberwithin{equation}{section}; (1a), (1b) with subequations`, slots: { bySection: 'numbers read 2.1, 2.2', sub: 'numbers read (1a), (1b)' } },
  {
    kind: 'bibliography-filter',
    how: String.raw`a bibliography split into groups: biblatex, \printbibliography[type=article, heading=subbibliography, title={Journal papers}] once per group (or keyword=..)`,
    slots: { by: '"type", "keyword" or "category"', groups: 'the groups the request separates' },
  },
  {
    kind: 'page-background',
    use: ['xcolor'],
    how: String.raw`page backgrounds: \pagecolor{..} for one colour; frames and watermarks with \AddToHook{shipout/background}{..} or a TikZ picture with [remember picture, overlay] from current page.north west to current page.south east`,
    slots: { color: 'the page colour', border: 'every page is framed', watermark: 'its text' },
  },
  {
    kind: 'per-page-counters',
    how: String.raw`a counter that restarts on every page: \MakePerPage{footnote} (perpage); a per-page count shown in the header needs a value saved at shipout`,
    slots: { counter: 'what restarts, e.g. "footnote"' },
  },
  { kind: 'spanning-float', how: String.raw`in two columns a float spans both with the starred environment, \begin{figure*} or \begin{table*}, at the top of a page`, slots: { what: '"figure" or "table"' } },
  {
    kind: 'text-decoration',
    how: String.raw`underline with \underline or \uline (ulem, breaks across lines), strike-out with \sout (ulem), highlight with \hl (soul) or \colorbox`,
    slots: { underline: 'true', strikeout: 'true', highlight: 'true' },
  },
  { kind: 'title-page', how: String.raw`a designed title page: \begin{titlepage} ... \end{titlepage}, its own page without a number; a logo with \includegraphics inside it`, slots: { logo: 'an image is on it' } },
  {
    kind: 'code-listing',
    use: ['listings'],
    how: String.raw`code with \begin{lstlisting}[language=..., numbers=left], styled with \lstset; inline code with \texttt or \lstinline; minted needs -shell-escape, avoid it`,
    slots: { language: 'the programming language', lineNumbers: 'true', highlighted: 'keywords are coloured' },
  },
  {
    kind: 'algorithm',
    how: String.raw`pseudocode: \begin{algorithm} with \caption, inside it \begin{algorithmic}[1] (algpseudocode) with \State, \If, \For. Never load algorithmic and algpseudocode together`,
    slots: { lineNumbers: 'true', caption: 'true' },
  },
  {
    kind: 'boxes',
    use: ['tcolorbox'],
    how: String.raw`framed or coloured boxes with \begin{tcolorbox}[colback=..,colframe=..,title=..]; enhanced, shadow or watermark options need \tcbuselibrary{skins}; framed equations with \boxed`,
    slots: { count: 'how many', title: 'boxes carry a title' },
  },
  {
    kind: 'matrix',
    use: ['amsmath'],
    how: String.raw`matrices: pmatrix (parentheses), bmatrix (brackets), vmatrix (bars); piecewise definitions with \begin{cases}`,
    slots: { delimiters: '"parentheses", "brackets" or "bars"', size: 'e.g. "3x3"', cases: 'a piecewise definition' },
  },
  { kind: 'units', use: ['siunitx'], how: String.raw`quantities with \qty{9.81}{\metre\per\second\squared}, numbers with \num{..}; columns aligned at the decimal point with the S column type, headers in braces`, slots: { alignedColumns: 'numbers align at the decimal point' } },
  {
    kind: 'spacing',
    how: String.raw`line spacing with setspace (\onehalfspacing, \doublespacing, \setstretch{1.3}); paragraphs with \setlength{\parindent}{0pt} and \setlength{\parskip}{..}`,
    slots: { lines: '"onehalf", "double" or a number', noIndent: 'true', betweenParagraphs: 'paragraphs are separated by space' },
  },
  { kind: 'rotated', how: String.raw`rotated floats with sidewaystable and sidewaysfigure (rotating), a landscape page with \begin{landscape} (pdflscape)`, slots: { what: '"table", "figure" or "page"' } },
  { kind: 'wrap-figure', use: ['wrapfig'], how: String.raw`text flowing around a figure: \begin{wrapfigure}{r}{0.4\textwidth}, not inside lists`, slots: { side: '"left" or "right"' } },
  {
    kind: 'language',
    how: String.raw`languages with babel: \usepackage[english,spanish]{babel}, the last one is the main one; a passage with \foreignlanguage{..}{..}`,
    slots: { name: 'the document language', others: 'other languages it mixes' },
  },
  { kind: 'margin-notes', how: String.raw`margin notes with \marginpar{..} or \marginnote{..} (marginnote), also around an \includegraphics; to-do notes with \todo{..} (todonotes)`, slots: { todo: 'they are to-do notes', figures: 'figures sit in the margin' } },
  { kind: 'page-x-of-y', use: ['lastpage'], how: String.raw`"Page X of Y": \thepage\ of \pageref{LastPage}`, slots: { where: '"header" or "footer"' } },
]

const knowledge = (/** @type {string|Knowledge} */ slot) => (typeof slot === 'string' ? { is: slot } : slot)

/**
 * The first n features as the planner prompt lists them.
 * @param {number} n
 */
export const describeFeatures = n =>
  FEATURES.slice(0, n)
    .map(f => `- ${f.kind}: ${f.is ? `${f.is}. Slots: ` : ''}${Object.entries(f.slots ?? {}).map(([name, slot]) => `${name} (${knowledge(slot).is})`).join(', ')}`)
    .join('\n')

/**
 * What the features of an order bring: how to build them, for the writer,
 * and the tasks they imply, for the decomposition. Kinds and slots that do
 * not exist bring nothing.
 *
 * @param {Array<Record<string, any>>} features
 */
export function expandFeatures(features) {
  const used = features.flatMap(f => {
    const def = FEATURES.find(d => d.kind === f.kind)
    return def ? [def, ...Object.entries(def.slots ?? {}).filter(([name]) => f[name] && f[name] !== 'false').map(([, slot]) => knowledge(slot))] : []
  })
  const packages = used.flatMap(k => k.use ?? []).map(p => /** @type {RegExpExecArray} */ (/^([^[]+)(?:\[(.*)\])?$/.exec(p)))
  return {
    how: [...new Set(used.flatMap(k => k.how ?? []))],
    tasks: [
      ...used.flatMap(k => k.options ?? []).map(o => ({ name: 'use-class-option', args: [o] })),
      ...packages.map(([, name, options]) => ({ name: 'use-package', args: [name, options ?? ''] })),
    ],
  }
}

/** How to build every feature and slot: for a writer that no planner gives features. */
export const allAdvice = () => [...new Set(FEATURES.flatMap(f => [f.how, ...Object.values(f.slots ?? {}).map(s => knowledge(s).how)]).filter(Boolean))]
