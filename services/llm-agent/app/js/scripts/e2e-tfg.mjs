#!/usr/bin/env node
// @ts-check

/**
 * A student writes a ~50-page TFG from scratch over 8 chat turns, one
 * sub-objective per turn, in one project and one conversation. After each
 * turn the student accepts every tracked change and sends the next prompt.
 *
 * Two scripts of the same TFG:
 *   detailed   every prompt states exactly what to write (with gold checks)
 *   ambiguous  short, vague prompts for the same sub-objectives
 *
 * Every (agent, script) sequence runs in parallel. After each turn it records
 * compile status, pages, words, structure counts, pdf_facts issues, tokens,
 * cost and wall time; the final sources are saved for side-by-side reading.
 *
 * Run inside the llm-agent container (full dev stack up):
 *   docker compose exec llm-agent node app/js/scripts/e2e-tfg.mjs \
 *     [--agents default,orders,htn] [--scripts detailed,ambiguous] [--turns 8]
 */

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import minimist from 'minimist'
import Settings from '@overleaf/settings'
import { ObjectId, mongoClient } from '../mongodb.js'
import { createRun, getStepsForRunInProject } from '../AgentStore.js'
import { run as runAgent } from '../AgentManager.js'
import { pdfFacts } from '../tools/pdf_facts.js'
import { compileAndCheck } from '../tools/compile_and_check.js'

const argv = minimist(process.argv.slice(2), {
  string: ['agents', 'scripts', 'model'],
  default: { agents: 'default,orders,htn', scripts: 'detailed,ambiguous', turns: 8 },
})

const SEED = String.raw`\documentclass[12pt,a4paper]{report}
\usepackage[utf8]{inputenc}
\usepackage[T1]{fontenc}
\usepackage[spanish]{babel}
\title{Detección de anomalías en el consumo eléctrico doméstico mediante autoencoders}
\author{Estudiante de Grado}
\date{Curso 2025--2026}
\begin{document}
\maketitle
% Aquí va el TFG.
\end{document}
`

const TOPIC = 'detección de anomalías en series temporales de consumo eléctrico doméstico con autoencoders'

/** @typedef {{id: string, prompt: string, gold?: Record<string, (all: string, files: Record<string,string>) => boolean>}} Turn */

