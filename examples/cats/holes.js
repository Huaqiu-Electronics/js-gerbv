"use strict";

function run(gerbv, ctx) {
  const { savePair } = ctx;

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#e67700");
    img.addRect(0, 0, 12, 10).addCircleHole(4, 5, 3).endArea();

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

    const a = img.createPolygon(28, 0);
    a.addPolygonLine(38, 0).addPolygonLine(38, 10).addPolygonLine(28, 10);
    const bad = a.createHole(40, 2);
    bad.addPolygonLine(46, 2).addPolygonLine(46, 8).addPolygonLine(40, 8).endHole();
    a.endArea();
    img.addRect(39, 1, 8, 8).endArea();

    savePair("holes", "basic", img, { x: -1, y: -1, width: 50, height: 12 }, {
      title: "圆孔 / 样条孔 / 越界孔丢弃",
      expect: [
        "左：矩形 + 圆孔（H/V cut-in 单轮廓）",
        "中：圆盘 + 样条孔",
        "右：越界孔被 sanitize 丢弃，邻块铜皮完整",
        "整图无 %LPC*%",
      ],
      checks: {
        noLpc: true,
        g36: { min: 3 },
        mustInclude: ["G36*"],
        pngMagic: true,
      },
    });
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#f08c00");
    const pad = img.addRect(0, 0, 36, 20);
    pad.addCircleHole(6, 10, 4);
    pad.addCircleHole(14, 6, 3);
    pad.addCircleHole(14, 14, 3);
    const sq = pad.createHole(22, 7);
    sq.addPolygonLine(27, 7)
      .addPolygonLine(27, 13)
      .addPolygonLine(22, 13)
      .endHole();
    const sp = pad.createHole(30, 8);
    sp.addPolygonSpline(
      [
        [33, 7],
        [34.5, 10],
        [32, 13],
        [30, 11],
        [30, 8],
      ],
      { degree: 3, steps: 36 }
    );
    sp.endHole();
    pad.endArea();
    savePair("holes", "multi", img, { x: -1, y: -1, width: 38, height: 22 }, {
      title: "单外环多孔（圆 + 方 + 样条）",
      expect: [
        "一个矩形外环内 5 个互不重叠的孔",
        "cut-in 合并为单次 G36",
        "无 %LPC*%，孔内见背景",
      ],
      checks: {
        noLpc: true,
        g36: 1,
        pngMagic: true,
      },
    });
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#d9480f");
    const left = img.createPolygon(0, 0);
    left.addPolygonLine(12, 0).addPolygonLine(12, 12).addPolygonLine(0, 12);
    const partial = left.createHole(9, 4);
    partial
      .addPolygonLine(15, 4)
      .addPolygonLine(15, 8)
      .addPolygonLine(9, 8)
      .endHole();
    left.endArea();

    img.setObjectColor("#fab005");
    img.addRect(13, 1, 10, 10).addCircleHole(18, 6, 3).endArea();
    img.setObjectColor(null);

    const bottom = img.createPolygon(0, 14);
    bottom.addPolygonLine(14, 14).addPolygonLine(14, 24).addPolygonLine(0, 24);
    bottom.addCircleHole(4, 19, 2.5);
    const outHole = bottom.createHole(16, 17);
    outHole
      .addPolygonLine(20, 17)
      .addPolygonLine(20, 21)
      .addPolygonLine(16, 21)
      .endHole();
    const inHole = bottom.createHole(9, 17);
    inHole
      .addPolygonArc(11, 17, 11, 19, false)
      .addPolygonLine(11, 21)
      .addPolygonArc(9, 21, 9, 19, false)
      .addPolygonLine(9, 17)
      .endHole();
    bottom.endArea();
    savePair(
      "holes",
      "partial-clip",
      img,
      { x: -1, y: -1, width: 26, height: 26 },
      {
        title: "压边孔裁剪 / 邻块不串孔",
        expect: [
          "左上：孔一半在外 → 只挖外环内交集",
          "右上邻块圆孔完整，不被左侧 clear 掏穿",
          "下方：外环内圆孔+弧孔保留；完全在外的孔丢弃",
          "无 %LPC*%",
        ],
        checks: {
          noLpc: true,
          g36: { min: 3 },
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#e8590c");
    const pad = img.addRect(0, 0, 24, 16);
    pad.addCircleHole(9, 8, 7);
    pad.addCircleHole(15, 8, 7);
    pad.endArea();
    savePair(
      "holes",
      "overlap-circles",
      img,
      { x: -1, y: -1, width: 26, height: 18 },
      {
        title: "两圆孔重叠 → 并集挖空",
        expect: [
          "两圆孔故意重叠",
          "unionHoles 合并后重叠区仍为挖空（无负负得正）",
          "单次 G36 cut-in，无 %LPC*%",
        ],
        checks: {
          noLpc: true,
          g36: 1,
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#f76707");
    const pad = img.addRect(0, 0, 28, 20);
    pad.addCircleHole(10, 10, 8);
    pad.addCircleHole(16, 10, 8);
    pad.addCircleHole(13, 14, 7);
    pad.endArea();
    savePair(
      "holes",
      "overlap-triple",
      img,
      { x: -1, y: -1, width: 30, height: 22 },
      {
        title: "三圆交叠并集",
        expect: [
          "三圆孔两两/三重交叠",
          "并集后为一个连通挖空区",
          "重叠中心不得回填铜皮",
        ],
        checks: {
          noLpc: true,
          g36: 1,
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#d9480f");
    const pad = img.addRect(0, 0, 30, 18);
    pad.addCircleHole(10, 9, 8);
    const sq = pad.createHole(12, 5);
    sq.addPolygonLine(20, 5).addPolygonLine(20, 13).addPolygonLine(12, 13).endHole();
    const sp = pad.createHole(16, 7);
    sp.addPolygonSpline(
      [
        [22, 6],
        [24, 10],
        [20, 14],
        [16, 12],
        [16, 7],
      ],
      { degree: 3, steps: 40 }
    );
    sp.endHole();
    pad.endArea();
    savePair(
      "holes",
      "overlap-mixed",
      img,
      { x: -1, y: -1, width: 32, height: 20 },
      {
        title: "圆 + 矩形 + 样条孔重叠并集",
        expect: [
          "三种孔轮廓互相重叠",
          "并集为单一挖空外形",
          "无 %LPC*%，无重叠区回填",
        ],
        checks: {
          noLpc: true,
          g36: 1,
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#e8590c");
    const outer = img.createPolygon(0, 0);
    outer.addPolygonLine(16, 0);
    outer.addPolygonArc(16, 6, 16, 12, false);
    outer.addPolygonBezier2(10, 16, 4, 12);
    outer.addPolygonBezier3(2, 10, -1, 6, 0, 0);
    outer.addPolygonSpline(
      [
        [-0.5, 2],
        [0, 0],
      ],
      { degree: 2, steps: 16 }
    );
    outer.addCircleHole(8, 6, 3.5);
    const hArc = outer.createHole(12, 4);
    hArc
      .addPolygonLine(14, 4)
      .addPolygonArc(14, 5, 14, 6, false)
      .addPolygonLine(14, 8)
      .addPolygonArc(13, 8, 12, 8, false)
      .addPolygonLine(12, 6)
      .addPolygonArc(12, 5, 12, 4, false)
      .endHole();
    const hBez = outer.createHole(4, 4);
    hBez
      .addPolygonBezier2(5.5, 2.5, 7, 4)
      .addPolygonBezier2(5.5, 5.5, 4, 4)
      .endHole();
    outer.endArea();

    img.setObjectColor("#ff922b");
    const capsule = img.createPolygon(22, 4);
    capsule.addPolygonLine(30, 4);
    capsule.addPolygonArc(30, 10, 30, 16, false);
    capsule.addPolygonLine(22, 16);
    capsule.addPolygonArc(22, 10, 22, 4, false);
    const hSp = capsule.createHole(24, 8);
    hSp.addPolygonSpline(
      [
        [28, 7],
        [29, 10],
        [27, 13],
        [24, 12],
        [24, 8],
      ],
      { degree: 3, steps: 40 }
    );
    hSp.endHole();
    capsule.endArea();
    img.setObjectColor(null);
    savePair(
      "holes",
      "curved-boundary",
      img,
      { x: -2, y: -1, width: 36, height: 18 },
      {
        title: "曲线外环 + 弧/贝塞尔/样条孔",
        expect: [
          "左：外环含直线/弧/贝塞尔/样条，内含圆孔、弧孔、贝塞尔孔",
          "右：腰形弧外环 + 样条孔",
          "均为 cut-in 挖空，无 %LPC*%",
        ],
        checks: {
          noLpc: true,
          g36: { min: 2 },
          pngMagic: true,
        },
      }
    );
  }

  // 孔阵列
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#fd7e14");
    const pad = img.addRect(0, 0, 30, 18);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 5; c++) {
        pad.addCircleHole(3 + c * 6, 3 + r * 6, 2.4);
      }
    }
    pad.endArea();
    savePair("holes", "grid", img, { x: -1, y: -1, width: 32, height: 20 }, {
      title: "矩形内圆孔阵列",
      expect: [
        "3×5 互不重叠圆孔",
        "孔数>8 时走 earcut 三角化（多 G36 dark，无 %LPC*%）",
      ],
      checks: { noLpc: true, g36: { min: 1 }, pngMagic: true },
    });
  }

  // 孔贴边（几乎贴外环）
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#e8590c");
    const pad = img.addRect(0, 0, 20, 14);
    pad.addCircleHole(3, 7, 4);
    pad.addCircleHole(17, 7, 4);
    pad.addCircleHole(10, 2.5, 3);
    pad.addCircleHole(10, 11.5, 3);
    pad.endArea();
    savePair("holes", "near-edge", img, { x: -1, y: -1, width: 22, height: 16 }, {
      title: "孔贴近外环边缘",
      expect: ["四孔靠近四边，仍完全在内", "正常 cut-in，无越界丢弃"],
      checks: { noLpc: true, g36: 1, pngMagic: true },
    });
  }

  // 弧孔互相重叠
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#d9480f");
    const pad = img.addRect(0, 0, 26, 16);
    const h1 = pad.createHole(6, 8);
    h1.addPolygonArc(10, 8, 14, 8, false)
      .addPolygonArc(10, 8, 6, 8, false)
      .endHole();
    const h2 = pad.createHole(12, 8);
    h2.addPolygonArc(16, 8, 20, 8, false)
      .addPolygonArc(16, 8, 12, 8, false)
      .endHole();
    const h3 = pad.createHole(10, 5);
    h3.addPolygonBezier3(14, 3, 18, 7, 14, 11)
      .addPolygonBezier3(10, 9, 8, 7, 10, 5)
      .endHole();
    pad.endArea();
    savePair(
      "holes",
      "overlap-arc-bezier",
      img,
      { x: -1, y: -1, width: 28, height: 18 },
      {
        title: "弧孔 + 贝塞尔孔重叠并集",
        expect: [
          "两圆（半弧）孔重叠，再与贝塞尔孔重叠",
          "并集挖空，重叠区无负负得正",
          "单 G36，无 %LPC*%",
        ],
        checks: { noLpc: true, g36: 1, pngMagic: true },
      }
    );
  }

  // 多个独立带孔铜皮相邻
  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#f08c00");
    img.addRect(0, 0, 10, 10).addCircleHole(5, 5, 4).endArea();
    img.setObjectColor("#ff922b");
    img.addRect(12, 0, 10, 10).addCircleHole(17, 5, 4).endArea();
    img.setObjectColor("#ffa94d");
    img.addCircle(30, 5, 10).addCircleHole(30, 5, 4).endArea();
    img.setObjectColor(null);
    savePair(
      "holes",
      "adjacent-pads",
      img,
      { x: -1, y: -1, width: 38, height: 12 },
      {
        title: "相邻独立带孔焊盘",
        expect: [
          "三个独立区域各带一孔（3×G36）",
          "互不 overlapping，各自 cut-in",
          "无 %LPC*%",
        ],
        checks: { noLpc: true, g36: 3, pngMagic: true },
      }
    );
  }
}

module.exports = { name: "holes", run };
