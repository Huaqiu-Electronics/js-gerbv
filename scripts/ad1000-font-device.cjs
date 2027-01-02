"use strict";

// 离线校验 AD25 批量出片作业的字体设备参数。只读两份 PcbDoc，出片进程不加载此文件。
// 只取原二进制没有缓存宽高、转换为 ASCII 时同时生成宽高的独立正字。
const fs = require("node:fs");
const path = require("node:path");

function key(x, y, size, text) {
  return JSON.stringify([x, y, size, text]);
}

function insertUnique(map, id, value) {
  map.set(id, map.has(id) ? null : value);
}

function binaryKeys(data, wide) {
  const result = new Map();
  for (let off = 0; off < data.length;) {
    if (off + 5 > data.length || data[off] !== 5) throw Error("invalid Texts6 header");
    const n = data.readUInt32LE(off + 1);
    off += 5;
    if (n < 45 || off + n + 4 > data.length) throw Error("invalid Texts6 body");
    const body = data.subarray(off, off + n);
    off += n;
    const length = data.readUInt32LE(off);
    off += 4;
    if (off + length > data.length) throw Error("truncated Texts6 string");
    const raw = data.subarray(off, off + length);
    off += length;
    if (n < 137 || body[n >= 230 ? 160 : 43] !== 1) continue;
    const int = index => body.readInt32LE(index);
    const str = wide.get(body.readUInt32LE(115)) ?? raw.toString("latin1", 1, 1 + (raw[0] || 0));
    if (!str.trim() || /[\r\n]/.test(str) || str.startsWith(".")) continue;
    const free = !body[110] && !body[123] && !body[230] && !body[240] &&
      !body[40] && !body[41] && body.readUInt16LE(7) === 65535 && !int(119);
    insertUnique(result, key(int(13), int(17), int(21), str), free && !int(124) && !int(128));
  }
  return result;
}

function asciiSizes(data, keys, au) {
  const sizes = new Map();
  for (const [line] of data.matchAll(/^\|RECORD=Text\|[^\r\n]*/gm)) {
    const f = Object.fromEntries(Array.from(line.matchAll(/\|(\w+)=([^|]*)/g), m => [m[1], m[2]]));
    if (f.TEXTKIND !== "1" || f.USETTFONTS !== "TRUE" || !f.X || !f.Y || !f.HEIGHT) continue;
    const str = f.WIDESTRING && /^\d+(,\d+)*$/.test(f.WIDESTRING)
      ? f.WIDESTRING.split(",").map(x => String.fromCharCode(Number(x))).join("") : f.TEXT;
    const size = au(f.HEIGHT), id = key(au(f.X), au(f.Y), size, str);
    if (!keys.get(id)) continue;
    const w = au(f.INVRECTWIDTH || ""), h = au(f.INVRECTHEIGHT || "");
    const usable = f.ADVANCESNAPPING === "FALSE" && f.MULTILINE !== "TRUE" && f.INVERTED !== "TRUE" &&
      f.USEINVERTEDRECTANGLE !== "TRUE" && Math.min(w, h, size) > 0;
    insertUnique(sizes, id, usable ? [size, w, h] : null);
  }
  return Array.from(sizes.values()).filter(Boolean);
}

// 字号 S 和宽高为整数 AU。一个像素在 AU 中至少占一个单位。未预设量化方向，
// 上、下整中必须有同一个步长能整除该条记录的两轴。遍历整个定义域，求交集。
function candidates(rows) {
  if (!rows.length) return [];
  let limit = Infinity;
  for (const dims of rows) {
    if (!dims.every(n => Number.isSafeInteger(n) && n > 0)) throw Error("invalid measurement");
    limit = Math.min(limit, dims[0]);
  }
  const result = [];
  for (let d = 1; d <= limit; ++d) {
    if (rows.every(([s, w, h]) => {
      const lo = Math.floor(s / d), hi = Math.ceil(s / d);
      return (w % lo === 0 && h % lo === 0) || (w % hi === 0 && h % hi === 0);
    })) result.push(d);
  }
  return result;
}

function audit() {
  const v5 = path.resolve(__dirname, "../../PCB_V5");
  const boards = process.argv[2] || path.join(v5, "temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards");
  const dist = process.env.AD1000_DIST || path.join(v5, "lite/dist");
  const load = name => require(path.resolve(dist, "src/altium", name));
  const { AltiumCfb } = load("cfb");
  const { parseAltiumWideStrings } = load("textScan");
  const { asciiLenAu } = load("asciiFields");
  const measurements = {};
  const ids = fs.readdirSync(boards).filter(id => /^AD\d{4}$/.test(id)).sort();
  for (const id of ids) {
    const doc = new AltiumCfb();
    doc.open(path.join(boards, id, id + ".PcbDoc"));
    const keys = binaryKeys(doc.stream("Texts6/Data"), parseAltiumWideStrings(doc.stream("WideStrings6/Data")));
    if (![...keys.values()].includes(true)) continue;
    const txt = fs.readFileSync(path.join(boards, id, id + "_ASCII.PcbDoc"), "latin1");
    const samples = asciiSizes(txt, keys, asciiLenAu);
    if (samples.length) measurements[id] = samples;
  }
  const rows = Object.values(measurements).flat();
  const result = { scanned: ids.length, boards: Object.keys(measurements).length,
    records: rows.length, devices: candidates(rows), measurements };
  console.log(JSON.stringify(result));
  if (result.devices.length !== 1) process.exitCode = 1;
}

if (require.main === module) audit();
module.exports = { binaryKeys, asciiSizes, candidates };
