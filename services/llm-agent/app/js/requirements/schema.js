// @ts-check

import { z } from 'zod'

/**
 * Requirement tree (doc/htn-llm-research.md, phase C). Only nodes with a
 * `check` are leaves that get verified; a node without one is an instruction
 * for the agent, never scored. Inner nodes group leaves (e.g. "the table").
 */

export const CHECK_KINDS = /** @type {const} */ ([
  'source_contains',
  'source_regex',
  'package_loaded',
  'env_count',
  'table_dims',
  'compile_clean',
  'refs_resolved',
  'pdf_page_count',
  'pdf_text_on_page',
  'pdf_font',
  'pdf_text_position',
  'pdf_no_issue',
  'paragraph_count',
])

export const CheckSchema = z.object({
  kind: z.enum(CHECK_KINDS),
  params: z.record(z.string(), z.any()).default({}),
})

export const ScopeRefSchema = z.object({ path: z.string(), anchor: z.string() })

/** @type {z.ZodType<any>} */
export const RequirementSchema = z.lazy(() =>
  z.object({
    id: z.string(),
    text: z.string(),
    scope: ScopeRefSchema.nullable().optional(),
    property: z.object({ key: z.string(), value: z.string() }).optional(),
    check: CheckSchema.optional(),
    children: z.array(RequirementSchema).default([]),
  })
)

export const RequirementTreeSchema = z.object({
  requirements: z.array(RequirementSchema),
})

/**
 * Flatten a tree into its checkable leaves.
 *
 * @param {any[]} nodes
 * @returns {any[]}
 */
export function leaves(nodes) {
  const out = []
  for (const n of nodes ?? []) {
    if (n.check) out.push(n)
    out.push(...leaves(n.children))
  }
  return out
}
