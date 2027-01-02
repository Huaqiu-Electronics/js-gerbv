"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const opentype = require("opentype.js");

test("AD simulated bold requires unique monochrome heights on every source grid", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-face-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  function face(family, weight) {
    const outline = new opentype.Path();
    outline.moveTo(0, 0);
    outline.lineTo(0, 800);
    outline.lineTo(300, 800);
    outline.lineTo(300, 0);
    outline.close();
    const font = new opentype.Font({
      familyName: family, styleName: weight === 400 ? "Regular" : "Bold",
      unitsPerEm: 1000, ascender: 800, descender: -200,
      glyphs: [new opentype.Glyph({ name: ".notdef", advanceWidth: 500 }),
        new opentype.Glyph({ name: "space", unicode: 32, advanceWidth: 250 }),
        new opentype.Glyph({ name: "H", unicode: 72, path: outline, advanceWidth: 500 })],
    });
    font.tables.os2.usWeightClass = weight;
    const file = path.join(dir, family + weight + ".otf");
    fs.writeFileSync(file, Buffer.from(font.toArrayBuffer()));
    return file;
  }
  const regular = face("Ink", 400), fontFile = face("Ink", 700), other = face("Other", 400);
  const old = process.env.JSGERBV_FT_PROBE;
  process.env.JSGERBV_FT_PROBE = __filename;
  t.after(() => {
    if (old === undefined) delete process.env.JSGERBV_FT_PROBE;
    else process.env.JSGERBV_FT_PROBE = old;
  });
  t.mock.method(require("node:child_process"), "execFileSync", (_, args) => {
    const h = args[0] === regular && Number(args[4]) > 0 ? -801 : -800;
    return JSON.stringify({ 72: { advance: 500, commands: [null,
      {type:"M", x:0, y:0}, {type:"L", x:0, y:h}, {type:"L", x:301, y:h},
      {type:"L", x:301, y:0}, {type:"L", x:0, y:0}] } });
  });
  const { addText } = require("../lib/add-text.js");
  function height(rows, base = regular) {
    const y = [];
    addText({ __drawContour(points) { y.push(...points.map(p => p.y)); } }, 0, 0, "H", {
      layout: "altium", fontFile, bold: true, height: 2.54, align: "left", valign: "baseline", ttfSnapDeviceGrid: true,
      altiumDeviceEm: 1000, ttfOutlineEngine: "freetype", altiumBoldFace: { regular: base, rows },
    });
    return Math.round((Math.max(...y) - Math.min(...y)) / 0.00254);
  }
  const a = { text: "H", size: 10000, width: 3010, height: 8010 };
  const b = { text: "H", size: 20000, width: 6020, height: 16020 };
  assert.equal(height([a, b]), 801);
  assert.equal(height([a, b], other), 800);
  assert.equal(height([a]), 800);
  assert.equal(height([a, { ...b, text: "?" }]), 800);
  assert.equal(height([a, { ...b, height: 16000 }]), 800);
  assert.equal(height([a, { ...b, width: 6021 }]), 800);
  assert.equal(height([a, { ...b, size: 10000 }]), 800);
  assert.equal(height([{ ...a, height: 8000 }, { ...b, height: 16000 }]), 800);

  // The exact width is (500 + 250 + 301) * 999 AU. Saving the box at
  // nanometre precision shortens that width by a fraction of one AU.
  function rowsAvailable(width) {
    const lows = new Set();
    addText({ __drawContour(points) { lows.add(Math.min(...points.map(p => p.y))); } }, 0, 0, "H H", {
      layout: "altium", fontFile, height: 999000 * 0.00000254, ttfSnapDeviceGrid: true,
      altiumDeviceEm: 1000, ttfOutlineEngine: "freetype", valign: "center",
      boxHeight: 8, boxWidth: Math.round(width * 2.54) / 1e6,
    });
    return lows.size;
  }
  assert.equal(rowsAvailable(1051 * 999), 1);
  assert.equal(rowsAvailable(1051 * 999 - 1), 2);
  assert.equal(rowsAvailable(1051 * 999 + 1), 1);
});
