#!/usr/bin/env node
/** 冒烟：create*(x,y)；颜色优先级；区域/DPI；多层 zIndex。 */
"use strict";

const gerbv = require("../index.js");

{
  const assert = require("node:assert/strict");
  const { PNG } = require("pngjs");
  const img = gerbv.createImage({ unit: "mm" });
  for (const hole of [0, -1, 4, 5]) assert.throws(() => img.addFlashAnnulus(0, 0, 4, hole), RangeError);
  assert.throws(() => img.addFlashAnnulus(0, NaN, 4, 2), TypeError);
  img.addFlashCircle(3, 3, 0.4).addFlashAnnulus(3, 3, 4, 2)
    .addFlashCircle(8, 3, 4).addFlashAnnulus(8, 3, 4, 2, true)
    .addFlashAnnulus(13, 3, 4, 1);
  const text = img.exportRs274x().toString("utf8");
  assert.equal((text.match(/%AMAnnulus/g) || []).length, 2);
  assert.equal((text.match(/D03\*/g) || []).length, 5);
  assert.match(text, /1,1,4\.000000,0,0\*\s+1,0,2\.000000,0,0\*/);
  const png = PNG.sync.read(img.exportPng({
    dpi: 2540, region: { x: 0, y: 0, width: 16, height: 6 }, padding: 0,
    background: "#000000", foreground: "#ffffff",
  }));
  const at = x => png.data[(300 * png.width + x) * 4];
  assert.deepEqual([300, 350, 450, 800, 950, 1300, 1375].map(at), [255, 0, 255, 255, 0, 0, 255]);
  const tiny = gerbv.createImage({ unit: "mm" });
  tiny.addFlashAnnulus(0, 0, 1, 0.9999999);
  assert.throws(() => tiny.exportRs274x(), /aperture grid/);
}

{
  const assert = require("node:assert/strict");
  const img = gerbv.createImage({ unit: "mm" });
  assert.throws(() => img.createPolyline(0, 0, -0.1), /non-negative width/);
  const pl = img.createPolyline(0, 0, 0);
  pl.addPolylineLine(10, 0);
  pl.endPolyline();
  img.addLine(0, 1, 10, 1, 0);
  const text = img.exportRs274x().toString("utf8");
  assert.match(text, /%ADD\d+C,0(?:\.0+)?\*%/);
  assert.equal((text.match(/D01\*/g) || []).length, 2);
}

{
  const assert = require("node:assert/strict");
  const { PNG } = require("pngjs");
  const img = gerbv.createImage({ unit: "mm", inchApertureQuantize: true });
  const d = 2.999994 / Math.cos(Math.PI / 8);
  for (const n of [2, 4.5, 13]) assert.throws(() => img.addFlashRegularPolygon(3, 3, d, n), RangeError);
  assert.throws(() => img.addFlashRegularPolygon(3, 3, d, 8, NaN), TypeError);
  assert.throws(() => img.addFlashRegularPolygon(3, 3, 0, 8), RangeError);
  img.addFlashRegularPolygon(3, 3, d, 8, 22.5)
    .addFlashRegularPolygon(8, 3, d, 8, 22.5)
    .addFlashRegularPolygon(8, 3, d, 8, 22.5, true)
    .addFlashRegularPolygon(13, 3, d, 8, 0);
  const text = img.exportRs274x().toString("utf8");
  assert.match(text, /%ADD\d+P,3\.2471614X8X22\.500000\*%/);
  assert.equal((text.match(/%ADD\d+P,/g) || []).length, 2);
  assert.equal((text.match(/D03\*/g) || []).length, 4);
  assert.match(text, /%LPC\*%[\s\S]*%LPD\*%/);
  // 同一外接圆，水平边和正 X 顶点的像素不同。反极性复用同一光圈。
  const png = PNG.sync.read(img.exportPng({
    dpi: 2540, region: { x: 0, y: 0, width: 16, height: 6 }, padding: 0,
    background: "#000000", foreground: "#ffffff",
  }));
  const at = x => png.data[(300 * png.width + x) * 4];
  assert.deepEqual([at(300), at(456), at(800), at(1456)], [255, 0, 0, 255]);
  const metric = gerbv.createImage({ unit: "mm" });
  metric.addFlashRegularPolygon(0, 0, 3 / Math.cos(Math.PI / 8), 8, 22.5);
  assert.match(metric.exportRs274x().toString("utf8"), /P,3\.247177X8X22\.500000\*%/);
}

