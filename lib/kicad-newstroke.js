"use strict";

const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { gunzipSync } = require("node:zlib");

const codepointStart = 0x20;
const coordinateOrigin = "R".charCodeAt(0);
// Pcbnew uses FONT_OFFSET=-8; this renderer stores Y relative to baseline 21.
const rendererYOrigin = coordinateOrigin + 8 - 21;
const decoded = new Map();
let table;

/**
 * Convert one compiled KiCad Newstroke entry into renderer stroke pairs.
 * Code points outside the table return undefined so the caller can use '?'.
 */
function kicadNewstrokeGlyph(ch) {
  const index = ch.codePointAt(0) - codepointStart;
  if (index < 0) return undefined;
  if (!table) {
    table = gunzipSync(readFileSync(join(__dirname, "kicad-newstroke.txt.gz")))
      .toString("ascii")
      .split("\n");
  }
  const source = table[index];
  if (source === undefined) return undefined;
  if (decoded.has(index)) return decoded.get(index);

  const xOrigin = source.charCodeAt(0);
  const advance = source.charCodeAt(1) - xOrigin;
  const strokes = [];
  let stroke = [];
  for (let i = 2; i < source.length; i += 2) {
    if (source[i] === " " && source[i + 1] === "R") {
      if (stroke.length) strokes.push(stroke);
      stroke = [];
    } else {
      stroke.push(source.charCodeAt(i) - xOrigin, source.charCodeAt(i + 1) - rendererYOrigin);
    }
  }
  if (stroke.length) strokes.push(stroke);
  // The source table includes intentionally blank entries with zero advance.
  const glyph = { o: advance, s: strokes, zeroAdvance: advance === 0 };
  decoded.set(index, glyph);
  return glyph;
}

module.exports = { kicadNewstrokeGlyph };
