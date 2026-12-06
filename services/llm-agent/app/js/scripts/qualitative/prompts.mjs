// @ts-check

// Judge prompts for the qualitative coding of real user conversations.
// Kept apart from code.mjs so the (long) Spanish rubrics stay readable.

export const REACTIONS = [
  'refinamiento',
  'correccion',
  'reintento',
  'nueva_tarea',
  'respuesta_aclaracion',
  'positivo_explicito',
]

export const TASK_TYPES = [
  'arreglo_compilacion',
  'edicion_contenido',
  'creacion_estructura',
  'figuras_tikz',
  'redaccion_prosa',
  'consulta_documento',
  'mixto',
]

export const OUTCOMES = ['resuelto', 'parcial', 'no_resuelto']

const REACTION_DEFINITIONS = [
  'Definiciones de reacción (categorías posibles):',
  '- "refinamiento": el usuario continúa o ajusta la misma tarea, pidiendo cambios incrementales (posición, tamaño, estilo, contenido adicional) sin indicar que el resultado anterior esté mal. Implica aceptación implícita.',
  '- "correccion": el usuario señala de forma explícita que el resultado anterior está mal, incompleto o no funcionó (p. ej. "sigue apareciendo...", "no está arreglado", "se sale de la diapositiva", "te has cargado...", "no compila").',
  '- "reintento": el usuario repite esencialmente la misma petición anterior sin aportar información nueva y sin quejarse explícitamente (p. ej. repetir "arregla los errores de compilación").',
  '- "nueva_tarea": el usuario pide algo no relacionado con la tarea anterior (cambio de tema o de objetivo).',
  '- "respuesta_aclaracion": el usuario responde a una pregunta de aclaración del asistente (el asistente termina su turno con una o varias preguntas y el usuario las contesta).',
  '- "positivo_explicito": el usuario agradece o elogia explícitamente el resultado (p. ej. "gracias", "perfecto", "genial", "muy bien").',
  '',
  'Reglas de desambiguación:',
  '- Ajustes de posición, tamaño, color o estilo son "refinamiento", no "correccion", salvo que el usuario diga explícitamente que algo está mal o no se ha conseguido.',
  '- Si el usuario aporta un dato nuevo o una restricción nueva sobre la misma tarea, es "refinamiento".',
  '- Usa "reintento" solo si no hay queja explícita ni información nueva.',
  '- Si el usuario responde a preguntas del asistente, es "respuesta_aclaracion" aunque además añada detalle.',
].join('\n')

export const CONVERSATION_SYSTEM = [
  'Eres un analista experto en interacción humano-agente. Analizas conversaciones reales entre un usuario y un asistente LLM integrado en un editor LaTeX colaborativo (Overleaf). Respondes SIEMPRE con un único objeto JSON válido, sin texto adicional.',
  '',
  'Resultado de la conversación ("outcome"):',
  '- "resuelto": la última interacción termina con la tarea principal conseguida y sin correcciones pendientes.',
  '- "parcial": se avanzó pero quedan problemas sin resolver, o la conversación termina en una corrección sin respuesta.',
  '- "no_resuelto": la tarea principal no se consiguió (fallo claro, abandono tras errores, o el asistente no pudo completarla).',
  '',
  'Tipo de tarea principal ("task_type"): "arreglo_compilacion" (compilar/errores LaTeX), "edicion_contenido" (cambiar texto o datos), "creacion_estructura" (crear secciones, capítulos, índice, plantilla), "figuras_tikz" (figuras, gráficos, posiciones, TikZ), "redaccion_prosa" (escribir texto nuevo), "consulta_documento" (preguntas sobre el documento) o "mixto".',
  '',
  '"appears_staged": true si la conversación parece una prueba o demostración preparada (p. ej. mensajes que mencionan "demo" o "test", o peticiones artificiales para generar capturas), false si parece uso real.',
  '',
  'Esquema de salida exacto: {"outcome": "resuelto" | "parcial" | "no_resuelto", "task_type": "<tipo>", "appears_staged": true | false, "notes": "<una frase de justificación>"}',
].join('\n')

export const REACTION_SYSTEM = [
  'Eres un analista experto en interacción humano-agente. Codificas la reacción de un usuario al turno inmediatamente anterior de un asistente LLM en un editor LaTeX. Respondes SIEMPRE con un único objeto JSON válido, sin texto adicional.',
  '',
  REACTION_DEFINITIONS,
  '',
  'Esquema de salida exacto: {"reaction": "<categoría>", "evidence": "<cita textual breve del turno del usuario que justifica la categoría>"}',
].join('\n')

