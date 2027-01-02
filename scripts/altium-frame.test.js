"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const opentype = require("opentype.js");
const { addText } = require("../lib/add-text.js");

// The fixture has a 700-unit cap, a descender and a short lowercase glyph.
// Neither installed fonts nor a native rasterizer determine the measurements.
function fixture(t, symbol = false, editMetrics) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-frame-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "fixture.otf");
  const glyphs = [new opentype.Glyph({ name: ".notdef", advanceWidth: 500 })];
  for (const [name, low, high] of [["U", 0, 800], ["H", 0, 700], ["g", -200, 400], ["n", 0, 400], ["\uf043", 0, 530], ["+", 150, 550]]) {
    const p = new opentype.Path();
    p.moveTo(0, low);
    p.lineTo(0, high);
    p.lineTo(300, high);
    p.lineTo(300, low);
    p.close();
    glyphs.push(new opentype.Glyph({ name, unicode: name.charCodeAt(0), path: p, advanceWidth: 500 }));
  }
  glyphs.push(new opentype.Glyph({ name: "space", unicode: 32, advanceWidth: 250 }));
  const font = new opentype.Font({
    familyName: "FrameFixture", styleName: "Regular", unitsPerEm: 1000,
    ascender: 800, descender: -200, glyphs,
  });
  const data = Buffer.from(font.toArrayBuffer());
  if (symbol) {
    // Same outlines as the Unicode fixture, only the encoding record changes.
    const table = data.readUInt32BE(data.indexOf("cmap") + 8);
    assert.equal(data.readUInt16BE(table + 4), 3);
    assert.equal(data.readUInt16BE(table + 6), 1);
    data.writeUInt16BE(0, table + 6);
  }
  if (editMetrics) editMetrics(data);
  fs.writeFileSync(fontFile, data);
  return (text, valign, angle = 0, options = {}, horizontal = false) => {
    const span = [];
    const image = { __drawContour(points) {
      const values = points.map(p => horizontal ? (angle === 90 ? p.y : p.x) : (angle === 90 ? -p.x : p.y));
      span.push([Math.min(...values), Math.max(...values)]);
    } };
    addText(image, 0, 0, text, {
      layout: "altium", fontFile, height: 2.54, boxHeight: 20, boxWidth: 20,
      valign, angle, mirrorX: true, altiumDeviceEm: 1000, ttfOutlineEngine: "opentype",
      ttfSnapDeviceGrid: true, lineGap: 1, ...options,
    });
    // A 90-degree projection can produce -0 at the anchor.
    return span.map(s => s.map(v => Math.round(v / 0.00254) + 0));
  };
}

test("free TrueType ink bounds count end spaces without stretching the glyphs", t => {
  const draw = fixture(t);
  for (const angle of [0, 90]) {
    for (const [line, width, offset] of [
      ["H", 300, 0], [" H", 550, 250], ["  H", 800, 500], ["H ", 750, 0], [" H ", 1000, 250],
    ]) {
      for (const inkSize of ["auto", { width: width * 0.00254, height: 700 * 0.00254 }]) {
        const opts = { align: "left", boxWidth: 0, boxHeight: 0, inkSize };
        assert.deepEqual(draw(line, "bottom", angle, opts, true), [[-offset - 300, -offset + 0]]);
        assert.deepEqual(draw(line, "bottom", angle, { ...opts, mirrorX: false }, true), [[offset, offset + 300]]);
      }
    }
  }
});

test("mirrored bars share the caption origin and leave the measured letter height clear", t => {
  const draw = fixture(t);
  const barcode = {
    left: 0.254, bottom: 0.254, width: 3.048, height: 3.048, inner: 2.54,
    fixed: true, code39: false, runs: "121", reversed: false,
  };
  const opts = { boxWidth: 0, boxHeight: 0, barcode };
  assert.deepEqual(draw("H", "baseline", 0, opts, true).slice(0, 2), [[-350, -100], [-1100, -850]]);
  assert.deepEqual(draw("H", "baseline", 0, opts).slice(0, 2), [[800, 1100], [800, 1100]]);
  barcode.reversed = true;
  barcode.runs = "";
  const negative = draw("H", "baseline", 0, opts);
  assert.deepEqual(negative, [[0, 800], [1100, 1200], [800, 1100], [800, 1100], [100, 800]]);
});

