"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const opentype = require("opentype.js");
const { addText } = require("../lib/add-text.js");

const probe = process.env.JSGERBV_KICAD_FT_PROBE || path.join(__dirname, "ft-kicad-outline");
const family = "Outline fixture";

test("KiCad outline subscripts and superscripts use reduced font outlines and preserve the following cursor", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-outline-script-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = makeFont(dir, "Regular");
  const [plain] = JSON.parse(execFileSync(probe, [file, "A"], { encoding: "utf8" }));
  const [small] = JSON.parse(execFileSync(probe, ["--script", file, "A"], { encoding: "utf8" }));
  for (const [mark, offset] of [["_", -0.25], ["^", 0.45]]) {
    for (const mirrorX of [false, true]) {
      const result = [], height = 1.778, width = 1.524;
      addText({ __drawContour: points => result.push(points) }, 10, -20, `A${mark}{A}A`, {
        layout: "kicad", fontFile: file, fontFamily: family, height,
        charWidth: width, valign: "baseline", angle: 90, mirrorX,
      });
      assert.equal(result.length, 3);
      const starts = [0, plain.advance * width, (plain.advance + small.advance) * width];
      for (let index = 0; index < 3; index++) {
        const glyph = index === 1 ? small : plain;
        const shift = index === 1 ? height * 0.64 * 1.4 * offset : 0;
        const expected = glyph.contours[0].map(([x, y]) => {
          const dx = (starts[index] + x * width) * (mirrorX ? -1 : 1);
          const dy = shift - y * height;
          return [Math.trunc(10e6 - dy * 1e6) / 1e6, Math.trunc(-20e6 + dx * 1e6) / 1e6];
        });
        if (JSON.stringify(expected[0]) === JSON.stringify(expected.at(-1))) expected.pop();
        assert.deepEqual(result[index].map(p => [p.x, p.y]), expected);
      }
    }
  }
});
const helvetica = "/System/Library/Fonts/Helvetica.ttc";

test("KiCad loads and draws macOS Helvetica TTC through FreeType", {
  skip: !fs.existsSync(probe) ? "build scripts/ft-kicad-outline first"
    : !fs.existsSync(helvetica) && "macOS Helvetica TTC is unavailable",
}, () => {
  const contours = [];
  const image = { __drawContour: points => contours.push(points) };
  addText(image, 0, 0, "A", { height: 1.5, layout: "kicad", fontFile: helvetica });
  assert.ok(image.__lastTextBounds.width > 0);
  assert.ok(contours.length > 0);
});

// A tiny TrueType fixture independent of the host's fonts. opentype.js
// writes CFF, so supply a quadratic glyf outline and legacy pair kerning.
function quadraticFont(dir) {
  const font = new opentype.Font({
    familyName: family, styleName: "Regular", unitsPerEm: 1000, ascender: 900, descender: -100,
    glyphs: [
      new opentype.Glyph({ name: ".notdef", advanceWidth: 600 }),
      new opentype.Glyph({ name: "A", unicode: 65, advanceWidth: 600, path: new opentype.Path() }),
    ],
  });
  function words(...values) {
    const bytes = Buffer.alloc(values.length * 2);
    values.forEach((v, i) => bytes.writeUInt16BE(v & 65535, 2 * i));
    return bytes;
  }
  const tables = Object.fromEntries(font.toTables().tables.map(t => [t.tableName, Buffer.from(t.encode())]));
  delete tables["CFF "];
  tables.head.writeUInt32BE(0, 8);
  tables.maxp = words(1, 0, 2, 3, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0);
  // A single arch (0,0) -> (250,800) -> (500,0), closed by a straight line.
  tables.glyf = Buffer.concat([
    words(1, 0, 0, 500, 800, 2, 0), Buffer.from([1, 0, 1]),
    words(0, 250, 250, 0, 800, -800), Buffer.alloc(3),
  ]);
  tables.loca = words(0, 0, tables.glyf.length / 2);
  tables.kern = words(0, 1, 0, 20, 1, 1, 6, 0, 0, 1, 1, -100);
  const tags = Object.keys(tables).sort();
  const count = tags.length;
  const shift = Math.floor(Math.log2(count));
  const range = 16 << shift;
  let data = Buffer.concat([words(1, 0, count, range, shift, count * 16 - range), Buffer.alloc(count * 16)]);
  function checksum(buf) {
    let sum = 0;
    for (let i = 0; i < buf.length; i += 4) sum = (sum + buf.readUInt32BE(i)) >>> 0;
    return sum;
  }
  let head;
  for (const [index, tag] of tags.entries()) {
    const offset = 12 + index * 16;
    const table = tables[tag];
    const padded = Buffer.concat([table, Buffer.alloc((-table.length) & 3)]);
    if (tag === "head") head = data.length;
    data.write(tag, offset);
    data.writeUInt32BE(checksum(padded), offset + 4);
    data.writeUInt32BE(data.length, offset + 8);
    data.writeUInt32BE(table.length, offset + 12);
    data = Buffer.concat([data, padded]);
  }
  data.writeUInt32BE((0xb1b0afba - checksum(data)) >>> 0, head + 8);
  const file = path.join(dir, "arch.ttf");
  fs.writeFileSync(file, data);
  return file;
}

