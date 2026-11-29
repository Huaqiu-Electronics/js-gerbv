#!/usr/bin/env node
/**
 * js-gerbv 示例：mm 坐标 + 颜色优先级 + 单层/多层 PNG（区域/DPI/zIndex）。
 *
 *   node examples/example.js [outDir]
 */
"use strict";

const fs = require("fs");
const path = require("path");
const gerbv = require("../index.js");

const outDir = path.resolve(process.argv[2] || path.join(__dirname, "out"));
fs.mkdirSync(outDir, { recursive: true });

const img = gerbv.createImage({ unit: "mm", precision: 6 });
img.setLayerColor("#c9a227");

const pl = img.createPolyline(0, 0, 0.3);
pl.addPolylineLine(20, 0);
pl.addPolylineArc(10, 0, 10, 10, false);
pl.endPolyline();

img.setObjectColor("#ff4d4f");
const poly = img.createPolygon(0, 0);
poly.addPolygonLine(15, 0);
poly.addPolygonLine(15, 12);
poly.addPolygonLine(0, 12);
poly.addCircleHole(7.5, 6, 4);
poly.endArea();
img.setObjectColor(null);

img.setNetColor("#40c463");
img.addCircleRing(25, 6, 8, 1.2);
img.addFlashCircle(25, 6, 1.5);
img.setNetColor(null);

fs.writeFileSync(path.join(outDir, "demo.gbr"), img.exportRs274x());
fs.writeFileSync(
  path.join(outDir, "demo.png"),
  img.exportPng({
    dpi: 150,
    region: { x: -2, y: -2, width: 36, height: 18 },
    padding: 24,
    background: "#102a43",
  })
);

const doc = gerbv.createDocument({ unit: "mm", precision: 6 });
const mask = doc.createLayer({ name: "mask", color: "#1b4332", zIndex: 0 });
mask.addRect(-1, -1, 28, 16).endArea();
const copper = doc.createLayer({ name: "copper", color: "#d4b21a", zIndex: 5 });
copper.addRect(0, 0, 26, 14).endArea();
const silk = doc.createLayer({ name: "silk", color: "#f5f5f5", zIndex: 10 });
silk.addLine(2, 2, 24, 2, 0.3);
silk.addText(2, 8, "HQPCB", { height: 2.5, strokeWidth: 0.25, angle: 0 });
silk.addText(14, 4, "R1", { height: 1.2, strokeWidth: 0.15, align: "center" });

fs.writeFileSync(
  path.join(outDir, "multi.png"),
  doc.exportPng({
    dpi: 150,
    region: { minX: -2, minY: -2, maxX: 28, maxY: 16 },
    padding: 16,
    background: "#0b132b",
  })
);

console.log("wrote", path.join(outDir, "demo.gbr"));
console.log("wrote", path.join(outDir, "demo.png"));
console.log("wrote", path.join(outDir, "multi.png"));
console.log("backend=", gerbv.backend);
