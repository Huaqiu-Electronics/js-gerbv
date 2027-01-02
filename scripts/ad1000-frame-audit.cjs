"use strict";

// 离线复查旧版 Texts6 正字框与同板 ASCII 的边距声明。只读 PcbDoc。
// 正式导入各自独立，回归出片时不加载此脚本。
const fs = require("node:fs");
const path = require("node:path");

function unique(map, key, value) {
  map.set(key, map.has(key) ? null : value);
}

function binaryFrames(data) {
  const out = new Map();
  for (let pos = 0; pos < data.length;) {
    if (pos + 5 > data.length || data[pos] !== 5) throw Error("invalid Texts6 header");
    const length = data.readUInt32LE(pos + 1);
    pos += 5;
    if (length < 45 || pos + length + 4 > data.length) throw Error("invalid Texts6 body");
    const body = data.subarray(pos, pos + length);
    pos += length;
    pos += 4 + data.readUInt32LE(pos);
    if (pos > data.length) throw Error("invalid Texts6 string");
    if (length <= 231 || !body[230]) continue;
    const key = [13, 17, 21, 124, 128].map(i => body.readInt32LE(i)).join(",");
    const positive = body[160] === 1 && !body[110] && !body[123] && !body[231];
    unique(out, key, positive ? { length, margin: body.readInt32LE(111), layer: body[0] } : null);
  }
  return out;
}

function asciiFrames(data, au) {
  const out = new Map();
  // 正文可以跨行，须读到下一条 RECORD 才能取齐正文之后的框宽高和边距。
  for (const line of data.split(/^\|RECORD=/m)) {
    if (!line.startsWith("Text|")) continue;
    const fields = Object.fromEntries(Array.from(line.matchAll(/\|(\w+)=([^|]*)/g), m => [m[1], m[2]]));
    const key = ["X", "Y", "HEIGHT", "INVRECTWIDTH", "INVRECTHEIGHT"].map(k => au(fields[k] || "")).join(",");
    const positive = fields.TEXTKIND === "1" && fields.MULTILINE === "TRUE" &&
      fields.INVERTED !== "TRUE" && fields.USEINVERTEDRECTANGLE !== "TRUE";
    unique(out, key, positive && fields.TEXTBORDERMARGIN?.trim() ? au(fields.TEXTBORDERMARGIN) : null);
  }
  return out;
}

function audit() {
  const v5 = path.resolve(__dirname, "../../PCB_V5");
  const root = process.argv[2] || path.join(v5, "temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards");
  const dist = process.env.AD1000_DIST || path.join(v5, "lite/dist");
  const { AltiumCfb } = require(path.resolve(dist, "src/altium/cfb"));
  const { asciiLenAu } = require(path.resolve(dist, "src/altium/asciiFields"));
  const ids = fs.readdirSync(root).filter(id => /^AD\d{4}$/.test(id)).sort();
  const records = {}, counts = {}, conflicts = [];
  for (const id of ids) {
    const file = path.join(root, id, id);
    const doc = new AltiumCfb();
    doc.open(file + ".PcbDoc");
    const binary = binaryFrames(doc.stream("Texts6/Data"));
    if (![...binary.values()].some(t => t?.margin)) continue;
    const ascii = asciiFrames(fs.readFileSync(file + "_ASCII.PcbDoc", "latin1"), asciiLenAu);
    for (const [key, info] of binary) {
      if (!info?.margin) continue;
      const { length, margin, layer } = info;
      const value = ascii.get(key) ?? null;
      const stats = counts[length] ??= { matched: 0, unmatched: 0, conflicts: 0 };
      (records[id] ??= []).push({ key, layer, length, margin, asciiMargin: value });
      if (value === null) {
        stats.unmatched++;
        continue;
      }
      stats.matched++;
      // 仅检验已有配对证据的记录布局。新增布局须独立复查。
      if ((length === 232 || length === 240) ? value !== 0 : (length !== 252 || value !== margin)) {
        stats.conflicts++;
        conflicts.push({ id, key });
      }
    }
  }
  console.log(JSON.stringify({ scanned: ids.length, counts, conflicts, records }));
  if (conflicts.length) process.exitCode = 1;
}

if (require.main === module) audit();
