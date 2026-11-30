"use strict";

function run(gerbv, ctx) {
  const { savePair } = ctx;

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
    savePair(
      "strokes",
      "polyline-types",
      img,
      { x: -1, y: -1, width: 40, height: 14 },
      {
        title: "多段线：直线·弧·贝塞尔·样条",
        expect: [
          "四条独立多段线分别演示直线、弧、贝塞尔、B 样条",
          "圆光圈描边，无 G36 区域",
        ],
        checks: {
          mustInclude: ["%ADD", "G01"],
          mustExclude: ["G36*", "%LPC*%"],
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#37b24d");
    for (let i = 0; i < 5; i++) {
      const w = 0.2 + i * 0.25;
      const y = i * 3;
      const pl = img.createPolyline(0, y, w);
      pl.addPolylineLine(20, y)
        .addPolylineArc(24, y, 24, y + 2, false)
        .endPolyline();
    }
    savePair(
      "strokes",
      "variable-width",
      img,
      { x: -1, y: -1, width: 30, height: 16 },
      {
        title: "变线宽（每宽一个光圈）",
        expect: [
          "5 种线宽各一条路径",
          "光圈按直径去重后 %ADD 圆光圈数量为 5",
        ],
        checks: {
          addCount: 5,
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }

  // 闭合多段线路环
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#2f9e44");
    const pl = img.createPolyline(2, 2, 0.5);
    pl.addPolylineLine(18, 2)
      .addPolylineArc(18, 6, 18, 10, false)
      .addPolylineLine(2, 10)
      .addPolylineArc(2, 6, 2, 2, false)
      .endPolyline();
    savePair(
      "strokes",
      "closed-loop",
      img,
      { x: 0, y: 0, width: 22, height: 14 },
      {
        title: "闭合描边环（直线+弧）",
        expect: ["矩形圆角路径首尾相接", "光圈描边，无 G36"],
        checks: {
          mustInclude: ["G03", "%ADD"],
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }

  // 折线 + 圆角过渡
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#40c057");
    const pl = img.createPolyline(1, 1, 0.4);
    pl.addPolylineLine(8, 1)
      .addPolylineArc(8, 3, 10, 3, false)
      .addPolylineLine(10, 10)
      .addPolylineArc(12, 10, 12, 12, false)
      .addPolylineLine(20, 12)
      .addPolylineBezier2(24, 8, 28, 12)
      .addPolylineSpline(
        [
          [30, 6],
          [32, 10],
          [36, 8],
        ],
        { degree: 3, steps: 24 }
      )
      .endPolyline();
    savePair(
      "strokes",
      "fillet-mix",
      img,
      { x: 0, y: 0, width: 40, height: 16 },
      {
        title: "折线圆角 + 贝塞尔 + 样条",
        expect: ["直角处用短弧过渡", "后接二次贝塞尔与 B 样条"],
        checks: {
          mustInclude: ["%ADD", "G01"],
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }

  // 平行线束
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#51cf66");
    for (let i = 0; i < 8; i++) {
      const y = 1 + i * 1.5;
      img.addLine(0, y, 24, y + (i % 2) * 0.8, 0.3);
    }
    savePair(
      "strokes",
      "parallel-bus",
      img,
      { x: -1, y: 0, width: 26, height: 14 },
      {
        title: "平行线束（同线宽复用光圈）",
        expect: ["8 条近似平行线，线宽相同 → 1 个圆光圈", "无 G36"],
        checks: {
          addCount: 1,
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }
}

module.exports = { name: "strokes", run };
