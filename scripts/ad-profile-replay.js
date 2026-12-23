#!/usr/bin/env node
"use strict";

// 比对工具专用。正式 Gerber 导出器不引用此模块。仅接受能逐段核验的外框和独立直线挖槽。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { trace, readSources, cardinalMode } = require("./ad-profile-trace.js");
const digest = data => createHash("sha256").update(data).digest("hex");

function exportedPath(text, slots = []) {
  const lines = text.split(/\r?\n/);
  const ops = [];
  let aperture, selected, ended = false, multiQuadrant = false, slotCount = 0;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (!line) continue;
    if (ended) throw Error("M02 后存在指令");
    if (line === "%LPD*%" && lines[n + 1] === "G36*") {
      const slot = slots[slotCount++];
      if (!ops.length || !slot || slot.length < 4 || slot[0].x !== slot.at(-1).x ||
          slot[0].y !== slot.at(-1).y) throw Error("缺失或未闭合的独立挖槽");
      n++;
      for (const [i, p] of slot.entries()) {
        const m = /^G01X(-?\d+)Y(-?\d+)D0([12])\*$/.exec(lines[++n]);
        if (!m || +m[1] !== p.x || +m[2] !== p.y || +m[3] !== (i ? 1 : 2))
          throw Error("正式挖槽与源轮廓不符");
      }
      if (lines[++n] !== "G37*") throw Error("挖槽未结束");
      continue;
    }
    if (slotCount && line !== "M02*") throw Error("挖槽后存在未核验的指令");
    if (/^G04 /.test(line) || /^%IN[^*]*\*%$/.test(line) ||
        ["%MOMM*%", "%FSLAX36Y36*%", "%IPPOS*%"].includes(line)) continue;
    if (line === "G75*") { multiQuadrant = true; continue; }
    if (line === "M02*") { ended = true; continue; }
    const add = /^%ADD(\d+)C,(\d+\.\d+)\*%$/.exec(line);
    if (add && !aperture && Number(add[2]) > 0) { aperture = add; continue; }
    const tool = /^G54D(\d+)\*$/.exec(line);
    if (tool && tool[1] === aperture?.[1]) { selected = true; continue; }
    const m = /^G0([123])X(-?\d+)Y(-?\d+)(?:I(-?\d+)J(-?\d+))?D0([12])\*$/.exec(line);
    if (!m || !selected || (m[1] === "1") !== (m[4] == null)) throw Error("不支持的板框指令 " + line);
    if (m[1] !== "1" && !multiQuadrant) throw Error("圆弧缺少 G75");
    if ((ops.length === 0) !== (m[6] === "2") || (!ops.length && m[1] !== "1"))
      throw Error("仅支持单次起笔的外框");
    ops.push({ mode: +m[1], x: +m[2], y: +m[3], i: +m[4], j: +m[5] });
  }
  if (slotCount !== slots.length || !lines.includes("%MOMM*%") || !lines.includes("%FSLAX36Y36*%") || !ended ||
      ops.length < 2 || ops[0].x !== ops.at(-1).x || ops[0].y !== ops.at(-1).y)
    throw Error("需要完整闭合的公制 X36 外框");
  return { ops, width: aperture[2] };
}

// 每 AU 为 2.54 nm。要求正向量化到正式 X36 坐标完全相等，反向还原 AU 唯一。
// 圆弧按明确的 SA/EA 及圆心验证入口、旋向、IJ 和实际弧尾。若源表下一顶点
// 在弧后直线的终点，必须在正式外框里消费这条直线，不能把任意缺边解释成原生弧。
function reconcile(source, ops) {
  const nm = au => Math.sign(au) * Math.floor((Math.abs(au) * 127 + 25) / 50);
  const au = n => Math.round(n * 50 / 127);
  const at = (m, x, y) => m && m.x === nm(x) && m.y === nm(y);
  const vertices = [];
  let cursor = 0;
  for (const [index, p] of source.vertices.entries()) {
    if (!at(ops[cursor], p.x, p.y)) {
      if (!index || ops[cursor + 1]?.mode !== 1 || !at(ops[cursor + 1], p.x, p.y))
        throw Error("正式板框与源顶点不符 " + index);
      cursor++;
    }
    const v = { x: au(ops[cursor].x), y: au(ops[cursor].y) };
    vertices.push(v);
    if (p.i == null) continue;
    const mode = cardinalMode(p), arc = ops[++cursor];
    const end = mode === 3 ? p.ea : p.sa;
    const offset = [[p.r, 0], [0, p.r], [-p.r, 0], [0, -p.r]][((end % 360 + 360) % 360) / 90];
    if (!mode || !offset || !arc || arc.mode !== mode ||
        arc.i !== nm(p.i) || arc.j !== nm(p.j) ||
        !at(arc, p.x + p.i + offset[0], p.y + p.j + offset[1]))
      throw Error("不能精确核验轴向圆弧 " + index);
    Object.assign(v, { i: au(arc.i), j: au(arc.j), r: p.r, sa: p.sa, ea: p.ea });
  }
  if (cursor !== ops.length - 1 || vertices.at(-1).i != null)
    throw Error("存在未核验的正式边或末尾弧");
  return { ox: source.ox, oy: source.oy, vertices };
}

