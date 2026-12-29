"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createDocument, createImage } = require("../index.js");
const { addText } = require("../lib/add-text.js");

test("Allegro stick vertices use the declared board grid after placement", () => {
  const strokes = (opts) => {
    const lines = [];
    addText({ addLine: (...s) => lines.push(s) }, 0, 0, "M", {
      layout: "allegro", strokeFont: "allegro", height: 0.5, charWidth: 0.4,
      strokeWidth: 0.09, fixedAdvance: 0.49, ...opts,
    });
    return lines;
  };
  assert.deepEqual(strokes({ strokeGridMm: 0.0001 })[1], [0.0267, 0.5, 0.2, 0.0833, 0.09, false]);
  assert.deepEqual(strokes({ strokeGridMm: 0.0001, mirrorX: true })[1],
    [-0.0267, 0.5, -0.2, 0.0833, 0.09, false]);
  assert.deepEqual(strokes({ strokeGridMm: 0.0001, clear: true })[1],
    [0.0267, 0.5, 0.2, 0.0833, 0.09, true]);
  assert.deepEqual(strokes({}), strokes({ strokeGridMm: 0 }));
});

test("Allegro N keeps the original ANSI cell ratio through board-grid rounding", () => {
  const lines = [];
  const grid = 0.0000254;
  addText({ addLine: (...s) => lines.push(s) }, 0, 0, "N", {
    layout: "allegro", strokeFont: "allegro", strokeGridMm: grid,
    charWidth: 93000 * grid, height: 3.175, strokeWidth: 0.1524,
  });
  // The right stem is at 28944 / 32767 of the cell. A four-decimal
  // intermediate glyph coordinate would put it one grid step farther right.
  const stem = Math.round(93000 * 28944 / 32767) * grid;
  assert.equal(lines[2][0], stem);
  assert.equal(lines[2][2], stem);
});

test("Allegro centres an odd span before the glyph strokes and mirror", () => {
  const grid = 0.000254;
  for (const mirrorX of [false, true]) {
    const lines = [];
    addText({ addLine: (...s) => lines.push(s) }, 0, 0, "44", {
      layout: "allegro", strokeFont: "allegro", strokeGridMm: grid,
      height: 0.635, charWidth: 2500 * grid, fixedAdvance: 2501 * grid,
      align: "center", strokeWidth: 0.127, mirrorX,
    });
    // Span 5001 gives a left origin at -2501. The stem of 4 is
    // 1750 grid units into its cell, on both sides of the anchor.
    const sign = mirrorX ? -1 : 1;
    assert.equal(lines[0][0], sign * -751 * grid);
    assert.equal(lines[3][0], sign * 1750 * grid);
  }
});

test("Allegro film converts mils to inches before rounding half words to even", () => {
  const grid = 0.00000254;
  const settings = { precision: 6, inchApertureQuantize: true };
  for (const mirrorX of [false, true]) {
    const sign = mirrorX ? -1 : 1;
    for (const [anchor, expected] of [[6, 228630], [16, 228650], [26, 228650]]) {
      const img = mirrorX ? createDocument(settings).createLayer() : createImage(settings);
      // H starts at board unit 89999. The three placements give
      // 9000.500000000002, 9001.5 and 9002.5 in six-place inch words.
      img.addText(sign * anchor * grid, 0, "H", {
        layout: "allegro", strokeFont: "allegro", strokeGridMm: grid,
        charWidth: 1.524, height: 2.032, strokeWidth: 0.254, mirrorX,
      });
      const first = img.exportRs274x().toString().match(/G01X(-?\d+)Y\d+D02/);
      assert.equal(Number(first[1]), sign * expected);
    }
  }
});

// A coordinate word has an implied decimal point before its last six
// digits. Insert it as text so the decimal literal is rounded just once.
function readWord(word) {
  const digits = word.replace(/^-/, "").padStart(7, "0");
  const inches = Number(digits.slice(0, -6) + "." + digits.slice(-6));
  return word.startsWith("-") ? -inches : inches;
}

test("film XY preserves signed MOIN words on both sides of metric half steps", () => {
  const image = createImage({ inchApertureQuantize: true });
  const expected = [];
  for (const whole of [0, 1, 2, 12]) {
    for (const fraction of ["000025", "498424", "498425", "498426", "598425", "999975"]) {
      const x = readWord(whole + fraction) * 25.4;
      const y = readWord("-" + whole + fraction) * 25.4;
      image.addLine(x, y, y, x, 0.18);
      image.addFlashCircle(x, y, 0.18);
      const a = Math.round(Number(x.toFixed(5)) * 1e6);
      const b = Math.round(Number(y.toFixed(5)) * 1e6);
      expected.push([a, b, 2], [b, a, 1], [a, b, 3]);
    }
  }
  const gerber = image.exportRs274x().toString();
  const actual = [...gerber.matchAll(/X(-?\d+)Y(-?\d+)D0([123])\*/g)];
  assert.deepEqual(actual.map((m) => m.slice(1).map(Number)), expected);
  assert.match(gerber, /C,0\.1800098\*/);
});

