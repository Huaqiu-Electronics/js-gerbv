"use strict";

function run(gerbv, ctx) {
  const { save, saveExpected, DPI } = ctx;
  const doc = gerbv.createDocument({ unit: "mm", precision: 6 });
  const mask = doc.createLayer({ name: "mask", color: "#1b4332", zIndex: 0 });
  mask.addRect(-1, -1, 28, 16).endArea();

  const copper = doc.createLayer({ name: "copper", color: "#d4b21a", zIndex: 5 });
  copper.addRect(0, 0, 26, 14).endArea();
  copper.addCircleRing(8, 7, 5, 0.8);
  copper.addFlashCircle(8, 7, 1.2);
  copper.addRect(14, 3, 10, 8).addCircleHole(19, 7, 3).endArea();

  const silk = doc.createLayer({ name: "silk", color: "#f5f5f5", zIndex: 10 });
  silk.addLine(2, 2, 24, 2, 0.3);
  silk.addText(2, 10, "HQPCB", { height: 2.5, strokeWidth: 0.25 });
  silk.addText(19, 5, "PAD", { height: 1.2, strokeWidth: 0.12, align: "center" });
  silk.addText(2, 12.5, "中文", { height: 1.8, fontFile: "system" });

  const stackPng = doc.exportPng({
    dpi: DPI,
    region: { minX: -2, minY: -2, maxX: 28, maxY: 16 },
    padding: 160,
    background: "#0b132b",
  });
  const copperGbr = copper.exportRs274x();
  const silkGbr = silk.exportRs274x();

  save("layers", "stack.png", stackPng);
  save("layers", "copper.gbr", copperGbr);
  save("layers", "silk.gbr", silkGbr);

  saveExpected(
    "layers",
    "stack",
    {
      title: "阻焊 / 铜皮 / 丝印叠层",
      expect: [
        "zIndex 升序叠加：mask → copper → silk",
        "铜皮含圆环与带孔矩形",
        "丝印含文字；另输出 copper.gbr / silk.gbr",
      ],
      checks: {
        pngMagic: true,
        noLpc: true,
        mustInclude: ["G36*"],
      },
    },
    {
      gbrText: copperGbr.toString("utf8"),
      pngBuf: stackPng,
      extraFiles: ["stack.png", "copper.gbr", "silk.gbr"],
    }
  );
}

module.exports = { name: "layers", run };
