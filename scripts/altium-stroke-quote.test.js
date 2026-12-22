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