test("a bottom-left frame lifts descenders and preserves space above the baseline", t => {
  const draw = fixture(t);
  for (const angle of [0, 90]) {
    assert.deepEqual(draw("g", "bottom", angle), [[0, 600]]);
    assert.deepEqual(draw("+", "bottom", angle), [[150, 550]]);
    assert.deepEqual(draw("+g", "bottom", angle), [[350, 750], [0, 600]]);
    assert.deepEqual(draw("g", "bottom", angle, { boxWidth: 0, boxHeight: 0 }), [[-200, 400]]);
  }
});

test("a centered frame keeps the baseline half an ink height below the frame center", t => {
  const draw = fixture(t);
  // "+" occupies 150..550. Its ink sits above the baseline, so the frame
  // centers the ink height on the baseline instead of the ink midpoint.
  for (const angle of [0, 90]) {
    assert.deepEqual(draw("+", "center", angle, { align: "center" }), [[-50, 350]]);
    assert.deepEqual(draw("H", "center", angle, { align: "center" }), [[-350, 350]]);
    assert.deepEqual(draw("g", "center", angle, { align: "center" }), [[-300, 300]]);
  }
});

test("a bottom-center frame keeps the baseline on the frame bottom", t => {
  const draw = fixture(t);
  for (const angle of [0, 90]) {
    const frame = { align: "center" };
    assert.deepEqual(draw("g", "bottom", angle, frame), [[0, 600]]);
    assert.deepEqual(draw("+", "bottom", angle, frame), [[150, 550]]);
    assert.deepEqual(draw("+", "bottom", angle, { align: "right" }), [[150, 550]]);
  }
});

test("centered ink measurements must determine one common device grid", t => {
  const draw = fixture(t);
  const opts = { boxWidth: 0, boxHeight: 0, align: "center", altiumDeviceEm: 13 };
  const render = extra => draw("H", "center", 0, { ...opts, ...extra });
  // 1,000,000 AU / 1001 gives 999 AU per pixel. Each H advances 501 pixels.
  const pixel = 999 * 0.00000254;
  const short = { text: "H", width: 300 * pixel, height: 701 * pixel };
  const long = { ...short, text: "HHHHH", width: (300 + 4 * 501) * pixel };
  const expected = render({ altiumDeviceEm: 1001 });
  assert.notDeepEqual(expected, render({}));
  assert.deepEqual(render({ altiumInkGroup: [short, long] }), expected);
  assert.deepEqual(render({ altiumInkGroup: [long, short] }), expected);
  assert.deepEqual(render({ altiumInkGroup: [short] }), render({}));
  assert.deepEqual(render({ altiumInkGroup: [short, long, { ...short, width: 2 * short.width }] }), render({}));
});

test("mirrored inverted label positions the rectangle independently of its descender", t => {
  const draw = fixture(t);
  const opts = { inverted: true, invertedRect: true, boxHeight: 2.54 };
  assert.deepEqual(draw("g", "baseline", 90, {
    ...opts, boxOrigin: { x: 0.762, y: 0 },
  }), [[-300, 700], [-200, 400]]);
  assert.deepEqual(draw("g", "baseline", 0, {
    ...opts, boxOrigin: { x: 0, y: -0.762 },
  }), [[-300, 700], [-200, 400]]);
});

test("only the Windows Symbol encoding maps a byte into the F000 page", t => {
  const unicode = fixture(t);
  const symbol = fixture(t, true);
  assert.deepEqual(unicode("C", "baseline"), []);
  assert.deepEqual(symbol("C", "baseline"), [[0, 530]]);
  assert.deepEqual(symbol("\uf043", "baseline"), unicode("\uf043", "baseline"));
});

