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
    commands: ['toprule', 'midrule', 'bottomrule', 'cmidrule', 'specialrule', 'addlinespace'],
  },
  {
    pkg: 'xcolor',
    options: 'table',
    commands: ['rowcolor', 'cellcolor', 'rowcolors', 'columncolor'],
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
    commands: ['href', 'hyperref', 'hypersetup', 'nolinkurl', 'hyperlink', 'hypertarget'],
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
    commands: ['mathbb', 'mathfrak', 'checkmark', 'varnothing', 'leqslant', 'geqslant', 'square'],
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
  { pkg: 'datetime', commands: ['currenttime'] },
  { pkg: 'xspace', commands: ['xspace'] },
  { pkg: 'pifont', commands: ['ding'] },
  { pkg: 'csquotes', commands: ['enquote'] },
  { pkg: 'placeins', commands: ['FloatBarrier'] },
  {
    pkg: 'array',
    commands: ['newcolumntype', 'arraybackslash'],
    // a column with >{..}, <{..}, m{..} or b{..}, also in *{n}{..}
    test: /\\begin\{(?:tabular\*\}\s*\{[^{}]*|tabular|longtable|array)\}\s*(?:\[[^\]]*\]\s*)?\{(?:[^{}]|\*\{\d+\}\{|\{(?:[^{}]|\{(?:[^{}]|\{[^{}]*\})*\})*\})*?[><mb]\{/,
  },
  {
    pkg: 'tikz',
    commands: ['tikz', 'usetikzlibrary'],
    envs: ['tikzpicture'],
  },
  {
    pkg: 'pgfplots',
    commands: ['pgfplotsset'],
    envs: ['axis', 'semilogxaxis', 'semilogyaxis', 'loglogaxis', 'polaraxis'],
  },
  { pkg: 'tabularx', envs: ['tabularx'] },
  { pkg: 'tabulary', envs: ['tabulary'] },
  { pkg: 'longtable', envs: ['longtable'] },
  { pkg: 'xltabular', envs: ['xltabular'] },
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

/**
 * Packages a class loads itself, of those in REQUIREMENTS. Read from the log of
 * a document with only that class (TeX Live 2022), like PACKAGE_LOADS.
 */
export const CLASS_LOADS = {
  acmart: ['booktabs', 'xcolor', 'graphicx', 'hyperref', 'url', 'natbib', 'amsmath', 'caption', 'fancyhdr', 'float', 'setspace', 'geometry'],
  amsart: ['amsmath'],
  beamer: ['xcolor', 'graphicx', 'hyperref', 'url', 'amsmath', 'amssymb', 'geometry'],
  elsarticle: ['graphicx', 'natbib'],
  llncs: ['multicol'],
  memoir: ['array', 'tabularx'],
  moderncv: ['xcolor', 'graphicx', 'hyperref', 'url', 'fancyhdr', 'array'],
  'revtex4-2': ['url', 'natbib'],
  tikzposter: ['xcolor', 'graphicx', 'tikz', 'geometry'],
  'tufte-handout': ['xcolor', 'hyperref', 'url', 'natbib', 'fancyhdr', 'placeins', 'multicol', 'setspace', 'geometry'],
}

/**
 * Packages another package loads (so it counts as available): loading one again
 * with other options is an error. 'name[option]': only with that option.
 */
export const PACKAGE_LOADS = {
  adjustbox: ['graphicx'],
  algorithm2e: ['xspace'],
  algpseudocode: ['algorithmicx'],
  amssymb: ['amsfonts'],
  biblatex: ['url'],
  bookmark: ['hyperref', 'url'],
  cellspace: ['array'],
  chemfig: ['xcolor', 'graphicx', 'tikz'],
  circuitikz: ['xcolor', 'graphicx', 'tikz'],
  colortbl: ['color', 'array'],
  ctable: ['booktabs', 'xcolor', 'graphicx', 'array', 'tabularx'],
  diagbox: ['array'],
  empheq: ['graphicx', 'amsmath'],
  'eso-pic': ['xcolor'],
  forest: ['xcolor', 'graphicx', 'tikz'],
  glossaries: ['amsmath', 'longtable'],
  'hf-tikz': ['xcolor', 'graphicx', 'tikz'],
  hyperref: ['url'],
  imakeidx: ['multicol'],
  ltablex: ['array', 'tabularx', 'longtable'],
  makecell: ['array'],
  mathtools: ['amsmath', 'graphicx'],
  menukeys: ['xcolor', 'graphicx', 'tikz', 'adjustbox'],
  mhchem: ['amsmath'],
  minted: ['xcolor', 'float'],
  mwe: ['graphicx', 'lipsum', 'xspace'],
  newtxmath: ['amsmath'],
  nicematrix: ['xcolor', 'graphicx', 'amsmath', 'array'],
  pdfpages: ['xcolor', 'graphicx', 'pdflscape'],
  pgf: ['xcolor', 'graphicx'],
  'pgf-pie': ['xcolor', 'graphicx', 'tikz'],
  pgfgantt: ['xcolor', 'graphicx', 'tikz'],
  pgfplots: ['xcolor', 'graphicx', 'tikz'],
  pgfplotstable: ['xcolor', 'graphicx', 'array', 'tikz', 'pgfplots'],
  physics: ['amsmath'],
  rotating: ['graphicx'],
  siunitx: ['array'],
  smartdiagram: ['xcolor', 'graphicx', 'tikz'],
  standalone: ['graphicx', 'adjustbox'],
  subcaption: ['caption'],
  subfig: ['caption'],
  svg: ['xcolor', 'graphicx'],
  tabu: ['array'],
  tabularx: ['array'],
  tabulary: ['array'],
  tcolorbox: ['xcolor', 'graphicx'],
  'tcolorbox[all]': ['hyperref', 'url', 'amsmath', 'float', 'tikz', 'listings'],
  'tcolorbox[many]': ['amsmath', 'tikz'],
  'tcolorbox[most]': ['amsmath', 'tikz', 'listings'],
  'tcolorbox[skins]': ['tikz'],
  tikz: ['xcolor', 'graphicx'],
  'tikz-3dplot': ['xcolor', 'graphicx'],
  'tikz-cd': ['xcolor', 'graphicx', 'tikz'],
  'tikz-network': ['xcolor', 'graphicx', 'amsmath', 'tikz'],
  tikzpagenodes: ['xcolor', 'graphicx', 'tikz'],
  'tkz-euclide': ['xcolor', 'graphicx', 'tikz'],
  todonotes: ['xcolor', 'graphicx', 'tikz'],
  'xcolor[table]': ['array'],
  xltabular: ['array', 'tabularx', 'longtable'],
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
