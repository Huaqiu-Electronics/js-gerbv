"use strict";

// 对照两份原始 PcbDoc 的焊盘工艺面声明。这里只报告差异，导入、出片均不使用对照结果。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const v5 = path.resolve(__dirname, "../../PCB_V5");
const dist = process.env.AD1000_DIST || path.join(v5, "lite/dist");

function collect(records, key) {
  const groups = new Map();
  for (const record of records) {
    for (const [name, layer] of record) {
      const match = /^(SPM\d+\.)LAYER$/.exec(name);
      if (!match) continue;
      const index = record.get(key);
      if (!/^\d+$/.test(index)) throw Error("missing " + key);
      const id = Number(index);
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push([layer, ...["SHAPE", "XSIZE", "YSIZE"].map(k => record.get(match[1] + k) ?? null)]);
    }
  }
  // SPM 编号仅用于定位同一记录中的字段。保留零尺寸和重复声明。
  for (const faces of groups.values()) faces.sort();
  return groups;
}

function compare(records, source) {
  const pads = new Map();
  for (const [line] of source.matchAll(/^\|?RECORD=Pad\|[^\r\n]*/gm)) {
    const pad = new Map(Array.from(line.matchAll(/\|(INDEXFORSAVE|SPM\d+\.\w+)=([^|]*)/g), m => [m[1], m[2]]));
    if (!/^\d+$/.test(pad.get("INDEXFORSAVE"))) throw Error("invalid pad index");
    const index = Number(pad.get("INDEXFORSAVE"));
    if (pads.has(index)) throw Error("duplicate pad index");
    pads.set(index, pad);
  }
  const binary = collect(records, "PRIMITIVEINDEX");
  const ascii = collect(pads.values(), "INDEXFORSAVE");
  const result = { asciiPads: pads.size, binaryPadsWithSPM: binary.size, asciiPadsWithSPM: ascii.size,
    matched: 0, differences: [] };
  for (const index of new Set([...binary.keys(), ...ascii.keys()])) {
    const a = binary.get(index) ?? [], b = ascii.get(index) ?? [];
    if (JSON.stringify(a) === JSON.stringify(b)) result.matched++;
    else result.differences.push({ index, asciiPadPresent: pads.has(index), binary: a, ascii: b });
  }
  return result;
}

if (require.main === module) {
  const { AltiumCfb } = require(path.resolve(dist, "src/altium/cfb"));
  const { readPropRecords } = require(path.resolve(dist, "src/altium/util"));
  const boards = process.argv[2] || path.join(v5, "temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards");
  const ids = fs.readdirSync(boards).filter(id => /^AD\d{4}$/.test(id)).sort();
  const report = { scanned: ids.length, boards: {} };
  const sha = data => createHash("sha256").update(data).digest("hex");
  for (const id of ids) {
    const base = path.join(boards, id, id);
    const doc = new AltiumCfb();
    doc.open(base + ".PcbDoc");
    const data = doc.stream("CustomMaskShapes/Data");
    const source = fs.readFileSync(base + "_ASCII.PcbDoc");
    if (!data.length && !source.includes("|SPM")) continue;
    const result = compare(readPropRecords(data), source.toString("latin1"));
    if (result.binaryPadsWithSPM || result.asciiPadsWithSPM)
      report.boards[id] = { streamSha256: sha(data), asciiSha256: sha(source), ...result };
  }
  console.log(JSON.stringify(report));
}

module.exports = { compare };
