"use strict";

function run(gerbv, ctx) {
  const { savePair } = ctx;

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
    savePair(
      "shapes",
      "primitives",
      img,
      { x: -1, y: -1, width: 28, height: 16 },
      {
        title: "基础图元：矩形/圆/环/flash/弧/贝塞尔",
        expect: [
          "矩形与圆为 G36 区域填充",
          "圆环为双半圆弧描边（G02/G03），无区域挖孔",
          "下方有直线、圆弧、二次/三次贝塞尔描边",
        ],
        checks: {
          mustInclude: ["G36*", "G03", "G75*", "%ADD"],
          g36: { min: 2 },
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#fab005");
    const w = 0.5;
    img.addLine(0, 0, 10, 0, w);
    img.addLine(0, 2, 10, 2, w);
    img.addLine(0, 4, 10, 4, w);
    img.addFlashCircle(12, 2, w);
    img.addFlashCircle(14, 2, w);
    img.addLine(0, 7, 10, 7, 1.0);
    img.addFlashCircle(12, 7, 1.0);
    savePair(
      "shapes",
      "aperture-reuse",
      img,
      { x: -1, y: -1, width: 18, height: 10 },
      {
        title: "光圈按尺寸去重",
        expect: [
          "线宽 0.5mm 的多条描边与 flash 共用同一个圆光圈 %ADDnC*%",
          "线宽 1.0mm 另开一个光圈",
          "头文件中圆光圈定义恰好 2 个",
        ],
        checks: {
          addCount: 2,
          mustInclude: ["%ADD", "D03*"],
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }

  // Flash 焊盘阵列
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#f59f00");
    const pitches = [2.54, 2.54];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 6; c++) {
        img.addFlashCircle(2 + c * pitches[0], 2 + r * pitches[1], 1.0);
      }
    }
    // 大焊盘另一光圈
    img.addFlashCircle(20, 6, 2.5);
    savePair(
      "shapes",
      "flash-grid",
      img,
      { x: 0, y: 0, width: 24, height: 12 },
      {
        title: "圆焊盘阵列（同径光圈复用）",
        expect: [
          "4×6 圆 flash，直径相同 → 共用一个 %ADDnC*%",
          "另有一个更大 flash → 第二个光圈",
          "无 G36",
        ],
        checks: {
          addCount: 2,
          mustInclude: ["D03*"],
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }

  // 圆角矩形（弧角）
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#e67700");
    const r = 2;
    const x0 = 2;
    const y0 = 2;
    const x1 = 22;
    const y1 = 12;
    const rr = img.createPolygon(x0 + r, y0);
    rr.addPolygonLine(x1 - r, y0)
      .addPolygonArc(x1 - r, y0 + r, x1, y0 + r, false)
      .addPolygonLine(x1, y1 - r)
      .addPolygonArc(x1 - r, y1 - r, x1 - r, y1, false)
      .addPolygonLine(x0 + r, y1)
      .addPolygonArc(x0 + r, y1 - r, x0, y1 - r, false)
      .addPolygonLine(x0, y0 + r)
      .addPolygonArc(x0 + r, y0 + r, x0 + r, y0, false)
      .endArea();
    savePair(
      "shapes",
      "rounded-rect",
      img,
      { x: 0, y: 0, width: 24, height: 14 },
      {
        title: "圆角矩形（四角圆弧）",
        expect: ["外环为直线 + 四段圆角弧", "单次 G36 填充"],
        checks: { g36: 1, pngMagic: true },
      }
    );
  }

  // 同心环：外圆区域 + 圆孔
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#d9480f");
    img.addCircle(10, 8, 14).addCircleHole(10, 8, 8).endArea();
    img.addCircleRing(10, 8, 5, 1.0);
    savePair(
      "shapes",
      "annulus",
      img,
      { x: 0, y: 0, width: 20, height: 16 },
      {
        title: "圆环：区域挖孔 + 描边环",
        expect: [
          "大圆挖圆孔形成宽环（cut-in）",
          "内圈另用 addCircleRing 描边",
          "无 %LPC*%",
        ],
        checks: {
          noLpc: true,
          g36: 1,
          mustInclude: ["G03", "G75*"],
          pngMagic: true,
        },
      }
    );
  }
}

module.exports = { name: "shapes", run };