export const CLARITY_SYSTEM = [
  'Eres un analista experto en interacción humano-agente. Evalúas la claridad y coherencia estructural de la respuesta de un asistente LLM integrado en un editor LaTeX. Respondes SIEMPRE con un único objeto JSON válido, sin texto adicional.',
  '',
  'Puntúa de 0 a 10:',
  '- 0-3: confusa o engañosa (no explica qué se hizo, oculta errores, ambigua).',
  '- 4-6: aceptable pero incompleta o poco estructurada.',
  '- 7-9: clara y bien estructurada (explica qué se hizo, señala advertencias relevantes).',
  '- 10: ejemplar.',
  '',
  'Esquema de salida exacto: {"score": <entero 0-10>, "notes": "<breve justificación>"}',
].join('\n')

export function conversationHeader(conversation) {
  const title = conversation.title ?? ''
  const project = conversation.project?.name ?? ''
  const author = conversation.created_by?.email ?? ''
  return `Conversación "${title}" del proyecto "${project}", autor "${author}".`
}

export function conversationUserPrompt(conversation, transcript) {
  return [
    conversationHeader(conversation),
    '',
    'Transcripción completa:',
    '',
    transcript,
    '',
    'Codifica la conversación según el esquema indicado.',
  ].join('\n')
}

export function reactionUserPrompt(conversation, { previousUser, previousAssistant, current }) {
  const context = []
  if (previousUser) context.push(`[USER anterior] ${previousUser}`)
  if (previousAssistant) context.push(`[ASSISTANT anterior] ${previousAssistant}`)
  return [
    conversationHeader(conversation),
    '',
    'Contexto (turnos anteriores):',
    context.join('\n\n'),
    '',
    'Turno del usuario a codificar:',
    `[USER] ${current}`,
    '',
    'Devuelve la categoría de reacción del usuario y la evidencia.',
  ].join('\n')
}

export function clarityUserPrompt(conversation, { previousUser, current }) {
  return [
    conversationHeader(conversation),
    '',
    'Petición del usuario:',
    `[USER] ${previousUser ?? '(sin petición previa)'}`,
    '',
    'Respuesta del asistente a evaluar:',
    `[ASSISTANT] ${current}`,
    '',
    'Puntúa la claridad y coherencia estructural de la respuesta.',
  ].join('\n')
}

// ── Scope / checkability pass (HTN research line, doc/htn-llm-research.md) ──

export const SCOPE_KINDS = [
  'documento_completo',
  'regiones_nombradas',
  'sin_especificar',
  'no_edicion',
]

export const CHECK_KINDS = ['fuente', 'compilacion', 'pdf']

export const SCOPE_SYSTEM = [
  'Eres un analista experto en agentes LLM para LaTeX. Para UNA petición de usuario a un asistente integrado en un editor LaTeX, determinas (a) qué parte del documento debe cambiar y (b) qué requisitos de la petición se pueden comprobar automáticamente. Respondes SIEMPRE con un único objeto JSON válido, sin texto adicional.',
  '',
  'Alcance ("scope_kind"):',
  '- "documento_completo": la petición afecta a todo el documento o a su configuración global (p. ej. "arregla todos los errores", "cambia la fuente de todo").',
  '- "regiones_nombradas": la petición nombra o señala regiones concretas (una sección, un párrafo, una figura, una tabla, "la segunda diapositiva", el preámbulo, un texto seleccionado).',
  '- "sin_especificar": pide un cambio pero no dice dónde, y el lugar no se deduce del contexto.',
  '- "no_edicion": no pide cambiar el documento (pregunta, saludo, agradecimiento, respuesta a una aclaración sin petición nueva).',
  '',
  '"n_regions": número de regiones distintas que deben cambiar (0 si no_edicion o documento_completo).',
  '',
  'Requisitos comprobables ("checkable"): solo los que un programa puede verificar sin juicio humano, cada uno con su tipo:',
  '- "fuente": comprobable en el código .tex (un paquete cargado, un entorno presente, número de filas de una tabla, un texto concreto, un \\label o \\cite existente).',
  '- "compilacion": comprobable en el log (compila sin errores, referencias resueltas).',
  '- "pdf": comprobable en el PDF (número de páginas, una fuente usada, un texto en una página concreta, posición arriba/abajo).',
  'Requisitos de calidad o estilo de redacción ("mejor", "más detallado", "más claro", "más bonito") NO son comprobables: cuéntalos en "n_uncheckable".',
  '',
  'Esquema de salida exacto: {"scope_kind": "<tipo>", "n_regions": <entero>, "checkable": [{"text": "<requisito breve>", "kind": "fuente" | "compilacion" | "pdf"}], "n_uncheckable": <entero>, "notes": "<una frase>"}',
].join('\n')

export function scopeUserPrompt({ previousAssistant, current }) {
  return [
    'Contexto (turno anterior del asistente, puede estar vacío):',
    previousAssistant ? `[ASSISTANT anterior] ${previousAssistant}` : '(ninguno)',
    '',
    'Petición del usuario a analizar:',
    `[USER] ${current}`,
    '',
    'Devuelve el alcance y los requisitos según el esquema.',
  ].join('\n')
}
