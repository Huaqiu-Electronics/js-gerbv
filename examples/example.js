#!/usr/bin/env node
/**
 * js-gerbv 示例集：形状 / 挖孔 / 描边 / 文字 / 多层 / 钻孔。
 *
 *   node examples/example.js [outDir]
 *
 * 输出（默认 examples/out/）：
 *   demo.*          综合：折线 + 带孔多边形 + 圆环
 *   shapes.*        矩形/圆/环/flash/弧/贝塞尔
 *   holes.*         圆孔 / 样条孔 / 越界孔丢弃
 *   strokes.*       多段线：直线·弧·贝塞尔·样条
 *   text.*          ASCII Hershey + 中文系统字体
 *   multi.png       阻焊 / 铜皮 / 丝印叠层
 *   drill.exc       Excellon 钻孔
 */
"use strict";

const fs = require("fs");
const path = require("path");
const gerbv = require("../index.js");

const outDir = path.resolve(process.argv[2] || path.join(__dirname, "out"));
fs.mkdirSync(outDir, { recursive: true });

const BG = "#102a43";
/** PNG 分辨率：相对原先 150dpi 放大 10 倍 */
const DPI = 1500;
const wrote = [];

function save(name, buf) {
  const p = path.join(outDir, name);
  fs.writeFileSync(p, buf);
  wrote.push(p);
}

function png(img, region, dpi = DPI) {
  return img.exportPng({
    dpi,
    region,
    padding: 200,
    background: BG,
  });
}

// ── 1. 综合 demo ──────────────────────────────────────────────
{
  const img = gerbv.createImage({ unit: "mm", precision: 6 });
  img.setLayerColor("#c9a227");

  const pl = img.createPolyline(0, 0, 0.3);
  pl.addPolylineLine(20, 0);
  pl.addPolylineArc(10, 0, 10, 10, false);
  pl.addPolylineSpline(
    [
      [14, 14],
      [18, 8],
      [22, 12],
    ],
    { degree: 3, steps: 24 }
  );
  pl.endPolyline();

  img.setObjectColor("#ff4d4f");
  const poly = img.createPolygon(0, 0);
  poly.addPolygonLine(15, 0);
  poly.addPolygonSpline(
    [
      [18, 4],
      [15, 8],
      [15, 12],
    ],
    { degree: 3 }
  );
  poly.addPolygonLine(0, 12);
  const hole = poly.createHole(5, 4);
  hole.addPolygonSpline(
    [
      [9, 3],
      [10, 7],
      [6, 9],
      [5, 4],
    ],
    { degree: 3, steps: 32 }
  );
  hole.endHole();
  poly.endArea();
  img.setObjectColor(null);

  img.setNetColor("#40c463");
  img.addCircleRing(25, 6, 8, 1.2);
  img.addFlashCircle(25, 6, 1.5);
  img.setNetColor(null);

  save("demo.gbr", img.exportRs274x());
  save("demo.png", png(img, { x: -2, y: -2, width: 36, height: 18 }));
}

// ── 2. 基础形状 ───────────────────────────────────────────────
{
  const img = gerbv.createImage({ unit: "mm", precision: 6 });
  img.setLayerColor("#d4b21a");

  img.addRect(0, 0, 8, 5).endArea();
  img.addCircle(14, 2.5, 5).endArea();
  img.addCircleRing(22, 2.5, 6, 1.0);
  img.addFlashCircle(22, 2.5, 1.2);

  img.setObjectColor("#5b8def");
  img.addLine(0, 8, 10, 8, 0.4);
  img.addArc(16, 8, 13, 8, 19, 8, 0.35, false);
  img.addBezier2(0, 11, 5, 14, 10, 11, 0.3);
  img.addBezier3(12, 11, 14, 15, 18, 7, 22, 11, 0.3);
  img.setObjectColor(null);

  save("shapes.gbr", img.exportRs274x());
  save("shapes.png", png(img, { x: -1, y: -1, width: 28, height: 16 }));
}

// ── 3. 挖孔（H/V cut-in；越界孔丢弃）───────────────────────
{
  const img = gerbv.createImage({ unit: "mm", precision: 6 });
  img.setLayerColor("#e67700");

  // 矩形 + 圆孔
  img.addRect(0, 0, 12, 10).addCircleHole(4, 5, 3).endArea();

  // 圆盘 + 样条孔
  const disk = img.addCircle(20, 5, 9);
  const h = disk.createHole(18, 4);
  h.addPolygonSpline(
    [
      [21, 3],
      [22, 6],
      [19, 7.5],
      [18, 4],
    ],
    { degree: 3, steps: 28 }
  );
  h.endHole();
  disk.endArea();

  // 越界孔应被 sanitize 丢弃，不掏空邻块
  const a = img.createPolygon(28, 0);
  a.addPolygonLine(38, 0).addPolygonLine(38, 10).addPolygonLine(28, 10);
  const bad = a.createHole(40, 2);
  bad.addPolygonLine(46, 2).addPolygonLine(46, 8).addPolygonLine(40, 8).endHole();
  a.endArea();
  img.addRect(39, 1, 8, 8).endArea();

  save("holes.gbr", img.exportRs274x());
  save("holes.png", png(img, { x: -1, y: -1, width: 50, height: 12 }));
}

