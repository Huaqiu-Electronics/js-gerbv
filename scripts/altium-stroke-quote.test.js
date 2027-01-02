"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { addText } = require("../lib/add-text.js");

test("free stroke snap uses the actual ink above and below the baseline", () => {
  function bounds(text, angle = 0, mirrorX = false, valign = "top") {
    const xs = [], ys = [];
    addText({ addLine(x, y, u, v) { xs.push(x, u); ys.push(y, v); } }, 0, 0, text, {
      layout: "altium", strokeFont: "default", height: 1.143, strokeWidth: .254,
      align: "left", valign, angle, mirrorX, altiumStrokeOriginAu: { x: 0, y: 0 },
    });
    return [Math.min(...xs), Math.max(...ys), Math.min(...ys)];
  }
  const plain = bounds("A"), quoted = bounds("'A'");
  assert.equal(plain[1], -.254);
  assert.equal(quoted[1], plain[1]);
  assert.ok(quoted[2] < plain[2]);
  assert.deepEqual(bounds("'A'", 90, true).slice(0, 2), [.254, -.254]);
  const lower = bounds(".ProjectTitle", 0, false, "bottom");
  assert.equal(lower[2], .254);
  assert.ok(lower[1] > bounds("A", 0, false, "bottom")[1]);
  assert.ok(bounds(".ProjectTitle", 0, false, "baseline")[2] < 0);
});

test("Default frame passes only spaces starting outside the line to the next row", () => {
  function draw(text, columns) {
    const lines = [];
    addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 0, 0, text, {
      layout: "altium", strokeFont: "default", align: "center", valign: "center",
      height: 1.2, strokeWidth: 0.1, boxHeight: 6, boxWidth: 0.2 + 1.2 * columns / 6.00194,
    });
    return lines;
  }
  // A advances six columns. Its ink occupies fewer columns than the advance.
  assert.deepEqual(draw("AA \r\nB", 11), draw("AA\n B", 11));
  assert.deepEqual(draw("AA \nB", 13), draw("AA\nB", 13));
  assert.deepEqual(draw("AA  \nB", 13), draw("AA\n B", 13));
  assert.notDeepEqual(draw("AA \nB", 11), draw("AA\nB", 11));
});

test("Default comma ink hangs below the baseline without advancing the next line", () => {
  function draw(text) {
    const lines = [];
    addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 0, 0, text, {
      layout: "altium", strokeFont: "default", align: "left", valign: "bottom",
      height: 6.00194, strokeWidth: 1, boxWidth: 22, boxHeight: 55,
    });
    return lines;
  }
  // 每格 1 mm，基线距为 (6 + 2) × 1.2。下伸字母再增加 2 mm。
  const comma = draw("A,\nA");
  assert.deepEqual(draw("A, A"), comma);
  assert.deepEqual(comma[0], draw("A\nA")[0]);
  assert.equal(comma[0][1], 10.6);
  assert.equal(comma[12][3], 8.6);
  assert.equal(draw("Ag,\nA")[0][1], 12.6);
  assert.equal(draw("A\nA,").at(-1)[3], 1);
});

test("Altium stroke endpoints use the plot grid after rotation and reflection", () => {
  const lines = [];
  addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 1.234567, 2.345678, "AB", {
    layout: "altium", strokeFont: "default", height: 0.55, strokeWidth: 0.15,
    angle: 90, mirrorX: true, valign: "baseline",
  });
  assert.ok(lines.length > 2);
  for (const value of lines.flat()) assert.equal(value, Number(value.toFixed(5)));
});

test("Default double quote occupies two apostrophe cells, including the trailing advance", () => {
  // Check the following glyph as well as both strokes, in local and mirrored axes.
  for (const angle of [0, 270]) {
    const draw = text => {
      const segments = [];
      addText({ addLine: (x, y, u, v) => segments.push([x, y, u, v]) }, 0, 0, text, {
        layout: "altium", strokeFont: "default", height: 1.5,
        strokeWidth: 0.2, mirrorX: angle === 270, angle,
      });
      return segments;
    };
    const double = draw('"A"B');
    const singles = draw("''A''B");
    assert.ok(double.length > 8);
    assert.equal(double.length, singles.length);
    double.forEach((line, i) => line.forEach((v, j) =>
      assert.ok(Math.abs(v - singles[i][j]) < 1e-12)));
  }
});

test("AD stroke vertices recover the original grid before scaling, rotation and mirroring", () => {
  function draw(strokeFont, angle) {
    const lines = [];
    addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v].map(n => n || 0)) }, 0, 0, "A", {
      layout: "altium", strokeFont, height: 2.10045, strokeWidth: 0.12,
      angle, mirrorX: angle === 90, align: "left", valign: "baseline",
    });
    return lines[0];
  }
  // At this height one font unit is exactly 0.1 mm.
  assert.deepEqual(draw("sans", 0), [1.6, 0, 0.8, 2.1]);
  assert.deepEqual(draw("serif", 0), [0.9, 2.1, 0.2, 0]);
  assert.deepEqual(draw("sans", 90), [0, -1.6, -2.1, -0.8]);
  assert.deepEqual(draw("serif", 90), [-2.1, -0.9, 0, -0.2]);
});

