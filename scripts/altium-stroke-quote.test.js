"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { addText } = require("../lib/add-text.js");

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
