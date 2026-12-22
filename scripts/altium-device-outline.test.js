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
  assert.deepEqual(outline[9], { type: "L", x: 32, y: -128 });
  assert.deepEqual(outline[17], { type: "L", x: 256, y: -256 });
  assert.deepEqual(outline.at(-1), commands.at(-1));
  assert.deepEqual(commands, snapshot);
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
    [["M", -1], ["L", 8], ["L", 3], ["M", 3], ["L", 3]]);
  const cubic = [null, { type: "M", x: 0, y: 0 },
    { type: "C", x1: 0, y1: 8, x2: 8, y2: 8, x: 8, y: 0 }];
  assert.equal(altiumDeviceOutline(cubic, flags("+--+")), cubic);
  assert.equal(altiumDeviceOutline(commands, undefined), commands);
});
