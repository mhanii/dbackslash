// @ts-check

// What every LaTeX writer is told, an HTN writer (planner/writer.js) or an agent
// (agents/registry.js): one text, so that the arms of a comparison know the same.

export const LATEX_WAY = String.raw`Build what the request names the way LaTeX builds it, never with text that only looks like it: a caption is a \caption (or \captionof) with a \label, something numbered is numbered by a LaTeX counter, a reference to a row, an item or a step points at its own \label, an appendix starts with \appendix, and a table of contents or a list of figures or tables has entries to list. A table or figure of a document has a caption and a label unless the request says otherwise.`

export const FIT_WIDTH = String.raw`Everything must fit the text width: a table's column widths plus 2\tabcolsep per column add up to at most \linewidth, and a column with more than a few words per cell is one that wraps (p or X), never l, c or r. A column that wraps is wide enough for its longest word, the header's too, and is left-aligned (>{\raggedright\arraybackslash}p{..}): justified text in a narrow column has ugly gaps. \linewidth is the width of the innermost minipage, subfigure or p{..} cell, and inside a minipage or subfigure so is \textwidth: content that fills the box is \linewidth wide, not a fraction of the page again.`
