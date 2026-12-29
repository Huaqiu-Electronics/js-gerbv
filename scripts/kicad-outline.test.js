"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const opentype = require("opentype.js");
const { addText, kicadStrokeSegments } = require("../lib/add-text.js");
const { inspect: inspectKnockoutFonts } = require("./check-kicad-knockout-fonts.js");

const probe = process.env.JSGERBV_KICAD_FT_PROBE || path.join(__dirname, "ft-kicad-outline");
const family = "Outline fixture";

test("KiCad knockout audit records the selected face without treating a fallback as a match", () => {
  const label = { layer_id: "1", is_inverted: "1", is_use_ttfonts: "1", font_id: "0",
    font_family: "Example", is_bold: "1", is_italic: "0" };
  const rows = {
    layer: [{ layer_id: "1", is_conductor: "1" }, { layer_id: "2", is_conductor: "0" }],
    graphic_label: [label, label, { ...label, layer_id: "2" }, { ...label, is_inverted: "0" },
      { ...label, is_use_ttfonts: "0" }, { ...label, font_id: "5", is_bold: "0" }],
  };
  const resolver = {
    resolveProjectFontFile: (_, { fontId }) => fontId === 5 ? "embedded" : null,
    resolveKicadPlotFont(name, style) {
      assert.equal(name, label.font_family);
      assert.deepEqual(style, { bold: true, italic: false });
      return { file: "fallback", faceIndex: 327680 };
    },
  };
  const audit = inspectKnockoutFonts({ rows: key => rows[key] }, resolver, (file, index) => ({
    index, families: file === "embedded" ? ["example"] : ["Example Text"],
  }));
  assert.equal(audit.length, 2);
  const substitute = audit.find(row => row.source === "fontconfig");
  assert.deepEqual([substitute.count, substitute.exactFamily, substitute.face.index], [2, false, 327680]);
  assert.equal(audit.find(row => row.source === "project").exactFamily, true);
});

test("KiCad quantizes the line anchor before mirroring a stroke glyph", () => {
  // KiCad 10.0.8 B.SilkS plots of a single I at y=20 mm. Odd sizes expose
  // truncation of both the baseline offset and the centered half-height.
  const cases = [
    [10, "left", "center", 1.5, 0.2, [9511279, -20683528, 9511279, -19183528]],
    [15, "right", "center", 1.5, 0.2, [15488721, -20683528, 15488721, -19183528]],
    [20, "center", "center", 1.000001, 0.150001, [19999999, -20454819, 19999999, -19454818]],
    [25, "left", "top", 1.000001, 0.150001, [24663220, -21039819, 24663220, -20039818]],
    [30, "right", "bottom", 1.000001, 0.150001, [30336779, -19869818, 30336779, -18869817]],
  ];
  for (const [x, align, valign, height, strokeWidth, expected] of cases) {
    const segments = kicadStrokeSegments(x, -20, "I", {
      layout: "kicad", mirrorX: true, align, valign, height, strokeWidth,
    });
    assert.deepEqual(segments.map(s => s.map(value => Math.round(value * 1e6))), [expected]);
  }
});

test("KiCad knockout strokes use the declared pen for layout and the limited pen for the cutout", () => {
  // Region bounds in nm from KiCad 10.0.8 plots of I at y=20 mm.
  for (const [x, align, angle, mirrorX, height, charWidth, layoutStrokeWidth, expected] of [
    [10, "left", 0, false, 3.5, 3.5, 1, [10616227, 12366227, -20390924, -15148410]],
    [30, "left", 90, true, 3.5, 3.5, 1, [25148410, 30390924, -22366227, -20616227]],
    [50, "left", 0, false, 3.5, 3.5, 0.875, [50533990, 52283990, -20397424, -15154910]],
    [70, "right", 0, false, 4, 2, 0.8, [68303050, 69691938, -20158516, -14779236]],
  ]) {
    const opts = {
      layout: "kicad", angle, mirrorX, height, charWidth, valign: "bottom",
      align, strokeWidth: Math.min(height, charWidth) / 4,
    };
    const contours = [];
    addText({ __drawContour: ring => contours.push(ring) }, x, -20, "I",
      { ...opts, layoutStrokeWidth, inverted: true });
    assert.equal(contours.length, 1);
    const bounds = ["x", "y"].flatMap(axis => {
      const values = contours[0].map(p => Math.round(p[axis] * 1e6));
      return [Math.min(...values), Math.max(...values)];
    });
    assert.deepEqual(bounds, expected);
    assert.deepEqual(kicadStrokeSegments(x, -20, "I", { ...opts, layoutStrokeWidth }),
      kicadStrokeSegments(x, -20, "I", opts));
  }
});

