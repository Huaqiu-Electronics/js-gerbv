"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const { collectionFace } = require("../lib/sfnt-collection");

// Two SFNT directories, one shared head table and distinct cmap tables.
// Offsets include the original TTC header, which the embedding left out.
function example(header) {
  const data = Buffer.alloc(160);
  data.writeUInt32BE(0x5f0f3cf5, 88 + 12);
  data.writeUInt32BE(0x10000001, 88 + 8);
  data.writeUInt32BE(3, 144);
  data.writeUInt32BE(7, 152);
  for (const [face, start] of [0, 44].entries()) {
    data.writeUInt32BE(0x10000, start);
    data.writeUInt16BE(2, start + 4);
    const table = (pos, tag, sum, base, size) => {
      data.write(tag, start + pos, "ascii");
      data.writeUInt32BE(sum, start + pos + 4);
      data.writeUInt32BE(header + base, start + pos + 8);
      data.writeUInt32BE(size, start + pos + 12);
    };
    table(12, "head", 0x5f0f3cf5, 88, 54);
    table(28, "cmap", face ? 7 : 3, 144 + 8 * face, 8);
  }
  return data;
}

test("collection faces share the table base and never overwrite the embedded bytes", () => {
  for (const header of [20, 32]) {
    const data = example(header);
    for (const face of [0, 1]) {
      const sfnt = collectionFace(data, face);
      assert.equal(sfnt.readUInt32BE(20), 88);
      assert.equal(sfnt.readUInt32BE(36), 144 + face * 8);
      assert.equal(sfnt.readUInt32BE(sfnt.readUInt32BE(36)), face ? 7 : 3);
    }
    assert.deepEqual(data, example(header));
  }
});

test("unrelated offsets, missing faces, truncation and any corrupt table fail closed", () => {
  for (const length of [0, 12, 24, 28, 36]) assert.equal(collectionFace(example(length), 0), null);
  const data = example(32);
  assert.equal(collectionFace(data, 2), null);
  assert.equal(collectionFace(data.subarray(0, 159), 0), null);
  data[152] ^= 1;
  assert.equal(collectionFace(data, 0), null);
  const single = example(32);
  single.writeUInt32BE(44, 20);
  assert.equal(collectionFace(single, 0), null);
});
