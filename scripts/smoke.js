#!/usr/bin/env node
/** 冒烟：create*(x,y)；颜色优先级；区域/DPI；多层 zIndex。 */
"use strict";

const gerbv = require("../index.js");

{
  const img = gerbv.createImage();
  const pl = img.createPolyline(0, 0, 0.01);
  pl.addPolylineLine(0.5, 0).addPolylineLine(0.5, 0.2);
  pl.endPolyline();
  const buf = img.exportRs274x();
  if (!buf || buf.length < 32) {
    console.error("inch polyline failed");
    process.exit(1);
  }
}

const img = gerbv.createImage({ unit: "mm", precision: 6 });
img.setLayerColor("#888800");
img.setObjectColor("#ff0000");
img.setNetColor("#00ff00");

const pl = img.createPolyline(0, 0, 0.25);
pl.addPolylineLine(12.7, 0);
pl.addPolylineArc(6.35, 0, 6.35, 6.35, false);
pl.endPolyline();

img.setNetColor(null);
img.setObjectColor(null);

const poly = img.createPolygon(0, 0);
poly.addPolygonLine(12.7, 0);
poly.addPolygonLine(12.7, 10);
poly.addPolygonLine(0, 10);

const hole = poly.createHole(2.5, 2.5);
hole.addPolygonArc(3.8, 3.8, 5.0, 2.5, false);
hole.addPolygonBezier2(4.5, 5.5, 2.5, 5.0);
hole.endHole();

poly.addCircleHole(9, 6, 2);
poly.endArea();

img.addRect(15, 0, 10, 8).addCircleHole(20, 4, 2.5).endArea();
img.addCircle(30, 4, 6).endArea();
img.addCircleRing(40, 4, 8, 1.5);
img.addText(0, 14, "ABC\n123", {
  height: 2,
  strokeWidth: 0.2,
  align: "left",
  angle: 15,
});

const buf = img.exportRs274x();
if (!buf || buf.length < 32) {
  console.error("export too small", buf && buf.length);
  process.exit(1);
}
const text = buf.toString("utf8");
if (!text.includes("G36") || !text.includes("LPC") || !text.includes("MOIN")) {
  console.error("missing G36/LPC/MOIN");
  process.exit(2);
}
img.setLayerColor("#00aaff");
const png = img.exportPng({
  width: 320,
  background: "#112233",
});
if (!png || png.length < 64 || png[0] !== 0x89 || png[1] !== 0x50) {
  console.error("exportPng failed or not PNG", png && png.length);
  process.exit(7);
}
const pngFg = img.exportPng({
  width: 160,
  background: "#000000",
  foreground: "#ff00ff",
});
if (!pngFg || pngFg[0] !== 0x89) {
  console.error("exportPng foreground override failed");
  process.exit(11);
}

const pngDpi = img.exportPng({
  dpi: 100,
  region: { x: 0, y: 0, width: 20, height: 12 },
  padding: 4,
  background: "#000000",
});
if (!pngDpi || pngDpi[0] !== 0x89) {
  console.error("exportPng dpi/region failed");
  process.exit(8);
}

{
  const doc = gerbv.createDocument({ unit: "mm", precision: 4 });
  const bottom = doc.createLayer({ name: "bottom", color: "#2244aa", zIndex: 0 });
  bottom.addRect(0, 0, 20, 12).endArea();
  const top = doc.createLayer({ name: "top", color: "#eeaa00", zIndex: 10 });
  top.setObjectColor("#ff3344");
  top.addFlashCircle(10, 6, 4);
  top.setObjectColor(null);
  top.setNetColor("#33ff66");
  top.addLine(2, 2, 18, 10, 0.4);
  top.setNetColor(null);

  const multi = doc.exportPng({
    dpi: 120,
    region: { minX: 0, minY: 0, maxX: 20, maxY: 12 },
    padding: 8,
    background: "#0a0a12",
  });
  if (!multi || multi[0] !== 0x89) {
    console.error("multi-layer export failed");
    process.exit(9);
  }

  // 显式 zIndex：先传高层再传低层，仍应按 zIndex 叠
  const reordered = gerbv.exportPngLayers(
    [
      { image: top, zIndex: 5 },
      { image: bottom, zIndex: 1 },
    ],
    { width: 240, padding: 8, background: "#111" }
  );
  if (!reordered || reordered[0] !== 0x89) {
    console.error("exportPngLayers zIndex failed");
    process.exit(10);
  }
}

try {
  img.createPolygon();
  console.error("createPolygon without point should throw");
  process.exit(3);
} catch (_) {
  /* ok */
}
try {
  poly.createHole();
  console.error("createHole without point should throw");
  process.exit(4);
} catch (_) {
  /* ok */
}
console.log(
  "smoke ok backend=",
  gerbv.backend,
  "path=",
  gerbv.__addonPath,
  "bytes=",
  buf.length
);