test("KiCad quadratic glyphs advance the integer cursor without adding placement offsets", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-pair-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = quadraticFont(dir);
  const dump = text => JSON.parse(execFileSync(probe, [file, text], { encoding: "utf8" }));
  const [plain] = dump("A");
  const [first, second] = dump("AA");
  // KiCad 10.0.7 plots this 1 mm AA fixture at X100000000 and X100769853.
  assert.equal(Math.round(first.advance * 1e6), 769853);
  assert.equal(second.advance, first.advance);
  // Truncate each 0.6 em advance separately, including half the pair's
  // -0.1 em adjustment for each member. The face size is 1433 units.
  const advanceNm = em => Math.round(Math.trunc(em * 1433) * 1.4e6 / 1433);
  assert.equal(Math.round(plain.advance * 1e6), advanceNm(0.6));
  assert.equal(Math.round(second.advance * 1e6), advanceNm(0.55));
  assert.deepEqual(first.contours, second.contours);
  const [arch] = first.contours;
  assert.deepEqual(arch[0], arch.at(-1));
  assert.ok(arch.some(([x, y]) => x > 0 && y < -0.5));
  // The same analytic parabola is sampled symmetrically and non-uniformly.
  const curve = arch.slice(0, -1);
  assert.notEqual(curve[1][0], curve[2][0] - curve[1][0]);
  for (const [i, [x, y]] of curve.entries()) {
    const [rx, ry] = curve[curve.length - 1 - i];
    assert.ok(Math.abs(y - ry) < 1e-7);
    assert.ok(Math.abs(x + rx - curve.at(-1)[0]) < 1e-7);
  }
});

function makeFont(dir, styleName) {
  const outline = new opentype.Path();
  outline.moveTo(100, 0);
  outline.lineTo(100, 800);
  outline.lineTo(500, 800);
  outline.lineTo(500, 0);
  outline.close();
  const hollow = new opentype.Path();
  hollow.extend(outline);
  hollow.moveTo(200, 100);
  hollow.lineTo(400, 100);
  hollow.lineTo(400, 700);
  hollow.lineTo(200, 700);
  hollow.close();
  // Two solid strokes intersect. The first point of the horizontal stroke
  // is inside the other stroke, but its winding is the same.
  const cross = new opentype.Path();
  cross.extend(outline);
  cross.moveTo(300, 300);
  cross.lineTo(300, 400);
  cross.lineTo(580, 400);
  cross.lineTo(580, 300);
  cross.close();
  const font = new opentype.Font({
    familyName: family, styleName, unitsPerEm: 1000, ascender: 900, descender: -100,
    glyphs: [
      new opentype.Glyph({ name: ".notdef", advanceWidth: 600 }),
      new opentype.Glyph({ name: "A", unicode: 65, advanceWidth: 600, path: outline }),
      new opentype.Glyph({ name: "acutecomb", unicode: 0x301, advanceWidth: 0, path: outline }),
      new opentype.Glyph({ name: "O", unicode: 79, advanceWidth: 600, path: hollow }),
      new opentype.Glyph({ name: "T", unicode: 84, advanceWidth: 600, path: cross }),
    ],
  });
  const file = path.join(dir, styleName + ".otf");
  fs.writeFileSync(file, Buffer.from(font.toArrayBuffer()));
  return file;
}

