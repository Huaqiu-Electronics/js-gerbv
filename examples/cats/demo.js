"use strict";

function run(gerbv, ctx) {
  const { savePair } = ctx;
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

  savePair("demo", "overview", img, { x: -2, y: -2, width: 36, height: 18 }, {
    title: "综合：折线 + 带孔多边形 + 圆环",
    expect: [
      "左侧多段线含直线、圆弧、B 样条描边",
      "中间带样条孔的填充多边形（cut-in，无 %LPC*%）",
      "右侧圆环为两段半圆弧描边（无 G36）+ 中心 flash",
      "导出单位 inch（%MOIN*%）",
    ],
    checks: {
      mustInclude: ["%MOIN*%", "G36*", "G03", "G75*"],
      noLpc: true,
      g36: { min: 1 },
      pngMagic: true,
    },
  });
}

module.exports = { name: "demo", run };
