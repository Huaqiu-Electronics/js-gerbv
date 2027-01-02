"use strict";

// 独立统计原生层叠表的文字坐标。出片过程不读取此脚本及其统计结果。
const fs = require("node:fs");
const path = require("node:path");
const v5 = path.resolve(__dirname, "../../PCB_V5");
const boards = process.argv[2] || path.join(v5, "temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards");
const lite = process.env.AD1000_DIST || path.join(v5, "lite/dist");
const { AltiumCfb } = require(path.resolve(lite, "src/altium/cfb"));
const { altiumLayerFromName } = require(path.resolve(lite, "src/altium/layers"));
const { parseAltiumSmartUnions } = require(path.resolve(lite, "src/altium/textScan"));

function inspect(cfb, tables) {
  const data = cfb.stream("Texts6/Data");
  const groups = new Map();
  for (let pos = 0; pos < data.length;) {
    if (pos + 5 > data.length || data[pos] !== 5) throw Error("invalid Texts6 record");
    const size = data.readUInt32LE(pos + 1);
    pos += 5;
    if (pos + size + 4 > data.length) throw Error("invalid Texts6 size");
    const body = data.subarray(pos, pos + size);
    pos += size;
    pos += 4 + data.readUInt32LE(pos);
    if (pos > data.length) throw Error("truncated Texts6 payload");
    if (size < 123) continue;
    const union = body.readInt32LE(119);
    const matches = tables.filter(t => t.unionIndex === union && altiumLayerFromName(t.layer) === body[0]);
    if (matches.length !== 1) continue;
    // 坐标保留为源整数，分别列出两轴差量，不量化到毫米或成片精度。
    const offset = size >= 252 ? [13, 17].map(i => body.readInt32LE(i) - body.readInt32LE(i + 231)) : null;
    const row = { union, layer: matches[0].layer, size, flags: body[1], angle: body.readDoubleLE(27),
      penAu: body.readInt32LE(36), deltaAu: offset };
    const key = JSON.stringify(row);
    if (!groups.has(key)) groups.set(key, { ...row, count: 0 });
    groups.get(key).count++;
  }
  return Array.from(groups.values());
}

const ids = fs.readdirSync(boards).filter(id => /^AD\d{4}$/.test(id)).sort();
const records = {};
for (const id of ids) {
  const cfb = new AltiumCfb();
  cfb.open(path.join(boards, id, id + ".PcbDoc"));
  const tables = parseAltiumSmartUnions(cfb.stream("SmartUnions/Data"))
    .filter(t => t.unionIndex > 0 && t.unionType === 3);
  if (tables.length) records[id] = inspect(cfb, tables);
}
console.log(JSON.stringify({ scanned: ids.length, records }));
