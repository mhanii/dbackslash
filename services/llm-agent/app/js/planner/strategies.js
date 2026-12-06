// @ts-check

import { decompose, networkOf } from './htn.js'
import { featuresPrompt } from './features.js'

/**
 * Execution strategies for planned runs that skip the agent loop
 * (planner/direct.js). Both share the planner → executor contract of
 * planner/orders.js (work orders, one fill call, contract checks, targeted
 * repair); they differ only in what the planner may express, how a plan
 * becomes executable primitives, and whether failures get a symbolic repair:
 *
 *   orders  work orders only. The planner must name every implied region
 *           (preamble for packages, bibliography for entries); file
 *           removals run literally, renames also update references. Failed
 *           builds get the symbolic repair (packages the errors name,
 *           \usepackage after \begin{document}, option clashes).
 *   hybrid  orders' planning (the planner names every implied region,
 *           the preamble included) with htn's dependency fallback: after
 *           each write, code loads any package the new text needs that no
 *           order loaded. No task network, no feature domain.
 *   htn     work orders inside an HTN task network over
 *           planner/domain/latex.hddl: preconditions on the live project,
 *           deterministic primitives (packages, bibliography entries,
 *           reference updates, dependencies) and symbolic repair.
 *
 * @typedef {{ok: true, primitives: import('./htn.js').Primitive[]} | {ok: false, error: string}} Expansion
 * @typedef {{
 *   name: string,
 *   prompt: {code: string, implied: string, tasks: string, features?: string},
 *   expand: (p: {plan: any, bound: ReturnType<typeof import('./orders.js').bindOrders>, files: Array<{path: string, content: string}>, paths: Set<string>}) => Expansion,
 *   symbolicRepair: boolean,
 *   proactiveDeps: boolean,
 *   taskNetwork: boolean,
 *   features?: boolean,
 *   featureTier?: string,
 * }} Strategy
 */

/** Order id → is it a new file? */
const isNewOf = bound => id => !!bound.orders.find(o => o.id === id)?.isNew

/** Literal task → primitive mapping of the orders strategy. */
const PLAIN = {
  edit: 'write-region',
  'new-file': 'write-new-file',
  'rename-file': 'move-file',
  'remove-file': 'delete-file',
}

/** @type {Record<string, Strategy>} */
export const STRATEGIES = {
  orders: {
    name: 'orders',
    prompt: {
      code: 'file renames (with their references) and removals, packages a failed compile reports missing, compiling and checking',
      implied:
        'Include every region the change implies as its own order: the "preamble" when new commands need a package (booktabs for \\toprule, xcolor with the table option for \\rowcolor, graphicx, amsmath, hyperref...), the bibliography when a new reference is cited, the place a \\label is referenced, every reference to a renamed file.',
      tasks: `Tasks ("tasks"), executed by code before the executor runs:
- ["rename-file", "old.tex", "new.tex"]: rename a file and update every \\input/\\include/\\includegraphics/\\bibliography reference to it.
- ["remove-file", "old.tex"]: delete a file.
Every order is written by the executor; no other tasks exist.`,
    },
    expand: ({ plan, bound }) => {
      const primitives = []
      const seen = new Set()
      for (const call of networkOf(plan, isNewOf(bound))) {
        const name = PLAIN[call.name]
        if (!name)
          return {
            ok: false,
            error: `unknown task "${call.name}" (tasks: rename-file, remove-file)`,
          }
        const key = `${name} ${call.args.join(' ')}`
        if (seen.has(key)) continue
        seen.add(key)
        primitives.push({ name, args: call.args, via: [] })
        if (name === 'move-file') primitives.push({ name: 'update-references', args: call.args, via: [] })
      }
      return { ok: true, primitives }
    },
    symbolicRepair: true,
    proactiveDeps: false,
    taskNetwork: false,
  },

  htn: {
    name: 'htn',
    prompt: {
      code: 'packages, class options, bibliography entries, file operations and reference updates, compiling and checking',
      implied:
        'Name the regions whose text must be written; packages, bibliography entries and reference updates are tasks, not orders (do not write a preamble order only to load a package).',
      tasks: `Tasks ("tasks"), the ordered task network:
- ["edit", "w1"]: write the region of order w1 (orders without a task are edited anyway).
- ["new-file", "w2"]: create the file of order w2 (anchor "new") with the text the executor writes.
- ["use-package", "name"]: make a package available (options in "packageOptions", e.g. {"xcolor": "table"}). Packages the executor's new text needs are also added automatically.
- ["cite", "key", "w1"]: cite key in order w1's region; if the key is not in the bibliography, give its entry in "bibEntries" ({"key": "\\bibitem{key} ..."} for a thebibliography environment, or a BibTeX entry for a .bib file); a bibliography is created when the project has none: then give \\bibitem entries (a thebibliography at the end of the document) unless the request asks for BibTeX, a .bib file, a bibliography package (biblatex, natbib) or citation/bibliography styles. Do not write bibliography entries in an order.
- ["rename-file", "old.tex", "new.tex"]: rename and update every \\input/\\include/\\includegraphics/\\bibliography reference.
- ["remove-file", "old.tex"]: delete a file (refused while something still references it: edit that place too).
- ["use-class-option", "twoside"]: pass an option to \\documentclass.`,
      features: featuresPrompt(),
    },
    expand: ({ plan, bound, files, paths }) =>
      decompose(networkOf(plan, isNewOf(bound)), {
        files: Object.fromEntries(files.map(f => [f.path, f.content])),
        paths,
        regions: Object.fromEntries(bound.orders.map(o => [o.id, { path: o.path }])),
        root: files.find(f => /\\documentclass/.test(f.content))?.path ?? null,
        bibEntries: plan.bibEntries,
        packageOptions: plan.packageOptions,
      }),
    symbolicRepair: true,
    // packages the executor's text needs are guessed from it after every write
    proactiveDeps: true,
    taskNetwork: true,
    // orders carry typed document features (planner/features.js)
    features: true,
  },
}

// hybrid: orders, plus an ensure-dependencies after every write (see the top)
STRATEGIES.hybrid = {
  ...STRATEGIES.orders,
  name: 'hybrid',
  prompt: {
    ...STRATEGIES.orders.prompt,
    code: 'file renames (with their references) and removals, any package the new text needs that no order loads (a fallback: name the preamble yourself), packages a failed compile reports missing, compiling and checking',
  },
  expand: input => {
    const out = STRATEGIES.orders.expand(input)
    if (!out.ok) return out
    return {
      ok: true,
      primitives: out.primitives.flatMap(p =>
        p.name === 'write-region' || p.name === 'write-new-file' ? [p, { name: 'ensure-dependencies', args: [p.args[0]], via: [] }] : [p]
      ),
    }
  },
  proactiveDeps: true,
}

// The domain-size experiment (doc/htn-llm-research.md): htn with a larger
// feature vocabulary (planner/featureCatalog.js). Same pipeline otherwise.
for (const [name, tier] of [['htn-20', 'essential'], ['htn-50', 'extended'], ['htn-100', 'full']]) {
  STRATEGIES[name] = { ...STRATEGIES.htn, name, prompt: { ...STRATEGIES.htn.prompt, features: featuresPrompt(tier) }, featureTier: tier }
}