test("a line and arc share one MOIN vertex at the precision of the relative centre", () => {
  const image = createImage({ inchApertureQuantize: true });
  image.addLine(0, 0, 3.470834, 63.558217, 0.1524);
  image.addArc(-0.007137, 56.465013, 3.470834, 63.558217, 3.470834, 49.371809, 0.1524, true);
  const gerber = image.exportRs274x().toString();
  assert.match(gerber, /G01X003470834Y063558217D01\*\nG75\*\nG02X003470834Y049371809I-003477971J-007093204D01\*/);
});

test("axis-aligned strokes stay axial when only one end meets an arc", () => {
  const image = createImage({ inchApertureQuantize: true });
  image.addLine(-1.007135, 4, -1.007135, 0, 0.1524);
  image.addArc(0, 0, -1.007135, 0, 0, 1.007135, 0.1524, true);
  image.addLine(0, 1.007135, 4, 1.007135, 0.1524);
  const gerber = image.exportRs274x().toString();
  assert.equal(gerber.match(/X-001007135Y/g)?.length, 2);
  assert.equal(gerber.match(/Y001007135[ID]/g)?.length, 2);
});

test("NC paths preserve pen lifts, labels and immutable aperture geometry", () => {
  const image = createImage();
  const cross = [[[1, 0], [-1, 0]], [[0, 1], [0, -1]]];
  assert.ok(image.addFlashDrillPaths(1, 2, 0.1, cross));
  assert.ok(image.addFlashDrillPaths(3, 4, 0.1, cross));
  assert.ok(image.addFlashDrillPaths(5, 6, 0.1, cross, { text: "AB", size: 1, x: 1, y: 0 }));
  cross[1][0][1] = NaN;
  assert.equal(image.addFlashDrillPaths(2, 1, 0.1, cross), false);
  const text = image.exportRs274x().toString();
  assert.equal(text.match(/%AMDrill/g).length, 2);
  assert.equal(text.match(/D03\*/g).length, 3);
  const plain = text.split("%AMDrill")[1].split("%")[0];
  assert.equal(plain.match(/^20,/gm).length, 2);
  assert.equal(plain.match(/^1,/gm).length, 4);
  assert.doesNotMatch(text, /NaN/);
});

test("an unframed NC tool number has only its own strokes", () => {
  const image = createImage();
  assert.equal(image.addFlashDrillPaths(0, 0, 0.1, []), false);
  assert.ok(image.addFlashDrillPaths(0, 0, 0.1, [], { text: "H", x: 0, y: -0.5, size: 1 }));
  const text = image.exportRs274x().toString();
  assert.equal(text.match(/^20,/gm).length, 3);
  assert.equal(text.match(/D03\*/g).length, 1);
});

test("NC symbols share apertures only for the same glyph and dimensions", () => {
  const image = createImage({ inchApertureQuantize: true });
  for (const [i, letter] of ["A", "A", "B"].entries()) {
    assert.ok(image.addFlashDrillSymbol(i, 1, 0.762, 0.1524, letter, 0.0000254));
  }
  assert.equal(image.addFlashDrillSymbol(1, 1, 0, 0.1524, "C", 0.0000254), false);
  const text = image.exportRs274x().toString();
  assert.equal(text.match(/%AMDrill/g).length, 2);
  assert.equal(text.match(/D03\*/g).length, 3);
  assert.match(text, /1,1,0\.1524000,0\.3810000,0\.0000000\*/);
});

test("NC circle vectors depend on diameter, while the letter uses its own grid", () => {
  const vectors = grid => {
    const image = createImage({ inchApertureQuantize: true });
    assert.ok(image.addFlashDrillSymbol(1, 2, 1.143, 0.127, "B", grid));
    return image.exportRs274x().toString().split("\n").filter(line => line.startsWith("20,"));
  };
  const a = vectors(0.000254), b = vectors(0.001);
  assert.deepEqual(a.slice(0, 36), b.slice(0, 36));
  assert.notDeepEqual(a.slice(36), b.slice(36));
  assert.match(a[0], /0\.5715000,0\.0000000,0\.5628132,-0\.0992378,0\*/);
  assert.match(a[35], /0\.5715000,0\.0000000,0\*/);
});

test("Cadence obround quantizes the unrotated length independently of its cap centers", () => {
  const v = 0.05 / Math.sqrt(2);
  const draw = (inchApertureQuantize, offset = 0) => {
    const img = createImage({ inchApertureQuantize });
    img.addFlashHorizOval(0, 0, 0.51, v + offset, -v, -v + offset, v, false);
    return img.exportRs274x().toString();
  };
  const text = draw(true);
  assert.match(text, /21,1,0\.0999998,0\.5100066,0\.00000,0\.00000,135\.0000000\*/);
  assert.match(text, /1,1,0\.5100066,0\.0353568,-0\.0353568\*/);
  assert.match(text, /1,1,0\.5100066,-0\.0353568,0\.0353568\*/);
  assert.match(draw(false), /%ADD\d+HorizOval,/);
  assert.match(draw(true, 0.1), /%ADD\d+HorizOval,/);
});

test("ordinary metric coordinates retain all six digits", () => {
  const image = createImage();
  image.addLine(1.234567, -2.345678, 3.456789, -4.567891, 0.18);
  const gerber = image.exportRs274x().toString();
  assert.match(gerber, /X001234567Y-002345678D02\*/);
  assert.match(gerber, /X003456789Y-004567891D01\*/);
});