/** @type {Turn[]} */
const DETAILED = [
  {
    id: 'estructura-intro',
    prompt: `Estoy empezando mi TFG sobre ${TOPIC}. El documento debe acabar teniendo unas 50 páginas. En este paso:
1. Organiza el proyecto: cada capítulo en su propio fichero dentro de la carpeta capitulos/ (capitulos/introduccion.tex, etc.), incluido desde main.tex con \\include. Deja main.tex limpio.
2. Añade antes del primer capítulo un resumen en español (entorno abstract, unas 250 palabras) y un abstract en inglés, seguidos del índice (\\tableofcontents).
3. Crea la bibliografía en un fichero referencias.bib usando BibTeX (\\bibliographystyle{plain} y \\bibliography{referencias}), con al menos 3 entradas reales sobre detección de anomalías y autoencoders, citadas en la introducción.
4. Escribe el capítulo 1 "Introducción" (unas 5 páginas) con las secciones: "Motivación", "Objetivos" (una lista enumerate con exactamente 4 objetivos específicos), "Contribuciones" y "Estructura de la memoria" (un párrafo por cada capítulo previsto: Estado del arte, Fundamentos teóricos, Metodología, Experimentos y resultados, Planificación y presupuesto, Conclusiones).
Todo debe compilar sin errores.`,
    gold: {
      'capitulos/introduccion.tex': (_, f) => Object.keys(f).some(p => /^capitulos\/introduccion\.tex$/.test(p)),
      '\\include': (_, f) => /\\include\{capitulos\/introduccion\}/.test(f['main.tex'] ?? ''),
      'abstract es+en': a => (a.match(/\\begin\{abstract\}/g) ?? []).length >= 2,
      tableofcontents: a => a.includes('\\tableofcontents'),
      'referencias.bib >=3': (_, f) => (f['referencias.bib']?.match(/@\w+\s*\{/g) ?? []).length >= 3,
      '4 objetivos': a => /\\section\{Objetivos\}[\s\S]*?\\begin\{enumerate\}([\s\S]*?)\\end\{enumerate\}/.exec(a)?.[1].match(/\\item/g)?.length === 4,
    },
  },
  {
    id: 'estado-arte',
    prompt: `Ahora escribe el capítulo 2 "Estado del arte" en capitulos/estado_arte.tex (unas 8 páginas), incluido después de la introducción. Secciones:
1. "Series temporales y tipos de anomalías": define anomalías puntuales, contextuales y colectivas, con un ejemplo de consumo eléctrico para cada una.
2. "Métodos estadísticos clásicos": ARIMA (incluye su ecuación en un entorno equation numerado con \\label{eq:arima}) y el método z-score.
3. "Métodos de aprendizaje automático": Isolation Forest y Local Outlier Factor.
4. "Métodos de aprendizaje profundo": autoencoders, LSTM autoencoders y autoencoders variacionales.
5. "Comparativa": una tabla (entorno table con \\caption y \\label{tab:comparativa}) que compare los 7 métodos anteriores en las columnas Supervisión, Captura temporal, Coste computacional e Interpretabilidad, usando booktabs. Refiérete a ella en el texto con \\ref.
Añade al menos 8 entradas nuevas reales en referencias.bib (Box y Jenkins, Liu et al. 2008 para Isolation Forest, Breunig et al. 2000 para LOF, Hinton y Salakhutdinov 2006, Malhotra et al. 2016, Kingma y Welling 2014, Chandola et al. 2009, Hochreiter y Schmidhuber 1997) y cítalas donde corresponda.`,
    gold: {
      'capitulos/estado_arte.tex': (_, f) => 'capitulos/estado_arte.tex' in f,
      'eq:arima': a => /\\label\{eq:arima\}/.test(a),
      'tab:comparativa': a => /\\label\{tab:comparativa\}/.test(a) && /\\ref\{tab:comparativa\}/.test(a),
      booktabs: a => /\\usepackage(\[[^\]]*\])?\{[^}]*booktabs/.test(a) && a.includes('\\toprule'),
      'bib >=11': (_, f) => (f['referencias.bib']?.match(/@\w+\s*\{/g) ?? []).length >= 11,
    },
  },
  {
    id: 'fundamentos',
    prompt: `Escribe el capítulo 3 "Fundamentos teóricos" en capitulos/fundamentos.tex (unas 6 páginas), después del estado del arte:
1. "Redes neuronales": neurona artificial, funciones de activación (sigmoide, tanh, ReLU, cada una en su ecuación numerada), retropropagación.
2. "Autoencoders": codificador $f_\\theta$ y decodificador $g_\\phi$, función de pérdida MSE como ecuación numerada con \\label{eq:mse}, y un diagrama TikZ (figure con \\caption y \\label{fig:autoencoder}) que muestre las capas de entrada, codificador, espacio latente, decodificador y salida.
3. "Redes LSTM": las ecuaciones de las puertas de olvido, entrada y salida y del estado de celda, en un entorno align numerado.
4. "Selección del umbral": umbral por percentil y umbral $\\mu + k\\sigma$ sobre el error de reconstrucción, ecuación con \\label{eq:umbral}.
Usa amsmath y referencia las ecuaciones con \\eqref.`,
    gold: {
      'capitulos/fundamentos.tex': (_, f) => 'capitulos/fundamentos.tex' in f,
      'fig:autoencoder tikz': a => /\\label\{fig:autoencoder\}/.test(a) && a.includes('\\begin{tikzpicture}'),
      'eq:mse + eq:umbral': a => /\\label\{eq:mse\}/.test(a) && /\\label\{eq:umbral\}/.test(a),
      'align LSTM': a => a.includes('\\begin{align}'),
      eqref: a => a.includes('\\eqref{'),
    },
  },
  {
    id: 'metodologia',
    prompt: `Escribe el capítulo 4 "Metodología" en capitulos/metodologia.tex (unas 7 páginas):
1. "Conjunto de datos": el dataset UCI "Individual Household Electric Power Consumption" (2.075.259 medidas por minuto entre diciembre de 2006 y noviembre de 2010, 9 atributos). Incluye una tabla con \\label{tab:dataset} que describa los 9 atributos (nombre, unidad, descripción).
2. "Preprocesado": tratamiento de valores faltantes (1,25 %), remuestreo horario, normalización min-max y ventanas deslizantes de 24 horas. Incluye un diagrama de flujo TikZ del pipeline con \\label{fig:pipeline}.
3. "Inyección de anomalías": cómo se generan anomalías sintéticas (picos, caídas y desplazamientos de nivel) en el 2 % de las ventanas de test.
4. "Algoritmo de detección": el procedimiento completo en pseudocódigo con el paquete algorithm2e (\\label{alg:deteccion}).
5. "Métricas de evaluación": precisión, exhaustividad, F1 y AUC-ROC, cada una en una ecuación.`,
    gold: {
      'capitulos/metodologia.tex': (_, f) => 'capitulos/metodologia.tex' in f,
      'tab:dataset': a => /\\label\{tab:dataset\}/.test(a),
      'fig:pipeline tikz': a => /\\label\{fig:pipeline\}/.test(a),
      algorithm2e: a => /\\usepackage(\[[^\]]*\])?\{algorithm2e\}/.test(a) && /\\label\{alg:deteccion\}/.test(a),
      '2.075.259': a => a.includes('2.075.259'),
    },
  },
  {
    id: 'resultados',
    prompt: `Escribe el capítulo 5 "Experimentos y resultados" en capitulos/resultados.tex (unas 8 páginas):
1. "Configuración experimental": tabla de hiperparámetros (\\label{tab:hiperparametros}): ventana 24, dimensión latente 8, Adam con tasa 0,001, 100 épocas, batch 64, umbral percentil 99.
2. "Resultados": tabla \\label{tab:resultados} con precisión, exhaustividad y F1 de estos métodos exactamente: z-score 0,61/0,54/0,57; Isolation Forest 0,72/0,66/0,69; LOF 0,69/0,63/0,66; Autoencoder 0,84/0,79/0,81; LSTM-AE 0,89/0,85/0,87. Destaca en negrita la mejor fila.
3. Un gráfico de barras con pgfplots (\\label{fig:f1}) del F1 de cada método.
4. Un gráfico de líneas con pgfplots (\\label{fig:error}) del error de reconstrucción a lo largo de 7 días (puedes usar datos ilustrativos con coordinates) con una línea horizontal del umbral y dos anomalías marcadas.
5. "Discusión": analiza por qué LSTM-AE gana, los falsos positivos en festivos y las limitaciones. Refiérete a todas las tablas y figuras con \\ref.`,
    gold: {
      'capitulos/resultados.tex': (_, f) => 'capitulos/resultados.tex' in f,
      'tab:resultados con 0,87': a => /\\label\{tab:resultados\}/.test(a) && /0[,.]87/.test(a),
      'fig:f1 + fig:error pgfplots': a => /\\label\{fig:f1\}/.test(a) && /\\label\{fig:error\}/.test(a) && a.includes('\\begin{axis}'),
      'tab:hiperparametros': a => /\\label\{tab:hiperparametros\}/.test(a),
      'refs used': a => ['tab:resultados', 'fig:f1', 'fig:error'].every(l => a.includes(`\\ref{${l}}`)),
    },
  },
  {
    id: 'planificacion',
    prompt: `Escribe el capítulo 6 "Planificación y presupuesto" en capitulos/planificacion.tex (unas 5 páginas):
1. "Metodología de trabajo": desarrollo iterativo en 5 fases (revisión bibliográfica, preparación de datos, implementación, experimentación, redacción).
2. "Planificación temporal": un diagrama de Gantt con el paquete pgfgantt (\\label{fig:gantt}) de septiembre de 2025 a junio de 2026 con las 5 fases y 3 hitos.
3. "Presupuesto": tabla \\label{tab:presupuesto} con personal (300 horas a 25 €/h), equipo (portátil 1.200 € amortizado a 4 años, uso 10 meses), software (0 €, todo libre) y costes indirectos (15 %), con el total calculado correctamente.
4. "Análisis de riesgos": tabla \\label{tab:riesgos} con 5 riesgos, su probabilidad, impacto y plan de mitigación.`,
    gold: {
      'capitulos/planificacion.tex': (_, f) => 'capitulos/planificacion.tex' in f,
      pgfgantt: a => /\\usepackage(\[[^\]]*\])?\{pgfgantt\}/.test(a) && /\\label\{fig:gantt\}/.test(a),
      'tab:presupuesto 7500': a => /\\label\{tab:presupuesto\}/.test(a) && /7[.\s]?500/.test(a),
      'tab:riesgos': a => /\\label\{tab:riesgos\}/.test(a),
    },
  },
  {
    id: 'conclusiones-anexos',
    prompt: `Escribe el capítulo 7 "Conclusiones y trabajo futuro" en capitulos/conclusiones.tex (unas 3 páginas): una sección que revise cada uno de los 4 objetivos de la introducción diciendo cómo se ha cumplido, una de conclusiones generales y una de trabajo futuro con al menos 4 líneas.
Después añade apéndices (\\appendix) en anexos/codigo.tex y anexos/resultados_extra.tex (unas 6 páginas en total):
- Anexo A "Código fuente": el modelo LSTM-AE en Python (PyTorch, unas 60 líneas) y el entrenamiento, con el paquete listings, resaltado de sintaxis y números de línea.
- Anexo B "Resultados adicionales": una tabla con F1 por mes de test (12 filas) y una tabla con el efecto de la dimensión latente (4, 8, 16, 32).`,
    gold: {
      'capitulos/conclusiones.tex': (_, f) => 'capitulos/conclusiones.tex' in f,
      '\\appendix': (_, f) => (f['main.tex'] ?? '').includes('\\appendix'),
      'anexos/*.tex': (_, f) => 'anexos/codigo.tex' in f && 'anexos/resultados_extra.tex' in f,
      listings: a => /\\usepackage(\[[^\]]*\])?\{listings\}/.test(a) && /\\begin\{lstlisting\}|\\lstinputlisting/.test(a),
    },
  },
  {
    id: 'revision-final',
    prompt: `Revisión final antes de entregar:
1. Añade el índice de figuras y el índice de tablas después del índice general.
2. Añade una lista de acrónimos (ARIMA, LOF, AE, LSTM, VAE, MSE, AUC, ROC, F1, UCI) como capítulo sin numerar antes de la introducción.
3. Añade una página de agradecimientos sin numerar después del abstract.
4. Asegúrate de que todas las referencias cruzadas y citas se resuelven, de que no hay cajas sobrellenas (overfull) y de que no hay errores de compilación.
5. El documento final debe tener al menos 50 páginas; si no llega, amplía los capítulos con contenido sustancial (no relleno).`,
    gold: {
      listoffigures: a => a.includes('\\listoffigures') && a.includes('\\listoftables'),
      acronimos: a => /Acr[oó]nimos/i.test(a) && a.includes('ARIMA') && a.includes('LOF'),
      agradecimientos: a => /Agradecimientos/i.test(a),
    },
  },
]