{
  const assert = require("node:assert/strict");
  const { PNG } = require("pngjs");
  const image = gerbv.createImage({unit:"mm", inchApertureQuantize:true});
  const box = (x, y, r) => [
    {x:x-r,y:y-r}, {x:x+r,y:y-r}, {x:x+r,y:y+r}, {x:x-r,y:y+r},
  ];
  // 两个互不相连的岛和一个嵌套实心环。不能跨岛连边，也不能把第三环当孔。
  const rings = [box(-2,0,1),box(2,0,1),box(-2,0,0.5)];
  rings[1].push(rings[1][0]);
  assert.throws(() => image.addFlashMultiPoly(5,5,[rings[0],[]]), RangeError);
  assert.throws(() => image.addFlashMultiPoly(5,5,[rings[0],[{x:NaN,y:2}]]), TypeError);
  image.addFlashMultiPoly(5,5,rings,90);
  image.addFlashMultiPoly(15,5,rings,90);
  image.addFlashMultiPoly(15,5,rings,90,true);
  image.addFlashMultiPoly(25,5,rings,0);
  rings[0][0].x = 100; // 调用者修改原数组不影响已登记的光圈。
  const plotted = image.exportRs274x().toString("utf8");
  assert.equal((plotted.match(/%AMMultiPoly/g)||[]).length,2);
  assert.equal((plotted.match(/D03\*/g)||[]).length,4);
  assert.equal((plotted.match(/^4,1,4,.*?,90\.0000000\*$/gm)||[]).length,3);
  assert.match(plotted,/%LPC\*%[\s\S]*%LPD\*%/);
  for (const row of plotted.split("\n").filter(s=>s.startsWith("4,1,"))) {
    const parts = row.split(",");
    assert.deepEqual(parts.slice(3,5), parts.slice(-3,-1));
  }
  const png = PNG.sync.read(image.exportPng({
    dpi:254, region:{x:0,y:0,width:30,height:10}, padding:0,
    background:"#000000", foreground:"#ffffff",
  }));
  const lit = (x,y) => {
    const i = (Math.round((10-y)*png.height/10)*png.width + Math.round(x*png.width/30))*4;
    return png.data[i] > 0;
  };
  assert.deepEqual([lit(5,3),lit(5,5),lit(5,7),lit(15,3),lit(23,5)], [true,false,true,false,true]);
}

