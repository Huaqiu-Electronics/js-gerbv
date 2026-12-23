"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { board, nativeProfile, check, arcMode, trackTicks } = require("./ad-profile-trace.js");
const { replay } = require("./ad-profile-replay.js");
const { comparisonProfile } = require("../lib/altium-profile-comparison.js");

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

test("reopened project requires exact origin, unambiguous Board fields and unchanged geometry", () => {
  const origin = { x: rect.ox, y: rect.oy };
  const record = "|RECORD=Board|ORIGINX=0.5mil|ORIGINY=0.1mil" +
    rect.vertices.map(({ x, y }, n) =>
      `|RECORD=Board|KIND${n}=0|VX${n}=${x / 10000}mil|VY${n}=${y / 10000}mil`).join("");
  assert.equal(comparisonProfile(record, origin, lines), replay(rect, lines));
  for (const invalid of [undefined, { ...origin, y: origin.y - 1 }])
    assert.throws(() => comparisonProfile(record, invalid, lines), /原点/);
  assert.throws(() => comparisonProfile(record + "|VX1=0mil", origin, lines), /重复/);
  assert.throws(() => comparisonProfile(record.replace("0.5mil", "214748.3648mil"), origin, lines), /越界/);
  assert.throws(() => comparisonProfile(record, origin, lines.replace("Y7620", "Y7621")), /不符/);
});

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

test("X45 preserves the track half-step conversion and single precision plot grid", () => {
  for (const sign of [-1, 1]) {
    assert.equal(trackTicks(sign * 750), sign * 191);
    assert.equal(trackTicks(sign * 1250), sign * 317);
    assert.equal(trackTicks(sign * 59999999), sign * 15239999);
    assert.equal(trackTicks(sign * 89999999), sign * 22860001);
  }
});

test("arc entry must identify exactly one angle within the source AU intervals", () => {
  const p = { i: -300, j: -400, r: 500, sa: Math.atan2(4, 3) * 180 / Math.PI, ea: 180 };
  assert.equal(arcMode(p), 3);
  assert.equal(arcMode({ ...p, sa: p.ea, ea: p.sa }), 2);
  assert.equal(arcMode({ ...p, ea: p.sa }), null);
  assert.equal(arcMode({ ...p, i: -200 }), null);
  assert.equal(arcMode({ ...p, ea: p.sa + 0.001 }), null);
});

test("non-cardinal entry verifies the formal centre and each contour endpoint", () => {
  const source = { ox: 0, oy: 0, vertices: [
    { x: 300, y: 400, i: -300, j: -400, r: 500, sa: Math.atan2(4, 3) * 180 / Math.PI, ea: 180 },
    { x: -500, y: 0 }, { x: 300, y: 400 },
  ] };
  const points = [{ xMm: 0.000762, yMm: 0.001016 },
    { xMm: -0.00127, yMm: 0, isArc: true, cxMm: 0, cyMm: 0, clockwise: false }];
  const official = plot(["G01X762Y1016D02*", "G75*", "G03X-1270Y0I-762J-1016D01*", "G01X762Y1016D01*"]);
  assert.equal(check(source, nativeProfile(replay(source, official, { points }))).different, 0);
  for (const [from, to] of [["I-762", "I-761"], ["G03", "G02"], ["X-1270", "X-1269"]]) {
    assert.throws(() => replay(source, official.replace(from, to), { points }), /不符/);
  }
});

test("a separate cutout requires the complete source ring and a matching dark region", () => {
  const points = rect.vertices.map(p => ({ xMm: p.x * 0.00000254, yMm: p.y * 0.00000254 }));
  const ring = [[6000, 4000], [7000, 5000], [6000, 5000], [6000, 4000]];
  const geometry = { points, slots: [ring.map(([x, y]) => ({ x, y }))] };
  const slot = ["%LPD*%", "G36*", ...ring.map(([x, y], i) =>
    "G01X" + x + "Y" + y + (i ? "D01*" : "D02*")), "G37*", "M02*"];
  const official = lines.replace("M02*", slot.join("\n"));
  assert.match(replay(rect, official, geometry), /G36\*\nX-670Y146D02\*/);
  assert.throws(() => replay(rect, lines, geometry));
  assert.throws(() => replay(rect, official.replace("X7000", "X7001"), geometry));
  assert.throws(() => replay(rect, official.replace("LPD", "LPC"), geometry));
  assert.throws(() => replay(rect, official));
});
