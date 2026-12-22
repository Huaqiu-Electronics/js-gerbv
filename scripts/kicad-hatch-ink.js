"use strict";

// 将与 Lite 共用的 Newstroke 字体度量输出为 KicadHatchInk.inc。
// 几何单位沿用字体的 21 格字高。这里只保存字进和墨迹范围，不保存字形路径。
const { glyphs, capHeight, baseline } = require("../lib/hershey-newstroke.json");
const assert = require("node:assert/strict");

function hatchInkTable() {
  assert.equal(capHeight, 21);
  assert.equal(baseline, 21);
  const rows = [];
  const letters = Object.keys(glyphs).sort((a, b) => a.codePointAt(0) - b.codePointAt(0));
  for (const letter of letters) {
    const glyph = glyphs[letter];
    const points = glyph.s.flat();
    const xs = points.filter((_, i) => i % 2 === 0);
    const ys = points.filter((_, i) => i % 2 === 1);
    // 空格仍有字进，用空区间 top > bottom 表示没有墨迹。
    const bounds = points.length
      ? [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
      : [0, 1, 0, 0];
    const fields = [letter.codePointAt(0), glyph.o, ...bounds];
    assert.ok(fields.every(Number.isSafeInteger));
    rows.push("{" + fields.join(",") + "},");
  }
  const lines = [
    "// Newstroke 墨迹框与字进（源表 hershey-newstroke.json，21 单位/字高，按码点排序）。",
    "static constexpr Ink ink[] = {",
  ];
  for (let i = 0; i < rows.length; i += 5) lines.push("    " + rows.slice(i, i + 5).join(" "));
  return lines.concat("};", "").join("\n");
}

if (require.main === module) process.stdout.write(hatchInkTable());
module.exports = { hatchInkTable };
