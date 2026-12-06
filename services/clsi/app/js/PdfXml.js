/**
 * Parse `pdftohtml -xml` output into fonts + per-page text spans. Kept apart
 * from CompileManager so it can be tested without the compile machinery.
 */

function decodeXmlText(s) {
  return s
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
}

export function parsePdfXml(xml) {
  const fonts = {}
  for (const m of xml.matchAll(/<fontspec id="([^"]+)" size="([^"]+)" family="([^"]*)"/g)) {
    fonts[m[1]] = { family: m[3], size: Number(m[2]) }
  }
  const pages = []
  for (const pm of xml.matchAll(/<page number="(\d+)"[^>]*height="(\d+)"[^>]*width="(\d+)"[^>]*>([\s\S]*?)<\/page>/g)) {
    const spans = []
    for (const tm of pm[4].matchAll(/<text top="(-?\d+)" left="(-?\d+)" width="(\d+)" height="(\d+)" font="([^"]+)">([\s\S]*?)<\/text>/g)) {
      spans.push({
        top: Number(tm[1]),
        left: Number(tm[2]),
        width: Number(tm[3]),
        height: Number(tm[4]),
        font: tm[5],
        text: decodeXmlText(tm[6]),
      })
    }
    const images = []
    for (const im of pm[4].matchAll(/<image top="(-?\d+)" left="(-?\d+)" width="(\d+)" height="(\d+)"/g)) {
      images.push({
        top: Number(im[1]),
        left: Number(im[2]),
        width: Number(im[3]),
        height: Number(im[4]),
      })
    }
    pages.push({
      number: Number(pm[1]),
      height: Number(pm[2]),
      width: Number(pm[3]),
      spans,
      images,
    })
  }
  return { fonts, pages }
}