test("KiCad keeps each shaped outline in a cluster, including zero-advance marks", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-mark-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = makeFont(dir, "Regular");
  // There is no precomposed Á in this font. The mark shares A's cluster.
  const glyphs = JSON.parse(execFileSync(probe, [file, "A\u0301A"], { encoding: "utf8" }));
  assert.equal(glyphs.length, 3);
  assert.ok(glyphs.every(glyph => glyph.contours.length > 0));
});

test("KiCad missing italic changes the outline once and preserves shaped advances", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-outline-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const regular = makeFont(dir, "Regular");
  const italic = makeFont(dir, "Italic");
  const dump = (...args) => JSON.parse(execFileSync(probe, args, { encoding: "utf8" }));
  const plain = dump(regular, "AA");
  const slanted = dump("--italic", regular, "AA");
  const combined = dump("--embolden", "--italic", regular, "AA");
  for (const result of [slanted, combined]) {
    assert.deepEqual(result.map(g => g.advance), plain.map(g => g.advance));
    assert.deepEqual(result[0].contours, result[1].contours);
  }
  assert.notDeepEqual(combined[0].contours, slanted[0].contours);
  const single = dump("--italic", regular)[65];
  assert.deepEqual(single.contours, slanted[0].contours);
  assert.equal(single.advance, dump(regular)[65].advance);
  // FreeType transforms 26.6 coordinates before flattening. Y points down in the dump.
  const theta = Math.PI / 15;
  const unit = 1.4 / Math.trunc(16 * 64 * 1.4) / 16;
  for (const [i, [x, y]] of plain[0].contours[0].entries()) {
    const [sx, sy] = slanted[0].contours[0][i];
    assert.equal(sy, y);
    assert.ok(Math.abs(sx - (x * Math.cos(theta) - y * Math.sin(theta))) < 2 * unit);
  }
  function plot(fontFile, opts) {
    const contours = [];
    addText({ __drawContour: pts => contours.push(pts) }, 0, 0, "AA", {
      layout: "kicad", fontFamily: family, fontFile, height: 1, ...opts,
    });
    assert.equal(contours.length, 2);
    return contours;
  }
  const normal = plot(regular);
  // Tabs split shaping runs. Empty columns advance without a fallback outline.
  function tabPlot(text) {
    const contours = [];
    addText({ __drawContour: pts => contours.push(pts) }, 0, 0, text, {
      layout: "kicad", fontFamily: family, fontFile: regular, height: 1, charWidth: 1.5,
    });
    return contours;
  }
  const columns = tabPlot("A\t\tA\t");
  assert.equal(columns.length, 2);
  assert.ok(Math.abs(columns[1][0].x - columns[0][0].x - 7.2) < 1e-6);
  assert.notDeepEqual(plot(regular, { italic: true }), normal);
  assert.deepEqual(plot(regular), normal);
  assert.deepEqual(plot(italic, { italic: true }), plot(italic));
  assert.deepEqual(plot(regular, { italic: true, fontFamily: "Missing" }), normal);
});

