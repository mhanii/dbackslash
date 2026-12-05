#!/usr/bin/env node
// @ts-check

// Build the human-validation sheet for the judge-coded reactions.
//
// Draws a stratified sample of reaction turns (one CSV row per turn) WITHOUT
// showing the judge labels, so the human annotation stays independent. Also
// writes a guide with the category definitions and a context reference file
// with the full (untruncated) turns.
//
// Usage (from services/llm-agent):
//   node app/js/scripts/qualitative/sample.mjs [--size 30] [--seed 20260917]

import fs from 'node:fs'
import path from 'node:path'
import minimist from 'minimist'

import { ANALYSIS_DIR, ensureAnalysisDir, readJsonl, writeCsv } from './lib.mjs'
import { REACTIONS } from './prompts.mjs'

const argv = minimist(process.argv.slice(2), {
  default: { size: 30, seed: 20260917 },
})

const REACTIONS_FILE = path.join(ANALYSIS_DIR, 'reactions.jsonl')
const SHEET_FILE = path.join(ANALYSIS_DIR, 'validation_sheet.csv')
const GUIDE_FILE = path.join(ANALYSIS_DIR, 'validation_guide.md')
const CONTEXT_FILE = path.join(ANALYSIS_DIR, 'validation_context.md')

// Minimum number of turns per reaction category in the sample. Categories
// absent from the data are skipped; leftovers are filled proportionally.
const MIN_PER_CATEGORY = {
  refinamiento: 10,
  correccion: 10,
  nueva_tarea: 7,
  respuesta_aclaracion: 2,
  reintento: 1,
  positivo_explicito: 1,
}