test("a symbol face keeps a byte that already owns an outline", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-symbol-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "logo.otf");
  const glyphs = [new opentype.Glyph({ name: ".notdef", advanceWidth: 500 })];
  for (const [name, high] of [["A", 640], ["\uf041", 0], ["\uf020", 0]]) {
    const p = new opentype.Path();
    if (high) {
      p.moveTo(0, 0);
      p.lineTo(0, high);
      p.lineTo(300, high);
      p.lineTo(300, 0);
      p.close();
    }
    glyphs.push(new opentype.Glyph({ name, unicode: name.charCodeAt(0), path: p, advanceWidth: name === "\uf020" ? 250 : 500 }));
  }
  const font = new opentype.Font({
    familyName: "LogoFixture", styleName: "Regular", unitsPerEm: 1000,
    ascender: 800, descender: -200, glyphs,
  });
  const data = Buffer.from(font.toArrayBuffer());
  const table = data.readUInt32BE(data.indexOf("cmap") + 8);
  data.writeUInt16BE(0, table + 6);
  fs.writeFileSync(fontFile, data);
  const span = [];
  addText({ __drawContour(points) {
    span.push([Math.min(...points.map(p => p.y)), Math.max(...points.map(p => p.y))]);
  } }, 0, 0, "A", {
    layout: "altium", fontFile, height: 2.54, boxHeight: 20, boxWidth: 20,
    valign: "baseline", altiumDeviceEm: 1000, ttfOutlineEngine: "opentype",
    ttfSnapDeviceGrid: true,
  });
  assert.equal(span.length, 1);
  assert.ok(span[0][1] > span[0][0]);
  // A space with no outline still owns its advance in the Symbol cmap.
  const offset = text => {
    const starts = [];
    addText({ __drawContour(points) { starts.push(Math.min(...points.map(p => p.x))); } },
      0, 0, text, {layout: "altium", fontFile, height: 2.54, valign: "baseline",
        altiumDeviceEm: 1000, ttfOutlineEngine: "opentype", ttfSnapDeviceGrid: true});
    assert.equal(starts.length, 2);
    return starts[1] - starts[0];
  };
  assert.equal(offset("A A"), offset("A\uf020A"));
  assert.ok(offset("A A") > offset("AA"));
});

test("a centered rectangle aligns both short and tall ink about its midpoint", t => {
  const draw = fixture(t);
  for (const boxHeight of [2.54, 5.08]) {
    for (const angle of [0, 90]) {
      const frame = { boxHeight, inverted: true, invertedRect: true, align: "center" };
      const half = Math.round(boxHeight / 0.00508);
      assert.deepEqual(draw("g", "center", angle, frame), [[-half, half], [-300, 300]]);
      assert.deepEqual(draw("U", "center", angle, frame), [[-half, half], [-400, 400]]);
    }
  }
});

test("automatic negative text includes the descender and symmetric clearance on both axes", t => {
  const draw = fixture(t);
  for (const angle of [0, 90]) {
    for (const margin of [0, 100]) {
      const opts = { inverted: true, knockoutMargin: margin * 0.00254, boxWidth: 0, boxHeight: 0 };
      assert.deepEqual(draw("g", "baseline", angle, opts), [
        [-200 - margin, 400 + margin], [-200, 400],
      ]);
    }
  }
});

test("centered automatic knockout follows the current ink after the string changes", t => {
  const draw = fixture(t);
  const options = { inverted: true, knockoutMargin: 0.254, boxWidth: 0, boxHeight: 0, align: "center" };
  for (const angle of [0, 90]) {
    const box = text => draw(text, "center", angle, options, true)[0];
    assert.deepEqual(box("H"), [-250, 250]);
    assert.deepEqual(box("HHH"), [-750, 750]);
    assert.deepEqual(draw("g", "center", angle, options), [[-400, 400], [-300, 300]]);
  }
});

test("automatic negative text counts edge spaces without stretching the ink", t => {
  const draw = fixture(t);
  const options = { inverted: true, knockoutMargin: 0.254, boxWidth: 0, boxHeight: 0, mirrorX: false };
  for (const angle of [0, 90]) {
    const line = s => draw(s, "baseline", angle, options, true);
    assert.deepEqual(line("H"), [[-100, 400], [0, 300]]);
    assert.deepEqual(line(" H"), [[-100, 650], [250, 550]]);
    assert.deepEqual(line("H "), [[-100, 850], [0, 300]]);
    assert.deepEqual(line("  H  "), [[-100, 1600], [500, 800]]);
  }
});

test("AD line gaps follow ink edges including descenders in rotated frames", t => {
  const draw = fixture(t);
  assert.deepEqual(draw("g\r\nn", "top", 90), [[-600, 0], [-1140, -740]]);
  assert.deepEqual(draw("g\nn", "center"), [[-30, 570], [-570, -170]]);
  assert.deepEqual(draw("g\nn", "bottom"), [[540, 1140], [0, 400]]);
});

