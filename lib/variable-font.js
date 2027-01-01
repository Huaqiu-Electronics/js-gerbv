"use strict";

const fs = require("fs");
const { collectionFace } = require("./sfnt-collection");

function norm(value) {
  return String(value || "").trim().toLowerCase().replace(/\s+/g, " ");
}

function tableMap(data) {
  if (!data || data.length < 12) return null;
  const count = data.readUInt16BE(4);
  const end = 12 + 16 * count;
  if (!count || end > data.length) return null;
  const tables = new Map();
  for (let pos = 12; pos < end; pos += 16) {
    const tag = data.toString("latin1", pos, pos + 4);
    const offset = data.readUInt32BE(pos + 8);
    const length = data.readUInt32BE(pos + 12);
    if (!length || offset + length > data.length || tables.has(tag)) return null;
    tables.set(tag, { offset, length });
  }
  return tables;
}

function readName(data, tables, nameId) {
  const rec = tables.get("name");
  if (!rec || rec.length < 6) return "";
  const base = rec.offset;
  const count = data.readUInt16BE(base + 2);
  const strings = base + data.readUInt16BE(base + 4);
  let fallback = "";
  for (let i = 0; i < count; i++) {
    const pos = base + 6 + i * 12;
    if (pos + 12 > base + rec.length) break;
    const platform = data.readUInt16BE(pos);
    const encoding = data.readUInt16BE(pos + 2);
    const language = data.readUInt16BE(pos + 4);
    const id = data.readUInt16BE(pos + 6);
    const length = data.readUInt16BE(pos + 8);
    const offset = strings + data.readUInt16BE(pos + 10);
    if (id !== nameId || offset + length > data.length) continue;
    let text = "";
    if (platform === 3 || platform === 0) {
      // name 表的 Windows/Unicode 字符串按大端存放。
      const swapped = Buffer.alloc(length);
      for (let j = 0; j + 1 < length; j += 2) {
        swapped[j] = data[offset + j + 1];
        swapped[j + 1] = data[offset + j];
      }
      text = swapped.toString("utf16le");
    } else if (platform === 1 && encoding === 0) {
      text = data.toString("latin1", offset, offset + length);
    }
    text = text.replace(/\0/g, "").trim();
    if (!text) continue;
    if (platform === 3 && language === 0x409) return text;
    if (!fallback) fallback = text;
  }
  return fallback;
}

function fixed(data, offset) {
  return data.readInt32BE(offset) / 65536;
}

function readVariableFace(fontFile, faceIndex = 0) {
  if (!fontFile || !fs.existsSync(fontFile)) return null;
  const source = fs.readFileSync(fontFile);
  const data = collectionFace(source, faceIndex) || source;
  const tables = tableMap(data);
  if (!tables || !tables.has("fvar")) return null;
  const rec = tables.get("fvar");
  if (rec.length < 16) return null;
  const base = rec.offset;
  const axesOffset = base + data.readUInt16BE(base + 4);
  const axisCount = data.readUInt16BE(base + 8);
  const axisSize = data.readUInt16BE(base + 10);
  const instanceCount = data.readUInt16BE(base + 12);
  const instanceSize = data.readUInt16BE(base + 14);
  if (!axisCount || axisSize < 20 || instanceSize < 4 + 4 * axisCount) return null;
  if (axesOffset + axisCount * axisSize > base + rec.length) return null;
  const axes = [];
  for (let i = 0; i < axisCount; i++) {
    const pos = axesOffset + i * axisSize;
    axes.push({
      tag: data.toString("latin1", pos, pos + 4),
      min: fixed(data, pos + 4),
      def: fixed(data, pos + 8),
      max: fixed(data, pos + 12),
    });
  }
  const instances = [];
  let pos = axesOffset + axisCount * axisSize;
  for (let i = 0; i < instanceCount; i++) {
    if (pos + instanceSize > base + rec.length) return null;
    const name = readName(data, tables, data.readUInt16BE(pos));
    const coords = {};
    for (let a = 0; a < axisCount; a++) coords[axes[a].tag] = fixed(data, pos + 4 + a * 4);
    instances.push({ name, coords });
    pos += instanceSize;
  }
  return {
    family: readName(data, tables, 16) || readName(data, tables, 1),
    axes,
    instances,
  };
}

function sameDefault(face, coords) {
  return face.axes.every((axis) => coords[axis.tag] === axis.def);
}

/**
 * 标签声明的字体名若对应可变字体的一个命名实例，返回该实例的轴坐标。
 * 只接受与字体家族名和实例名完全一致的声明，不按字重猜测。
 */
function variableFontCoordinates(fontFile, familyName, faceIndex = 0) {
  const declared = norm(familyName);
  if (!declared) return null;
  const face = readVariableFace(fontFile, faceIndex);
  if (!face) return null;
  const family = norm(face.family);
  const matches = face.instances.filter((inst) => {
    const sub = norm(inst.name);
    if (!sub) return false;
    return declared === sub || (family && declared === family + " " + sub);
  });
  if (matches.length !== 1) return null;
  if (sameDefault(face, matches[0].coords)) return null;
  return matches[0].coords;
}

function formatVariation(coords) {
  if (!coords) return "";
  return Object.keys(coords).sort().map((tag) => tag + "=" + coords[tag]).join(",");
}

module.exports = {
  readVariableFace,
  variableFontCoordinates,
  formatVariation,
};
