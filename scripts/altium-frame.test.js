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
