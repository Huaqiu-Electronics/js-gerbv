"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const opentype = require("opentype.js");

test("AD device text uses the hinted left edge and the font's design advances", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-metrics-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "metrics.otf");
  const shape = new opentype.Path();
  shape.moveTo(20, 0);
  shape.lineTo(20, 800);
  shape.lineTo(320, 800);
  shape.lineTo(320, 0);
  shape.close();
  const font = new opentype.Font({
    familyName: "Metrics", styleName: "Regular", unitsPerEm: 1000,
    ascender: 800, descender: -200,
    glyphs: [
      new opentype.Glyph({ name: ".notdef", advanceWidth: 500 }),
      new opentype.Glyph({ name: "space", unicode: 32, advanceWidth: 250 }),
      new opentype.Glyph({ name: "H", unicode: 72, path: shape, advanceWidth: 500 }),
    ],
  });
  fs.writeFileSync(fontFile, Buffer.from(font.toArrayBuffer()));

  // Hinting moves the left edge by one pixel and changes the reported advance.
  // Use a fixed probe response so the test also runs without native FreeType.
  const oldProbe = process.env.JSGERBV_FT_PROBE;
  process.env.JSGERBV_FT_PROBE = __filename;
  t.after(() => {
    if (oldProbe === undefined) delete process.env.JSGERBV_FT_PROBE;
    else process.env.JSGERBV_FT_PROBE = oldProbe;
  });
  const probe = t.mock.method(require("node:child_process"), "execFileSync", () =>
    JSON.stringify({ 72: { advance: 498, commands: [null,
      { type: "M", x: 21, y: 0 }, { type: "L", x: 21, y: -800 },
      { type: "L", x: 321, y: -800 }, { type: "L", x: 321, y: 0 }, { type: "Z" },
    ] } }));
  const { addText } = require("../lib/add-text.js");
  function starts(text) {
    const xs = [];
    addText({ __drawContour(points) {
      xs.push(Math.round(Math.min(...points.map(p => p.x)) / 0.00254));
    } }, 0, 0, text, { layout: "altium", fontFile, height: 2.54, align: "left",
      altiumDeviceEm: 1000, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype" });
    return xs;
  }
  assert.deepEqual(starts("HHH"), [0, 500, 1000]);
  assert.deepEqual(starts(" H"), [271]);
  // A free label keeps the ink bounds of the whole line, including the gap.
  // A layout frame with the same font retains its normal glyph advances.
  for (const frame of [false, true]) {
    const ink = [];
    addText({ __drawContour(points) { ink.push(...points); } }, 3, 7, "HH", {
      layout: "altium", fontFile, height: 2.54, align: "left", valign: "bottom",
      altiumDeviceEm: 1000, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype",
      inkSize: { width: 4, height: 1.5 }, boxWidth: frame ? 10 : 0, boxHeight: frame ? 5 : 0,
    });
    const xs = ink.map(p => p.x), ys = ink.map(p => p.y);
    assert.ok(Math.abs(Math.min(...xs) - 3) < 1e-9);
    assert.ok(Math.abs(Math.min(...ys) - 7) < 1e-9);
    assert.ok(Math.abs(Math.max(...xs) - 3 - (frame ? 2.032 : 4)) < 1e-9);
    assert.ok(Math.abs(Math.max(...ys) - 7 - (frame ? 2.032 : 1.5)) < 1e-9);
  }
  // The font cell has a descender but this glyph does not. The declared
  // anchor remains the ink center after rotation and mirroring.
  for (const angle of [0, 90, 135]) {
    const ink = [];
    addText({ __drawContour(points) { ink.push(...points); } }, 3, 7, "HH", {
      layout: "altium", fontFile, height: 2.54, align: "center", valign: "center",
      mirrorX: true, angle, altiumDeviceEm: 1000, ttfSnapDeviceGrid: true,
      ttfOutlineEngine: "freetype",
    });
    for (const [axis, center] of [["x", 3], ["y", 7]]) {
      const coords = ink.map(p => p[axis]);
      assert.ok(Math.abs(Math.min(...coords) + Math.max(...coords) - 2 * center) < 1e-9);
    }
  }
  assert.equal(probe.mock.callCount(), 1);

  // A 1001-unit cell at 1400 device pixels realizes 1398.601… pixels per em.
  // The outline probe and the hmtx advance must use the same integer em.
  font.tables.os2.usWinDescent = 201;
  const offGrid = path.join(dir, "off-grid.otf");
  fs.writeFileSync(offGrid, Buffer.from(font.toArrayBuffer()));
  const xs = [];
  addText({ __drawContour(points) {
    xs.push(Math.round(Math.min(...points.map(p => p.x)) / 0.00254));
  } }, 0, 0, "HHH", {
    layout: "altium", fontFile: offGrid, height: 3.556, align: "left",
    altiumDeviceEm: 1400, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype",
  });
  assert.equal(probe.mock.calls.at(-1).arguments[1][1], "1399");
  assert.deepEqual(xs, [0, 700, 1400]);
});