test("AD paragraph terminator does not consume an explicit empty line", t => {
  const draw = fixture(t);
  assert.deepEqual(draw("H\n", "bottom"), [[0, 700]]);
  assert.deepEqual(draw("H\n\n", "bottom"), [[840, 1540]]);
  assert.deepEqual(draw("H\n\nH", "top"), [[-700, 0], [-2380, -1680]]);
});

test("lower-left ink dimensions constrain ascenders and descenders on the same grid", t => {
  const draw = fixture(t);
  const opts = { boxWidth: 0, boxHeight: 0, align: "left", altiumDeviceEm: 13 };
  const render = extra => draw("g", "bottom", 0, { ...opts, ...extra });
  // At 1001 ppem, the top of H rounds to 701, while the two edges
  // of g round separately to 400 and -200. Rounding the span gives 601.
  const pixel = 999 * 0.00000254;
  const cap = { text: "H", width: 300 * pixel, height: 701 * pixel, bottom: true };
  const desc = { ...cap, text: "g", height: 600 * pixel };
  const expected = render({ altiumDeviceEm: 1001 });
  assert.notDeepEqual(expected, render({}));
  assert.deepEqual(render({ altiumInkGroup: [cap, desc] }), expected);
  assert.deepEqual(render({ altiumInkGroup: [desc, cap] }), expected);
  // A contradictory label invalidates the grid for the entire group.
  assert.deepEqual(render({ altiumInkGroup: [cap, desc, { ...desc, height: 601 * pixel }] }), render({}));
});

test("rotated free labels retain the local ink anchor without scaling to board bounds", t => {
  const draw = fixture(t);
  const opts = { boxWidth: 0, boxHeight: 0, align: "left", inkSize: { width: 9, height: 12 } };
  assert.deepEqual(draw("g", "bottom", 90, opts), [[0, 600]]);
});

test("a natural ink anchor keeps the glyph height and accounts for the descender", t => {
  const draw = fixture(t);
  for (const angle of [0, 90]) for (const mirrorX of [false, true]) {
    const opts = { boxWidth: 0, boxHeight: 0, align: "left", mirrorX, inkSize: "auto" };
    assert.deepEqual(draw("g", "bottom", angle, opts), [[0, 600]]);
    assert.deepEqual(draw("g", "baseline", angle, opts), [[-200, 400]]);
  }
});

test("reflowable knockout uses the inner width, descenders and anchored minimum height", t => {
  const draw = fixture(t);
  const frame = { inverted: true, invertedRect: true, boxWidth: 2.794, boxHeight: 2.54 };
  for (const angle of [0, 90]) {
    // The two words occupy 1050 units. A 100-unit border leaves 900 units.
    assert.deepEqual(draw("H g", "bottom", angle, { ...frame, knockoutMargin: 0.254 }),
      [[0, 1640], [840, 1540], [100, 700]]);
    assert.deepEqual(draw("H g", "center", angle, { ...frame, knockoutMargin: 0.254 }),
      [[-820, 820], [20, 720], [-720, -120]]);
    assert.deepEqual(draw("g", "bottom", angle, { ...frame, knockoutMargin: 0 }),
      [[0, 1000], [0, 600]]);
    assert.deepEqual(draw("g", "bottom", angle, frame), [[0, 1000], [-200, 400]]);
  }
});

test("an explicit Altium stroke face retains its glyph fallback and advances", () => {
  const render = text => {
    const segments = [];
    addText({ addLine: (...args) => segments.push(args) }, 0, 0, text,
      { layout: "altium", height: 1.524, strokeFont: "default", strokeWidth: 0.254 });
    return segments;
  };
  const normal = render("A?B");
  assert.ok(normal.length > 3);
  assert.deepEqual(render("AŠB"), normal);
});

test("a zero WinDescent and a zero hhea descender preserve the entire Altium cell", t => {
  const draw = descent => fixture(t, false, data => {
    const hhea = data.readUInt32BE(data.indexOf("hhea") + 8);
    const os2 = data.readUInt32BE(data.indexOf("OS/2") + 8);
    data.writeInt16BE(descent, hhea + 6);
    data.writeUInt16BE(800, os2 + 74);
    data.writeUInt16BE(0, os2 + 76);
  })("U", "baseline");
  assert.deepEqual(draw(0), [[0, 1000]]);
  assert.deepEqual(draw(-200), [[0, 800]]);
});

