"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const opentype = require("opentype.js");
const { altiumFaceDevice } = require("../lib/altium-face-grid");

const font = {
  unitsPerEm: 1000, tables: {},
  charToGlyph: ch => ({
    index: ch === "H" ? 1 : 0, advanceWidth: 500,
    getBoundingBox: () => ({x1: 0, y1: 0, x2: 300, y2: 700}),
  }),
};

function label(size, device = 1920) {
  const pitch = Math.floor(size / device);
  return {text: "HHHH", size, width: Math.round(device * 1.8) * pitch,
    height: Math.round(device * 0.7) * pitch};
}

test("joint AU constraints require one device and an exact outline witness", () => {
  const rows = [label(1500000), label(936348)];
  assert.equal(altiumFaceDevice(font, 1000, rows, (_, d, em) => d === em), 1920);
  assert.equal(altiumFaceDevice(font, 1000, [...rows], () => false), null);
  const conflict = {...rows[1], width: rows[1].width + 1};
  assert.equal(altiumFaceDevice(font, 1000, [rows[0], conflict], () => true), null);
  assert.equal(altiumFaceDevice(font, 1000, [{...rows[0], text: "?"}], () => true), null);
  assert.equal(altiumFaceDevice(font, 1000, [label(1500000, 1000), label(936348, 1000)], () => true), null);
});

test("a padded frame cannot supply the width of a free label", () => {
  const rows = [label(1500000), label(936348)];
  const padded = {...rows[0], width: rows[0].width + 1, frame: true};
  assert.equal(altiumFaceDevice(font, 1000, [...rows, padded], row => !row.frame), 1920);
  assert.equal(altiumFaceDevice(font, 1000, [padded], () => true), null);
});

test("baseline ink needs a unique grid and exact outlines for every label", () => {
  const face = { ...font, charToGlyph: ch => ({
    ...font.charToGlyph(ch),
    getBoundingBox: () => ({ x1: 22, y1: -10, x2: 334, y2: 712 }),
  }) };
  // 两个边界各自落在相邻的整数线上。单纯四舍五入与单色字形的内缘不同。
  const row = { text: "HHHH", baseline: true, size: 1234567, width: 3151 * 709, height: 1255 * 709 };
  const solve = (rows, accept = () => true) => altiumFaceDevice(face, 1000, rows, accept);
  assert.equal(solve([row], (_, device, em) => device === em), 1739);
  // 同一设备上换字号时，逐行重新计算 AU 间距。任一字号不成立就没有共同解。
  const larger = { ...row, size: 1739 * 800 + 1, width: 3151 * 800, height: 1255 * 800 };
  assert.equal(solve([row, larger]), 1739);
  assert.equal(solve([larger, row], r => r === row), null);
  assert.equal(solve([row, { ...larger, height: larger.height + 1 }]), null);
  assert.equal(solve([{ ...row, baseline: false }]), null);
  assert.equal(solve([row, { ...row }], r => r === row), null);
  assert.equal(solve([row, { ...row, width: row.width + 1 }]), null);
  assert.equal(solve([row, { ...row, frame: true }]), null);
  assert.equal(solve([row, { ...row, text: "?" }]), null);
  // 同一段文字在更小的整 AU 间距下出现多解。不能从中试选一个设备。
  const ambiguous = { ...row, size: 1739 * 3, width: 3151 * 3, height: 1255 * 3 };
  assert.equal(solve([ambiguous], () => assert.fail("ambiguous grid")), null);
});

const probe = path.join(__dirname, "ft-glyph-outline" + (process.platform === "win32" ? ".exe" : ""));
test("FreeType accepts an in-memory face and only the requested extra Unicode scalars",
  {skip: !fs.existsSync(probe)}, () => {
    const p = new opentype.Path();
    p.moveTo(0, 0); p.lineTo(50, 300); p.lineTo(200, 0); p.close();
    const f = new opentype.Font({ familyName: "Subset", styleName: "Regular", unitsPerEm: 1000,
      ascender: 800, descender: -200, glyphs: [
        new opentype.Glyph({name: ".notdef", advanceWidth: 500}),
        ...[65, 0x4e00, 0x4e01, 0x20000].map(unicode =>
          new opentype.Glyph({name: "uni" + unicode.toString(16), unicode, path: p, advanceWidth: 500})),
      ]});
    const bytes = Buffer.from(f.toArrayBuffer());
    const input = Buffer.alloc(8 + bytes.length + 12);
    input.writeUInt32LE(bytes.length);
    input.writeUInt32LE(3, 4);
    bytes.copy(input, 8);
    [0x4e00, 0x4e02, 0x20000].forEach((v, i) => input.writeUInt32LE(v, 8 + bytes.length + 4 * i));
    const read = data => execFileSync(probe, ["unused", "100", "40", "1", "0", "--subset"], {input: data});
    const rows = JSON.parse(read(input));
    assert.ok(rows[65].commands.length > 3);
    assert.deepEqual(rows[0x4e00], rows[65]);
    assert.deepEqual(rows[0x20000], rows[65]);
    assert.equal(rows[0x4e01], undefined);
    assert.equal(rows[0x4e02], undefined);
    assert.throws(() => read(input.subarray(0, -1)));
    input.writeUInt32LE(0xd800, input.length - 4);
    assert.throws(() => read(input));
  });

const monoFace = {
  unitsPerEm: 1000, tables: {},
  charToGlyph() {
    return { index: 1, advanceWidth: 600,
      getBoundingBox: () => ({ x1: 10, x2: 520, y1: -12, y2: 686 }) };
  },
};
const monoRow = size => ({ text: "a", size, width: 5130, height: 7125, frame: false });

test("independent monochrome ink extents must agree on a single device height", () => {
  // The two size constraints admit {35, 105} and {105, 106}. At 105
  // both pitches are 95 AU. The hinted glyph occupies 54 by 75 pixels.
  const rows = [monoRow(10003), monoRow(10076)];
  for (const row of rows) {
    assert.equal(altiumFaceDevice(monoFace, 1000, [row], () => assert.fail("ambiguous")), null);
  }
  const checked = [];
  assert.equal(altiumFaceDevice(monoFace, 1000, rows, (row, device, em) => {
    checked.push(row.size);
    const pitch = Math.floor(row.size / device);
    return em === 105 && 54 * pitch === row.width && 75 * pitch === row.height;
  }), 105);
  assert.deepEqual(checked, [10003, 10076]);
});

test("hinted outlines must match every row and cannot infer ink from a frame", () => {
  const a = monoRow(10003), b = monoRow(10076);
  assert.equal(altiumFaceDevice(monoFace, 1000, [a, b], row => row === a), null);
  assert.equal(altiumFaceDevice(monoFace, 1000, [a, { ...b, frame: true }], () => true), null);
  assert.equal(altiumFaceDevice(monoFace, 1000, [a, { ...b, baseline: true }], () => true), null);
  assert.equal(altiumFaceDevice(monoFace, 1000, [a, b].map(r => ({ ...r, baseline: true })), () => true), 105);
});
