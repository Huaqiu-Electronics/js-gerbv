#!/usr/bin/env node
"use strict";

// 比对工具专用。正式 Gerber 导出器不引用此模块。仅接受能逐段核验的外框和独立直线挖槽。
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { readSources, cardinalMode } = require("./ad-profile-trace.js");
const digest = data => createHash("sha256").update(data).digest("hex");

const { replay } = require("../lib/altium-profile-comparison.js");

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