test("a stroke ordinate without an exact four-decimal round trip stays literal", () => {
  const lines = [];
  addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 0, 0, "B", {
    layout: "altium", strokeFont: "sans", height: 2.10045, strokeWidth: 0.12,
    align: "left", valign: "baseline",
  });
  // The file has 0.8093 here. Unit 17 would encode as 0.8094.
  assert.deepEqual(lines[4], [1.3, 1.9, 1.4, 1.69989]);
});

function plotStrokeAtOrigin(origin, options = {}) {
  const lines = [];
  const image = { addLine: (x, y, u, v) => lines.push([x, y, u, v]) };
  addText(image, 0, 0, "AAAAA", {
    layout: "altium", strokeFont: "default", height: 1.016,
    strokeWidth: 0.1, align: "left", valign: "baseline",
    altiumStrokeOriginAu: origin, ...options,
  });
  return { lines, width: image.__lastTextBounds.width };
}

test("AD stroke advances in whole AU and the relative plot grid uses both original axes", () => {
  const zero = plotStrokeAtOrigin({ x: 0, y: 0 });
  // At 40 mil, Default A advances 399871 AU. The fifth glyph starts
  // after four independently rounded advances, not a scaled string width.
  const advance = Math.round(400000 * 6 / 6.00194);
  assert.equal(advance, 399871);
  assert.equal(Math.round(zero.width * 10000 / 0.0254), 5 * advance);
  assert.deepEqual(zero.lines[25], [4.06269, 0.67711, 4.40125, 1.01567]);
  // The two origins have identical X45 sheet offsets but different AU.
  const shifted = plotStrokeAtOrigin({ x: 1, y: -1 });
  assert.deepEqual(shifted.lines[25], [4.06269, 0.67712, 4.40124, 1.01567]);
  const reflected = plotStrokeAtOrigin({ x: 0, y: 0 }, { angle: 90, mirrorX: true });
  assert.deepEqual(reflected.lines[25], [-0.67711, -4.06269, -1.01567, -4.40125]);
});

test("AD incomplete origins preserve the original layout, including frames", () => {
  const old = plotStrokeAtOrigin(undefined);
  const box = { boxWidth: 12, boxHeight: 3, align: "center", valign: "center" };
  assert.deepEqual(old.lines[25], [4.06269, 0.67711, 4.40124, 1.01567]);
  for (const origin of [{ x: 0 }, { y: 1 }, { x: 1, y: NaN }, { x: 0, y: 1.5 }]) {
    assert.deepEqual(plotStrokeAtOrigin(origin), old);
    assert.deepEqual(plotStrokeAtOrigin(origin, box), plotStrokeAtOrigin(undefined, box));
  }
});

test("ordinary frames plot D01 on the sheet grid after local alignment and rotation", () => {
  const box = { boxWidth: 12, boxHeight: 3, align: "center", valign: "center" };
  const origin = { x: 0, y: 0 };
  assert.deepEqual(plotStrokeAtOrigin(origin, box).lines[25], [1.69279, 0.16928, 2.03134, 0.50783]);
  const turned = { ...box, strokeFont: "serif", angle: 90, mirrorX: true };
  const shifted = { x: 1, y: -1 };
  assert.deepEqual(plotStrokeAtOrigin(origin, turned).lines[25], [-0.50789, -2.00254, 0.50789, -2.34114]);
  assert.deepEqual(plotStrokeAtOrigin(shifted, turned).lines[25], [-0.50789, -2.00254, 0.50789, -2.34113]);
});

test("Sans and Serif multiline frames use glyph bounds and keep empty rows", () => {
  for (const face of ["sans", "serif"]) {
    function draw(text, boxHeight, angle = 0) {
      const lines = [];
      addText({ addLine: (x, y, u, v) => lines.push([x, y, u, v]) }, 0, 0, text, {
        layout: "altium", strokeFont: face, align: "center", valign: "center",
        height: 2.10045, strokeWidth: 0.3, boxWidth: 50, boxHeight, angle,
      });
      return lines;
    }
    const lines = draw("H\nH\nH", 20);
    assert.deepEqual(draw("H\r\nH\r\nH", 40), lines);
    // 大写字高 21 格，每格 0.1 mm。含两侧各 0.3 mm 笔宽的行单元乘 1.2。
    assert.deepEqual(lines[0], [-0.7, 4.29, -0.7, 2.19]);
    const row = lines.length / 3;
    assert.deepEqual(draw("H\n\nH", 20), [...lines.slice(0, row), ...lines.slice(-row)]);
    assert.deepEqual(draw("H\nH\nH", 20, 90)[0], [-4.29, -0.7, -2.19, -0.7]);
  }
});