test("KiCad knockout hull rotates integer world vertices without losing a nanometre", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-knockout-iu-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = makeFont(dir, "Regular");
  const round = v => v < 0 ? Math.ceil(v - 0.5) : Math.floor(v + 0.5);
  const rotate = ([x, y], angle) => {
    const a = angle * Math.PI / 180;
    return [round(x * Math.cos(a) - y * Math.sin(a)), round(x * Math.sin(a) + y * Math.cos(a))];
  };
  for (const [x, y] of [[101.95, -82.9], [-101.95, 82.9]]) {
    for (const angle of [0, 45, 90, 180, 270]) {
      for (const mirrorX of [false, true]) {
        const origin = [Math.round(x * 1e6), Math.round(y * 1e6)];
        const options = { layout: "kicad", fontFile, fontFamily: family,
          height: 1.778, charWidth: 1.778, strokeWidth: 0.15, angle, mirrorX, ttfHoleFill: "nolpc" };
        const glyph = [], inverted = [];
        addText({ __drawContour: r => glyph.push(r) }, x, y, "A", options);
        addText({ __drawContour: r => inverted.push(r) }, x, y, "A", { ...options, inverted: true });
        // Native buildBoundingHull rotates the rendered integer glyphs about
        // GetDrawPos, expands their integer bbox and rotates its corners back.
        const local = glyph.flat().map(p => rotate(
          [Math.round(p.x * 1e6) - origin[0], Math.round(p.y * 1e6) - origin[1]], -angle));
        const margin = round(1.778e6 / 9);
        const left = Math.min(...local.map(p => p[0])) - margin;
        const right = Math.max(...local.map(p => p[0])) + margin;
        const bottom = Math.min(...local.map(p => p[1])) - margin;
        const top = Math.max(...local.map(p => p[1])) + margin;
        const vertices = new Set(inverted.flat().map(p =>
          Math.round(p.x * 1e6) + "," + Math.round(p.y * 1e6)));
        for (const region of inverted) {
          const points = region.map(p => [BigInt(Math.round(p.x * 1e6)), BigInt(Math.round(p.y * 1e6))]);
          const area = points.reduce((sum, p, i) => {
            const q = points[(i + 1) % points.length];
            return sum + p[0] * q[1] - p[1] * q[0];
          }, 0n);
          assert.ok(area < 0n, "native dark text regions retain their board-coordinate outer winding");
        }
        for (const corner of [[left,bottom],[right,bottom],[right,top],[left,top]]) {
          const p = rotate(corner, angle).map((v, i) => v + origin[i]);
          assert.ok(vertices.has(p.join(",")), JSON.stringify({ x, y, angle, mirrorX, corner: p }));
        }
      }
    }
  }
});

test("KiCad preserves intersecting solid contours through mirror and rotation", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-strokes-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = makeFont(dir, "Regular");
  const [cross, counter] = JSON.parse(execFileSync(probe, [fontFile, "TO"], { encoding: "utf8" }));
  assert.deepEqual(cross.filled, [true, true]);
  assert.deepEqual(counter.filled, [true, false]);
  for (const mirrorX of [false, true]) {
    const regions = [];
    addText({ __drawContour: (points, clear) => regions.push({ points, clear }) }, 10, -20, "T", {
      layout: "kicad", fontFile, fontFamily: family, height: 1.778, angle: 90, mirrorX,
      ttfHoleFill: "nolpc", kicadGlyphRegions() { assert.fail("solid strokes are not counters"); },
    });
    assert.deepEqual(regions.map(r => [r.points.length, r.clear]), [[4, false], [4, false]]);
  }
});

test("KiCad passes only the current hollow glyph to the integer polygon kernel", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-counters-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [], regions = [];
  addText({ __drawContour: (points, clear) => regions.push({ points, clear }) }, 10, -20, "AO", {
    layout: "kicad", fontFile: makeFont(dir, "Regular"), fontFamily: family,
    height: 1.778, angle: 90, mirrorX: true, ttfHoleFill: "nolpc",
    kicadGlyphRegions(islands) {
      calls.push(islands);
      return [islands[0].outer];
    },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 1);
  const [{ outer, holes }] = calls[0];
  assert.equal(outer.length, 4);
  assert.deepEqual(holes.map(h => h.length), [4]);
  assert.deepEqual(regions.map(r => r.clear), [false, false]);
  assert.deepEqual(regions[1].points.map(({ x, y }) => ({ x, y })), outer);
});

test("KiCad centers before mirroring and truncates rotated glyphs in board coordinates", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-glyph-nm-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = makeFont(dir, "Regular");
  const [glyph] = JSON.parse(execFileSync(probe, [file, "A"], { encoding: "utf8" }));
  const result = [];
  addText({ __drawContour: pts => result.push(pts) }, 10, -20, "A", {
    layout: "kicad", fontFile: file, fontFamily: family, height: 1.778,
    charWidth: 1.524, align: "center", valign: "bottom", angle: 90, mirrorX: true,
  });
  assert.equal(result.length, 1);
  // FONT uses an integer line box. At 1.778 mm the first baseline offset
  // is 302259 nm. The mirrored advance rotates onto the board Y axis.
  const half = Math.trunc(glyph.advance * 1524000 / 2);
  const expected = glyph.contours[0].map(([x, y]) => [
    Math.trunc(10000000 - (302259 - y * 1778000)) / 1e6,
    Math.trunc(-20000000 + half - x * 1524000) / 1e6,
  ]);
  const actual = result[0].map(p => [p.x, p.y]);
  assert.deepEqual(actual, expected.slice(0, -1));
});
