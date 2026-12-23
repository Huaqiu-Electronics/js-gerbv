"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { altiumDeviceOutline } = require("../lib/altium-device-outline.js");

function flags(pattern) {
  return Array.from(pattern, (point, i) => ({
    onCurve: point === "+",
    lastPointOfContour: i === pattern.length - 1,
  }));
}

test("device curves quantize control points before measuring the ink", () => {
  const commands = [null, { type: "M", x: 0, y: 0 },
    { type: "Q", x1: 0.875, y1: -256.625, x: 256.25, y: -256.5625 },
    { type: "L", x: 256, y: 0 }, { type: "L", x: 0, y: 0 }];
  const snapshot = structuredClone(commands);
  const outline = altiumDeviceOutline(commands, flags("+-++"));
  // At t = 1/2 the start, control and end weights are 4/8, 3/8 and 1/8.
  assert.ok(outline.some(p => p?.type === "L" && p.x === 32 && p.y === -128));
  assert.deepEqual(outline.at(-3), { type: "L", x: 256, y: -256 });
  assert.deepEqual(outline.at(-1), commands.at(-1));
  assert.deepEqual(commands, snapshot);
});

test("subdivision follows the curve in device pixels at different sizes", () => {
  function curve(size) {
    const commands = [null, { type: "M", x: 0, y: 0 },
      { type: "Q", x1: 0, y1: -size, x: size, y: -size }];
    return altiumDeviceOutline(commands, flags("+-+")).slice(1);
  }
  assert.deepEqual(curve(8).map(p => [p.x, p.y]),
    [[0, 0], [0, -1], [1, -4], [3, -7], [8, -8]]);

  // Compare to the continuous cubic, independently of the subdivision order.
  // Each axis allows half a pixel of interpolation error and two roundings
  // (to a sixteenth of a pixel, then to the nearest whole device pixel).
  const size = 1024;
  const path = curve(size);
  const limit = Math.SQRT2 * (0.5 + 1 / 32 + 0.5);
  for (let i = 0; i <= 1024; i++) {
    const t = i / 1024;
    const x = size * t ** 3, y = -size * t * t * (3 - 2 * t);
    assert.ok(path.some((b, index) => {
      if (!index) return false;
      const a = path[index - 1];
      const dx = b.x - a.x, dy = b.y - a.y;
      const u = ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy);
      const v = Math.min(1, Math.max(0, u));
      return Math.hypot(x - a.x - v * dx, y - a.y - v * dy) <= limit;
    }), "curve exceeds the device error bound at t=" + t);
  }
});

test("only implied endpoints are recomputed from adjacent integer controls", () => {
  const commands = [null, { type: "M", x: 0, y: 0 },
    { type: "Q", x1: 0.75, y1: -80, x: 101.25, y: -80 },
    { type: "Q", x1: 201.75, y1: -80, x: 201.75, y: 0 }];
  const implicit = altiumDeviceOutline(commands, flags("+--+"));
  const explicit = altiumDeviceOutline(structuredClone(commands), flags("+-+-+"));
  assert.ok(implicit.some(p => p?.x === 100 && p.y === -80));
  assert.ok(explicit.some(p => p?.x === 101 && p.y === -80));
});

test("signed bearings, reversals and contour boundaries survive grid conversion", () => {
  const commands = [null, { type: "M", x: -1.75, y: 0 },
    { type: "L", x: 3, y: 0 }, { type: "L", x: 8, y: 0 },
    { type: "L", x: 3, y: 0 }, { type: "M", x: 3, y: 0 },
    { type: "L", x: 3, y: 5 }];
  const result = altiumDeviceOutline(commands, [...flags("++++"), ...flags("++")]);
  assert.deepEqual(result.slice(1).map(p => [p.type, p.x]),
    [["M", -1], ["L", 3], ["L", 8], ["L", 3], ["M", 3], ["L", 3]]);
  const cubic = [null, { type: "M", x: 0, y: 0 },
    { type: "C", x1: 0, y1: 8, x2: 8, y2: 8, x: 8, y: 0 }];
  assert.equal(altiumDeviceOutline(cubic, flags("+--+")), cubic);
  assert.equal(altiumDeviceOutline(commands, undefined), commands);
});

test("device vertices survive independent coordinate rounding on the plot grid", () => {
  const commands = [null, { type: "M", x: 0, y: 0 },
    { type: "L", x: 1, y: -2 }, { type: "L", x: 1, y: -2 },
    { type: "L", x: 2, y: -4 }];
  const outline = altiumDeviceOutline(commands, flags("++++")).slice(1);
  // A pitch of 101 Altium units is 256.54 nm. The middle vertex is no
  // longer the midpoint when every vertex is plotted at 1 nm resolution.
  const nm = v => Math.round(v * 101 * 2.54);
  assert.deepEqual(outline.map(p => [nm(p.x), nm(-p.y) || 0]),
    [[0, 0], [257, 513], [513, 1026]]);
});
