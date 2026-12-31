"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { appendCmds, coord } = require("../lib/backend/region-gerber");

// 两段相切的圆弧。端点、偏移量与圆心的半格余量不同。
const ring = [
  { x: 1.00013, y: -1.00013 },
  { t: "A", cw: true, cx: 1.10024, cy: -1.10024, x: 1.20035, y: -1.20035 },
  { t: "A", cx: 1.30024, cy: -1.30024, x: 1.40013, y: -1.40013 },
];

function arcLines(grid, path = ring) {
  const lines = [];
  appendCmds(lines, path, false, null, grid);
  return lines.filter(line => /^G0[23]/.test(line));
}

test("五位英寸的 G36 分别量化起点和相对 I/J，连续弧保留上段的原始终点", () => {
  // 五位英寸每格 254 nm，两个偏移分别为 394 格、393 格。
  assert.equal(coord(1.00013, 5), "1000252");
  assert.deepEqual(arcLines(5), [
    "G02X1200404Y-1200404I0100076J-0100076D01*",
    "G03X1400048Y-1400048I0099822J-0099822D01*",
  ]);
  const path = [{ x: 0, y: 0 }, { ...ring[0], t: "L" }, ring[1]];
  assert.equal(arcLines(5, path)[0], arcLines(5)[0]);
});

test("公制和默认六位流程保留各自的坐标精度", () => {
  assert.equal(arcLines(false)[0], "G02X1200350Y-1200350I0100110J-0100110D01*");
  assert.equal(arcLines(true)[0], "G02X1200350Y-1200350I0100130J-0100130D01*");
});
