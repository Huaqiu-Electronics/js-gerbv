"use strict";

// 字形栅格来自同一工程、同一字面。宽高都是局部量，与板上的旋转和镜像无关。
// 输入均为整数 AU。返回唯一的设备字高，无法确定时沿用调用方的单行排版。
const cache = new WeakMap();

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

// 两个整数边界之差等于实际墨高。反解这个等式，先用上下沿各半格的
// 量化界限排除不可能的 em，再逐个校验实际的四条边和每个字符的进给。
function candidates(font, cell, row, visit, glyphs) {
  const units = font.unitsPerEm;
  const line = [];
  let low = Infinity, high = -Infinity;
  for (const ch of row.text) {
    if (!glyphs.has(ch)) {
      const glyph = font.charToGlyph(ch);
      if (!glyph.index || !Number.isFinite(glyph.advanceWidth)) return;
      glyphs.set(ch, { ...glyph.getBoundingBox(), advance: glyph.advanceWidth });
    }
    const g = glyphs.get(ch);
    if (g.y1 < g.y2) {
      low = Math.min(low, g.y1);
      high = Math.max(high, g.y2);
    }
    line.push(g);
  }
  if (!(high > low)) return;
  function check(pitch) {
    const first = Math.floor(row.size / (pitch + 1)) + 1;
    const last = Math.floor(row.size / pitch);
    if (first > last) return;
    const height = row.height / pitch;
    const start = Math.max(1, Math.round(first * units / cell), Math.ceil((height - 1) * units / (high - low)));
    const end = Math.min(65535, Math.round(last * units / cell), Math.floor((height + 1) * units / (high - low)));
    for (let em = start; em <= end; em++) {
      const scale = em / units;
      if (Math.round(high * scale) - Math.round(low * scale) !== height) continue;
      let left = Infinity, right = -Infinity, pen = 0;
      for (const g of line) {
        if (g.x1 < g.x2) {
          left = Math.min(left, pen + g.x1 * scale);
          right = Math.max(right, pen + g.x2 * scale);
        }
        pen += Math.round(g.advance * scale);
      }
      if ((Math.round(right) - Math.round(left)) * pitch !== row.width) continue;
      // 2 * device * units 落在左闭右开的四舍五入区间中。
      const lo = Math.max(first, Math.ceil((2 * em - 1) * cell / (2 * units)));
      const hi = Math.min(last, Math.ceil((2 * em + 1) * cell / (2 * units)) - 1);
      for (let device = lo; device <= hi; device++) visit(device, em);
    }
  }
  const common = gcd(row.width, row.height);
  for (let d = 1; d * d <= common; d++) {
    if (common % d) continue;
    check(d);
    if (d * d !== common) check(common / d);
  }
}

function solve(font, cell, rows, verify) {
  const measurements = new Map(), glyphs = new Map();
  for (const row of rows) {
    if (![row.size, row.width, row.height].every(v => Number.isSafeInteger(v) && v > 0 && v <= 0x7fffffff)) return null;
    // 自由字给出墨区。文本框可能有额外留白，不能拿框宽约束其它标签。
    if (row.frame) continue;
    const g = measurements.get(row.size) || 0;
    measurements.set(row.size, gcd(g, gcd(row.width, row.height)));
  }
  const checked = new Set(), proofs = [];
  let match = null;
  for (const row of rows) {
    // 有自由字时只用其独立墨区。仅有框时，框的两轴必须恰好等于字形墨区。
    if (measurements.size && row.frame) continue;
    candidates(font, cell, row, (device, em) => {
      if (match === 0 || checked.has(device)) return;
      for (const [size, divisor] of measurements) {
        const step = Math.floor(size / device);
        if (!step || divisor % step) {
          checked.add(device);
          return;
        }
      }
      if (match != null && match !== device) match = 0;
      else {
        match = device;
        proofs.push({row, em});
      }
    }, glyphs);
    if (match === 0) return null;
  }
  // 仅在设计边界有唯一解后复核实际单色轮廓，禁止尝试多种栅格后择优。
  return proofs.some(({ row, em }) => verify(row, match, em)) ? match : null;
}

function altiumFaceDevice(font, cell, rows, verify) {
  if (!rows?.length || !(font.unitsPerEm > 0 && cell > 0) || font.tables.post?.isFixedPitch) return null;
  if (!cache.has(rows)) cache.set(rows, new WeakMap());
  const faces = cache.get(rows);
  if (!faces.has(font)) faces.set(font, solve(font, cell, rows, verify));
  return faces.get(font);
}

module.exports = { altiumFaceDevice };
