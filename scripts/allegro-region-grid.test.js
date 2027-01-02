"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { appendCmds, coord } = require("../lib/backend/region-gerber");
const { Image, PolygonBuilder } = require("../lib/backend/image");
const { exportRs274x } = require("../lib/backend/export-rs274x");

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

// 同时覆盖多孔铜面走的直接 G36 和标准多边形网络编码。
function polygonArcs(digits, path) {
  const image = new Image({ unit: "mm", inchApertureQuantize: true, inchCoordDigits: digits });
  const builder = new PolygonBuilder(image);
  builder.ensureStart(path[0].x, path[0].y);
  for (const p of path.slice(1)) builder.addPolygonArc(p.cx, p.cy, p.x, p.y, p.cw);
  builder.endPolygon();
  return exportRs274x(image).toString("ascii").split("\n").filter(s => /^G0[23]/.test(s));
}

test("端点同格时短弧不发整周指令，反向大弧、真整圆及异格短弧保留", () => {
  for (const encode of [arcLines, polygonArcs]) {
    for (const cw of [true, false]) {
      const p = { x: 0, y: 1.27 };
      const q = { t: "A", cw, cx: 0, cy: 0, x: cw ? 0.00005 : -0.00005, y: p.y };
      assert.equal(encode(5, [p, q]).length, 0);
      assert.equal(encode(5, [p, { ...q, cw: !cw }]).length, 1);
      assert.equal(encode(5, [p, { ...q, ...p }]).length, 1);
      assert.equal(encode(5, [p, { ...q, x: q.x * 4 }]).length, 1);
      // 同一段在六位英寸网格上已经能区分两个端点。
      assert.equal(encode(encode === arcLines ? true : 6, [p, q]).length, 1);
    }
  }
});

test("省略同格短弧后，下一弧的相对偏移仍从原始端点取整", () => {
  const a = { x: 0, y: 1.27 };
  const b = { t: "A", cw: true, cx: 0, cy: 0, x: 0.0001, y: 1.27 };
  // 从 a 和 b 到第二个圆心的横向偏移分别取整为 395 格、394 格。
  const c = { t: "A", cw: true, cx: 0.10025, cy: 1.27, x: 0.10025, y: 1.37015 };
  assert.deepEqual(arcLines(5, [a, b, c]), arcLines(5, [b, c]));
  assert.notDeepEqual(arcLines(5, [a, b, c]), arcLines(5, [a, c]));
  assert.equal(arcLines(false, [a, b]).length, 1);
});
