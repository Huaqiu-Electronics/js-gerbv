"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { compare } = require("./ad1000-mask-audit.cjs");

const pad = "RECORD=Pad|INDEXFORSAVE=5";
const solder = "|SPM4.LAYER=TOPSOLDER|SPM4.SHAPE=ROUND|SPM4.XSIZE=23|SPM4.YSIZE=12";
const paste = "|SPM2.LAYER=BOTTOMPASTE|SPM2.SHAPE=RECTANGLE|SPM2.XSIZE=0|SPM2.YSIZE=0";
const record = fields => new Map(("PRIMITIVEINDEX=5" + fields).split("|").map(p => p.split("=")));

test("SPM audit merges groups by source pad index and preserves zero-sized faces", () => {
  const records = [record(paste), record(solder)];
  const source = "|RECORD=Pad|INDEXFORSAVE=0\r\n" + pad + solder.replaceAll("SPM4", "SPM1") + paste;
  assert.equal(compare(records, source).matched, 1);
  const [diff] = compare(records, pad + solder).differences;
  assert.equal(diff.index, 5);
  assert.equal(diff.asciiPadPresent, true);
  assert.deepEqual(diff.binary[0], ["BOTTOMPASTE", "RECTANGLE", "0", "0"]);
  assert.equal(compare([record(solder)], pad + solder.replace("23", "24")).matched, 0);
  assert.equal(compare([record(solder)], pad + solder + paste).matched, 0);
});

test("missing pad, missing fields, duplicate index and ASCII-only faces are distinct", () => {
  const records = [record(solder)];
  assert.equal(compare(records, "").differences[0].asciiPadPresent, false);
  assert.equal(compare(records, pad).differences[0].asciiPadPresent, true);
  assert.deepEqual(compare([], pad + paste).differences[0].binary, []);
  assert.throws(() => compare(records, pad + "\n|" + pad), /duplicate pad/);
});