test("KiCad markup must close on the same line, including mirrored and rotated text", () => {
  const strokes = (text) => kicadStrokeSegments(0, 0, text, {
    layout: "kicad", height: 1, align: "right", mirrorX: true, angle: 90,
  });
  for (const prefix of ["~", "^", "_"]) {
    // A newline ends the command search. Both braces remain visible glyphs.
    const literal = [...prefix + "{A}"].reduce((sum, c) => sum + strokes(c).length, 0);
    assert.equal(strokes(prefix + "{A\n}").length, literal);
    assert.equal(strokes(prefix + "{A\r\n}").length, literal);
    assert.equal(strokes(prefix + "{A}").length, strokes("A").length + Number(prefix === "~"));
  }
  // An incomplete opening does not suppress the following complete command.
  assert.equal(strokes("~{A_{B}").length, strokes("~{A").length + strokes("B").length);
  assert.equal(strokes("~{A_{B}}").length, strokes("A").length + strokes("B").length + 2);
});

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

// A single file may contain several faces or named variable-font instances.
// Check both the selected glyph and the synthetic style after changing faces.
for (const [kind, fontFile] of [
  ["collection", helvetica],
  ["variable font", "/System/Library/Fonts/SFNSMono.ttf"],
]) {
  test(`KiCad knockout uses the selected ${kind} index across weight changes`, {
    skip: !fs.existsSync(probe) ? "build scripts/ft-kicad-outline first"
      : !fs.existsSync(fontFile) && "macOS font is unavailable",
  }, () => {
    const faces = execFileSync("fc-scan", ["-f", "%{index}\t%{family[0]}\t%{style[0]}\n", fontFile],
      { encoding: "utf8" }).trim().split("\n").map(line => line.split("\t"));
    const [normal, name] = faces.find(row => row[2] === "Regular");
    const [heavy] = faces.find(row => row[1] === name && row[2] === "Bold");
    assert.notEqual(normal, heavy);
    if (kind === "variable font") assert.ok(Number(heavy) >= 65536);
    function knockout(index, bold) {
      let ink;
      addText({ __drawContour() {} }, 0, 0, "I", {
        layout: "kicad", height: 1, valign: "baseline", inverted: true, mirrorX: true,
        fontFamily: name, fontFile, fontFaceIndex: Number(index), bold,
        kicadKnockoutRegions(hull, glyphs) {
          ink = glyphs[0].flatMap(p => p.outer.map(v => Math.round(v.x * 1e6)));
          return [hull];
        },
      });
      return Math.max(...ink) - Math.min(...ink);
    }
    for (const [index, bold] of [[normal, true], [heavy, true], [normal, false], [heavy, true]]) {
      const style = bold && index === normal ? ["--embolden"] : [];
      const [glyph] = JSON.parse(execFileSync(probe, [...style, "--face", index, fontFile, "I"]));
      const xs = glyph.contours.flat().map(([x]) => Math.trunc(-x * 1e6));
      assert.equal(knockout(index, bold), Math.max(...xs) - Math.min(...xs), index);
    }
  });
}

test("KiCad rejects invalid face indices without silently drawing the default face", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-face-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = makeFont(dir, "Regular");
  const draw = fontFaceIndex => addText({ __drawContour() {} }, 0, 0, "A", {
    layout: "kicad", fontFile, fontFaceIndex, height: 1,
  });
  for (const index of [-1, 0.5, 0x80000000]) assert.throws(() => draw(index), /fontFaceIndex/);
  // The generated file contains a single face.
  assert.throws(() => draw(1), /Cannot load KiCad font face 1/);
});

