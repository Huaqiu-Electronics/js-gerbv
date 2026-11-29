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
pl.addPolylineSpline(
  [
    [8, 8],
    [10, 4],
    [12, 6],
  ],
  { degree: 3, steps: 16 }
);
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

const poly2 = img.createPolygon(48, 0);
poly2.addPolygonLine(58, 0);
poly2.addPolygonSpline(
  [
    [60, 3],
    [58, 6],
    [48, 6],
  ],
  { degree: 3 }
);
poly2.addPolygonLine(48, 0);
const hole2 = poly2.createHole(50, 2);
hole2.addPolygonSpline(
  [
    [54, 1.5],
    [55, 4],
    [51, 4.5],
    [50, 2],
  ],
  { degree: 3, steps: 20 }
);
hole2.endHole();
poly2.endArea();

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
img.addText(20, 14, "中文", { height: 2, fontFile: "system" });

const buf = img.exportRs274x();
if (!buf || buf.length < 32) {
  console.error("export too small", buf && buf.length);
  process.exit(1);
}
const text = buf.toString("utf8");
// 带孔：sanitize 后 H/V cut-in 单轮廓挖空（不依赖 LPC；兼容 onlinegerberviewer）
if (!text.includes("G36") || !text.includes("MOIN")) {
  console.error("missing G36/MOIN");
  process.exit(2);
}
{
  // 单孔矩形：cut-in → 1x G36、无 %LPC*%
  const one = gerbv.createImage({ unit: "mm", precision: 6 });
  one.addRect(5, 5, 10, 8).addCircleHole(10, 9, 3).endArea();
  const ot = one.exportRs274x().toString("utf8");
  const nG36 = (ot.match(/G36\*/g) || []).length;
  if (nG36 !== 1) {
    console.error("holed rect expected 1x G36 (cut-in), got", nG36);
    process.exit(27);
  }
  if (ot.includes("%LPC*%")) {
    console.error("holed rect should use cut-in, not %LPC*%");
    process.exit(28);
  }
}
// 圆环：两段半圆孔径描边，不应再为环本身增加折线 G36 挖孔
{
  const ringOnly = gerbv.createImage({ unit: "mm", precision: 6 });
  ringOnly.addCircleRing(0, 0, 10, 1);
  const rt = ringOnly.exportRs274x().toString("utf8");
  if (rt.includes("%LPC*%") || rt.includes("G36")) {
    console.error("addCircleRing must be stroke-only (no G36/LPC)", rt.slice(0, 200));
    process.exit(25);
  }
  if (!(rt.includes("G02") || rt.includes("G03"))) {
    console.error("addCircleRing expected G02/G03 arcs");
    process.exit(26);
  }
}

// 挖孔关系：在外丢弃 / 部分相交裁剪 / 全在内保留 — 禁止越界 clear「负负得正」
{
  const { sanitizeHoles } = require("../lib/fill-holes.js");
  const outer = [
    { x: 0, y: 0 },
    { x: 10, y: 0 },
    { x: 10, y: 10 },
    { x: 0, y: 10 },
  ];
  const inside = [
    { x: 2, y: 2 },
    { x: 4, y: 2 },
    { x: 4, y: 4 },
    { x: 2, y: 4 },
  ];
  const outside = [
    { x: 20, y: 20 },
    { x: 22, y: 20 },
    { x: 22, y: 22 },
    { x: 20, y: 22 },
  ];
  // 压边：一半在外
  const partial = [
    { x: 8, y: 4 },
    { x: 12, y: 4 },
    { x: 12, y: 6 },
    { x: 8, y: 6 },
  ];
  const sIn = sanitizeHoles(outer, [inside]);
  const sOut = sanitizeHoles(outer, [outside]);
  const sPart = sanitizeHoles(outer, [partial]);
  if (sIn.length !== 1) {
    console.error("sanitize: inside hole should keep 1 ring", sIn.length);
    process.exit(20);
  }
  if (sOut.length !== 0) {
    console.error("sanitize: outside hole should drop", sOut.length);
    process.exit(21);
  }
  if (sPart.length < 1) {
    console.error("sanitize: partial hole should clip to >=1 ring", sPart.length);
    process.exit(22);
  }
  // 裁剪后顶点应大致落在 x<=10
  for (const ring of sPart) {
    for (const p of ring) {
      if (p.x > 10.01) {
        console.error("sanitize: clipped hole still outside", p);
        process.exit(23);
      }
    }
  }

  // 集成：外环旁的越界孔不得产生 LPC，且不应掏空邻近 copper
  const imgH = gerbv.createImage({ unit: "inch" });
  const a = imgH.createPolygon(0, 0);
  a.addPolygonLine(1, 0).addPolygonLine(1, 1).addPolygonLine(0, 1);
  const bad = a.createHole(2, 0.2); // 完全在外
  bad.addPolygonLine(3, 0.2).addPolygonLine(3, 0.8).addPolygonLine(2, 0.8).endHole();
  a.endArea();
  const near = imgH.createPolygon(1.2, 0);
  near.addPolygonLine(2.2, 0).addPolygonLine(2.2, 1).addPolygonLine(1.2, 1);
  near.endArea();
  const gbr = imgH.exportRs274x().toString("utf8");
  // 外环旁越界孔已丢弃 → 整图不应有 LPC（邻块也无孔）
  if (gbr.includes("%LPC*%")) {
    console.error("outside hole must not emit LPC");
    process.exit(24);
  }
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
