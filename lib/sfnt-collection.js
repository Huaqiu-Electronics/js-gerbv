"use strict";

// 有些嵌入字库从首个 SFNT 目录开始保存，表偏移仍以 TTC 文件头为准。
// 只接受连续的完整目录、与 TTC v1/v2 一致的头长度及逐表校验一致的载荷。
// 不搜索字形、表签名或任意偏移。普通独立字体直接交回原解析器。
function collectionFace(data, faceIndex) {
  if (!Number.isSafeInteger(faceIndex) || faceIndex < 0) return null;
  const faces = [];
  let start = 0, first = Infinity;
  while (start + 12 <= data.length) {
    const version = data.readUInt32BE(start);
    if (version !== 0x00010000 && version !== 0x4f54544f) break;
    const count = data.readUInt16BE(start + 4);
    const end = start + 12 + 16 * count;
    if (!count || end > data.length || end > first) return null;
    const tags = new Set();
    const records = [];
    for (let pos = start + 12; pos < end; pos += 16) {
      const tag = data.toString("latin1", pos, pos + 4);
      const sum = data.readUInt32BE(pos + 4);
      const offset = data.readUInt32BE(pos + 8);
      const length = data.readUInt32BE(pos + 12);
      if (tags.has(tag) || offset % 4 || !length) return null;
      tags.add(tag);
      first = Math.min(first, offset);
      records.push({ tag, sum, offset, length, pos });
    }
    if (!tags.has("head") || !tags.has("cmap") || first <= end) return null;
    faces.push({ start, end, records });
    start = end;
    // TTC v1 有版本、字面数和目录偏移数组，v2 另有 12 字节 DSIG 描述。
    const gap = first - end;
    const header = 12 + 4 * faces.length;
    if (gap === header || gap === header + 12) break;
    if (gap < header) return null;
  }
  const face = faces[faceIndex];
  const gap = first - start;
  const header = 12 + 4 * faces.length;
  if (faces.length < 2 || !face || (gap !== header && gap !== header + 12)) return null;
  // 所有字面共用同一个文件基址。共享表只需校验一次。
  const verified = new Map();
  for (const { records } of faces) {
    for (const { tag, sum, offset, length } of records) {
      const base = offset - gap;
      const padded = Math.ceil(length / 4) * 4;
      if (base < start || base + padded > data.length) return null;
      if (tag === "head" && (length < 54 || data.readUInt32BE(base + 12) !== 0x5f0f3cf5)) return null;
      const key = tag + "/" + base + "/" + length;
      if (!verified.has(key)) {
        let actual = 0;
        for (let j = 0; j < padded; j += 4) {
          // SFNT 规定 head.checkSumAdjustment 在本表求和时视作 0。
          if (tag !== "head" || j !== 8) actual = (actual + data.readUInt32BE(base + j)) >>> 0;
        }
        verified.set(key, actual);
      }
      if (verified.get(key) !== sum) return null;
    }
  }
  // 只在解析副本前端放置选中字面的目录，保持各字形表及源文件不变。
  const result = Buffer.from(data);
  data.copy(result, 0, face.start, face.end);
  for (const { pos, offset } of face.records) result.writeUInt32BE(offset - gap, pos - face.start + 8);
  return result;
}

module.exports = { collectionFace };