// Deterministic PRNG (mulberry32) so the sample is reproducible from the seed.
function mulberry32(seed) {
  let a = seed >>> 0
  return function () {
    a |= 0
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function shuffle(items, rand) {
  const copy = items.slice()
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function truncate(text, max = 1200) {
  const s = text ?? ''
  return s.length <= max ? s : s.slice(0, max) + ' […]'
}

function main() {
  ensureAnalysisDir()
  const rand = mulberry32(Number(argv.seed))
  const size = Number(argv.size)
  const rows = readJsonl(REACTIONS_FILE)
  if (rows.length === 0) {
    throw new Error(`no reactions found in ${REACTIONS_FILE}`)
  }

  const byCategory = new Map()
  for (const row of rows) {
    if (!byCategory.has(row.reaction)) byCategory.set(row.reaction, [])
    byCategory.get(row.reaction).push(row)
  }

  const turnId = row => `${row.conversationId}:${row.messageIndex}`
  const picked = []
  const pickedIds = new Set()
  const pick = row => {
    if (pickedIds.has(turnId(row))) return false
    pickedIds.add(turnId(row))
    picked.push(row)
    return true
  }

  // Give each category its minimum, spreading across authors inside the
  // category so a single user does not dominate the validation sample.
  for (const category of REACTIONS) {
    const pool = byCategory.get(category) ?? []
    const want = Math.min(MIN_PER_CATEGORY[category] ?? 0, pool.length)
    if (want === 0) continue
    const byAuthor = new Map()
    for (const row of shuffle(pool, rand)) {
      if (!byAuthor.has(row.author)) byAuthor.set(row.author, [])
      byAuthor.get(row.author).push(row)
    }
    const authorPools = shuffle([...byAuthor.values()], rand)
    let i = 0
    while (picked.filter(r => r.reaction === category).length < want) {
      const authorPool = authorPools[i % authorPools.length]
      const row = authorPool.shift()
      if (row) pick(row)
      i++
      if (authorPools.every(p => p.length === 0)) break
    }
  }

  // Fill the rest proportionally across all remaining turns.
  for (const row of shuffle(rows, rand)) {
    if (picked.length >= size) break
    pick(row)
  }

  picked.sort((a, b) =>
    `${a.conversationId}:${a.messageIndex}`.localeCompare(
      `${b.conversationId}:${b.messageIndex}`
    )
  )

  const sheetRows = picked.map(row => ({
    turn_id: `${row.conversationId}:${row.messageIndex}`,
    conversation: row.conversationTitle,
    author: row.author,
    previous_user: truncate(row.previousUserText, 600),
    previous_assistant: truncate(row.previousAssistantText, 1200),
    user_turn: row.userText,
    label: '',
    notes: '',
  }))

  writeCsv(SHEET_FILE, sheetRows, [
    'turn_id',
    'conversation',
    'author',
    'previous_user',
    'previous_assistant',
    'user_turn',
    'label',
    'notes',
  ])

  const guide = `# Guía de etiquetado — validación humana (OP4b)

Rellena la columna \`label\` de \`validation_sheet.csv\` con **una** de estas
categorías para cada turno de usuario (columna \`user_turn\`). Usa el contexto
de las columnas \`previous_user\` y \`previous_assistant\` (el turno del asistente
inmediatamente anterior). No consultes ninguna etiqueta automática: se trata de
una anotación independiente.

${REACTION_DEFINITIONS_FOR_GUIDE}

## Cómo rellenar

- Escribe la categoría exacta (sin acentos distintos ni mayúsculas).
- Si dudas, elige la categoría que mejor describa la intención del usuario.
- La columna \`notes\` es opcional (dudas, casos límite).
- Los textos completos (sin truncar) están en \`validation_context.md\`,
  localizables por \`turn_id\`.
- Cuando termines, guarda el CSV y ejecuta:
  \`node app/js/scripts/qualitative/validate.mjs\`
`

  fs.writeFileSync(
    GUIDE_FILE,
    guide.replace(
      '${REACTION_DEFINITIONS_FOR_GUIDE}',
      REACTION_DEFINITIONS_FOR_GUIDE
    )
  )

  const contextLines = ['# Contexto completo por turno\n']
  for (const row of picked) {
    contextLines.push(`## ${row.conversationId}:${row.messageIndex}`)
    contextLines.push(`- Conversación: ${row.conversationTitle}`)
    contextLines.push(`- Autor: ${row.author}`)
    contextLines.push('\n### Turno de usuario anterior\n')
    contextLines.push(row.previousUserText || '(ninguno)')
    contextLines.push('\n### Respuesta del asistente (anterior)\n')
    contextLines.push(row.previousAssistantText || '(ninguna)')
    contextLines.push('\n### Turno de usuario a etiquetar\n')
    contextLines.push(row.userText)
    contextLines.push('\n---\n')
  }
  fs.writeFileSync(CONTEXT_FILE, contextLines.join('\n'))

  console.log(`wrote ${SHEET_FILE} (${picked.length} turns)`)
  console.log(`wrote ${GUIDE_FILE}`)
  console.log(`wrote ${CONTEXT_FILE}`)
  const counts = {}
  for (const row of picked) counts[row.reaction] = (counts[row.reaction] ?? 0) + 1
  console.log('sample by judge category:', counts)
  const authors = {}
  for (const row of picked) authors[row.author] = (authors[row.author] ?? 0) + 1
  console.log('sample by author:', authors)
}

const REACTION_DEFINITIONS_FOR_GUIDE = `## Categorías

- **refinamiento**: el usuario continúa o ajusta la misma tarea, pidiendo
  cambios incrementales (posición, tamaño, estilo, contenido adicional) sin
  indicar que el resultado anterior esté mal. Implica aceptación implícita.
- **correccion**: el usuario señala de forma explícita que el resultado
  anterior está mal, incompleto o no funcionó (p. ej. "sigue apareciendo…",
  "no está arreglado", "se sale de la diapositiva", "te has cargado…",
  "no compila").
- **reintento**: el usuario repite esencialmente la misma petición anterior sin
  aportar información nueva y sin quejarse explícitamente (p. ej. repetir
  "arregla los errores de compilación").
- **nueva_tarea**: el usuario pide algo no relacionado con la tarea anterior
  (cambio de tema o de objetivo).
- **respuesta_aclaracion**: el usuario responde a una pregunta de aclaración
  del asistente (el asistente termina su turno con una o varias preguntas y el
  usuario las contesta).
- **positivo_explicito**: el usuario agradece o elogia explícitamente el
  resultado (p. ej. "gracias", "perfecto", "genial", "muy bien").

## Reglas de desambiguación

- Ajustes de posición, tamaño, color o estilo son **refinamiento**, no
  **correccion**, salvo que el usuario diga explícitamente que algo está mal o
  no se ha conseguido.
- Si el usuario aporta un dato nuevo o una restricción nueva sobre la misma
  tarea, es **refinamiento**.
- Usa **reintento** solo si no hay queja explícita ni información nueva.
- Si el usuario responde a preguntas del asistente, es **respuesta_aclaracion**
  aunque además añada detalle.`

main()
