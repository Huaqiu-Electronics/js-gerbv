"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { ringsToCutIn, signedArea, pointInPoly } = require("../lib/fill-holes.js");

const square = (x, y, w) => [{ x, y }, { x: x + w, y }, { x: x + w, y: y + w }, { x, y: y + w }];

test("shared vertices and equal length bridges preserve original edge order", () => {
  const ring = ringsToCutIn(square(0, 0, 20), [square(3, 5, 2), square(13, 5, 2), square(13, 10, 3)]);
  // 三个孔的连接序由原始边号和射线顺序决定，往返边必须完全重合。
  assert.deepEqual(ring.map(p => [p.x, p.y]), [
    [13,10], [13,7], [15,7], [15,5], [13,5], [13,7], [13,10], [13,13],
    [16,13], [20,13], [20,20], [0,20], [0,7], [3,7], [5,7], [5,5],
    [3,5], [3,7], [0,7], [0,0], [20,0], [20,13], [16,13], [16,10],
  ]);
  assert.equal(signedArea(ring), 383);
});

test("cut-ins joining many islands preserve each hole and its surrounding copper", () => {
  const holes = Array.from({ length: 24 }, (_, i) => square(1 + (i % 6) * 3, 1 + Math.floor(i / 6) * 4, 1));
  const ring = ringsToCutIn(square(0, 0, 20), holes);
  assert.equal(signedArea(ring), 376);
  for (const [{ x, y }] of holes) {
    assert.equal(pointInPoly(x + 0.5, y + 0.5, ring), false);
    assert.equal(pointInPoly(x + 1.5, y + 0.5, ring), true);
  }
});
