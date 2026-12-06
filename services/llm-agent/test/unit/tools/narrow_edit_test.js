// @ts-check
import { expect } from 'chai'
import { emptyScope, grantRegion, narrowEdit } from '../../../app/js/tools/scope.js'

// Shapes of the out-of-scope rejections seen in htn-agent runs: an edit is in
// scope when the text it effectively changes lies in a region (or in the
// whitespace around one), whatever unchanged context it quotes.
const doc = '\\documentclass{article}\n\\usepackage{x}\n\\begin{document}\n\\end{document}'
const para = '\\documentclass{article}\n\\begin{document}\nFirst para.\n\nSecond para.\n\nThird para.\n\\end{document}'
/** @type {Array<[string, string, string, string, boolean]>} */
const cases = [
  [doc, 'body', '\\begin{document}\n\\end{document}', '\\begin{document}\n\n\\section*{A}\n\\end{document}', true],
  [doc, 'body', '\\begin{document}', '\\begin{document}\\section{A}', true],
  [doc, 'body', '\\begin{document}', '\\begin{document} x', true],
  [doc, 'body', '\\begin{document}\n\\end{document}', '\\begin{document}\n\\end{document}\n% after', false],
  [doc, 'body', '\\end{document}', '% gone', false],
  [doc, 'body', '\\usepackage{x}\n\\begin{document}', '\\usepackage{y}\n\\begin{document}\nA', false],
  [para, 'par:2', 'Second para.\n\nThird', 'Second para, longer.\n\n\nThird', true],
  [para, 'par:2', 'para.\n\nSecond', 'para.\n\n\n\nSecond', true],
  [para, 'par:2', 'Second para.\n\nThird para.', 'Second para.\n\nThird para!', false],
]

describe('tools/scope narrowEdit', function () {
  for (const [content, anchor, oldText, newText, allowed] of cases) {
    it(`${allowed ? 'allows' : 'rejects'} ${JSON.stringify(oldText)} -> ${JSON.stringify(newText)} in ${anchor}`, function () {
      const scope = emptyScope()
      grantRegion(scope, 'main.tex', content, anchor)
      const got = narrowEdit(scope, 'main.tex', content, oldText, newText)
      expect(!!got).to.equal(allowed)
      if (got) {
        const after = content.slice(0, got.pos) + got.newText + content.slice(got.pos + got.oldText.length)
        expect(after).to.equal(content.replace(oldText, newText))
      }
    })
  }
})