// A tiny TrueType fixture independent of the host's fonts. opentype.js
// writes CFF, so supply a quadratic glyf outline and legacy pair kerning.
function quadraticFont(dir, withGpos = false) {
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
  if (withGpos) {
    // DFLT/kern selects PairPos format 1, AA = -200 instead of legacy -100.
    tables.GPOS = Buffer.concat([
      words(1, 0, 10, 30, 44),
      words(1), Buffer.from("DFLT"), words(8, 4, 0, 0, 0xffff, 1, 0),
      words(1), Buffer.from("kern"), words(8, 0, 1, 0),
      words(1, 4, 2, 0, 1, 8),
      words(1, 12, 4, 0, 1, 18, 1, 1, 1, 1, 1, -200),
    ]);
  }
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

test("KiCad applies pair kerning through the integer cursor without shifting glyph outlines", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-pair-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = quadraticFont(dir);
  const dump = text => JSON.parse(execFileSync(probe, [file, text], { encoding: "utf8" }));
  const [plain] = dump("A");
  const [first, second] = dump("AA");
  // The 1 mm AA fixture advances its KiCad IU cursor by 769853 nm per glyph.
  assert.equal(Math.round(first.advance * 1e6), 769853);
  assert.equal(second.advance, first.advance);
  // Truncate each 0.6 em advance separately, including half the pair's
  // -0.1 em adjustment for each member. The face size is 1433 units.
  const advanceNm = em => Math.round(Math.trunc(em * 1433) * 1.4e6 / 1433);
  assert.equal(Math.round(plain.advance * 1e6), advanceNm(0.6));
  assert.equal(Math.round(second.advance * 1e6), advanceNm(0.55));
  // KiCad 10.0.8 plots AA at x=10 mm with region starts 10000000 and
  // 10769853 nm. Adding the placement offset would shift the second A.
  assert.deepEqual(first.contours, plain.contours);
  assert.deepEqual(second.contours, first.contours);
  const dx = first.advance + second.contours[0][0][0] - first.contours[0][0][0];
  assert.equal(Math.round(dx * 1e6), 10769853 - 10000000);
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

test("KiCad legacy kerning profiles apply each pair once and isolate the shape cache", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-kern-"));
  const prior = process.env.JSGERBV_KICAD_KERNING;
  t.after(() => {
    if (prior === undefined) delete process.env.JSGERBV_KICAD_KERNING;
    else process.env.JSGERBV_KICAD_KERNING = prior;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const fontFile = quadraticFont(dir);
  const [plain] = JSON.parse(execFileSync(probe, [fontFile, "A"]));
  const glyphs = JSON.parse(execFileSync(probe, ["--kern-advance", fontFile, "AAA"]));
  const advance = Math.trunc(0.5 * 1433) * 1.4 / 1433;
  for (const g of glyphs.slice(0, 2)) {
    assert.deepEqual(g.contours, plain.contours);
    assert.equal(Math.round(g.advance * 1e6), Math.round(advance * 1e6));
  }
  assert.deepEqual(glyphs[2], plain);
  function starts(mode) {
    process.env.JSGERBV_KICAD_KERNING = mode;
    const result = [];
    addText({ __drawContour: ring => result.push(Math.round((ring[0].x - 10) * 1e6)) },
      10, -10, "AA", {
        layout: "kicad", fontFamily: family, fontFile, height: 1, charWidth: 1,
        align: "left", valign: "bottom",
      });
    return result;
  }
  assert.deepEqual(starts("native"), [0, 769853]);
  // Drawing truncates the world coordinate again at the nanometre boundary.
  assert.deepEqual(starts("advance"), [0, Math.trunc(advance * 1e6)]);
  assert.deepEqual(starts("native"), [0, 769853]);
  assert.throws(() => starts("unknown"), /JSGERBV_KICAD_KERNING/);
});

test("KiCad advance profile preserves GPOS positioning when a legacy table also exists", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-gpos-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = quadraticFont(dir, true);
  const native = JSON.parse(execFileSync(probe, [file, "AA"]));
  const advance = JSON.parse(execFileSync(probe, ["--kern-advance", file, "AA"]));
  assert.deepEqual(advance, native);
  assert.deepEqual(native.map(g => Math.round(g.advance * 1e6)),
    [0.4, 0.6].map(em => Math.round(Math.trunc(1433 * em) * 1.4e6 / 1433)));
});

test("KiCad measures outline tabs on the board and draws them from the aligned anchor", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-outline-tabs-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = quadraticFont(dir);
  // KiCad 10.0.8 Gerber region starts relative to the anchor, in nm.
  // The same string measures differently as the anchor crosses a tab stop.
  const cases = [
    [10, "\tA", "center", true, [-2400000]],
    [10, "A\tA", "center", false, [-1419609, 2400000]],
    [10, "A\tA", "right", false, [-2839218, 2400000]],
    [10.9, "A\tA", "right", true, [1939218, -2400000]],
    [-10, "A\tA", "right", false, [-6039219, -2400000]],
    [12, "A\tA", "right", false, [-3239218, 0]],
    [10, "A\t\tA\t", "center", false, [-3400000, 2400000]],
    [12, "A\tA\tA", "right", false, [-5639218, -2400000, 2400000]],
  ];
  for (const [x, text, align, mirrorX, expected] of cases) {
    const starts = [];
    addText({ __drawContour: ring => starts.push(Math.round((ring[0].x - x) * 1e6)) },
      x, -10, text, {
        layout: "kicad", fontFamily: family, fontFile, height: 1, charWidth: 1,
        align, mirrorX, valign: "bottom",
      });
    assert.deepEqual(starts, expected, JSON.stringify({ x, text, align, mirrorX }));
  }
});

function makeFont(dir, styleName, weight) {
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
  if (weight !== undefined) font.tables.os2.usWeightClass = weight;
  const file = path.join(dir, styleName + ".otf");
  fs.writeFileSync(file, Buffer.from(font.toArrayBuffer()));
  return file;
}

test("KiCad manufacturing font profile exposes the declared Black weight to both Fontconfig paths", {
  skip: !process.env.KICAD_PYTHON,
}, t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-weight-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const profile = path.join(__dirname, "kicad-manufacturing-fonts.conf");
  // Use only the generated face. Prime the cache before enabling the profile
  // so that the test exercises both the cache and direct scan paths.
  for (const [weight, style, expected] of [
    [900, "Regular", "Black"], [400, "Regular", "Regular"], [900, "Italic", "Italic"],
  ]) {
    const dir = fs.mkdtempSync(path.join(root, "face-"));
    const file = makeFont(dir, style, weight);
    const config = path.join(dir, "fonts.conf");
    const write = include => fs.writeFileSync(config,
      `<fontconfig><dir>${dir}</dir><cachedir>${root}/cache</cachedir>${include}</fontconfig>`);
    function select(cmd) {
      return execFileSync(cmd, ["-f", "%{file}|%{index}|%{weight}|%{style[0]}",
        cmd === "fc-scan" ? file : family], {
        env: { ...process.env, FONTCONFIG_FILE: config }, encoding: "utf8",
      });
    }
    write("");
    const before = select("fc-match");
    assert.equal(before.split("|").pop(), style);
    write(`<include>${profile}</include>`);
    for (const cmd of ["fc-match", "fc-scan"]) {
      assert.equal(select(cmd), before.slice(0, before.lastIndexOf("|") + 1) + expected, cmd);
    }
  }
});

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
  // A mark without explicit attachment anchors has no promised ink position,
  // but it must not consume advance or change the following A's local outline.
  assert.equal(glyphs[1].advance, 0);
  assert.deepEqual(glyphs[2].contours, glyphs[0].contours);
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

test("KiCad knockout keeps solid strokes and counters grouped by glyph, drawing dark regions only", {
  skip: !fs.existsSync(probe) && "build scripts/ft-kicad-outline first",
}, t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-knockout-islands-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = makeFont(dir, "Regular");
  for (const angle of [0, 90]) {
    const output = [];
    let calls = 0;
    addText({ __drawContour: (points, clear) => output.push({ points, clear }) }, 10, -20, "TO", {
      layout: "kicad", fontFile, fontFamily: family, height: 1.778, angle, mirrorX: true,
      inverted: true, ttfHoleFill: "nolpc",
      kicadKnockoutRegions(hull, glyphs) {
        calls++;
        assert.equal(hull.length, 4);
        assert.deepEqual(glyphs.map(g => g.map(i => i.holes.length)), [[0, 0], [1]]);
        return [hull, glyphs[1][0].holes[0]];
      },
    });
    assert.equal(calls, 1);
    assert.deepEqual(output.map(r => [r.points.length, r.clear]), [[4, false], [4, false]]);
  }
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
