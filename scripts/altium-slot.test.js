"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createImage } = require("../index.js");

function plot(w, h, angle, options = {}) {
  const image = createImage({ unit: "mm", ...options });
  image.addFlashThermalOval(1.000001, 2.000003, w, h, 0.254, 0.254, angle, false);
  return image.exportRs274x().toString("ascii");
}

test("slot relief projects half dimensions in integer AU before formatting X45", () => {
  // 393701 AU 孔径与 787401 AU 跨距产生的正式轮廓。
  // 提前舍入半径会把 1.80256 写成 1.80257。
  const text = plot(2.523998, 4.523994, 180);
  assert.match(text, /21,1,2\.00000,2\.52400,0,0,180\.000000\*/);
  assert.match(text, /21,0,2\.00000,2\.01600,0,0,180\.000000\*/);
  assert.match(text, /-1\.80256,-0\.98217,-1\.98217,-0\.80257/);
  assert.match(text, /X001000001Y002000003D03\*/);
  const gaps = text.split("\n").filter(s => s.startsWith("4,0,4,"));
  assert.equal(gaps.length, 4);
  for (const line of gaps) {
    const points = line.split(",").slice(3, -1);
    assert.equal(points.length, 10);
    assert.deepEqual(points.slice(0, 2), points.slice(-2));
    for (const coord of points) assert.match(coord, /^-?\d+\.\d{5}$/);
  }
});

test("the local slot rotates independently of its flash center", () => {
  const text = plot(2.523998, 4.523994, 90);
  assert.match(text, /1,1,2\.52400,0\.00000,1\.00000\*/);
  assert.match(text, /1,1,2\.52400,0\.00000,-1\.00000\*/);
  assert.match(text, /-0\.98217,1\.80256/);
  assert.doesNotMatch(text, /-0\.00000\*/);
});

test("non-representable half sizes and inch-quantized plots retain their own precision", () => {
  assert.match(plot(2.523999, 4.523994, 0), /21,1,1\.999995,2\.523999,/);
  assert.match(plot(2.524, 4.523996, 0), /21,1,1\.999996,2\.524000,/);
  assert.match(plot(2.523998, 4.523994, 0, { inchApertureQuantize: true }),
    /21,1,\d+\.\d{7},\d+\.\d{7},/);
});
