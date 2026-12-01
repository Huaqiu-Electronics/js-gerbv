"use strict";

function run(gerbv, ctx) {
  const { savePair } = ctx;
  const img = gerbv.createImage({ unit: "mm", precision: 6 });
  img.setLayerColor("#f8f9fa");

  img.addText(1, 10, "HQPCB", { height: 3, strokeWidth: 0.28 });
  img.addText(1, 6, "R1  C2\nU3", {
    height: 1.6,
    strokeWidth: 0.15,
    lineGap: 1.3,
  });
  img.addText(18, 9, "angled", {
    height: 2,
    strokeWidth: 0.2,
    angle: 25,
  });
  img.addText(1, 2, "中文丝印", { height: 2.4, fontFile: "system" });
  img.addText(20, 2.5, "居中", {
    height: 1.8,
    fontFile: "system",
    align: "center",
  });

  savePair("text", "silk", img, { x: -1, y: -1, width: 32, height: 14 }, {
    title: "ASCII Hershey + 中文系统字体",
    expect: [
      "HQPCB / 元件位号为 Hershey 描边",
      "angled 为旋转文字",
      "中文丝印走系统 TTF/OTF 轮廓填充",
      "导出为有效 RS-274X + PNG",
    ],
    checks: {
      mustInclude: ["%MOMM*%"],
      pngMagic: true,
    },
  });

  {
    const img2 = gerbv.createImage({ unit: "mm", precision: 6 });
    img2.setLayerColor("#dee2e6");
    img2.addText(16, 14, "LEFT", {
      height: 2,
      strokeWidth: 0.18,
      align: "left",
    });
    img2.addText(16, 10, "CENTER", {
      height: 2,
      strokeWidth: 0.18,
      align: "center",
    });
    img2.addText(16, 6, "RIGHT", {
      height: 2,
      strokeWidth: 0.18,
      align: "right",
    });
    img2.addText(2, 2, "多行\n对齐\n演示", {
      height: 1.6,
      fontFile: "system",
      lineGap: 1.2,
      align: "left",
    });
    savePair("text", "align", img2, { x: 0, y: 0, width: 32, height: 18 }, {
      title: "对齐与多行",
      expect: [
        "LEFT/CENTER/RIGHT 锚点对齐对照",
        "左下中文多行系统字体",
      ],
      checks: { mustInclude: ["%MOMM*%"], pngMagic: true },
    });
  }

  {
    const img3 = gerbv.createImage({ unit: "mm", precision: 6 });
    img3.setLayerColor("#f8f9fa");
    for (let i = 0; i < 6; i++) {
      img3.addText(2 + i * 0.2, 2 + i * 2.2, "ROT " + i * 15 + "°", {
        height: 1.5,
        strokeWidth: 0.14,
        angle: i * 15,
      });
    }
    savePair("text", "angles", img3, { x: 0, y: 0, width: 28, height: 18 }, {
      title: "多角度旋转文字",
      expect: ["0°~75° 步进旋转的 Hershey 文字"],
      checks: { pngMagic: true },
    });
  }
}

module.exports = { name: "text", run };
