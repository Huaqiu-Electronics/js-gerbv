"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { addText } = require("../lib/add-text.js");

test("Default frame passes only spaces starting outside the line to the next row", () => {
  function draw(text, columns) {
    const lines = [];
    addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 0, 0, text, {
      layout: "altium", strokeFont: "default", align: "center", valign: "center",
      height: 1.2, strokeWidth: 0.1, boxHeight: 6, boxWidth: 0.2 + 1.2 * columns / 6.00194,
    });
    return lines;
  }
  // A advances six columns. Its ink occupies fewer columns than the advance.
  assert.deepEqual(draw("AA \r\nB", 11), draw("AA\n B", 11));
  assert.deepEqual(draw("AA \nB", 13), draw("AA\nB", 13));
  assert.deepEqual(draw("AA  \nB", 13), draw("AA\n B", 13));
  assert.notDeepEqual(draw("AA \nB", 11), draw("AA\nB", 11));
});

test("Altium stroke endpoints use the plot grid after rotation and reflection", () => {
  const lines = [];
  addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 1.234567, 2.345678, "AB", {
    layout: "altium", strokeFont: "default", height: 0.55, strokeWidth: 0.15,
    angle: 90, mirrorX: true, valign: "baseline",
  });
  assert.ok(lines.length > 2);
  for (const value of lines.flat()) assert.equal(value, Number(value.toFixed(5)));
});

test("Default double quote occupies two apostrophe cells, including the trailing advance", () => {
  // Check the following glyph as well as both strokes, in local and mirrored axes.
  for (const angle of [0, 270]) {
    const draw = text => {
      const segments = [];
      addText({ addLine: (x, y, u, v) => segments.push([x, y, u, v]) }, 0, 0, text, {
        layout: "altium", strokeFont: "default", height: 1.5,
        strokeWidth: 0.2, mirrorX: angle === 270, angle,
      });
      return segments;
    };
    const double = draw('"A"B');
    const singles = draw("''A''B");
    assert.ok(double.length > 8);
    assert.equal(double.length, singles.length);
    double.forEach((line, i) => line.forEach((v, j) =>
      assert.ok(Math.abs(v - singles[i][j]) < 1e-12)));
  }
});

test("AD stroke vertices recover the original grid before scaling, rotation and mirroring", () => {
  function draw(strokeFont, angle) {
    const lines = [];
    addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v].map(n => n || 0)) }, 0, 0, "A", {
      layout: "altium", strokeFont, height: 2.10045, strokeWidth: 0.12,
      angle, mirrorX: angle === 90, align: "left", valign: "baseline",
    });
    return lines[0];
  }
  // At this height one font unit is exactly 0.1 mm.
  assert.deepEqual(draw("sans", 0), [1.6, 0, 0.8, 2.1]);
  assert.deepEqual(draw("serif", 0), [0.9, 2.1, 0.2, 0]);
  assert.deepEqual(draw("sans", 90), [0, -1.6, -2.1, -0.8]);
  assert.deepEqual(draw("serif", 90), [-2.1, -0.9, 0, -0.2]);
});

test("a stroke ordinate without an exact four-decimal round trip stays literal", () => {
  const lines = [];
  addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 0, 0, "B", {
    layout: "altium", strokeFont: "sans", height: 2.10045, strokeWidth: 0.12,
    align: "left", valign: "baseline",
  });
  // The file has 0.8093 here. Unit 17 would encode as 0.8094.
  assert.deepEqual(lines[4], [1.3, 1.9, 1.4, 1.69989]);
});

function plotStrokeAtOrigin(origin, options = {}) {
  const lines = [];
  const image = { addLine: (x, y, u, v) => lines.push([x, y, u, v]) };
  addText(image, 0, 0, "AAAAA", {
    layout: "altium", strokeFont: "default", height: 1.016,
    strokeWidth: 0.1, align: "left", valign: "baseline",
    altiumStrokeOriginAu: origin, ...options,
  });
  return { lines, width: image.__lastTextBounds.width };
}

test("AD stroke advances in whole AU and the relative plot grid uses both original axes", () => {
  const zero = plotStrokeAtOrigin({ x: 0, y: 0 });
  // At 40 mil, Default A advances 399871 AU. The fifth glyph starts
  // after four independently rounded advances, not a scaled string width.
  const advance = Math.round(400000 * 6 / 6.00194);
  assert.equal(advance, 399871);
  assert.equal(Math.round(zero.width * 10000 / 0.0254), 5 * advance);
  assert.deepEqual(zero.lines[25], [4.06269, 0.67711, 4.40125, 1.01567]);
  // The two origins have identical X45 sheet offsets but different AU.
  const shifted = plotStrokeAtOrigin({ x: 1, y: -1 });
  assert.deepEqual(shifted.lines[25], [4.06269, 0.67712, 4.40124, 1.01567]);
  const reflected = plotStrokeAtOrigin({ x: 0, y: 0 }, { angle: 90, mirrorX: true });
  assert.deepEqual(reflected.lines[25], [-0.67711, -4.06269, -1.01567, -4.40125]);
});

test("AD incomplete origins and framed strokes preserve the original layout", () => {
  const old = plotStrokeAtOrigin(undefined);
  assert.deepEqual(old.lines[25], [4.06269, 0.67711, 4.40124, 1.01567]);
  for (const origin of [{ x: 0 }, { y: 1 }, { x: 1, y: NaN }, { x: 0, y: 1.5 }]) {
    assert.deepEqual(plotStrokeAtOrigin(origin), old);
  }
  const box = { boxWidth: 12, boxHeight: 3, align: "center", valign: "center" };
  assert.deepEqual(plotStrokeAtOrigin({ x: 1, y: -1 }, box), plotStrokeAtOrigin(undefined, box));
});