// 非轴向弧的极角端点可能不在整数 AU 上。先独立核对源 VX 的方向和圆心，
// 再逐笔验证导入器还原的边界与正式文件，不能对 X36 设置误差容限。
function verifyOutline(source, ops, points) {
  if (points.length < 2) throw Error("源外框不完整");
  const nm = mm => Math.sign(mm) * Math.round(Math.abs(mm) * 1e6);
  const arcs = source.vertices.filter(p => p.i != null);
  const modes = trace(source).filter(m => m.mode !== 1);
  let cursor = 0, arc = 0;
  for (let i = 0; i <= points.length; i++) {
    const p = points[i % points.length], prev = points[i - 1];
    const x = nm(p.xMm), y = nm(p.yMm);
    if (prev && !p.isArc && x === nm(prev.xMm) && y === nm(prev.yMm)) continue;
    const m = ops[cursor++];
    if (!m || m.x !== x || m.y !== y) throw Error("正式板框与还原端点不符 " + i);
    if (!prev || !p.isArc) {
      if (m.mode !== 1) throw Error("正式直线被替换");
      continue;
    }
    const a = arcs[arc], mode = modes[arc++]?.mode;
    const cx = nm(p.cxMm), cy = nm(p.cyMm);
    if (!a || mode !== m.mode || mode !== (p.clockwise ? 2 : 3) ||
        cx !== nm((a.x + a.i) / 10000 * 0.0254) || cy !== nm((a.y + a.j) / 10000 * 0.0254) ||
        cx !== nm(prev.xMm) + m.i || cy !== nm(prev.yMm) + m.j)
      throw Error("正式圆弧与源圆心或方向不符 " + i);
  }
  if (cursor !== ops.length || arc !== arcs.length) throw Error("存在未核验的边或弧");
}

// 挖槽沿用正式导入侧的相对原点网格。只接收能无损转换到 X45 的直线闭环。
function plotSlots(slots, ox, oy) {
  const tick = n => Math.sign(n) * Math.floor((Math.abs(n) * 127 + 250) / 500);
  const lines = [];
  for (const slot of slots) {
    lines.push("G36*");
    for (const [i, p] of slot.entries()) {
      if (p.x % 10 || p.y % 10) throw Error("挖槽未落在 X45 网格上");
      const prev = slot[i - 1];
      const x = prev?.x === p.x ? "" : "X" + (p.x / 10 - tick(ox));
      const y = prev?.y === p.y ? "" : "Y" + (p.y / 10 - tick(oy));
      lines.push(x + y + (i ? "D01*" : "D02*"));
    }
    lines.push("D02*", "G37*");
  }
  return lines;
}

// 输入仅含对应通路的源记录与正式出片，原生参考文件只由后续独立比较器读取。
function replay(source, exported, geometry) {
  const slots = geometry?.slots ?? [];
  const { ops, width } = exportedPath(exported, slots);
  if (geometry) verifyOutline(source, ops, geometry.points);
  const moves = trace(geometry ? source : reconcile(source, ops));
  if (moves.some(m => m.mode == null)) throw Error("入口无法唯一确定圆弧旋向");
  const out = ["G04 COMPARISON ONLY - NOT FOR FABRICATION*", "%FSLAX45Y45*%", "%MOMM*%",
    "G01*", "G75*", "%ADD10C," + width + "*%", ...plotSlots(slots, source.ox, source.oy), "D10*"];
  for (const m of moves) {
    if (m.mode !== 1) out.push("G0" + m.mode + "*");
    const fields = [..."xyij"].map(k => k in m ? k.toUpperCase() + m[k] : "");
    out.push(fields.join("") + "D0" + m.op + "*");
    if (m.mode !== 1) out.push("G01*");
  }
  return out.concat("M02*", "").join("\n");
}

