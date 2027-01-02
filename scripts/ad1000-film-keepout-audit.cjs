"use strict";

// 离线统计制造层上明确声明禁布的图元。出片过程不依赖统计文件或另一份输入。
const fs = require("node:fs");
const path = require("node:path");
const folder = process.argv[2] || path.resolve(__dirname, "../../PCB_V5/temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards");
const dist = process.env.AD1000_DIST || path.resolve(__dirname, "../../PCB_V5/lite/dist");
const { AltiumCfb } = require(path.resolve(dist, "src/altium/cfb"));
const layers = ["TOPOVERLAY", "BOTTOMOVERLAY", "TOPPASTE", "BOTTOMPASTE", "TOPSOLDER", "BOTTOMSOLDER"];
const streams = [["Track", 4], ["Arc", 1], ["Fill", 6]];
const ids = fs.readdirSync(folder).filter(id => /^AD\d{4}$/.test(id)).sort();
const records = {}, binary = {};
function count(target, id, layer, kind) {
  const counts = (target[id] ??= {});
  const key = layer + "/" + kind;
  counts[key] = (counts[key] || 0) + 1;
}
for (const id of ids) {
  const text = fs.readFileSync(path.join(folder, id, id + "_ASCII.PcbDoc"), "latin1");
  for (const [row] of text.matchAll(/^\|RECORD=(?:Track|Arc|Fill|Region)\|[^\r\n]*/gm)) {
    if (!/\|KEEPOUT=TRUE(?:\||$)/.test(row)) continue;
    const layer = /\|LAYER=((?:TOP|BOTTOM)(?:OVERLAY|PASTE|SOLDER))\|/.exec(row)?.[1];
    if (!layer) continue;
    const kind = row.split("|", 3)[1].slice(7);
    count(records, id, layer, kind);
  }
  // 独立读取二进制记录头。没有命中 ASCII 的板也要扫描，以便发现单侧漏读。
  const cfb = new AltiumCfb();
  cfb.open(path.join(folder, id, id + ".PcbDoc"));
  for (const [kind, type] of streams) {
    const data = cfb.stream(kind + "s6/Data");
    if (!data) continue;
    for (let i = 0; i < data.length;) {
      if (i + 5 > data.length) throw Error(id + " truncated " + kind + " header");
      const size = data.readUInt32LE(i + 1);
      const end = i + 5 + size;
      if (end > data.length) throw Error(id + " truncated " + kind + " body");
      const layer = layers[data[i + 5] - 33];
      if (data[i] === type && size >= 3 && layer && data[i + 7] === 2) {
        count(binary, id, layer, kind);
      }
      i = end;
    }
  }
}
console.log(JSON.stringify({ scanned: ids.length, records, binary }));
