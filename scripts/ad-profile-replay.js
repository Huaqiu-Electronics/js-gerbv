#!/usr/bin/env node
"use strict";

// 比对工具专用。正式 Gerber 导出器不引用此模块。只处理可逐段核验的单一外框。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { trace, readSources, cardinalMode } = require("./ad-profile-trace.js");
const digest = data => createHash("sha256").update(data).digest("hex");

function exportedPath(text) {
  const lines = text.split(/\r?\n/);
  const ops = [];
  let aperture, selected, ended = false, multiQuadrant = false;
  for (const line of lines) {
    if (!line) continue;
    if (ended) throw Error("M02 后存在指令");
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
  if (!lines.includes("%MOMM*%") || !lines.includes("%FSLAX36Y36*%") || !ended ||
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

// 输入仅含对应通路的源记录与正式出片，原生参考文件只由后续独立比较器读取。
function replay(source, exported) {
  const { ops, width } = exportedPath(exported);
  const moves = trace(reconcile(source, ops));
  const out = ["G04 COMPARISON ONLY - NOT FOR FABRICATION*", "%FSLAX45Y45*%", "%MOMM*%",
    "G01*", "G75*", "%ADD10C," + width + "*%", "D10*"];
  for (const m of moves) {
    if (m.mode !== 1) out.push("G0" + m.mode + "*");
    const fields = [..."xyij"].map(k => k in m ? k.toUpperCase() + m[k] : "");
    out.push(fields.join("") + "D0" + m.op + "*");
    if (m.mode !== 1) out.push("G01*");
  }
  return out.concat("M02*", "").join("\n");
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
    for (const route of ["lite", "v5", "lite_ascii", "v5_ascii"]) {
      const ascii = route.endsWith("_ascii");
      const input = ascii ? "Board_ASCII.PcbDoc" : "Board.PcbDoc";
      const from = path.join(dir, "Gerber", route, "BoardOutline.GKO");
      const exported = fs.readFileSync(from, "ascii");
      const text = replay(ascii ? sources.ascii : sources.binary, exported);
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
