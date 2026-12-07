#!/usr/bin/env node
/**
 * Cadence Allegro ansifont.dat → Hershey-shaped allegro-stick.json
 *
 * ansifont: X 0..Width, Y up (0=baseline, Height=cap, −Decender=descender).
 * Hershey draw path: Y down; fy=0 at cap top; fy=baseline at baseline;
 * local Y = (baseline − fy) · scale.
 */
"use strict";

const fs = require("fs");
const path = require("path");

const SRC =
  process.argv[2] || path.join(__dirname, "..", "lib", "ansifont.dat");
const DST =
  process.argv[3] || path.join(__dirname, "..", "lib", "allegro-stick.json");

const CAP = 21;

function parseAnsifont(raw) {
  const lines = raw.split(/\r?\n/);
  let width = 32767;
  let height = 32767;
  let descender = 10922;
  let i = 0;

  const hdr = (keyRe) => {
    const m = String(lines[i] || "").match(
      new RegExp(`^(?:${keyRe})\\s+(-?\\d+)`, "i"),
    );
    if (!m) throw new Error(`missing header ${keyRe} at line ${i + 1}`);
    i++;
    return Number(m[1]);
  };
  width = hdr("Width");
  height = hdr("Height");
  descender = hdr("Decender|Descender");

  /** @type {Record<string, {o:number,s:number[][]}>} */
  const glyphs = {};
  let code = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (line == null || line.trim() === "") {
      i++;
      continue;
    }

    // Empty glyph: lone "0" (control + space)
    if (/^\s*0\s*$/.test(line)) {
      if (code <= 0x7e) {
        glyphs[String.fromCharCode(code)] = { o: CAP, s: [] };
      }
      code++;
      i++;
      continue;
    }

    const head = line.match(/^\s*(\d+)\s*(?:\/\*\*\*\s*(.*?)\s*\*\*\*\/)?/);
    if (!head) {
      throw new Error(`bad glyph header at line ${i + 1}: ${line}`);
    }
    const nCmd = Number(head[1]);
    let ch = head[2];
    if (ch == null || ch === "") {
      ch = code <= 0x7e ? String.fromCharCode(code) : `U+${code.toString(16)}`;
    } else if (ch.length > 1) {
      // rare multi-byte comment — keep first code unit
      ch = ch[0];
    }
    i++;

    /** @type {number[][]} */
    const strokes = [];
    /** @type {number[]} */
    let cur = null;
    const sx = CAP / width;
    const sy = CAP / height;
    const toH = (ax, ay) => {
      const fx = +(ax * sx).toFixed(4);
      // ansi Y up → hershey Y down (0 at cap top)
      const fy = +(((height - ay) * sy)).toFixed(4);
      return [fx, fy];
    };

    for (let c = 0; c < nCmd; c++) {
      const cmdLine = lines[i++];
      if (cmdLine == null) throw new Error(`truncated glyph ${JSON.stringify(ch)}`);
      const m = cmdLine.match(/^\s*([1234])\s+(-?\d+)\s+(-?\d+)/);
      if (!m) throw new Error(`bad cmd at line ${i}: ${cmdLine}`);
      const op = Number(m[1]);
      const x = Number(m[2]);
      const y = Number(m[3]);
      const [fx, fy] = toH(x, y);
      if (op === 1) {
        if (cur && cur.length >= 4) strokes.push(cur);
        cur = [fx, fy];
      } else {
        if (!cur) cur = [fx, fy];
        else {
          cur.push(fx, fy);
        }
      }
    }
    if (cur && cur.length >= 4) strokes.push(cur);

    glyphs[ch] = { o: CAP, s: strokes };
    code++;
  }

  // Ensure space
  if (!glyphs[" "]) glyphs[" "] = { o: CAP, s: [] };

  const descent = +((descender * CAP) / height).toFixed(4);
  return {
    name: "allegro-stick",
    capHeight: CAP,
    baseline: CAP,
    ascent: CAP,
    descent,
    source: "Cadence ansifont.dat",
    cellWidth: width,
    cellHeight: height,
    cellDescender: descender,
    glyphs,
  };
}

const font = parseAnsifont(fs.readFileSync(SRC, "utf8"));
const nGlyphs = Object.keys(font.glyphs).length;
const nInk = Object.values(font.glyphs).filter((g) => g.s.length > 0).length;
fs.writeFileSync(DST, JSON.stringify(font));
console.log(
  `wrote ${path.relative(process.cwd(), DST)} glyphs=${nGlyphs} ink=${nInk} descent=${font.descent}`
);
