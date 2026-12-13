/**
 * Text that has a drawing under it: a TikZ label on a line or the edge of a
 * box. The page is rendered without its text (Ghostscript -dFILTERTEXT) at
 * the scale of pdftohtml's coordinates; where that image has edges inside a
 * span's box, something is drawn under the text. A plain fill (a coloured
 * cell, a filled node) is one colour, and does not count.
 */

/** pdftohtml -xml places text at 1.5 units per pt: render at 72 × 1.5 dpi. */
export const INK_DPI = 108;

/** @param {Buffer} buf a binary PGM (P5), as Ghostscript's pgmraw writes it */
export function parsePgm(buf) {
  const header = buf.subarray(0, 512).toString("latin1");
  const m = header.match(/^P5\s+(?:#[^\n]*\n\s*)*(\d+)\s+(\d+)\s+(\d+)\s/);
  if (!m) throw new Error("not a binary PGM");
  return {
    width: Number(m[1]),
    height: Number(m[2]),
    data: buf.subarray(m[0].length),
  };
}

/** Grey levels apart that make an edge, not a shade of the same fill. */
const EDGE = 80;

/**
 * Set `drawnUnder` on every span with a drawing under it.
 * @param {Array<{number: number, spans: Array<{top: number, left: number, width: number, height: number, drawnUnder?: boolean}>}>} pages
 * @param {(page: number) => {width: number, height: number, data: Uint8Array}|null} imageOf  the page without its text
 */
export function markDrawnUnder(pages, imageOf) {
  for (const page of pages) {
    const image = imageOf(page.number);
    if (!image) continue;
    for (const span of page.spans) {
      // inside the letters' box: not the rules of the lines above and below
      const x0 = Math.max(0, Math.round(span.left + 1));
      const x1 = Math.min(image.width, Math.round(span.left + span.width - 1));
      const y0 = Math.max(0, Math.round(span.top + span.height * 0.2));
      const y1 = Math.min(
        image.height,
        Math.round(span.top + span.height * 0.8),
      );
      if (x1 <= x0 || y1 <= y0) continue;
      const counts = new Map();
      for (let y = y0; y < y1; y++)
        for (let x = x0; x < x1; x++) {
          const v = image.data[y * image.width + x];
          counts.set(v, (counts.get(v) ?? 0) + 1);
        }
      const ground = [...counts].sort((a, b) => b[1] - a[1])[0][0];
      let ink = 0;
      for (const [v, n] of counts) if (Math.abs(v - ground) > EDGE) ink += n;
      if (ink >= Math.max(4, 0.03 * (x1 - x0) * (y1 - y0)))
        span.drawnUnder = true;
    }
  }
}
