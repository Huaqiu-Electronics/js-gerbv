"use strict";

/** 层色 / 对象色 / 网络色优先级 */
function run(gerbv, ctx) {
  const { savePair } = ctx;

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#868e96");
    img.addRect(0, 0, 8, 6).endArea();

    img.setObjectColor("#ff6b6b");
    img.addRect(10, 0, 8, 6).endArea();
    img.setObjectColor(null);

    img.setNetColor("#51cf66");
    img.addRect(20, 0, 8, 6).endArea();
    img.setNetColor(null);

    // 三者同时：网络色应覆盖
    img.setLayerColor("#339af0");
    img.setObjectColor("#fcc419");
    img.setNetColor("#e64980");
    img.addCircle(10, 12, 6).endArea();
    img.setNetColor(null);
    img.setObjectColor(null);

    savePair(
      "colors",
      "priority",
      img,
      { x: -1, y: -1, width: 32, height: 18 },
      {
        title: "颜色优先级：网络 > 对象 > 层",
        expect: [
          "灰=仅层色，红=对象色，绿=网络色",
          "下方圆：同时设三色时显示网络色（粉）",
          "PNG 按 net 着色；Gerber 本身不含颜色",
        ],
        checks: {
          g36: { min: 4 },
          pngMagic: true,
        },
      }
    );
  }

  {
    const img = gerbv.createImage({ unit: "mm", precision: 6 });
    img.setLayerColor("#228be6");
    const pl = img.createPolyline(0, 2, 0.4);
    pl.addPolylineLine(20, 2).endPolyline();

    img.setObjectColor("#fd7e14");
    img.addArc(10, 8, 6, 8, 14, 8, 0.4, false);
    img.setObjectColor(null);

    img.setNetColor("#ae3ec9");
    img.addFlashCircle(4, 12, 2);
    img.addFlashCircle(10, 12, 2);
    img.addFlashCircle(16, 12, 2);
    img.setNetColor(null);

    savePair(
      "colors",
      "stroke-flash",
      img,
      { x: -1, y: 0, width: 24, height: 16 },
      {
        title: "描边/flash 上的对象色与网络色",
        expect: [
          "蓝层色直线",
          "橙对象色圆弧",
          "紫网络色三个 flash",
        ],
        checks: {
          mustInclude: ["%ADD", "D03*"],
          pngMagic: true,
        },
      }
    );
  }
}

module.exports = { name: "colors", run };