"use strict";

function run(gerbv, ctx) {
  const { save, saveExpected, png } = ctx;
  const drill = gerbv.createImage({ unit: "mm", precision: 6 });
  const holes = [
    [2, 2, 0.8],
    [6, 2, 0.8],
    [10, 2, 1.0],
    [4, 6, 1.2],
    [8, 6, 0.6],
    [12, 6, 0.8],
    [2, 10, 1.0],
    [6, 10, 1.0],
    [10, 10, 1.2],
  ];
  for (const [x, y, d] of holes) drill.addFlashCircle(x, y, d);
  const exc = drill.exportDrill();
  save("drill", "board.exc", exc);

  const vis = gerbv.createImage({ unit: "mm", precision: 6 });
  vis.setLayerColor("#adb5bd");
  for (const [x, y, d] of holes) vis.addFlashCircle(x, y, d);
  const visPng = png(vis, { x: 0, y: 0, width: 14, height: 13 });
  save("drill", "board.png", visPng);

  const excText = exc.toString("utf8");
  saveExpected(
    "drill",
    "board",
    {
      title: "Excellon 钻孔",
      expect: [
        "M48 / METRIC,TZ 头",
        "按孔径定义刀具 TnC…，同径复用",
        "击打坐标 X…Y…；可视化 PNG 同坐标 flash",
      ],
      checks: {
        mustInclude: ["M48", "METRIC,TZ", "M30"],
        drillTools: true,
        pngMagic: true,
      },
    },
    {
      gbrText: excText,
      pngBuf: visPng,
      extraFiles: ["board.exc", "board.png"],
    }
  );

  // 多刀具尺寸清晰分组
  {
    const d2 = gerbv.createImage({ unit: "mm", precision: 6 });
    const groups = [
      { d: 0.5, pts: [[2, 2], [4, 2], [6, 2]] },
      { d: 0.9, pts: [[2, 5], [5, 5], [8, 5]] },
      { d: 1.5, pts: [[3, 9], [7, 9]] },
    ];
    for (const g of groups) {
      for (const [x, y] of g.pts) d2.addFlashCircle(x, y, g.d);
    }
    const exc2 = d2.exportDrill();
    save("drill", "multi-tool.exc", exc2);
    const vis2 = gerbv.createImage({ unit: "mm", precision: 6 });
    vis2.setLayerColor("#ced4da");
    for (const g of groups) {
      for (const [x, y] of g.pts) vis2.addFlashCircle(x, y, g.d);
    }
    const png2 = png(vis2, { x: 0, y: 0, width: 12, height: 12 });
    save("drill", "multi-tool.png", png2);
    saveExpected(
      "drill",
      "multi-tool",
      {
        title: "多刀具孔径",
        expect: [
          "三种孔径各若干孔",
          "Excellon 中出现 3 个 TnC 刀具定义",
          "同径孔共用刀具号",
        ],
        checks: {
          mustInclude: ["M48", "M30"],
          drillTools: true,
          pngMagic: true,
        },
      },
      {
        gbrText: exc2.toString("utf8"),
        pngBuf: png2,
        extraFiles: ["multi-tool.exc", "multi-tool.png"],
      }
    );
  }
}

module.exports = { name: "drill", run };
