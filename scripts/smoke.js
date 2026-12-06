#!/usr/bin/env node
/** 冒烟：create*(x,y)；颜色优先级；区域/DPI；多层 zIndex。 */
"use strict";

const gerbv = require("../index.js");

{
  const assert = require("node:assert/strict");
  const fs = require("node:fs");
  const os = require("node:os");
  const path = require("node:path");
  const opentype = require("opentype.js");
  const { addText } = require("../lib/add-text.js");
  const outline = new opentype.Path();
  for (const [lo, hi] of [[0, 1000], [200, 800], [400, 600]]) {
    outline.moveTo(lo, lo);
    outline.lineTo(hi, lo);
    outline.lineTo(hi, hi);
    outline.lineTo(lo, hi);
    outline.close();
  }
  const font = new opentype.Font({
    familyName: "Nested contour test",
    styleName: "Regular",
    unitsPerEm: 1000,
    ascender: 1000,
    descender: 0,
    glyphs: [
      new opentype.Glyph({ name: ".notdef", advanceWidth: 1000 }),
      new opentype.Glyph({ name: "A", unicode: 65, advanceWidth: 1000, path: outline }),
    ],
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "js-gerbv-smoke-"));
  try {
    const fontFile = path.join(dir, "nested.otf");
    fs.writeFileSync(fontFile, Buffer.from(font.toArrayBuffer()));
    const polarities = [];
    addText({ __drawContour: (_, clear) => polarities.push(clear) }, 0, 0, "A", {
      fontFile,
      layout: "altium",
    });
    assert.deepEqual(polarities, [false, true, false]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

{
  const img = gerbv.createImage();
  const pl = img.createPolyline(0, 0, 0.25);
  pl.addPolylineLine(12.7, 0).addPolylineLine(12.7, 5);
  pl.endPolyline();
  const buf = img.exportRs274x();
  const t = buf.toString("utf8");
  if (!buf || buf.length < 32 || !t.includes("%MOMM*%")) {
    console.error("default-mm polyline/MOMM failed");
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
if (!text.includes("G36") || !text.includes("MOMM")) {
  console.error("missing G36/MOMM");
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

  // 重叠孔应并集：重叠区不得「负负得正」留下铜皮
  const { unionHoles, pointInPoly } = require("../lib/fill-holes.js");
  const h1 = [
    { x: 2, y: 2 },
    { x: 6, y: 2 },
    { x: 6, y: 6 },
    { x: 2, y: 6 },
  ];
  const h2 = [
    { x: 4, y: 4 },
    { x: 8, y: 4 },
    { x: 8, y: 8 },
    { x: 4, y: 8 },
  ];
  const merged = unionHoles([h1, h2]);
  if (merged.length !== 1) {
    console.error("overlapping holes should union to 1 ring", merged.length);
    process.exit(29);
  }
  if (!pointInPoly(5, 5, merged[0]) || !pointInPoly(3, 3, merged[0]) || !pointInPoly(7, 7, merged[0])) {
    console.error("union hole missing expected interior points");
    process.exit(30);
  }

  // 端到端：两重叠圆孔 + 外环 → sanitize 后 1 环；重叠中心在孔内
  const outerSq = [
    { x: 0, y: 0 },
    { x: 20, y: 0 },
    { x: 20, y: 20 },
    { x: 0, y: 20 },
  ];
  function circleRing(cx, cy, r, n = 48) {
    const pts = [];
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * i) / n;
      pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
    }
    return pts;
  }
  const cA = circleRing(8, 10, 3);
  const cB = circleRing(11, 10, 3); // 与 cA 重叠
  const sanitized = sanitizeHoles(outerSq, [cA, cB]);
  if (sanitized.length !== 1) {
    console.error("sanitize overlapping circles → 1 hole, got", sanitized.length);
    process.exit(31);
  }
  if (!pointInPoly(9.5, 10, sanitized[0])) {
    console.error("overlap center should be inside union hole");
    process.exit(32);
  }

  const imgOv = gerbv.createImage({ unit: "mm", precision: 6 });
  imgOv.setLayerColor("#ff00ff");
  const pov = imgOv.addRect(0, 0, 20, 20);
  pov.addCircleHole(8, 10, 6);
  pov.addCircleHole(11, 10, 6);
  pov.endArea();
  const pngOv = imgOv.exportPng({
    dpi: 50,
    region: { x: 0, y: 0, width: 20, height: 20 },
    padding: 0,
    background: "#000000",
  });
  // 重叠中心约 (9.5,10) → 像素应接近背景黑，而非品红铜皮
  {
    const { PNG } = require("pngjs");
    const decoded = PNG.sync.read(pngOv);
    const px = Math.min(decoded.width - 1, Math.round((9.5 / 20) * decoded.width));
    const py = Math.min(decoded.height - 1, Math.round((1 - 10 / 20) * decoded.height)); // Y flip
    const i = (decoded.width * py + px) << 2;
    const r = decoded.data[i];
    const g = decoded.data[i + 1];
    const b = decoded.data[i + 2];
    // 品红铜皮约 (255,0,255)；挖空应为近黑
    if (r > 40 && b > 40 && g < 80) {
      console.error("overlap pixel still copper (负负得正)", { r, g, b, px, py });
      process.exit(33);
    }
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
  "bytes=",
  buf.length
);
