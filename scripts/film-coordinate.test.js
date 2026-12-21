"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createImage } = require("../index.js");

// A coordinate word has an implied decimal point before its last six
// digits. Decode the fields independently of the exporter under test.
function readWord(word) {
  const digits = word.replace(/^-/, "").padStart(7, "0");
  const inches = Number(digits.slice(0, -6)) + Number(digits.slice(-6)) / 1e6;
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

test("ordinary metric coordinates retain all six digits", () => {
  const image = createImage();
  image.addLine(1.234567, -2.345678, 3.456789, -4.567891, 0.18);
  const gerber = image.exportRs274x().toString();
  assert.match(gerber, /X001234567Y-002345678D02\*/);
  assert.match(gerber, /X003456789Y-004567891D01\*/);
});
