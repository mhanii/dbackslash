// @ts-check

import { callJson } from '../planner/llmJson.js'
import { RequirementTreeSchema } from './schema.js'

const SYSTEM = `You turn a LaTeX editing or writing request into a tree of HARD, machine-checkable requirements. You never judge quality: only facts a program can verify in the source, the compile log or the PDF.

Each node: {"id": "r1", "text": "short statement", "scope": {"path": "main.tex", "anchor": "par:2"} or null, "property": {"key": "font", "value": "Calibri"} (only for style properties that could conflict: font, font_size, color, alignment, placement, columns, numbering), "check": {"kind": "...", "params": {...}}, "children": [...]}.
A node WITHOUT "check" is only a group or an instruction; it is never scored. Omit requirements that cannot be checked (tone, clarity, "more detailed").

Check kinds and params:
- source_contains {text, absent?: true, path?, anchor?}: literal text present (or absent) in the source
- source_regex {pattern, flags?, absent?: true, path?, anchor?}: JavaScript regex over the source
- package_loaded {name}
- env_count {name, min?, max?, equals?}: number of \\begin{name}
- table_dims {rows, cols, index?}: rows = data rows (a header row is tolerated), index = 1-based table
- compile_clean {}: compiles with zero errors
- refs_resolved {}: no undefined references or citations
- pdf_page_count {min?, max?, equals?}
- pdf_text_on_page {text, page?}
- pdf_font {family}: a font family is used in the PDF (Calibri, Arial, Times New Roman, ...)
- pdf_text_position {text, position: "top"|"middle"|"bottom", page?}
- pdf_no_issue {issue, page?}: issue one of overflow, image_overflow, stranded_heading, lines_before_heading, float_after_reference, overfull_box, missing_file, undefined_reference, empty_page

Rules: a requirement that something must NOT appear ("no horizontal rules", "without page numbers") MUST set "absent": true on its source_contains/source_regex check, and the pattern must match the forbidden thing; one fact per leaf; prefer source checks when the source alone decides; always include compile_clean once; use anchors only from the listing; do not invent requirements the user did not state, except compile_clean and refs_resolved.
Reply with ONLY {"requirements": [...]}.`

/**
 * @param {{ model: any, request: string, anchors: string, temperature?: number, abortSignal?: AbortSignal, generate?: any }} opts
 */
export async function extractRequirements({ model, request, anchors, temperature, abortSignal, generate }) {
  return callJson({
    model,
    system: SYSTEM,
    prompt: `Request:\n${request}\n\nAnchors of the current files:\n${anchors || '(empty project)'}`,
    schema: RequirementTreeSchema,
    temperature,
    abortSignal,
    generate,
  })
}