function sourceGeometry(lite, file) {
  const { loadAltiumBoard } = require(path.resolve(lite, "dist/src/altium/scan.js"));
  const { maskContour } = require(path.resolve(lite, "dist/src/altium/write/maskContour.js"));
  const model = loadAltiumBoard(file);
  const outlines = model.regions.filter(r => r.boardOutline);
  if (outlines.length !== 1 || outlines[0].holes.length) throw Error("需要单一外框");
  const slots = model.regions.filter(r => r.boardCutout && !r.boardOutline).map(r => {
    if (r.holes.length || r.pts.some(p => p.isArc)) throw Error("不支持带孔或弧形挖槽");
    const ring = maskContour(r.pts, r.arcResolutionMm, model.sheet)
      .map(p => ({ x: Math.round(p.xMm * 1e6), y: Math.round(p.yMm * 1e6) }));
    if (ring.length && (ring[0].x !== ring.at(-1).x || ring[0].y !== ring.at(-1).y)) ring.push(ring[0]);
    return ring;
  });
  return { points: outlines[0].pts, slots };
}

function run(root, ids, output) {
  const dirName = path.resolve(output);
  const target = path.join(fs.realpathSync(path.dirname(dirName)), path.basename(dirName));
  const relative = path.relative(fs.realpathSync(root), target);
  if (/^AD\d{3}(?:[\\/]|$)/i.test(relative)) throw Error("输出目录不能位于样例工程内");
  if (fs.existsSync(target)) throw Error("需要新建独立输出目录");
  const lite = process.env.AD100_LITE_ROOT || path.resolve(root, "../../lite");
  const { AltiumCfb } = require(path.resolve(lite, "dist/src/altium/cfb.js"));
  const results = [];
  for (const id of ids) {
    if (!/^AD\d{3}$/.test(id)) throw Error("无效板号 " + id);
    const dir = path.join(root, id);
    const sources = readSources(dir, AltiumCfb);
    const geometry = new Map();
    for (const route of ["lite", "v5", "lite_ascii", "v5_ascii"]) {
      const ascii = route.endsWith("_ascii");
      const input = ascii ? "Board_ASCII.PcbDoc" : "Board.PcbDoc";
      const from = path.join(dir, "Gerber", route, "BoardOutline.GKO");
      const exported = fs.readFileSync(from, "ascii");
      const source = ascii ? sources.ascii : sources.binary;
      // 挖槽是否存在必须从源判定，否则正式文件漏掉整个挖槽时会被误接受。
      if (!geometry.has(input)) geometry.set(input, sourceGeometry(lite, path.join(dir, input)));
      const model = geometry.get(input);
      const useModel = model.slots.length || source.vertices.some(p =>
        p.i != null && (!cardinalMode(p) || p.sa % 90 || p.ea % 90));
      const text = replay(source, exported, useModel ? model : undefined);
      results.push({ id, route, input, inputSHA256: digest(fs.readFileSync(path.join(dir, input))),
        exportSHA256: digest(exported), traceSHA256: digest(text), text });
    }
  }
  // 全部通路通过结构校验后才创建独立新目录，禁止覆盖或混入制造文件。
  fs.mkdirSync(target);
  const manifest = results.map(({ text, ...item }) => {
    const file = item.id + "-" + item.route + ".comparison.txt";
    fs.writeFileSync(path.join(target, file), text, { flag: "wx" });
    return { ...item, file };
  });
  fs.writeFileSync(path.join(target, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
}

if (require.main === module) {
  const [flag, output, root, ...ids] = process.argv.slice(2);
  if (flag !== "--comparison-only" || !output || !root || !ids.length || new Set(ids).size !== ids.length)
    throw Error("node scripts/ad-profile-replay.js --comparison-only <new-dir> <sample-root> ADxxx ...");
  run(root, ids, output);
}
module.exports = { replay };
