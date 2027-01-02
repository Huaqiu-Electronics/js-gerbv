"use strict";

// 字形栅格来自同一工程、同一字面。宽高都是局部量，与板上的旋转和镜像无关。
// 输入均为整数 AU。返回唯一的设备字高，无法确定时沿用调用方的单行排版。
const cache = new WeakMap();

function gcd(a, b) {
  while (b) [a, b] = [b, a % b];
  return a;
}

// 设计坐标按最近网格线取整。单色轮廓的两端可能分别落在相邻的
// 整数网格线上。后一种枚举仅提供候选，必须逐行核准实际字形。
function candidates(font, cell, row, visit, glyphs, monochrome = false) {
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
  function spans(a, b, pixels) {
    return monochrome
      ? Math.floor(b) - Math.ceil(a) <= pixels && pixels <= Math.ceil(b) - Math.floor(a)
      : Math.round(b) - Math.round(a) === pixels;
  }
  function check(pitch) {
    const first = Math.floor(row.size / (pitch + 1)) + 1;
    const last = Math.floor(row.size / pitch);
    if (first > last) return;
    const height = row.height / pitch;
    // 两端各自可能跨越一个网格间隔。这里仅缩小枚举区间，不作命中判定。
    const span = monochrome ? 2 : 1;
    const start = Math.max(1, Math.round(first * units / cell), Math.ceil((height - span) * units / (high - low)));
    const end = Math.min(65535, Math.round(last * units / cell), Math.floor((height + span) * units / (high - low)));
    for (let em = start; em <= end; em++) {
      const scale = em / units;
      if (!spans(low * scale, high * scale, height)) continue;
      let left = Infinity, right = -Infinity, pen = 0;
      for (const g of line) {
        if (g.x1 < g.x2) {
          left = Math.min(left, pen + g.x1 * scale);
          right = Math.max(right, pen + g.x2 * scale);
        }
        pen += Math.round(g.advance * scale);
      }
      if (!spans(left, right, row.width / pitch)) continue;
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

// 提示后的边界不一定等于设计框两端各自四舍五入的结果。每个字号独立
// 约束同一设备字高，只有交集唯一且每行实测宽高相等才允许使用该网格。
function monochromeDevice(font, cell, rows, glyphs, verify) {
  let common;
  for (const row of rows) {
    if (row.frame) return null;
    const current = new Map();
    candidates(font, cell, row, (device, em) => {
      if (!common || common.has(device)) current.set(device, em);
    }, glyphs, true);
    if (!current.size) return null;
    common = current;
  }
  if (common.size !== 1) return null;
  const [[device, em]] = common;
  return rows.every(row => verify(row, device, em)) ? device : null;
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
  // 无捕捉的基线字不提供框或锚点。仅接受同组所有标签共有的唯一
  // 设备字高，且每个标签的实际单色墨宽、墨高都须精确等于存档值。
  if (rows.some(row => row.baseline)) {
    if (!rows.every(row => row.baseline)) return null;
    return monochromeDevice(font, cell, rows, glyphs, verify);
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
  // 捕捉字的单一字号不能把设计边界解释为单色字形。不同字号的独立墨区
  // 才能交叉验证设备网格。框、冲突解和校验失败的设计解均不参与。
  if (match == null && measurements.size > 1) return monochromeDevice(font, cell, rows, glyphs, verify);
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