// ── 4. 描边路径 ───────────────────────────────────────────────
{
  const img = gerbv.createImage({ unit: "mm", precision: 6 });
  img.setLayerColor("#69db7c");

  const a = img.createPolyline(0, 2, 0.35);
  a.addPolylineLine(8, 2).endPolyline();

  const b = img.createPolyline(10, 0, 0.35);
  b.addPolylineArc(14, 0, 14, 4, false).addPolylineLine(18, 4).endPolyline();

  const c = img.createPolyline(0, 8, 0.3);
  c.addPolylineBezier2(4, 12, 8, 8)
    .addPolylineBezier3(10, 4, 14, 12, 18, 8)
    .endPolyline();

  const d = img.createPolyline(20, 1, 0.3);
  d.addPolylineSpline(
    [
      [24, 6],
      [28, 0],
      [32, 5],
      [36, 2],
    ],
    { degree: 3, steps: 32 }
  );
  d.endPolyline();

  save("strokes.gbr", img.exportRs274x());
  save("strokes.png", png(img, { x: -1, y: -1, width: 40, height: 14 }));
}

// ── 5. 文字 ───────────────────────────────────────────────────
{
  const img = gerbv.createImage({ unit: "mm", precision: 6 });
  img.setLayerColor("#f8f9fa");

  img.addText(1, 10, "HQPCB", { height: 3, strokeWidth: 0.28 });
  img.addText(1, 6, "R1  C2\nU3", {
    height: 1.6,
    strokeWidth: 0.15,
    lineGap: 1.3,
  });
  img.addText(18, 9, "angled", {
    height: 2,
    strokeWidth: 0.2,
    angle: 25,
  });
  img.addText(1, 2, "中文丝印", { height: 2.4, fontFile: "system" });
  img.addText(20, 2.5, "居中", {
    height: 1.8,
    fontFile: "system",
    align: "center",
  });

  save("text.gbr", img.exportRs274x());
  save("text.png", png(img, { x: -1, y: -1, width: 32, height: 14 }));
}

// ── 6. 多层叠图 ───────────────────────────────────────────────
{
  const doc = gerbv.createDocument({ unit: "mm", precision: 6 });
  const mask = doc.createLayer({ name: "mask", color: "#1b4332", zIndex: 0 });
  mask.addRect(-1, -1, 28, 16).endArea();

  const copper = doc.createLayer({ name: "copper", color: "#d4b21a", zIndex: 5 });
  copper.addRect(0, 0, 26, 14).endArea();
  copper.addCircleRing(8, 7, 5, 0.8);
  copper.addFlashCircle(8, 7, 1.2);
  copper.addRect(14, 3, 10, 8).addCircleHole(19, 7, 3).endArea();

  const silk = doc.createLayer({ name: "silk", color: "#f5f5f5", zIndex: 10 });
  silk.addLine(2, 2, 24, 2, 0.3);
  silk.addText(2, 10, "HQPCB", { height: 2.5, strokeWidth: 0.25 });
  silk.addText(19, 5, "PAD", { height: 1.2, strokeWidth: 0.12, align: "center" });
  silk.addText(2, 12.5, "中文", { height: 1.8, fontFile: "system" });

  save(
    "multi.png",
    doc.exportPng({
      dpi: DPI,
      region: { minX: -2, minY: -2, maxX: 28, maxY: 16 },
      padding: 160,
      background: "#0b132b",
    })
  );
  save("multi-copper.gbr", copper.exportRs274x());
  save("multi-silk.gbr", silk.exportRs274x());
}

// ── 7. 钻孔 ───────────────────────────────────────────────────
{
  const drill = gerbv.createImage({ unit: "mm", precision: 6 });
  const holes = [
    [2, 2, 0.8],
    [6, 2, 0.8],
    [10, 2, 1.0],
    [4, 6, 1.2],
    [8, 6, 0.6],
  ];
  for (const [x, y, d] of holes) drill.addFlashCircle(x, y, d);
  save("drill.exc", drill.exportDrill());

  // 可视化：同坐标画 flash
  const vis = gerbv.createImage({ unit: "mm", precision: 6 });
  vis.setLayerColor("#adb5bd");
  for (const [x, y, d] of holes) vis.addFlashCircle(x, y, d);
  save("drill.png", png(vis, { x: 0, y: 0, width: 12, height: 9 }));
}

for (const p of wrote) console.log("wrote", p);
console.log("backend=", gerbv.backend);
console.log("total", wrote.length, "files →", outDir);
