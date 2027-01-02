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
  function starts(text, style = {}) {
    const xs = [];
    addText({ __drawContour(points) {
      xs.push(Math.round(Math.min(...points.map(p => p.x)) / 0.00254));
    } }, 0, 0, text, { layout: "altium", fontFile, height: 2.54, align: "left",
      altiumDeviceEm: 1000, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype", ...style });
    return xs;
  }
  assert.deepEqual(starts("HHH"), [0, 500, 1000]);
  assert.deepEqual(starts(" H"), [271]);
  // The anchor is one AU from zero on each axis. With this sheet origin
  // both relative coordinates fall exactly on an X45 half tick.
  function plottedAnchor(origin, style = {}) {
    const points = [];
    addText({ __drawContour(path) { points.push(...path); } }, 0.00000254, -0.00000254, "H", {
      layout: "altium", fontFile, height: 2.54, align: "left", valign: "bottom",
      altiumDeviceEm: 1000, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype",
      altiumStrokeOriginAu: origin, ...style,
    });
    return ["x", "y"].map(axis => Math.round(Math.min(...points.map(p => p[axis])) * 1e6));
  }
  const sheet = { x: -249, y: 249 };
  assert.deepEqual(plottedAnchor(sheet), [10, -10]);
  assert.deepEqual(plottedAnchor({ x: 0, y: 0 }), [0, 0]);
  assert.deepEqual(plottedAnchor({ x: -249 }), plottedAnchor(undefined));
  const frameStyle = { boxWidth: 10, boxHeight: 5 };
  assert.deepEqual(plottedAnchor(sheet, frameStyle), plottedAnchor(undefined, frameStyle));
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

  // A simulated weight changes the outline size but retains the original
  // hmtx pen steps, including the space. A real bold face is never dilated.
  assert.deepEqual(starts("HH H", { bold: true }), [0, 501, 1253]);
  assert.deepEqual(probe.mock.calls.at(-1).arguments[1].slice(1), ["980", "40", "1", "1280"]);
  assert.deepEqual(starts("HH H", { bold: true, faceAlreadyBold: true }), [0, 500, 1250]);
  assert.equal(probe.mock.callCount(), 2);

  // 同一个 Regular 字面按请求合成斜体。上下边的相对位移独立于锚点与字距。
  function slant(file, italic) {
    const points = [];
    addText({ __drawContour(ring) { points.push(...ring); } }, 0, 0, "H", {
      layout: "altium", fontFile: file, height: 2.54, align: "left", valign: "bottom",
      altiumDeviceEm: 1000, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype", italic,
    });
    const ys = points.map(p => p.y);
    const left = y => Math.min(...points.filter(p => p.y === y).map(p => p.x));
    return (left(Math.max(...ys)) - left(Math.min(...ys))) / (Math.max(...ys) - Math.min(...ys));
  }
  assert.ok(Math.abs(slant(fontFile, true) - 1 / 3) < 1 / 800);
  assert.deepEqual(starts("HHH", { italic: true }), [0, 500, 1000]);
  assert.equal(slant(fontFile, false), 0);
  // 模拟带斜体标记的原生字面。探针仍给直边，便于识别重复剪切。
  const italicFile = path.join(dir, "italic.otf");
  const data = fs.readFileSync(fontFile);
  for (let i = 12; i < 12 + 16 * data.readUInt16BE(4); i += 16) {
    if (data.toString("ascii", i, i + 4) === "head") {
      const pos = data.readUInt32BE(i + 8) + 44;
      data.writeUInt16BE(data.readUInt16BE(pos) | 2, pos);
    }
  }
  fs.writeFileSync(italicFile, data);
  assert.equal(slant(italicFile, true), 0);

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

  // Change only post.isFixedPitch. The outline still uses a 1399 px em,
  // but the fixed cell is round(500 * 1400 / 1001) = 699 px.
  const fixed = path.join(dir, "fixed.otf");
  const bytes = fs.readFileSync(offGrid);
  const records = Array.from({ length: bytes.readUInt16BE(4) }, (_, i) => 12 + 16 * i);
  const post = records.find(i => bytes.toString("ascii", i, i + 4) === "post");
  assert.ok(post);
  bytes.writeUInt32BE(1, bytes.readUInt32BE(post + 8) + 12);
  fs.writeFileSync(fixed, bytes);
  xs.length = 0;
  addText({ __drawContour(points) {
    xs.push(Math.round(Math.min(...points.map(p => p.x)) / 0.00254));
  } }, 0, 0, "HHH", {
    layout: "altium", fontFile: fixed, height: 3.556, align: "left",
    altiumDeviceEm: 1400, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype",
  });
  assert.equal(probe.mock.calls.at(-1).arguments[1][1], "1399");
  assert.deepEqual(xs, [0, 699, 1398]);

  // Toggle only the head flag that permits instructions to adjust widths.
  // The mock's hinted pen is 498 px, independent of its outline bounds.
  const instructed = path.join(dir, "instructed.otf");
  const original = fs.readFileSync(fontFile);
  const head = records.find(i => original.toString("ascii", i, i + 4) === "head");
  assert.ok(head);
  const flags = original.readUInt32BE(head + 8) + 16;
  original.writeUInt16BE(original.readUInt16BE(flags) | 0x10, flags);
  fs.writeFileSync(instructed, original);
  assert.deepEqual(starts("HHH", { fontFile: instructed, bold: true }), [0, 499, 998]);
  assert.deepEqual(starts("HHH", { fontFile: instructed }), [0, 500, 1000]);

  // 1,000,000 AU at 1003 pixels has pitch 997 AU. The H's horizontal
  // edges are 20 and 321, and its vertical edges are 0 and 802.
  const au = n => n * 0.0254 / 10000;
  const pad = au(50000);
  const frame = {
    inverted: true, invertedRect: true, boxOrigin: { x: -pad, y: -pad },
    boxWidth: 2 * pad + au(301 * 997), boxHeight: 2 * pad + au(802 * 997),
    strokeWidth: 0.01,
  };
  const count = probe.mock.callCount();
  // A one-AU error on any constraint preserves the configured 1000-pixel grid.
  starts("H", { ...frame, boxWidth: frame.boxWidth + au(1) });
  starts("H", { ...frame, boxHeight: frame.boxHeight - au(1) });
  starts("H", { ...frame, boxOrigin: { x: -pad, y: -pad - au(1) } });
  starts("H", { ...frame, boxOrigin: undefined });
  // 814 × 982 AU and 1628 × 491 AU have the same height. Both widths
  // are possible with edge quantization, only the second with rounding.
  starts("H", { ...frame, boxHeight: 2 * pad + au(799348), boxWidth: 2 * pad + au(299510) });
  assert.equal(probe.mock.callCount(), count);
  const plain = starts("H", frame);
  assert.equal(probe.mock.callCount(), count + 1);
  assert.equal(probe.mock.calls.at(-1).arguments[1][1], "1003");
  assert.deepEqual(starts("H", { ...frame, angle: 360 }), plain);
  const turnedFont = path.join(dir, "turned.otf");
  fs.copyFileSync(fontFile, turnedFont);
  starts("H", { ...frame, fontFile: turnedFont, angle: 90, mirrorX: true, boxOrigin: { x: pad, y: pad } });
  assert.equal(probe.mock.callCount(), count + 2);
  assert.equal(probe.mock.calls.at(-1).arguments[1][1], "1003");

  // A 301 x 800 hinted H differs from the design box. Both sizes give
  // integral ink dimensions only at D=1003 (pitches 997 and 123 AU).
  const measuredFont = path.join(dir, "measured.otf");
  fs.copyFileSync(fontFile, measuredFont);
  probe.mock.mockImplementation(() => JSON.stringify({ 72: { advance: 501, commands: [null,
    { type: "M", x: 21, y: 0 }, { type: "L", x: 21, y: -800 },
    { type: "L", x: 322, y: -800 }, { type: "L", x: 322, y: 0 },
    { type: "L", x: 21, y: 0 },
  ] } }));
  const measure = (size, pitch) => ({
    text: "H", width: au(301 * pitch), height: au(800 * pitch), bottom: false,
    knockout: { size, descent: 0, bold: false, italic: false },
  });
  const big = measure(1000000, 997), small = measure(123456, 123);
  function knockout(group, sheet) {
    const rings = [];
    addText({ __drawContour(points) { rings.push(points); } }, 0, 0, "H", {
      ...frame, boxHeight: 2 * pad + big.height, fontFile: measuredFont, height: 2.54,
      layout: "altium", align: "left", valign: "baseline", altiumDeviceEm: 1000,
      ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype", altiumInkGroup: group,
      altiumStrokeOriginAu: sheet,
    });
    return rings.map(ring => Math.round(Math.max(...ring.map(p => p.x)) * 1e6));
  }
  const expectedWidth = Math.round(big.width * 1e6);
  assert.equal(knockout([big, small])[1], expectedWidth);
  assert.equal(knockout([small, big])[1], expectedWidth);
  const fallback = knockout(undefined);
  assert.notEqual(fallback[1], expectedWidth);
  assert.deepEqual(knockout([big]), fallback);
  assert.deepEqual(knockout([big, { ...small, width: small.width + au(1) }]), fallback);
  assert.deepEqual(knockout([big, { ...small, height: small.height + au(123) }]), fallback);
  // Frame and glyph are both projected, each from its own anchor.
  const projected = knockout([big, small], { x: 0, y: 0 });
  assert.deepEqual(projected, [big.width + pad, big.width].map(mm => Math.round(mm * 1e5) * 10));

  // A physical bold face may recover the grid only if both saved axes
  // agree with the actual hinted ink. Synthetic bold has no such evidence.
  const boldFile = path.join(dir, "bold.otf");
  const boldBytes = fs.readFileSync(fontFile);
  const os2 = boldBytes.readUInt32BE(boldBytes.indexOf("OS/2") + 8);
  boldBytes.writeUInt16BE(700, os2 + 4);
  fs.writeFileSync(boldFile, boldBytes);
  probe.mock.mockImplementation(() => JSON.stringify({ 72: { advance: 501, commands: [null,
    { type: "M", x: 20, y: 0 }, { type: "L", x: 20, y: -802 },
    { type: "L", x: 321, y: -802 }, { type: "L", x: 321, y: 0 }, { type: "L", x: 20, y: 0 },
  ] } }));
  const label = { text: "H", width: au(301 * 997), height: au(802 * 997), bottom: true };
  const styled = { fontFile: boldFile, bold: true, valign: "bottom", altiumDeviceEm: 900 };
  const standard = starts("HHH", styled);
  const expected = starts("HHH", { ...styled, altiumDeviceEm: 1003 });
  assert.notDeepEqual(standard, expected);
  assert.deepEqual(starts("HHH", { ...styled, altiumInkGroup: [label] }), expected);
  for (const key of ["width", "height"]) {
    const wrong = { ...label, [key]: label[key] + au(1) };
    assert.deepEqual(starts("HHH", { ...styled, altiumInkGroup: [label, wrong] }), standard);
  }
  assert.deepEqual(starts("HHH", { ...styled, fontFile, altiumInkGroup: [label] }),
    starts("HHH", { ...styled, fontFile }));
});