test("positive descender restores a wrapped WinDescent only with both signed metrics", t => {
  const draw = typo => fixture(t, false, data => {
    const hhea = data.readUInt32BE(data.indexOf("hhea") + 8);
    const os2 = data.readUInt32BE(data.indexOf("OS/2") + 8);
    data.writeInt16BE(30, hhea + 6);
    data.writeInt16BE(typo, os2 + 70);
    data.writeUInt16BE(800, os2 + 74);
    data.writeUInt16BE(65536 - 30, os2 + 76);
  })("U", "baseline");
  // The signed cell height is 770. An unrelated large unsigned value stays intact.
  assert.deepEqual(draw(30), [[0, 1039]]);
  assert.deepEqual(draw(-30), [[0, 12]]);
});

test("a declared variable-font instance selects the named axis coordinates", t => {
  const pcb = "/Users/xiejing/huaqiu/PCB_V5/temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards/AD0948/AD0948.PcbDoc";
  if (!fs.existsSync(pcb)) {
    t.skip("AD0948 sample is not available");
    return;
  }
  const { variableFontCoordinates } = require("../lib/variable-font.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-varfont-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "bahnschrift.ttf");
  const load = (file) => require(path.join("/Users/xiejing/huaqiu/PCB_V5/lite/dist", file));
  const { AltiumCfb } = load("src/altium/cfb");
  const { parseAltiumEmbeddedFonts } = load("src/altium/fontScan");
  const cfb = new AltiumCfb();
  cfb.open(pcb);
  const faces = [];
  parseAltiumEmbeddedFonts(cfb, faces, []);
  const face = faces.find((item) => /Bahnschrift/i.test(item.familyName));
  assert.ok(face);
  fs.writeFileSync(fontFile, face.data);
  assert.deepEqual(variableFontCoordinates(fontFile, "Bahnschrift SemiBold"), { wght: 600, wdth: 100 });
  assert.equal(variableFontCoordinates(fontFile, "Bahnschrift"), null);
  const width = (family) => {
    const contours = [];
    addText({ __drawContour(points) { contours.push(points); } }, 0, 0, "E", {
      layout: "altium", fontFile, fontFamily: family, height: 4,
      align: "left", valign: "baseline", altiumDeviceEm: 1400,
      ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype",
    });
    let x0 = Infinity, x1 = -Infinity;
    for (const pts of contours) for (const p of pts) {
      x0 = Math.min(x0, p.x);
      x1 = Math.max(x1, p.x);
    }
    return x1 - x0;
  };
  const regular = width("Bahnschrift");
  const semibold = width("Bahnschrift SemiBold");
  assert.ok(semibold > regular + 0.02, `${semibold} vs ${regular}`);
});

test("an overlapping crossbar stays solid instead of clearing the stem", t => {
  const gerbv = require("../index.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-crossbar-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "crossbar.otf");
  const rect = (x0, y0, x1, y1) => {
    const p = new opentype.Path();
    p.moveTo(x0, y0);
    p.lineTo(x0, y1);
    p.lineTo(x1, y1);
    p.lineTo(x1, y0);
    p.close();
    return p;
  };
  const e = new opentype.Path();
  for (const part of [rect(0, 0, 80, 700), rect(40, 0, 300, 80), rect(40, 310, 260, 390), rect(40, 620, 300, 700)]) {
    for (const cmd of part.commands) e.commands.push(cmd);
  }
  const o = new opentype.Path();
  for (const cmd of rect(0, 0, 400, 700).commands) o.commands.push(cmd);
  for (const cmd of rect(80, 80, 320, 620).commands) o.commands.push(cmd);
  const font = new opentype.Font({
    familyName: "CrossbarFixture", styleName: "Regular", unitsPerEm: 1000,
    ascender: 800, descender: -200,
    glyphs: [
      new opentype.Glyph({ name: ".notdef", advanceWidth: 500 }),
      new opentype.Glyph({ name: "E", unicode: 69, path: e, advanceWidth: 400 }),
      new opentype.Glyph({ name: "O", unicode: 79, path: o, advanceWidth: 500 }),
    ],
  });
  fs.writeFileSync(fontFile, Buffer.from(font.toArrayBuffer()));
  const plot = (text) => {
    const img = gerbv.createImage({ unit: "mm" });
    addText(img, 0, 0, text, {
      layout: "altium", fontFile, height: 2.54, align: "left", valign: "baseline",
      altiumDeviceEm: 1000, ttfOutlineEngine: "opentype",
    });
    return img.exportRs274x().toString("utf8");
  };
  assert.equal(plot("E").includes("%LPC*%"), false);
  assert.equal(plot("O").includes("%LPC*%"), true);
});

test("a solid island inside a counter stays filled", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-island-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "island.otf");
  const rect = (x0, y0, x1, y1) => {
    const p = new opentype.Path();
    p.moveTo(x0, y0);
    p.lineTo(x0, y1);
    p.lineTo(x1, y1);
    p.lineTo(x1, y0);
    p.close();
    return p;
  };
  const glyph = new opentype.Path();
  // Outer ring, counter, and a solid mark whose edge sits just outside the counter.
  for (const part of [rect(0, 0, 700, 700), rect(80, 80, 620, 620), rect(200, 200, 500, 500)]) {
    for (const cmd of part.commands) glyph.commands.push(cmd);
  }
  const font = new opentype.Font({
    familyName: "IslandFixture", styleName: "Regular", unitsPerEm: 1000,
    ascender: 800, descender: -200,
    glyphs: [
      new opentype.Glyph({ name: ".notdef", advanceWidth: 500 }),
      new opentype.Glyph({ name: "Q", unicode: 81, path: glyph, advanceWidth: 800 }),
    ],
  });
  fs.writeFileSync(fontFile, Buffer.from(font.toArrayBuffer()));
  const drawn = [];
  addText({ __drawContour(points, clear) { drawn.push({ clear: !!clear, n: points.length }); } }, 0, 0, "Q", {
    layout: "altium", fontFile, height: 2.54, align: "left", valign: "baseline",
    altiumDeviceEm: 1000, ttfOutlineEngine: "opentype",
  });
  assert.deepEqual(drawn.map(item => item.clear), [false, true, false]);
});

