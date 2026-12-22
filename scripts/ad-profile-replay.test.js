"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { board, nativeProfile, check } = require("./ad-profile-trace.js");
const { replay } = require("./ad-profile-replay.js");

function plot(lines) {
  return ["%MOMM*%", "%FSLAX36Y36*%", "%IPPOS*%", "%ADD10C,0.025400*%", "G54D10*",
    ...lines, "M02*", ""].join("\n");
}
const rect = { ox: 5000, oy: 1000, vertices: [
  { x: 0, y: 1000 }, { x: 0, y: 3000 }, { x: 10000, y: 3000 },
  { x: 10000, y: 1000 }, { x: 0, y: 1000 },
] };
const lines = plot(["G01X0Y2540D02*", "G01X0Y7620D01*", "G01X25400Y7620D01*",
  "G01X25400Y2540D01*", "G01X0Y2540D01*"]);

test("comparison mode is opt-in and no file is produced by a bare invocation", () => {
  const result = spawnSync(process.execPath, [require.resolve("./ad-profile-replay.js")]);
  assert.notEqual(result.status, 0);
  assert.match(String(result.stderr), /--comparison-only/);
});

test("axis suppression uses exact drawing coordinates before the sheet origin is removed", () => {
  const out = replay(rect, lines);
  assert.match(out, /^G04 COMPARISON ONLY/);
  assert.match(out, /Y0D02\*\nY508D01\*\nX1270D01\*\nY0D01\*\nX-1270D01\*/);
  const native = nativeProfile(out);
  assert.equal(check(rect, native).different, 0);
  native[0].x = 0;
  assert.equal(check(rect, native).structure, 1);
  assert.throws(() => replay(rect, lines.replace("X0Y7620", "X1Y7620")), /不符/);
  assert.throws(() => replay(rect, lines.replace("G01X0Y7620D01*\n", "")), /不符/);
});

const curve = { ox: 0, oy: 0, vertices: [
  { x: 1000, y: 0, i: -1000, j: 0, r: 1000, sa: 0, ea: 90 },
  { x: -1000, y: 1000 }, { x: -1000, y: 1000 }, { x: 1000, y: 0 },
] };
const arc = plot(["G01X2540Y0D02*", "G75*", "G03X0Y2540I-2540J0D01*",
  "G01X-2540Y2540D01*", "G01X2540Y0D01*"]);

test("arc with a following line consumes both official segments and retains a repeated vertex", () => {
  const out = replay(curve, arc);
  assert.match(out, /G03\*\nX-254Y254I-254J0D01\*\nG01\*\nD01\*/);
  assert.equal(check(curve, nativeProfile(out)).different, 0);
  for (const change of [["G03", "G02"], ["I-2540", "I2540"], ["G03X0", "G03X1"]])
    assert.throws(() => replay(curve, arc.replace(...change)), /圆弧/);
  assert.throws(() => replay(curve, arc.replace("G01X-2540Y2540D01*\n", "")), /不符/);
  assert.throws(() => replay(curve, arc.replace("G01X2540Y0D01*", "G01X2540Y1D01*")), /闭合/);
});

test("reject additional contours, polarity changes, and incomplete vertex tables", () => {
  for (const extra of ["G01X0Y2540D02*", "G36*", "%LPC*%", "G01X0Y2540D01*"])
    assert.throws(() => replay(rect, lines.replace("M02*", extra + "\nM02*")));
  const fields = "|ORIGINX=0mil|ORIGINY=0mil|KIND0=0|VX0=-0.0001mil|VY0=0mil";
  const more = "|KIND1=0|VX1=2mil|VY1=1mil";
  assert.equal(board(fields + more).vertices[0].x, -1);
  assert.throws(() => board(fields + more.replace("VX1", "VX2")), /不连续/);
  assert.throws(() => board(fields + more.replace("VY1", "VY2")), /VY1/);
  assert.throws(() => board(fields + more.replace("2mil", "2.00001mil")), /VX1/);
});

test("output cannot overwrite a directory or enter a sample tree", t => {
  const fs = require("node:fs"), path = require("node:path"), os = require("node:os");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-trace-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inside = path.join(root, "AD001");
  fs.mkdirSync(inside);
  for (const dest of [root, path.join(inside, "generated")]) {
    const result = spawnSync(process.execPath, [require.resolve("./ad-profile-replay.js"),
      "--comparison-only", dest, root, "AD001"]);
    assert.notEqual(result.status, 0);
    assert.match(String(result.stderr), /输出目录/);
  }
  assert.deepEqual(fs.readdirSync(inside), []);
});

test("a clockwise quarter circle does not accept a reversed or unqualified command", () => {
  const clockwise = { ox: 0, oy: 0, vertices: [
    { x: 0, y: 1000, i: 0, j: -1000, r: 1000, sa: 0, ea: 90 },
    { x: 1000, y: 0 }, { x: 0, y: 1000 },
  ] };
  const official = plot(["G01X0Y2540D02*", "G75*", "G02X2540Y0I0J-2540D01*", "G01X0Y2540D01*"]);
  const native = nativeProfile(replay(clockwise, official));
  assert.equal(native[1].mode, 2);
  assert.equal(check(clockwise, native).uncheckedDirection, 0);
  assert.throws(() => replay(clockwise, official.replace("G02", "G03")), /圆弧/);
  assert.throws(() => replay(clockwise, official.replace("G75*", "")), /G75/);
});
