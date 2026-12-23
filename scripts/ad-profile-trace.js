#!/usr/bin/env node
"use strict";

// 只读追踪 Board6 / ASCII Board 顶点与 Altium X45 Profile 的对应关系。
// 此处保留原生指令中的省轴和重复顶点，绝不把指令作为生产板框几何。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

function board(text) {
  const fields = new Map();
  for (const entry of text.split("|")) {
    const i = entry.indexOf("=");
    if (i > 0) fields.set(entry.slice(0, i), entry.slice(i + 1).trim());
  }
  // 源 AU = 0.0001 mil。非法值和字段缺失不能默认为零，否则会掩盖首笔省轴。
  function au(key) {
    const m = /^(-?)(\d+)(?:\.(\d{1,4}))?mil$/i.exec(fields.get(key));
    if (!m) throw Error("缺失或非 AU 精度的字段 " + key);
    return (m[1] ? -1 : 1) * (Number(m[2]) * 10000 + Number((m[3] || "").padEnd(4, "0")));
  }
  const vertices = [];
  for (let i = 0; fields.has("VX" + i); i++) {
    const v = { x: au("VX" + i), y: au("VY" + i) };
    const kind = fields.get("KIND" + i);
    if (kind === "1") {
      v.i = au("CX" + i) - v.x;
      v.j = au("CY" + i) - v.y;
      v.r = au("R" + i);
      v.sa = Number(fields.get("SA" + i));
      v.ea = Number(fields.get("EA" + i));
      if (!Number.isFinite(v.sa + v.ea) || v.r <= 0) throw Error("不完整的弧 " + i);
    } else if (kind !== "0") throw Error("未知顶点类型 " + kind);
    vertices.push(v);
  }
  if (vertices.length < 2 || vertices.length !== [...fields.keys()].filter(k => /^VX\d+$/.test(k)).length)
    throw Error("板框顶点缺失或不连续");
  return { ox: au("ORIGINX"), oy: au("ORIGINY"), vertices };
}

// 轴向端点可直接用整数 AU 验证。
function cardinalMode(p) {
  const dirs = [[p.r, 0], [0, p.r], [-p.r, 0], [0, -p.r]];
  const atEntry = angle => {
    const d = dirs[((angle % 360 + 360) % 360) / 90];
    return !!d && d[0] === -p.i && d[1] === -p.j;
  };
  return atEntry(p.sa) === atEntry(p.ea) ? null : atEntry(p.sa) ? 3 : 2;
}

// 顶点、圆心、半径各写入整数 AU。按各字段小于一格的量化区间
// 反推极角端点，两端同时相容或同时不相容时不推断旋向。
function arcMode(p) {
  const atEntry = angle => {
    const t = angle * Math.PI / 180;
    const fits = (delta, component) =>
      Math.abs(delta + p.r * component) < 2 + Math.abs(component);
    return fits(p.i, Math.cos(t)) && fits(p.j, Math.sin(t));
  };
  const sa = atEntry(p.sa), ea = atEntry(p.ea);
  return sa === ea ? null : sa ? 3 : 2;
}

// 与导入侧 auToMmTrack 相同。半格先从双精度毫米直接格式化，
// 其余值用有理数取 X45，随后单精度毫米再输出到五位小数。
function trackTicks(au) {
  const magnitude = Math.abs(au);
  const mm = magnitude % 500 === 250
    ? Number((magnitude * 0.0254 / 10000).toFixed(5))
    : Math.floor((magnitude * 127 + 250) / 500) / 100000;
  return Math.sign(au) * Math.round(Math.fround(mm) * 100000);
}

function trace({ ox, oy, vertices }) {
  const moves = [];
  let x = 0, y = 0;
  function push(v, op, index, arc) {
    const m = { index, op, mode: arc ? arcMode(arc) : 1 };
    if (arc || v.x !== x) m.x = trackTicks(v.x - ox);
    if (arc || v.y !== y) m.y = trackTicks(v.y - oy);
    if (arc) { m.i = trackTicks(arc.i); m.j = trackTicks(arc.j); }
    moves.push(m);
    x = v.x;
    y = v.y;
  }
  // 模态坐标在图纸坐标系中比较。圆弧独立落笔，总是同时写出 X、Y 和 IJ。
  for (let i = 0; i + 1 < vertices.length; i++) {
    const p = vertices[i];
    const arc = p.i == null ? null : p;
    if (!i || arc) push(p, 2, i);
    push(vertices[i + 1], 1, i, arc);
  }
  return moves;
}

