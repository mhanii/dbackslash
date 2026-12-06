#!/usr/bin/env node
// @ts-check

// Builds the `search_docs` vector index from every corpus in rag/sources.js:
// downloads each document into rag/data/ (cached), converts PDFs with
// poppler (`pdftotext -layout` + `pdftohtml -xml` for the outline), chunks,
// embeds with the local model and rebuilds the Chroma collection.
//
// Requires `pdftotext` and `pdftohtml` on PATH (poppler-utils).
//
// Usage:
//   node services/llm-agent/app/js/rag/scripts/index-docs.mjs
//   node .../index-docs.mjs --source longtable   # one corpus only (still resets the collection)

import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import minimist from 'minimist'
import { SOURCES } from '../sources.js'
import { chunkLatex2e } from '../chunkLatex2e.js'
import { chunkPdfDoc, parseOutline, outlineFromText } from '../chunkPdfDoc.js'
import { embedDocuments } from '../embeddings.js'
import { resetCollection, upsertChunks, countChunks } from '../store.js'

const argv = minimist(process.argv.slice(2), { string: ['source'] })
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DATA_DIR = path.resolve(__dirname, '../data')

/** @param {import('../sources.js').DocSource} src */
async function download(src) {
  const file = path.join(
    DATA_DIR,
    `${src.source}.${src.kind === 'pdf' ? 'pdf' : 'html'}`
  )
  if (fs.existsSync(file)) return file
  process.stderr.write(`Fetching ${src.url}\n`)
  const res = await fetch(src.url, { redirect: 'follow' })
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${src.url}`)
  await fs.promises.writeFile(file, Buffer.from(await res.arrayBuffer()))
  return file
}

/** @param {import('../sources.js').DocSource} src */
async function chunk(src) {
  const file = await download(src)
  if (src.kind === 'texinfo') {
    return chunkLatex2e(await fs.promises.readFile(file, 'utf8'), {
      baseUrl: src.url,
    })
  }
  const text = execFileSync('pdftotext', ['-layout', file, '-'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  const xml = execFileSync('pdftohtml', ['-xml', '-i', '-stdout', file], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  let outline = parseOutline(xml)
  if (outline.length === 0) {
    outline = outlineFromText(text) // no bookmarks: recover numbered headings
    process.stderr.write(
      `${src.source}: no PDF outline, recovered ${outline.length} headings from text\n`
    )
  }
  return chunkPdfDoc({
    text,
    outline,
    source: src.source,
    url: src.url,
    stopAt: src.stopAt,
  })
}

async function main() {
  await fs.promises.mkdir(DATA_DIR, { recursive: true })
  const sources = argv.source
    ? SOURCES.filter(s => s.source === argv.source)
    : SOURCES
  if (sources.length === 0) throw new Error(`unknown --source ${argv.source}`)

  /** @type {import('../chunkLatex2e.js').Chunk[]} */
  const chunks = []
  for (const src of sources) {
    let c
    try {
      c = await chunk(src)
    } catch (err) {
      process.stderr.write(`SKIP ${src.source}: ${err.message}\n`)
      continue
    }
    const chars = c.reduce((n, x) => n + x.text.length, 0)
    process.stderr.write(
      `${src.source}: ${c.length} chunks, ${chars} chars, max ${Math.max(0, ...c.map(x => x.text.length))}\n`
    )
    chunks.push(...c)
  }

  // Reset first: a Chroma failure should surface before minutes of embedding.
  await resetCollection()

  const started = Date.now()
  const embeddings = await embedDocuments(chunks.map(c => c.text))
  process.stderr.write(
    `Embedded ${chunks.length} chunks in ${((Date.now() - started) / 1000).toFixed(1)}s\n`
  )

  await upsertChunks(chunks, embeddings)
  process.stderr.write(`Indexed ${await countChunks()} chunks\n`)
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})