test("a declared inverted stroke rectangle fills the source box even when the label is blank", () => {
  const drawn = [];
  addText({
    __drawContour(points, clear) { drawn.push({ clear: !!clear, points }); },
    addLine() {},
  }, 0, 0, "      ", {
    layout: "altium", height: 1.016, align: "center", valign: "middle",
    inverted: true, invertedRect: true, boxWidth: 11.2655, boxHeight: 2.27014, angle: 90,
  });
  assert.equal(drawn.length, 1);
  assert.equal(drawn[0].clear, false);
  const xs = drawn[0].points.map(p => p.x);
  const ys = drawn[0].points.map(p => p.y);
  assert.ok(Math.abs(Math.max(...xs) - Math.min(...xs) - 2.27014) < 1e-6);
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 11.2655) < 1e-6);
});

test("a free inverted rectangle recovers its corner from the baseline, border, and glyph descent", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-inv-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "inv.otf");
  const glyph = new opentype.Glyph({
    name: "g", unicode: 103, advanceWidth: 500,
    path: (() => { const p = new opentype.Path(); p.moveTo(0, -200); p.lineTo(0, 400); p.lineTo(300, 400); p.lineTo(300, -200); p.close(); return p; })(),
  });
  const font = new opentype.Font({
    familyName: "InvFixture", styleName: "Regular", unitsPerEm: 1000,
    ascender: 800, descender: -200,
    glyphs: [new opentype.Glyph({ name: ".notdef", advanceWidth: 500 }), glyph],
  });
  fs.writeFileSync(fontFile, Buffer.from(font.toArrayBuffer()));
  const drawn = [];
  addText({ __drawContour(points) { drawn.push(points); } }, 10, 20, "g", {
    layout: "altium", fontFile, height: 1, align: "left", valign: "baseline",
    inverted: true, invertedRect: true, boxWidth: 1.2, boxHeight: 1.4,
    knockoutMargin: 0.2, ttfOutlineEngine: "opentype",
  });
  const box = drawn.find(points => points.length === 4);
  assert.ok(box);
  const xs = box.map(p => p.x), ys = box.map(p => p.y);
  assert.ok(Math.abs(Math.min(...xs) - 9.8) < 1e-6);
  assert.ok(Math.abs(Math.min(...ys) - (20 - 200 / 600 - 0.2)) < 1e-6);
  // A zero inset does not remove the part of the glyph below its baseline.
  drawn.length = 0;
  addText({ __drawContour(points) { drawn.push(points); } }, 10, 20, "g", {
    layout: "altium", fontFile, height: 1, align: "left", valign: "baseline",
    inverted: true, invertedRect: true, boxWidth: 1.2, boxHeight: 1.4,
    knockoutMargin: 0, ttfOutlineEngine: "opentype",
  });
  const flush = drawn.find(points => points.length === 4);
  assert.ok(Math.abs(Math.min(...flush.map(p => p.x)) - 10) < 1e-6);
  assert.ok(Math.abs(Math.min(...flush.map(p => p.y)) - (20 - 200 / 600)) < 1e-6);
  drawn.length = 0;
  addText({ __drawContour(points) { drawn.push(points); } }, 0.2, 0.4, "g", {
    layout: "altium", fontFile, height: 1, align: "left", valign: "baseline",
    inverted: true, invertedRect: true, boxWidth: 1.2, boxHeight: 1.4,
    boxOrigin: { x: 0, y: 0 }, knockoutMargin: 0.2, ttfOutlineEngine: "opentype",
  });
  const declared = drawn.find(points => points.length === 4);
  assert.equal(Math.min(...declared.map(p => p.y)), 0);
});

