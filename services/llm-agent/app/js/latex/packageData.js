// @ts-check

/**
 * Domain facts for the LaTeX editing domain: which package provides a
 * command or environment, and which packages/classes already load others.
 * Only unambiguous providers are listed: a wrong entry would insert a
 * package the document does not need, a missing one only means the compile
 * error goes to the LLM repair instead.
 */

/** @type {Array<{pkg: string, options?: string, commands?: string[], envs?: string[], test?: RegExp, providers?: string[]}>} */
export const REQUIREMENTS = [
  {
    pkg: 'booktabs',
    commands: ['toprule', 'midrule', 'bottomrule', 'cmidrule', 'addlinespace'],
  },
  {
    pkg: 'xcolor',
    options: 'table',
    commands: ['rowcolor', 'cellcolor', 'rowcolors'],
  },
  {
    pkg: 'xcolor',
    commands: ['textcolor', 'colorbox', 'fcolorbox', 'definecolor', 'pagecolor', 'color'],
    providers: ['color'],
  },
  {
    pkg: 'graphicx',
    commands: ['includegraphics', 'resizebox', 'scalebox', 'rotatebox'],
    providers: ['graphics'],
  },
  {
    pkg: 'hyperref',
    commands: ['href', 'hypersetup', 'nolinkurl', 'hyperlink', 'hypertarget'],
  },
  { pkg: 'url', commands: ['url'], providers: ['hyperref'] },
  { pkg: 'biblatex', commands: ['addbibresource', 'printbibliography', 'parencite', 'textcite'] },
  // not next to biblatex, which clashes with it (and has \citet only with its natbib option)
  { pkg: 'natbib', commands: ['citet', 'citep', 'citealt', 'citealp', 'citeauthor', 'citeyear'], providers: ['biblatex'] },
  { pkg: 'multirow', commands: ['multirow'] },
  { pkg: 'makecell', commands: ['makecell', 'thead'] },
  { pkg: 'siunitx', commands: ['SI', 'si', 'num', 'qty', 'unit', 'sisetup'] },
  {
    pkg: 'amsmath',
    commands: ['text', 'eqref', 'DeclareMathOperator', 'dfrac', 'tfrac', 'binom', 'operatorname', 'boldsymbol'],
    envs: [
      'align',
      'align*',
      'gather',
      'gather*',
      'multline',
      'multline*',
      'alignat',
      'flalign',
      'split',
      'cases',
      'pmatrix',
      'bmatrix',
      'vmatrix',
      'Vmatrix',
      'matrix',
      'smallmatrix',
    ],
    providers: ['mathtools'],
  },
  {
    pkg: 'amssymb',
    commands: ['mathbb', 'mathfrak', 'checkmark', 'varnothing', 'leqslant', 'geqslant'],
  },
  { pkg: 'mathrsfs', commands: ['mathscr'] },
  { pkg: 'bm', commands: ['bm'] },
  { pkg: 'cancel', commands: ['cancel', 'bcancel', 'xcancel'] },
  {
    pkg: 'caption',
    commands: ['captionsetup', 'captionof'],
    providers: ['subcaption'],
  },
  {
    pkg: 'subcaption',
    commands: ['subcaptionbox'],
    envs: ['subfigure', 'subtable'],
    providers: ['subfig'],
  },
  {
    pkg: 'fancyhdr',
    commands: ['fancyhead', 'fancyfoot', 'fancyhf', 'lhead', 'chead', 'rhead', 'lfoot', 'cfoot', 'rfoot'],
  },
  { pkg: 'lastpage', test: /\\pageref\*?\{LastPage\}/ },
  // a float placed exactly here: [H] is an option only the float package defines
  { pkg: 'float', test: /\\begin\{(?:figure|table)\*?\}\s*\[[^\]]*H/ },
  { pkg: 'cleveref', commands: ['cref', 'Cref', 'crefrange'] },
  { pkg: 'lipsum', commands: ['lipsum'] },
  { pkg: 'xspace', commands: ['xspace'] },
  { pkg: 'pifont', commands: ['ding'] },
  { pkg: 'csquotes', commands: ['enquote'] },
  { pkg: 'placeins', commands: ['FloatBarrier'] },
  {
    pkg: 'array',
    commands: ['newcolumntype', 'arraybackslash'],
    providers: ['tabularx', 'tabulary', 'longtable'],
  },
  {
    pkg: 'tikz',
    commands: ['tikz', 'usetikzlibrary'],
    envs: ['tikzpicture'],
    providers: ['pgfplots'],
  },
  {
    pkg: 'pgfplots',
    commands: ['pgfplotsset'],
    envs: ['axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis', 'polaraxis'],
  },
  { pkg: 'tabularx', envs: ['tabularx'] },
  { pkg: 'tabulary', envs: ['tabulary'] },
  { pkg: 'longtable', envs: ['longtable'] },
  { pkg: 'tabularray', envs: ['tblr', 'longtblr'] },
  { pkg: 'threeparttable', envs: ['threeparttable', 'tablenotes'] },
  {
    pkg: 'listings',
    commands: ['lstinline', 'lstset', 'lstinputlisting'],
    envs: ['lstlisting'],
  },
  { pkg: 'algpseudocode', envs: ['algorithmic'] },
  { pkg: 'algorithm', envs: ['algorithm'], providers: ['algorithm2e'] },
  { pkg: 'multicol', envs: ['multicols', 'multicols*'] },
  { pkg: 'wrapfig', envs: ['wrapfigure', 'wraptable'] },
  { pkg: 'pdflscape', envs: ['landscape'] },
  { pkg: 'adjustbox', envs: ['adjustbox'] },
  {
    pkg: 'setspace',
    commands: ['onehalfspacing', 'doublespacing', 'singlespacing', 'setstretch'],
    envs: ['spacing', 'singlespace', 'doublespace', 'onehalfspace'],
  },
  {
    pkg: 'enumitem',
    test: /\\begin\{(itemize|enumerate|description)\}\s*\[[^\]]*(label|leftmargin|itemsep|noitemsep|topsep|start)\b/,
    commands: ['setlist'],
  },
  { pkg: 'geometry', commands: ['newgeometry', 'restoregeometry'] },
]

/** Packages a class loads itself. */
export const CLASS_LOADS = {
  beamer: ['xcolor', 'hyperref', 'graphicx', 'amsmath', 'amssymb'],
}

/** Packages another package loads (so it counts as available). */
export const PACKAGE_LOADS = {
  tikz: ['xcolor', 'graphicx'],
  pgfplots: ['tikz', 'xcolor', 'graphicx'],
  mathtools: ['amsmath'],
  colortbl: ['color'],
  subcaption: ['caption'],
  tabularx: ['array'],
  longtable: [],
  amssymb: ['amsfonts'],
  algpseudocode: ['algorithmicx'],
}

/** Packages that must come after hyperref; everything else goes before it. */
export const AFTER_HYPERREF = new Set(['cleveref', 'hypcap', 'bookmark'])

/**
 * Class options a construct does nothing without, and the options that say
 * the document chose otherwise: then none is added.
 * @type {Array<{option: string, test: RegExp, unless: string[]}>}
 */
export const OPTION_REQUIREMENTS = [
  // fancyhdr: "\fancyhead's `E' option without twoside option is useless"
  { option: 'twoside', test: /\\fancy(?:head|foot|hf)\s*\[[^\]]*E/, unless: ['oneside'] },
]