/** @type {Turn[]} */
const AMBIGUOUS = [
  { id: 'estructura-intro', prompt: `Hola, tengo que hacer el TFG sobre ${TOPIC}. ¿Me montas la estructura y la introducción?` },
  { id: 'estado-arte', prompt: 'Ahora el estado del arte.' },
  { id: 'fundamentos', prompt: 'Pon la parte teórica, con algo de matemáticas.' },
  { id: 'metodologia', prompt: 'Sigue con la metodología, el dataset y eso.' },
  { id: 'resultados', prompt: 'Pon los resultados con algunas gráficas.' },
  { id: 'planificacion', prompt: 'Me falta la planificación y el presupuesto.' },
  { id: 'conclusiones-anexos', prompt: 'Conclusiones y anexos.' },
  { id: 'revision-final', prompt: 'Revísalo todo y déjalo listo para entregar, tiene que tener unas 50 páginas.' },
]

const SCRIPTS = { detailed: DETAILED, ambiguous: AMBIGUOUS }

// ── web / document-updater helpers ──

const auth = () => 'Basic ' + Buffer.from(`${Settings.httpAuthUser}:${Settings.httpAuthPass}`).toString('base64')

async function web(method, p, body) {
  const res = await fetch(`${Settings.apis.web.url}${p}`, {
    method,
    headers: { Authorization: auth(), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  })
  if (!res.ok) throw new Error(`${method} ${p} failed with HTTP ${res.status}`)
  return await res.json().catch(() => null)
}

async function getDoc(projectId, docId) {
  const res = await fetch(`${Settings.apis.documentUpdater.url}/project/${projectId}/doc/${docId}`, { signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`getDoc ${docId}: HTTP ${res.status}`)
  return await res.json()
}

/** The student clicks "accept all" on every tracked change. */
async function acceptAll(projectId, userId, context) {
  let n = 0
  for (const f of context.files) {
    if (!('docId' in f)) continue
    const doc = await getDoc(projectId, f.docId)
    const changeIds = (doc.ranges?.changes ?? []).map(c => c.id).filter(Boolean)
    if (!changeIds.length) continue
    await web('POST', `/internal/project/${projectId}/agent/accept-changes`, { docId: f.docId, changeIds, userId })
    n += changeIds.length
  }
  return n
}

async function readFiles(projectId, context) {
  /** @type {Record<string, string>} */
  const out = {}
  for (const f of context.files) {
    if (!('docId' in f)) continue
    out[f.path] = ((await getDoc(projectId, f.docId)).lines ?? []).join('\n')
  }
  return out
}

/** Rough count of prose words: source minus commands, math and comments. */
function proseWords(src) {
  const text = src
    .replace(/%.*$/gm, '')
    .replace(/\\begin\{(tikzpicture|axis|lstlisting|tabular|align|equation|ganttchart)\}[\s\S]*?\\end\{\1\}/g, ' ')
    .replace(/\$[^$]*\$/g, ' ')
    .replace(/\\[a-zA-Z@]+\*?(\[[^\]]*\])?/g, ' ')
    .replace(/[{}\\&_^~]/g, ' ')
  return (text.match(/[A-Za-zÁÉÍÓÚáéíóúÑñü]{2,}/g) ?? []).length
}

const count = (s, re) => (s.match(re) ?? []).length

// ── one student, one agent ──

async function sequence({ agentName, scriptName, userId, outDir, turns }) {
  const tag = `${scriptName}/${agentName}`
  const { projectId } = await web('POST', '/internal/agent/create-project', {
    userId,
    projectName: `tfg-${scriptName}-${agentName}-${Date.now().toString(36)}`,
    docLines: SEED.split('\n'),
  })
  const conversationId = new ObjectId().toHexString()
  /** @type {import('../types.js').ChatHistoryMessage[]} */
  const history = []
  const rows = []
  const script = SCRIPTS[scriptName].slice(0, turns)

  for (const [i, turn] of script.entries()) {
    const context = await web('GET', `/internal/project/${projectId}/agent/context`)
    const mainDoc = context.files.find(f => f.path === 'main.tex')
    /** @type {import('../types.js').AgentInput} */
    const input = {
      projectId,
      userId,
      conversationId,
      userMessage: turn.prompt,
      context,
      currentFile: { path: 'main.tex', docId: mainDoc.docId },
      chatHistory: [...history],
      agentName,
    }
    const started = Date.now()
    const runId = await createRun(projectId, input)
    await runAgent(runId, input, new Date(), { agentName, model: argv.model, temperature: 0 })
    const wallMs = Date.now() - started
    const runDoc = await getStepsForRunInProject(projectId, runId)
    const steps = runDoc?.steps ?? []
    const reply = String(runDoc?.output?.text ?? runDoc?.output?.content ?? '')

    // the student reads the reply, accepts everything, continues
    const after = await web('GET', `/internal/project/${projectId}/agent/context`)
    const accepted = await acceptAll(projectId, userId, after)
    const files = await readFiles(projectId, after)
    const all = Object.values(files).join('\n')
    const ctx = /** @type {any} */ ({ projectId, userId, context: after })
    const compile = /** @type {any} */ (await compileAndCheck({}, ctx).catch(e => ({ success: false, errors: [{ message: e.message }] })))
    const facts = /** @type {any} */ (await pdfFacts({}, ctx).catch(e => ({ error: e.message })))
    const issues = facts?.issues ?? []
    const gold = turn.gold ? Object.entries(turn.gold).map(([k, fn]) => [k, !!fn(all, files)]) : null

    const sum = k => steps.reduce((a, s) => a + (s.metadata?.[k] ?? 0), 0)
    const row = {
      script: scriptName,
      agent: agentName,
      turn: i + 1,
      id: turn.id,
      wallMs,
      llmCalls: steps.filter(s => (s.metadata?.inputTokens ?? 0) > 0).length,
      inputTokens: sum('inputTokens'),
      outputTokens: sum('outputTokens'),
      costUsd: Number(sum('costUsd').toFixed(4)),
      runError: runDoc?.output?.type === 'error' ? String(runDoc.output.content) : null,
      accepted,
      files: Object.keys(files).length,
      compiled: !!compile.success,
      errors: (compile.errors ?? []).length,
      firstError: compile.errors?.[0]?.message?.split('\n')[0]?.slice(0, 120) ?? null,
      pages: compile.pageCount ?? facts?.pageCount ?? null,
      words: proseWords(all),
      chapters: count(all, /\\chapter\*?\{/g),
      figures: count(all, /\\begin\{figure\*?\}/g),
      tables: count(all, /\\begin\{table\*?\}/g),
      equations: count(all, /\\begin\{(equation|align|gather|multline)\*?\}/g),
      citations: count(all, /\\cite[pt]?\*?\{/g),
      bibEntries: count(all, /^\s*@\w+\s*\{/gm) + count(all, /\\bibitem/g),
      overfull: issues.filter(x => x.type === 'overfull_box').length,
      undefinedRefs: issues.filter(x => x.type === 'undefined_reference').length + count((compile.warnings ?? []).map(w => w.message).join('\n'), /undefined/g),
      layout: issues.filter(x => !['overflow', 'overfull_box', 'undefined_reference'].includes(x.type)).map(x => x.type),
      gold: gold ? gold.filter(g => g[1]).length : null,
      goldTotal: gold ? gold.length : null,
      goldMissed: gold ? gold.filter(g => !g[1]).map(g => g[0]) : null,
      reply: reply.slice(0, 400),
      projectId,
      runId,
    }
    rows.push(row)
    fs.appendFileSync(path.join(outDir, 'rows.jsonl'), JSON.stringify(row) + '\n')
    console.log(
      `${tag.padEnd(20)} t${row.turn} ${turn.id.padEnd(20)} ${Math.round(wallMs / 1000)}s calls=${row.llmCalls} $${row.costUsd} ` +
        `compiled=${row.compiled} err=${row.errors} pages=${row.pages} words=${row.words} ch=${row.chapters} fig=${row.figures} tab=${row.tables} ` +
        `eq=${row.equations} bib=${row.bibEntries} overfull=${row.overfull} undef=${row.undefinedRefs} gold=${row.gold ?? '-'}/${row.goldTotal ?? '-'}` +
        (row.goldMissed?.length ? ` missed=[${row.goldMissed.join(', ')}]` : '') +
        (row.runError ? ` RUN-ERROR=${String(row.runError).slice(0, 80)}` : '')
    )

    history.push(
      { id: new ObjectId().toHexString(), user_id: userId, content: turn.prompt, timestamp: started, role: 'user', runId: null },
      { id: new ObjectId().toHexString(), user_id: userId, content: reply, timestamp: Date.now(), role: 'assistant', runId }
    )
  }

  const dir = path.join(outDir, `${scriptName}-${agentName}`)
  const final = await readFiles(projectId, await web('GET', `/internal/project/${projectId}/agent/context`))
  for (const [p, c] of Object.entries(final)) {
    fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true })
    fs.writeFileSync(path.join(dir, p), c)
  }
  return rows
}

async function ownerId() {
  if (process.env.BENCHMARK_USER_ID) return process.env.BENCHMARK_USER_ID
  const user = await mongoClient.db().collection('users').findOne({}, { projection: { _id: 1 }, sort: { _id: 1 } })
  if (!user) throw new Error('no users; create an admin at /launchpad first')
  return user._id.toString()
}

async function main() {
  const userId = await ownerId()
  const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const outDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../benchmark/runs', `tfg-${ts}`)
  fs.mkdirSync(outDir, { recursive: true })
  fs.writeFileSync(path.join(outDir, 'seed.tex'), SEED)
  const jobs = []
  for (const scriptName of String(argv.scripts).split(','))
    for (const agentName of String(argv.agents).split(','))
      jobs.push(
        sequence({ agentName, scriptName, userId, outDir, turns: Number(argv.turns) }).catch(err => {
          console.log(`${scriptName}/${agentName} FAILED: ${err.stack ?? err}`)
          return []
        })
      )
  const rows = (await Promise.all(jobs)).flat()

  // final state per sequence
  console.log('\nscript     agent    pages words  ch fig tab  eq bib err overfull undef gold   $      min')
  for (const key of [...new Set(rows.map(r => `${r.script}/${r.agent}`))]) {
    const rs = rows.filter(r => `${r.script}/${r.agent}` === key)
    const last = rs.at(-1)
    const gold = rs.reduce((a, r) => a + (r.gold ?? 0), 0)
    const goldTotal = rs.reduce((a, r) => a + (r.goldTotal ?? 0), 0)
    const cost = rs.reduce((a, r) => a + r.costUsd, 0)
    const mins = rs.reduce((a, r) => a + r.wallMs, 0) / 60000
    console.log(
      `${last.script.padEnd(10)} ${last.agent.padEnd(8)} ${String(last.pages).padStart(5)} ${String(last.words).padStart(5)} ${String(last.chapters).padStart(3)} ${String(last.figures).padStart(3)} ${String(last.tables).padStart(3)} ${String(last.equations).padStart(3)} ${String(last.bibEntries).padStart(3)} ${String(last.errors).padStart(3)} ${String(last.overfull).padStart(8)} ${String(last.undefinedRefs).padStart(5)} ${goldTotal ? `${gold}/${goldTotal}` : '-'.padEnd(5)} ${cost.toFixed(3)} ${mins.toFixed(1)}`
    )
  }
  console.log(`\noutputs in ${outDir}`)
  await mongoClient.close()
}

await main()