function nativeProfile(text) {
  const lines = text.split(/\r?\n/);
  for (const header of ["%FSLAX45Y45*%", "%MOMM*%", "G75*"])
    if (!lines.includes(header)) throw Error("不支持的板框格式，缺 " + header);
  const out = [];
  let region = false, mode;
  for (const [n, l] of lines.entries()) {
    if (l === "G36*") { region = true; continue; }
    if (l === "G37*") { region = false; continue; }
    if (/^G0[123]\*$/.test(l)) { mode = Number(l[2]); continue; }
    // Region 为独立挖槽，不在 Board 的外框 VX 序列内。
    if (region || /^(?:%|G04 |G75\*|D[1-9]\d+\*|M02\*|$)/.test(l)) continue;
    const match = /^(?:X(-?\d+))?(?:Y(-?\d+))?(?:I(-?\d+)J(-?\d+))?D0([12])\*$/.exec(l);
    if (!match || !mode) throw Error("无法解析第 " + (n + 1) + " 行 " + l);
    const m = { line: n + 1, mode, op: Number(match[5]) };
    for (const [i, k] of [..."xyij"].entries()) if (match[i + 1] != null) m[k] = Number(match[i + 1]);
    out.push(m);
  }
  if (region || !out.length) throw Error("板框不完整");
  return out;
}

function check(src, native) {
  const ops = trace(src);
  let structure = 0, different = 0, maxDelta = 0, uncheckedDirection = 0;
  const examples = [];
  for (let i = 0; i < Math.max(ops.length, native.length); i++) {
    const a = ops[i], b = native[i];
    if (a?.mode === null) uncheckedDirection++;
    const invalid = !a || !b || a.op !== b.op ||
      (a.mode === null ? ![2, 3].includes(b.mode) : a.mode !== b.mode) ||
      [..."xyij"].some(k => (k in a) !== (k in b));
    if (invalid) structure++;
    else {
      const delta = Math.max(...[..."xyij"].map(k => k in a ? Math.abs(a[k] - b[k]) : 0));
      if (!delta) continue;
      maxDelta = Math.max(maxDelta, delta);
    }
    different++;
    if (examples.length < 3) examples.push({ source: a, native: b });
  }
  return { count: ops.length, structure, different, maxDelta, uncheckedDirection, examples };
}

function readSources(dir, AltiumCfb) {
  const bin = new AltiumCfb();
  bin.open(path.join(dir, "Board.PcbDoc"));
  const data = bin.stream("Board6/Data");
  const size = data.readUInt32LE(0);
  if (size > data.length - 4) throw Error("Board6 被截断");
  const binary = board(data.toString("latin1", 4, 4 + size).replace(/\0+$/, ""));
  const ascii = fs.readFileSync(path.join(dir, "Board_ASCII.PcbDoc"), "latin1");
  const first = /^\|RECORD=Board\|[^\r\n]*/m.exec(ascii);
  if (!first) throw Error("缺少 ASCII Board");
  return { binary, ascii: board(first[0]) };
}

function inspect(dir, AltiumCfb) {
  const { binary, ascii } = readSources(dir, AltiumCfb);
  const file = path.join(dir, "Gerber", "Board_Profile.gbr");
  const bytes = fs.readFileSync(file);
  const native = nativeProfile(bytes.toString("ascii"));
  return { board: path.basename(dir), goldSHA256: createHash("sha256").update(bytes).digest("hex"),
    nativeCount: native.length, binary: check(binary, native), ascii: check(ascii, native) };
}

if (require.main === module) {
  const [root, ...ids] = process.argv.slice(2);
  if (!root) throw Error("node scripts/ad-profile-trace.js <sample-root> [AD001 ...]");
  const lite = process.env.AD100_LITE_ROOT || path.resolve(root, "../../lite");
  const { AltiumCfb } = require(path.resolve(lite, "dist/src/altium/cfb.js"));
  const boards = ids.length ? ids : fs.readdirSync(root).filter(id => /^AD\d{3}$/.test(id)).sort();
  if (!boards.length) throw Error("未找到样例");
  for (const id of boards) {
    if (!/^AD\d{3}$/.test(id)) throw Error("无效目录 " + id);
    console.log(JSON.stringify(inspect(path.join(root, id), AltiumCfb)));
  }
}
module.exports = { board, trace, nativeProfile, check, readSources, cardinalMode, arcMode, trackTicks };
