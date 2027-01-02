"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const { createImage } = require("../index.js");

// 图纸坐标大于零，相对坐标一正一负，原点本身不在 254 nm 的整数倍上。
const opts = { unit: "mm", plotGridNm: 254, plotGridOriginX: 1.001, plotGridOriginY: 2.003 };

test("Altium rotated squares snap the diagonal once and retain the vertex angle", () => {
  const image = createImage(opts);
  const alt = { altiumRotRect: true };
  image.addFlashRotRect(1, 2, 0.55, 0.55, 45, alt);
  image.addFlashRotRect(2, 3, 0.55, 0.55, -22.5, alt);
  image.addFlashRotRect(3, 4, 0.55, 0.55, 202.5, alt, true);
  // 普通矩形与未指定 Altium 输出的正方形保留原来的宏。
  image.addFlashRotRect(4, 5, 0.55, 0.50, -22.5, alt);
  image.addFlashRotRect(5, 6, 0.55, 0.55, 22.5);
  const film = image.exportRs274x().toString("ascii");
  assert.match(film, /%ADD10P,0\.777748X4X0\.000000\*%/);
  assert.match(film, /%ADD11P,0\.777748X4X22\.500000\*%/);
  assert.match(film, /%ADD12P,0\.777748X4X67\.500000\*%/);
  assert.match(film, /%LPC\*%[\s\S]*D12\*[\s\S]*D03\*[\s\S]*%LPD\*%/);
  assert.match(film, /%ADD13ROTATEDRECTD13\*%/);
  assert.match(film, /%ADD14RotRect,/);
});

test("relative flash coordinates and aperture lengths use different origins", () => {
  const image = createImage(opts);
  image.addFlashCircle(1.101, 1.903, 0.55, false);
  image.addFlashThermal(1.001, 2.003, 0.9, 0.4, 0.3, 45, false);
  const film = image.exportRs274x().toString("ascii");
  assert.match(film, /%ADD10C,0\.549910\*%/);
  assert.match(film, /X001101076Y001902924D03\*/);
  assert.match(film, /X001001000Y002003000D03\*/);
  assert.match(film, /7,0,0,0\.899922,0\.400050,0\.299974,45\.000000\*/);
});

test("regular and fast G36 arcs share snapped XY and signed relative IJ", () => {
  const image = createImage(opts);
  image.addArc(1.001, 2.003, 1.101, 2.003, 1.001, 2.103, 0.2, false, false);
  image.appendRegionLpc([
    { t: "M", x: 1.101, y: 2.003 },
    { t: "A", x: 1.001, y: 2.103, cx: 1.001, cy: 2.003, cw: false },
    { t: "L", x: 1.101, y: 2.003 },
  ], []);
  const film = image.exportRs274x().toString("ascii");
  assert.equal(film.match(/G03X0*1001000Y0*2103076I-0*100076J0+D01\*/g)?.length, 2);
  assert.match(film, /G36\*\nG01X0*1101076Y0*2003000D02\*/);
});

test("a plot grid is opt-in and cannot be combined with a second unit conversion", () => {
  for (const change of [{ plotGridNm: -1 }, { plotGridNm: 0.25 }, { unit: "inch" },
    { inchApertureQuantize: true }, { plotGridOriginX: Infinity }]) {
    assert.throws(() => createImage({ ...opts, ...change }), /plotGridNm/);
  }
  const image = createImage({ unit: "mm" });
  image.addFlashCircle(1.101, 1.903, 0.55, false);
  const film = image.exportRs274x().toString("ascii");
  assert.match(film, /C,0\.550000\*/);
  assert.match(film, /X001101000Y001903000D03\*/);
});

test("2.5 aperture dimensions pass through mil precision independently of signed coordinates", () => {
  const image = createImage({ unit: "mm", plotGridNm: 254 });
  // 196850 AU 在 1968 与 1969 两格之间，196950 AU 则在下一对半格。
  image.addFlashCircle(-0.499999, 0.499999, 0.499999, false);
  image.addFlashCircle(0, 0, 0.500253, false);
  image.addFlashCircle(0, 0, 1.849999, false);
  image.addFlashCircle(0, 0, 2.500000, false);
  // 双轴只换算尺寸，尺寸落在微英寸中点两侧时仍按各自的值舍入。
  image.addFlashRect(0, 0, 1.849985, 1.849999, false);
  const film = image.exportRs274x().toString("ascii");
  assert.match(film, /C,0\.499872\*/);
  assert.match(film, /C,0\.500380\*/);
  assert.match(film, /C,1\.850136\*/);
  assert.match(film, /C,2\.500122\*/);
  assert.match(film, /R,1\.849882X1\.850136\*/);
  assert.match(film, /X-000500126Y000500126D03\*/);
});

test("imperial aperture half ticks use the scaled decimal coefficient on each axis", () => {
  const image = createImage(opts);
  // 同一矩形两个轴恰好处于半格，一个向下，一个向上。交换方向不改变尺寸。
  image.addFlashRect(1.001, 2.003, 2.703195, 3.703193, false);
  image.addFlashRect(2.001, 3.003, 3.703193, 2.703195, false);
  image.addFlashCircle(2.001, 3.003, 0.652399, false);
  image.addFlashCircle(2.001, 3.003, 0.308991, false);
  const film = image.exportRs274x().toString("ascii");
  assert.match(film, /R,2\.703068X3\.703320\*/);
  assert.match(film, /R,3\.703320X2\.703068\*/);
  assert.match(film, /C,0\.652272\*/);
  assert.match(film, /C,0\.309118\*/);
  assert.match(film, /X001001000Y002003000D03\*/);
});