test("barcode modules round once in AU before mirror and sheet projection", t => {
  const points = [];
  const plot = (x, y) => {
    points.push(Math.round(-x / 0.00000254));
    return [x, y];
  };
  const barcode = { left: 0, bottom: 0, width: 2.54, height: 3.048, inner: 2.54,
    fixed: true, code39: false, runs: "111", reversed: false, plot };
  fixture(t)("H", "bottom", 0, {barcode});
  assert.deepEqual(points.map(x => x || 0), [0,333333,333333,0,666666,999999,999999,666666]);
});

test("a linear horizontal metric keeps the first pen bearing across frame alignments", t => {
  const v5 = path.resolve(__dirname, "../../PCB_V5");
  const board = path.join(v5, "temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards/AD0806/AD0806.PcbDoc");
  const src = path.join(process.env.AD1000_DIST || path.join(v5, "lite/dist"), "src/altium");
  if (!fs.existsSync(board) || !fs.existsSync(path.join(src, "cfb.js"))) {
    return t.skip("requires the local Altium font fixture and Lite reader");
  }
  const cfb = new (require(path.join(src, "cfb")).AltiumCfb)();
  cfb.open(board);
  const fonts = [];
  require(path.join(src, "fontScan")).parseAltiumEmbeddedFonts(cfb, fonts, []);
  const font = fonts.find(f => f.familyName.startsWith("Montserrat"));
  assert.ok(font);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-frame-bearing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const fontFile = path.join(dir, "face.ttf");
  fs.writeFileSync(fontFile, font.data);
  const bounds = (text, align, mirrorX = false) => {
    const xs = [];
    const unit = Math.floor(Math.round(7 / 0.00000254) / 1080) * 0.00000254;
    addText({ __drawContour(pts) { for (const p of pts) xs.push(p.x / unit); } }, 0, 0, text, {
      layout: "altium", fontFile, fontFamily: "Montserrat", bold: true, height: 7,
      boxWidth: 32, boxHeight: 12, align, mirrorX, valign: "center",
      altiumDeviceEm: 1080, ttfSnapDeviceGrid: true, ttfOutlineEngine: "freetype",
    });
    return [Math.min(...xs), Math.max(...xs)].map(v => Math.round(v * 2) / 2);
  };
  // At 783 ppem the design bearings for G and F are 31 and 65 pixels.
  // Their hinted edges are 30 and 64. The first T has no such offset.
  assert.equal(bounds("Giggle", "left")[0], -1);
  assert.equal(bounds("T", "left")[0], 0);
  assert.equal(bounds("G", "right")[1], -1);
  assert.deepEqual(bounds("FRI3D", "center", true), [-1173.5, 1175.5]);
  assert.deepEqual(bounds("CAMP", "center", true), [-1215, 1217]);
});
