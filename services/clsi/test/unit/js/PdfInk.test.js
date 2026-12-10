import { describe, expect, it } from "vitest";
import { markDrawnUnder, parsePgm } from "../../../app/js/PdfInk.js";

/** A white page with what draw() paints on it. */
function page(draw) {
  const [width, height] = [100, 40];
  const data = new Uint8Array(width * height).fill(255);
  draw((x, y, v = 0) => (data[y * width + x] = v));
  return { width, height, data };
}

const span = () => ({ top: 10, left: 10, width: 40, height: 20 });

describe("PdfInk", function () {
  it("finds a line drawn under a text, and not a plain fill or nothing", function () {
    const line = page((set) => {
      for (let x = 0; x < 100; x++) set(x, 20);
    });
    const fill = page((set) => {
      for (let y = 0; y < 40; y++) for (let x = 0; x < 100; x++) set(x, y, 200);
    });
    const rules = page((set) => {
      for (let x = 0; x < 100; x++) {
        set(x, 10);
        set(x, 29);
      }
    });
    const pages = [line, fill, rules, page(() => {})].map((_, i) => ({
      number: i + 1,
      spans: [span()],
    }));
    markDrawnUnder(pages, (n) => [line, fill, rules, page(() => {})][n - 1]);
    expect(pages.map((p) => !!p.spans[0].drawnUnder)).to.deep.equal([
      true,
      false,
      false,
      false,
    ]);
  });

  it("reads a binary PGM", function () {
    const buf = Buffer.concat([
      Buffer.from("P5\n2 1\n255\n"),
      Buffer.from([0, 255]),
    ]);
    expect(parsePgm(buf)).to.include({ width: 2, height: 1 });
    expect([...parsePgm(buf).data]).to.deep.equal([0, 255]);
  });
});
