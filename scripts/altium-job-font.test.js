"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { candidates, binaryKeys, asciiSizes } = require("./ad1000-font-device.cjs");

test("device height must admit the same integer pixel pitch on both axes", () => {
  // 120 / 7 lies between 17 and 18. Different axes cannot round in opposite directions.
  assert.equal(candidates([[120, 17, 18]]).includes(7), false);
  assert.equal(candidates([[120, 34, 51]]).includes(7), true);
  assert.equal(candidates([[120, 54, 90]]).includes(7), true);
  assert.deepEqual(candidates([]), []);
  assert.deepEqual(candidates([[120, 34, 51], [371, 106, 159]]), [7]);
  assert.ok(candidates([[120, 120, 120]]).length > 1);
  assert.throws(() => candidates([[120, 0, 90]]), /measurement/);
});

test("only unambiguous regenerated free text supplies a device observation", () => {
  const body = Buffer.alloc(252);
  body[160] = 1;
  body.writeUInt16LE(65535, 7);
  body.writeInt32LE(7, 13);
  body.writeInt32LE(9, 17);
  body.writeInt32LE(120, 21);
  const record = () => Buffer.concat([Buffer.from([5, 252, 0, 0, 0]), body, Buffer.from([2, 0, 0, 0, 1, 65])]);
  const line = "|RECORD=Text|X=7|Y=9|HEIGHT=120|TEXT=A|USETTFONTS=TRUE|TEXTKIND=1|ADVANCESNAPPING=FALSE|INVRECTWIDTH=34|INVRECTHEIGHT=51";
  const audit = (bytes = record(), ascii = line) => asciiSizes(ascii, binaryKeys(bytes, new Map()), Number);
  assert.deepEqual(audit(), [[120, 34, 51]]);
  assert.deepEqual(audit(record(), line.replace("TEXT=A", "TEXT=B")), []);
  assert.deepEqual(audit(record(), line + "\r\n" + line), []);
  assert.deepEqual(audit(Buffer.concat([record(), record()])), []);
  for (const pos of [110, 123, 124, 128, 230, 240]) {
    body[pos] = 1;
    assert.deepEqual(audit(), []);
    body[pos] = 0;
  }
  assert.throws(() => audit(record().subarray(0, -1)), /truncated/);
});