{
  const assert = require("node:assert/strict");
  const { addText } = require("../lib/add-text.js");
  // 对照笔画中心线。框锚点由 AD 导入器定位，局部排版只处理笔宽和字形边界。
  function frame(text, opts = {}) {
    const segments = [];
    addText({ addLine: (...args) => segments.push(args) }, 0, 0, text, {
      layout: "altium", strokeFont: "default", height: 1, strokeWidth: 0.1,
      boxWidth: 10, boxHeight: 4, align: "left", valign: "bottom", ...opts,
    });
    const xs = segments.flatMap(([x, , u]) => [x, u]);
    const ys = segments.flatMap(([, y, , v]) => [y, v]);
    return [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  }
  const near = (v, want) => assert.ok(Math.abs(v - want) < 1e-9, v + " vs " + want);
  // frame 收到的笔画端点已落在公制 X45 格点上。只量化预期值，保留原断言精度。
  const x45 = mm => Math.round(mm * 1e5) / 1e5;
  const [left, , bottom] = frame("A_y");
  near(left, 0.1);
  near(bottom, 0.1);
  const [x0, x1, y0, y1] = frame("A_y", { align: "center", valign: "center" });
  near(x0 + x1, 0);
  near(y0 + y1, 0);
  // The advance of "1" includes trailing space. Its actual strokes must be
  // centered at the imported bottom anchor, including after a mirrored rotation.
  for (const strokeFont of ["sansserif", "serif"]) {
    for (const valign of ["bottom", "baseline"]) {
      const opts = { strokeFont, align: "center", valign };
      const [lo, hi] = frame("1", opts);
      near(lo + hi, 0);
      const [, , yMin, yMax] = frame("1", { ...opts, angle: 90, mirrorX: true });
      near(yMin + yMax, 0);
    }
  }
  const [rx, , ry] = frame("A_y", {
    align: "right", valign: "top", mirrorX: true, angle: 90,
  });
  near(rx, 0.1);
  near(ry, 0.1);
  assert.deepEqual(frame("A\r\n"), frame("A"));
  near(frame("A\n\n")[2], x45(0.1 + 1.2 * (6 / 6.00194 + 0.2)));
  // Lowercase ink occupies less than a full cell but must not pull the previous line down.
  near(frame("A\n aaa")[3], frame("A\n AAA")[3]);
  assert.deepEqual(frame("A  B C", { boxWidth: 4 }), frame("A  B\nC"));
  assert.ok(frame("A  B")[1] > frame("A B")[1]);
  const cap = 6 / 6.00194;
  near(frame(" A")[0], x45(0.1 + cap));
  // 段内折行贴合小写字形上缘，显式换行仍按完整行单元排列。
  near(frame("A\no")[3] - frame("A o", { boxWidth: 1.5 })[3], x45(2 / 6.00194));
  const abWidth = frame("A B")[1] + 0.1;
  assert.deepEqual(frame("A B", { boxWidth: abWidth }), frame("A B"));
  assert.deepEqual(frame("A B", { boxWidth: abWidth - 1 / 6.00194 }), frame("A\nB"));
  near(frame("A\nB", { valign: "center", boxHeight: 1 })[2], -0.4);
}

{
  const assert = require("node:assert/strict");
  // Source Newstroke draws 阿 with 12 segments and 宅 with 9.
  const img = gerbv.createImage();
  img.addText(0, 0, "阿宅", { height: 1.5, strokeWidth: 0.18 });
  const gerber = img.exportRs274x().toString("utf8");
  assert.equal(gerber.match(/D01\*/g)?.length, 21);
  assert.doesNotMatch(gerber, /G36\*/);
}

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
  // The short glyph leaves space below the font ascender.
  const short = new opentype.Path();
  short.moveTo(0, 0);
  short.lineTo(600, 0);
  short.lineTo(600, 500);
  short.lineTo(0, 500);
  short.close();
  const font = new opentype.Font({
    familyName: "Nested contour test",
    styleName: "Regular",
    unitsPerEm: 1000,
    ascender: 1000,
    descender: 0,
    glyphs: [
      new opentype.Glyph({ name: ".notdef", advanceWidth: 1000 }),
      new opentype.Glyph({ name: "A", unicode: 65, advanceWidth: 1000, path: outline }),
      new opentype.Glyph({ name: "B", unicode: 66, advanceWidth: 1000, path: short }),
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

    // Top alignment references the first line's actual ink before rotation.
    for (const angle of [0, 90]) {
      const vertices = [];
      addText({ __drawContour: cmds => vertices.push(...cmds) }, 3, 5, "B\nA", {
        fontFile, layout: "altium", ttfOutlineEngine: "opentype",
        boxWidth: 8, boxHeight: 8, valign: "top", height: 1, angle,
      });
      const top = angle === 0 ? Math.max(...vertices.map(v => v.y)) :
        Math.min(...vertices.map(v => v.x));
      assert.ok(Math.abs(top - (angle === 0 ? 5 : 3)) < 1e-9);
    }

    function plotKiCadOutline(text) {
      const contours = [];
      const strokes = [];
      addText({
        __drawContour: (...args) => contours.push(args),
        addLine: (...args) => strokes.push(args),
      }, 0, 0, text, {
        fontFile, layout: "kicad", height: 1, strokeWidth: 0.15,
        angle: 90, mirrorX: true, ttfOutlineEngine: "opentype",
      });
      return { contours, strokes };
    }
    const plain = plotKiCadOutline("A");
    const marked = plotKiCadOutline("~{A}");
    assert.ok(plain.contours.length > 0);
    assert.deepEqual(marked.contours, plain.contours);
    assert.equal(marked.strokes.length, 1);
    const [barX0, barY0, barX1, barY1, barWidth] = marked.strokes[0];
    assert.ok(Math.abs(barX0 - barX1) < 1e-9 && barY1 < barY0);
    assert.equal(barWidth, 0.15);

    // A long knockout label must preserve artwork beneath its letter holes.
    const knockout = gerbv.createImage({ unit: "mm", precision: 6 });
    knockout.addLine(0, 0.5, 35, 0.5, 0.1);
    knockout.addText(0, 0, "A".repeat(33), {
      fontFile,
      layout: "kicad",
      height: 1,
      inverted: true,
      ttfOutlineEngine: "opentype",
    });
    const plotted = knockout.exportRs274x().toString("utf8");
    assert.match(plotted, /G36\*/);
    assert.doesNotMatch(plotted, /%LPC\*%/);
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

{
  // 纯 G36（RAW_CHUNK）大坐标须升 FS 整数位，否则 X36 会截断 |x|≥1000。
  const img = gerbv.createImage({ unit: "mm", precision: 6 });
  img.appendRegionLpc(
    [
      { t: "L", x: 1123.3, y: -778.35 },
      { t: "L", x: 1125.0, y: -778.35 },
      { t: "L", x: 1125.0, y: -776.65 },
      { t: "L", x: 1123.3, y: -776.65 },
    ],
    []
  );
  const t = img.exportRs274x().toString("utf8");
  if (!t.includes("%FSLAX46Y46*%") || !t.includes("X1123300000")) {
    console.error("G36-only FS integer digits failed", t.split("\n").slice(0, 12));
    process.exit(11);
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
{
  // KiCad stroke tab：对齐到下一 4 列，列宽=字号（0093 B Silk 制表符）。
  const assert = require("node:assert/strict");
  const imgTab = gerbv.createImage();
  const { addText } = require("../lib/add-text.js");
  addText(imgTab, 0, 0, "A\tB", {
    height: 1.5,
    widthScale: 1,
    strokeWidth: 0.15,
    layout: "kicad",
    align: "left",
    baseline: "bottom",
  });
  addText(imgTab, 0, 0, "A B", {
    height: 1.5,
    widthScale: 1,
    strokeWidth: 0.15,
    layout: "kicad",
    align: "left",
    baseline: "bottom",
  });
  const tabW = imgTab.__lastTextBounds && imgTab.__lastTextBounds.width;
  const imgSpace = gerbv.createImage();
  addText(imgSpace, 0, 0, "A B", {
    height: 1.5,
    widthScale: 1,
    strokeWidth: 0.15,
    layout: "kicad",
    align: "left",
    baseline: "bottom",
  });
  const imgTabOnly = gerbv.createImage();
  addText(imgTabOnly, 0, 0, "A\tB", {
    height: 1.5,
    widthScale: 1,
    strokeWidth: 0.15,
    layout: "kicad",
    align: "left",
    baseline: "bottom",
  });
  assert.ok(imgTabOnly.__lastTextBounds.width > imgSpace.__lastTextBounds.width);
}

{
  // KiCad TTF (size H W)：字宽 W 独立于字高 H（0365 `1.1 1.0` / `1.8 1.6`）。
  const assertW = require("node:assert/strict");
  const fsW = require("node:fs");
  const { addText: addTextW } = require("../lib/add-text.js");
  const verdanaW = "/System/Library/Fonts/Supplemental/Verdana.ttf";
  if (fsW.existsSync(verdanaW)) {
    const imgSq = gerbv.createImage();
    addTextW(imgSq, 0, 0, "M", {
      height: 2,
      charWidth: 2,
      widthScale: 1,
      strokeWidth: 0.15,
      layout: "kicad",
      fontFile: verdanaW,
      align: "left",
      baseline: "bottom",
    });
    const imgNarrow = gerbv.createImage();
    addTextW(imgNarrow, 0, 0, "M", {
      height: 2,
      charWidth: 1,
      widthScale: 0.5,
      strokeWidth: 0.15,
      layout: "kicad",
      fontFile: verdanaW,
      align: "left",
      baseline: "bottom",
    });
    assertW.ok(imgNarrow.__lastTextBounds.width < imgSq.__lastTextBounds.width * 0.6);
    assertW.ok(
      Math.abs(imgNarrow.__lastTextBounds.height - imgSq.__lastTextBounds.height) < 0.05,
    );
  }
}

{
  // KiCad TTF 只剥一个尾随空行；`A\n\n` 仍按两行排（0141 knockout 标题）。
  const assertNl = require("node:assert/strict");
  const fsNl = require("node:fs");
  const { addText: addTextNl } = require("../lib/add-text.js");
  const verdana = "/System/Library/Fonts/Supplemental/Verdana.ttf";
  if (fsNl.existsSync(verdana)) {
    const imgOne = gerbv.createImage();
    addTextNl(imgOne, 0, 0, "A\n", {
      height: 2,
      widthScale: 1,
      strokeWidth: 0.15,
      layout: "kicad",
      fontFile: verdana,
      align: "left",
      baseline: "bottom",
    });
    const imgTwo = gerbv.createImage();
    addTextNl(imgTwo, 0, 0, "A\n\n", {
      height: 2,
      widthScale: 1,
      strokeWidth: 0.15,
      layout: "kicad",
      fontFile: verdana,
      align: "left",
      baseline: "bottom",
    });
    assertNl.ok(imgOne.__lastTextBounds.height > 2);
    assertNl.ok(imgTwo.__lastTextBounds.height > imgOne.__lastTextBounds.height);
  }
}

console.log(
  "smoke ok backend=",
  gerbv.backend,
  "bytes=",
  buf.length
);
