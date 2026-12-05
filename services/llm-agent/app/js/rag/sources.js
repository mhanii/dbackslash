// @ts-check

/**
 * Documentation corpora indexed for the `search_docs` tool.
 *
 * - `texinfo`: the unofficial LaTeX2e reference manual (one HTML file), one
 *   chunk per command/environment node (chunkLatex2e.js).
 * - `pdf`: CTAN package manuals, one chunk per outline section (chunkPdfDoc.js).
 *   Chosen from what the OP2b benchmark queries asked for most and where the
 *   residual errors were: tables, colour, captions, headers, lists, layout.
 *
 * @typedef {{ source: string, kind: 'texinfo' | 'pdf', url: string, stopAt?: RegExp | null }} DocSource
 * @type {DocSource[]}
 */
// mirror.ctan.org redirects to whichever mirror is closest, and some of them
// time out for fetch(); pin a fast one (override with CTAN_MIRROR).
export const CTAN_MIRROR = (
  process.env.CTAN_MIRROR || 'https://ftp.fau.de/ctan'
).replace(/\/$/, '')

export const SOURCES = [
  {
    source: 'latex2e',
    kind: 'texinfo',
    url: 'https://tug.org/texinfohtml/latex2e.html',
  },
  ...[
    'macros/latex/required/tools/longtable.pdf',
    'macros/latex/required/tools/tabularx.pdf',
    'macros/latex/required/tools/array.pdf',
    'macros/latex/required/amsmath/amsldoc.pdf',
    'macros/latex/required/graphics/grfguide.pdf',
    'macros/latex/contrib/xcolor/xcolor.pdf',
    'macros/latex/contrib/colortbl/colortbl.pdf',
    'macros/latex/contrib/booktabs/booktabs.pdf',
    'macros/latex/contrib/multirow/multirow.pdf',
    'macros/latex/contrib/caption/caption.pdf',
    'macros/latex/contrib/caption/subcaption.pdf',
    'macros/latex/contrib/enumitem/enumitem.pdf',
    'macros/latex/contrib/fancyhdr/fancyhdr.pdf',
    'macros/latex/contrib/geometry/geometry.pdf',
    'macros/latex/contrib/hyperref/doc/hyperref-doc.pdf',
    'macros/latex/contrib/float/float.pdf',
    'macros/latex/contrib/tocloft/tocloft.pdf',
    'macros/latex/contrib/titlesec/titlesec.pdf',
    'macros/latex/contrib/siunitx/siunitx.pdf',
    'macros/latex/contrib/natbib/natbib.pdf',
  ].map(path => ({
    // array.pdf has no "Implementation" heading; its code starts here.
    ...(path.endsWith('/array.pdf') && {
      stopAt: /^The construction of the preamble$/,
    }),
    source: /** @type {string} */ (path.split('/').pop())
      .replace(/(-doc)?\.pdf$/, '')
      .replace(/^amsldoc$/, 'amsmath')
      .replace(/^grfguide$/, 'graphicx'),
    kind: /** @type {'pdf'} */ ('pdf'),
    url: `${CTAN_MIRROR}/${path}`,
  })),
]