test("Sans line wrapping uses each whole AU advance up to the last ink edge", () => {
  const au = 0.0254 / 10000, height = 800000, pen = 50000;
  const units = n => Math.round(n * height / 21.0045);
  // H 的进给为 19.8 格，空格为 16.5 格，末字 H 的右缘为 14 格。
  const width = 2 * pen + units(19.8) + units(16.5) + units(14);
  function baselines(columns) {
    const ys = [];
    addText({ addLine: (x, y) => ys.push(y) }, 0, 0, "H H\nH", {
      layout: "altium", strokeFont: "sans", align: "left", valign: "bottom",
      height: height * au, strokeWidth: pen * au, boxWidth: columns * au, boxHeight: 20,
    });
    return [ys[0], ys[3], ys[6]];
  }
  const [a, b, c] = baselines(width);
  assert.equal(a, b);
  assert.ok(b > c);
  assert.deepEqual(baselines(width - 1).slice(1), [b, c]);
  assert.ok(baselines(width - 1)[0] > a);
});

test("Default wraps at the exact last ink edge, including odd pen widths", () => {
  const au = 0.0254 / 10000, size = 600000;
  // A and space each advance six units. The second A touches column four.
  const units = n => Math.round(n * size / 6.00194);
  const width = 200000 + 2 * units(6) + units(4);
  function draw(pen, span) {
    const y = [];
    addText({ addLine: (x1, y1, x2, y2) => y.push(y1, y2) }, 0, 0, "A A", {
      layout: "altium", strokeFont: "default", align: "left", valign: "bottom",
      height: size * au, strokeWidth: pen * au, boxWidth: span * au, boxHeight: 12,
    });
    return Math.max(...y) - Math.min(...y);
  }
  for (const pen of [100000, 100001]) {
    assert.ok(draw(pen, width) <= size * au);
    assert.ok(draw(pen, width - 1) > 2 * size * au);
  }
});

test("single-row Sans and Serif boxes keep local insets after mirroring and rotation", () => {
  function strokes(face, text, align, valign, angle = 0, mirrorX = false) {
    const xy = [];
    addText({ addLine: (x, y, u, v) => xy.push([x, y], [u, v]) }, 0, 0, text, {
      layout: "altium", strokeFont: face, align, valign, height: 2.10045, strokeWidth: 0.25,
      boxWidth: 10, boxHeight: 5, angle, mirrorX,
    });
    const xs = xy.map(p => p[0]), ys = xy.map(p => p[1]);
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  for (const face of ["sans", "serif"]) {
    const box = strokes(face, "H", "left", "bottom");
    assert.deepEqual(box.slice(0, 2), [0.25, 0.25]);
    assert.deepEqual(strokes(face, "H\r\n", "left", "bottom"), box);
    assert.deepEqual(strokes(face, "H\n", "left", "bottom", 270, true).slice(0, 2), [0.25, 0.25]);
    assert.deepEqual(strokes(face, "H", "right", "top").slice(2), [-0.25, -0.25]);
    const mid = strokes(face, "H", "center", "center");
    assert.equal(mid[0] + mid[2], 0);
    assert.equal(mid[1] + mid[3], 0);
  }
});

test("a terminal stroke on the origin has zero ink extent and still participates in wrapping", () => {
  const au = 0.0254 / 10000, size = 600000;
  // A and a space advance by six units each. Both strokes of ! lie on its local X = 0.
  const width = 200000 + 2 * Math.round(6 * size / 6.00194);
  function height(span) {
    const ys = [];
    addText({ addLine: (x, y, u, v) => ys.push(y, v) }, 0, 0, "A !", {
      layout: "altium", strokeFont: "default", align: "left", valign: "bottom",
      height: size * au, strokeWidth: 100000 * au, boxWidth: span * au, boxHeight: 10,
    });
    return Math.max(...ys) - Math.min(...ys);
  }
  assert.ok(height(width) < 2);
  assert.ok(height(width - 1) > 3);
});

test("a declared single-line stroke keeps a control cell after text serialization", () => {
  function draw(text, single) {
    const lines = [];
    addText({ addLine(...args) { lines.push(args); } }, 0, 0, text, {
      layout: "altium", strokeFont: "default", height: 0.762, strokeWidth: 0.1524,
      align: "left", valign: "baseline", mirrorX: true, altiumSingleLineStroke: single,
    });
    return lines;
  }
  // CR and its normalized LF denote the same unsupported code in a single
  // row. Without a single-line declaration the final break stays a break.
  assert.deepEqual(draw("AB\r", true), draw("AB?", true));
  assert.deepEqual(draw("AB\n", true), draw("AB?", true));
  assert.deepEqual(draw("AB\n", false), draw("AB", false));
  assert.notDeepEqual(draw("AB\n", true), draw("AB", true));
});
