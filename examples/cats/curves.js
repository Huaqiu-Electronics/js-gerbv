"use strict";

function run(gerbv, ctx) {
  const { savePair } = ctx;

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#2f9e44");
    const fan = img.createPolygon(0, 0);
    fan.addPolygonLine(10, 0);
    fan.addPolygonArc(0, 0, 0, 10, false);
    fan.endArea();

    img.setObjectColor("#51cf66");
    const drop = img.createPolygon(14, 0);
    drop
      .addPolygonBezier2(18, 6, 14, 12)
      .addPolygonBezier2(10, 6, 14, 0)
      .endArea();

    const leaf = img.createPolygon(24, 2);
    leaf
      .addPolygonBezier3(28, 0, 30, 6, 26, 10)
      .addPolygonBezier3(22, 6, 22, 0, 24, 2)
      .endArea();

    img.setObjectColor("#8ce99a");
    const island = img.createPolygon(36, 4);
    island.addPolygonSpline(
      [
        [40, 2],
        [44, 4],
        [44, 10],
        [40, 12],
        [36, 10],
        [36, 4],
      ],
      { degree: 3, steps: 48 }
    );
    island.endArea();
    img.setObjectColor(null);

    img.setNetColor("#40c057");
    const mixed = img.createPolygon(0, 14);
    mixed
      .addPolygonLine(8, 14)
      .addPolygonArc(8, 18, 8, 22, false)
      .addPolygonBezier3(6, 24, 2, 24, 0, 22)
      .addPolygonSpline(
        [
          [-1, 18],
          [0, 14],
        ],
        { degree: 2, steps: 20 }
      );
    mixed.endArea();
    img.setNetColor(null);
    savePair(
      "curves",
      "region-edges",
      img,
      { x: -2, y: -1, width: 48, height: 28 },
      {
        title: "闭合区域边：弧 / 二次·三次贝塞尔 / B 样条",
        expect: [
          "扇形（弧边）、水滴（二次贝塞尔）、叶形（三次贝塞尔）",
          "样条岛屿 + 混合边封闭区",
          "多个 G36 填充区，无挖孔",
        ],
        checks: {
          g36: { min: 5 },
          mustExclude: ["%LPC*%"],
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#12b886");
    const circ = img.createPolygon(8, 2);
    circ
      .addPolygonArc(5, 5, 2, 5, false)
      .addPolygonArc(5, 5, 8, 2, false)
      .endArea();
    const pie = img.createPolygon(14, 5);
    pie.addPolygonLine(20, 5).addPolygonArc(14, 5, 14, 11, false).endArea();
    const cap = img.createPolygon(24, 2);
    cap
      .addPolygonLine(32, 2)
      .addPolygonArc(32, 6, 32, 10, false)
      .addPolygonLine(24, 10)
      .addPolygonArc(24, 6, 24, 2, false)
      .endArea();
    savePair("curves", "arcs-only", img, { x: 0, y: 0, width: 36, height: 14 }, {
      title: "仅圆弧构成的区域",
      expect: ["整圆（两半弧）", "扇形", "腰形胶囊", "导出含 G02/G03 或折线近似后的 G36"],
      checks: {
        g36: 3,
        pngMagic: true,
      },
    });
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#0ca678");
    const q = img.createPolygon(2, 2);
    q.addPolygonBezier2(8, 10, 14, 2)
      .addPolygonBezier2(8, -2, 2, 2)
      .endArea();
    const c = img.createPolygon(18, 4);
    c.addPolygonBezier3(22, 0, 28, 2, 26, 10)
      .addPolygonBezier3(22, 12, 16, 10, 18, 4)
      .endArea();
    savePair(
      "curves",
      "bezier-only",
      img,
      { x: 0, y: -4, width: 32, height: 18 },
      {
        title: "仅贝塞尔构成的区域",
        expect: ["二次贝塞尔封闭形", "三次贝塞尔对称叶", "边在导出前采样为折线进 G36"],
        checks: { g36: 2, pngMagic: true },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#099268");
    const a = img.createPolygon(2, 4);
    a.addPolygonSpline(
      [
        [8, 1],
        [14, 4],
        [14, 12],
        [8, 15],
        [2, 12],
        [2, 4],
      ],
      { degree: 3, steps: 56 }
    );
    a.endArea();
    const b = img.createPolygon(20, 6);
    b.addPolygonSpline(
      [
        [26, 2],
        [32, 8],
        [28, 14],
        [20, 12],
        [20, 6],
      ],
      { degree: 3, steps: 48 }
    );
    b.endArea();
    savePair(
      "curves",
      "spline-only",
      img,
      { x: 0, y: 0, width: 36, height: 18 },
      {
        title: "仅 B 样条构成的区域",
        expect: ["两个封闭样条岛屿", "采样折线后 G36 填充"],
        checks: { g36: 2, pngMagic: true },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#15aabf");
    const path = img.createPolyline(0, 4, 0.4);
    path
      .addPolylineLine(6, 4)
      .addPolylineArc(10, 4, 10, 8, false)
      .addPolylineBezier2(14, 12, 18, 8)
      .addPolylineBezier3(20, 4, 24, 12, 28, 8)
      .addPolylineSpline(
        [
          [32, 4],
          [36, 10],
          [40, 6],
        ],
        { degree: 3, steps: 40 }
      );
    path.endPolyline();

    img.setObjectColor("#66d9e8");
    const waves = img.createPolyline(0, 14, 0.35);
    waves
      .addPolylineArc(4, 14, 8, 14, false)
      .addPolylineArc(12, 14, 16, 14, true)
      .addPolylineArc(20, 14, 24, 14, false)
      .addPolylineArc(28, 14, 32, 14, true);
    waves.endPolyline();

    const s = img.createPolyline(0, 20, 0.35);
    s.addPolylineSpline(
      [
        [8, 24],
        [16, 16],
        [24, 24],
        [32, 20],
        [40, 22],
      ],
      { degree: 3, steps: 56 }
    );
    s.endPolyline();
    img.setObjectColor(null);

    img.setNetColor("#22b8cf");
    img.addArc(8, 28, 12, 28, 4, 28, 0.5, false);
    img.addArc(8, 28, 4, 28, 12, 28, 0.5, false);
    img.addBezier2(16, 26, 20, 32, 24, 26, 0.4);
    img.addBezier3(26, 26, 28, 22, 32, 30, 36, 26, 0.4);
    img.setNetColor(null);
    savePair(
      "curves",
      "stroke-mixed",
      img,
      { x: -1, y: 0, width: 44, height: 34 },
      {
        title: "描边：弧 / 贝塞尔 / 样条组合",
        expect: [
          "一条路径串联直线+弧+二次+三次+样条",
          "半圆弧波浪、S 样条、圆环双半弧与贝塞尔描边",
          "主要为光圈描边，无区域挖孔",
        ],
        checks: {
          mustInclude: ["G02", "G03", "%ADD"],
          mustExclude: ["%LPC*%"],
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#7048e8");
    const left = img.createPolygon(2, 4);
    left.addPolygonSpline(
      [
        [10, 1],
        [18, 4],
        [18, 14],
        [10, 17],
        [2, 14],
        [2, 4],
      ],
      { degree: 3, steps: 56 }
    );
    const arcHole1 = left.createHole(6, 8);
    arcHole1
      .addPolygonArc(8, 8, 10, 8, false)
      .addPolygonArc(8, 8, 6, 8, false)
      .endHole();
    const arcHole2 = left.createHole(8.2, 9.5);
    arcHole2
      .addPolygonArc(10, 9.5, 11.8, 9.5, false)
      .addPolygonArc(10, 9.5, 8.2, 9.5, false)
      .endHole();
    const bezHole = left.createHole(11.5, 7);
    bezHole
      .addPolygonBezier3(13.2, 6, 14.5, 9, 12.8, 12)
      .addPolygonBezier3(11, 11, 10.5, 8, 11.5, 7)
      .endHole();
    left.endArea();

    img.setObjectColor("#9775fa");
    const r = 3;
    const x0 = 24;
    const y0 = 2;
    const x1 = 42;
    const y1 = 16;
    const round = img.createPolygon(x0 + r, y0);
    round
      .addPolygonLine(x1 - r, y0)
      .addPolygonArc(x1 - r, y0 + r, x1, y0 + r, false)
      .addPolygonLine(x1, y1 - r)
      .addPolygonArc(x1 - r, y1 - r, x1 - r, y1, false)
      .addPolygonLine(x0 + r, y1)
      .addPolygonArc(x0 + r, y1 - r, x0, y1 - r, false)
      .addPolygonLine(x0, y0 + r)
      .addPolygonArc(x0 + r, y0 + r, x0 + r, y0, false);
    round.addCircleHole(30, 9, 3);
    const spHole = round.createHole(35, 6);
    spHole.addPolygonSpline(
      [
        [39, 5],
        [40, 9],
        [37, 12],
        [35, 10],
        [35, 6],
      ],
      { degree: 3, steps: 36 }
    );
    spHole.endHole();
    round.endArea();
    img.setObjectColor(null);
    savePair(
      "curves",
      "with-holes-overlap",
      img,
      { x: 0, y: 0, width: 46, height: 20 },
      {
        title: "样条外环 + 两圆重叠 + 水滴孔并集",
        expect: [
          "左：两圆孔与水滴孔故意重叠，并集挖空无负负得正",
          "右：圆角矩形 + 分离的圆孔与样条孔",
          "无 %LPC*%",
        ],
        checks: {
          noLpc: true,
          g36: { min: 2 },
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#7950f2");
    const outer = img.createPolygon(4, 2);
    outer
      .addPolygonLine(20, 2)
      .addPolygonArc(20, 10, 20, 18, false)
      .addPolygonLine(4, 18)
      .addPolygonArc(4, 10, 4, 2, false);
    outer.addCircleHole(10, 10, 6);
    outer.addCircleHole(14, 10, 6);
    outer.endArea();
    savePair(
      "curves",
      "arc-outer-overlap-holes",
      img,
      { x: 0, y: 0, width: 26, height: 22 },
      {
        title: "弧边外环 + 重叠圆孔",
        expect: [
          "腰形外环由直线与半圆弧构成",
          "两圆孔重叠并集挖空",
          "单 G36，无 %LPC*%",
        ],
        checks: {
          noLpc: true,
          g36: 1,
          pngMagic: true,
        },
      }
    );
  }

  // CW / CCW 弧描边对照
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#15aabf");
    // 上：CCW 半圆
    img.addArc(8, 8, 4, 8, 12, 8, 0.4, false);
    // 下：CW 半圆
    img.addArc(8, 8, 12, 8, 4, 8, 0.4, true);
    // 右：整圆两段 CCW
    img.addArc(22, 8, 26, 8, 18, 8, 0.45, false);
    img.addArc(22, 8, 18, 8, 26, 8, 0.45, false);
    savePair(
      "curves",
      "arc-cw-ccw",
      img,
      { x: 0, y: 2, width: 30, height: 12 },
      {
        title: "圆弧顺/逆时针描边",
        expect: [
          "左：CCW 与 CW 半圆组成整圆描边",
          "右：两段 CCW 半弧整圆",
          "导出含 G02 与 G03、G75",
        ],
        checks: {
          mustInclude: ["G02", "G03", "G75*", "%ADD"],
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }

  // 样条外环 + 样条孔（自相似）
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#7048e8");
    const outer = img.createPolygon(2, 4);
    outer.addPolygonSpline(
      [
        [12, 1],
        [22, 4],
        [22, 14],
        [12, 17],
        [2, 14],
        [2, 4],
      ],
      { degree: 3, steps: 64 }
    );
    const hole = outer.createHole(8, 7);
    hole.addPolygonSpline(
      [
        [14, 5],
        [16, 10],
        [12, 13],
        [8, 11],
        [8, 7],
      ],
      { degree: 3, steps: 48 }
    );
    hole.endHole();
    outer.endArea();
    savePair(
      "curves",
      "spline-in-spline",
      img,
      { x: 0, y: 0, width: 26, height: 20 },
      {
        title: "样条外环内挖样条孔",
        expect: ["外环与孔均为 B 样条", "cut-in 单 G36，无 %LPC*%"],
        checks: { noLpc: true, g36: 1, pngMagic: true },
      }
    );
  }

  // 三次贝塞尔花瓣 + 中心圆孔
  {
    const flower = gerbv.createImage({ unit: "mm", precision: 6 });
    flower.setLayerColor("#ae3ec9");
    const cx = 12;
    const cy = 10;
    const R = 8;
    const outer2 = flower.createPolygon(cx, cy - R);
    const n = 8;
    for (let i = 1; i <= n; i++) {
      const a0 = -Math.PI / 2 + ((i - 1) * 2 * Math.PI) / n;
      const a1 = -Math.PI / 2 + (i * 2 * Math.PI) / n;
      const mid = (a0 + a1) / 2;
      const x1 = cx + R * Math.cos(a1);
      const y1 = cy + R * Math.sin(a1);
      const c1x = cx + R * 1.35 * Math.cos(mid - 0.2);
      const c1y = cy + R * 1.35 * Math.sin(mid - 0.2);
      const c2x = cx + R * 1.35 * Math.cos(mid + 0.2);
      const c2y = cy + R * 1.35 * Math.sin(mid + 0.2);
      outer2.addPolygonBezier3(c1x, c1y, c2x, c2y, x1, y1);
    }
    outer2.addCircleHole(cx, cy, 4);
    outer2.endArea();
    savePair(
      "curves",
      "bezier-flower-hole",
      flower,
      { x: 0, y: 0, width: 24, height: 20 },
      {
        title: "贝塞尔花瓣外环 + 中心圆孔",
        expect: ["外轮廓由多段三次贝塞尔构成", "中心圆孔 cut-in", "无 %LPC*%"],
        checks: { noLpc: true, g36: 1, pngMagic: true },
      }
    );
  }

  // 螺旋近似（连续圆弧）
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#22b8cf");
    let x = 16;
    let y = 10;
    let r = 1.2;
    for (let i = 0; i < 10; i++) {
      const cw = i % 2 === 1;
      const cx = x;
      const cy = y + (cw ? -r : r);
      // 从当前点绕半圆到对侧，半径递增
      const x2 = x;
      const y2 = y + (cw ? -2 * r : 2 * r);
      img.addArc(cx, cy, x, y, x2, y2, 0.35, cw);
      x = x2;
      y = y2;
      r += 0.55;
    }
    savePair(
      "curves",
      "spiral-arcs",
      img,
      { x: 4, y: -2, width: 28, height: 28 },
      {
        title: "连续半圆弧近似螺旋",
        expect: ["交替 CW/CCW 半弧，半径递增", "含 G02 与 G03", "无 G36"],
        checks: {
          mustInclude: ["G02", "G03", "%ADD"],
          mustExclude: ["G36*"],
          pngMagic: true,
        },
      }
    );
  }
}

module.exports = { name: "curves", run };
