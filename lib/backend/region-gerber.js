"use strict";

/**
 * 将轮廓直接格式化为 RS-274X G36 片段（不经 nets），供铜皮多孔快路径使用。
 * 坐标单位：与 Image 一致（默认 mm；createImage({unit:'inch'}) 时为 inch）。
 */

const { snapInchGrid } = require("./image.js");

const DEC = 1e6;

/** 与 export-rs274x 一致：Cadence MOIN 6 位 → mm。 */
function quantizeMmViaInch6(mm, inchQ) {
  if (typeof inchQ === "number") mm = snapInchGrid(mm, inchQ);
  return Number((Number(mm) / 25.4).toFixed(6)) * 25.4;
}

/**
 * @param {number} v
 * @param {boolean} [inchQ] Allegro image.inchApertureQuantize：对齐比较器 format5。
 */
function coord(v, inchQ) {
  let x = Number(v);
  if (inchQ) x = Number(quantizeMmViaInch6(x, inchQ).toFixed(5));
  const n = Math.round(x * DEC);
  const s = String(Math.abs(n)).padStart(7, "0");
  return (n < 0 ? "-" : "") + s;
}

function ij(dx, dy, inchQ) {
  let x = Number(dx);
  let y = Number(dy);
  if (inchQ) {
    // I/J 为相对量：两端均经 format5 栅格后再差分，避免与 X/Y 不一致。
    // 相对偏移本身不做 inch 往返（无绝对锚点）。
    x = Number(x.toFixed(5));
    y = Number(y.toFixed(5));
  }
  const ix = Math.round(x * DEC);
  const iy = Math.round(y * DEC);
  const iAbs = String(Math.abs(ix)).padStart(7, "0");
  const jAbs = String(Math.abs(iy)).padStart(7, "0");
  return `I${ix < 0 ? "-" : ""}${iAbs}J${iy < 0 ? "-" : ""}${jAbs}`;
}

/**
 * @typedef {{
 *   t: 'L'|'A'|'B2'|'B3',
 *   x: number, y: number,
 *   cx?: number, cy?: number, cw?: boolean,
 *   c1x?: number, c1y?: number, c2x?: number, c2y?: number
 * }} GerberCmd
 */

/**
 * 折线孔若近似圆，收成两段半圆（避免 24 边内接圆弦高 ~0.01mm ≈ 对比 1px）。
 * @param {GerberCmd[]} cmds
 * @returns {GerberCmd[]|null}
 */
function collapseNearCircle(cmds) {
  if (!cmds || cmds.length < 8) return null;
  for (let i = 0; i < cmds.length; i++) {
    if (cmds[i].t && cmds[i].t !== "L") return null;
  }
  // 闭合重复点会把质心拉偏，导致假的半径波动
  let pts = cmds;
  if (pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (Math.hypot(a.x - b.x, a.y - b.y) < 1e-9) {
      pts = pts.slice(0, -1);
    }
  }
  if (pts.length < 8) return null;
  let cx = 0;
  let cy = 0;
  for (const c of pts) {
    cx += c.x;
    cy += c.y;
  }
  cx /= pts.length;
  cy /= pts.length;
  let rSum = 0;
  let rMin = Infinity;
  let rMax = 0;
  for (const c of pts) {
    const r = Math.hypot(c.x - cx, c.y - cy);
    rSum += r;
    if (r < rMin) rMin = r;
    if (r > rMax) rMax = r;
  }
  const r = rSum / pts.length;
  if (!(r > 1e-9)) return null;
  // 允许顶点半径波动 < 0.5% 且 < 0.02mm
  if (rMax - rMin > Math.max(0.02, r * 0.005)) return null;
  // 从最右点起两段 180° 弧（CCW），与常见 Gerber 圆孔一致
  const x0 = cx + r;
  const y0 = cy;
  const x1 = cx - r;
  const y1 = cy;
  return [
    { t: "L", x: x0, y: y0 },
    { t: "A", x: x1, y: y1, cx, cy, cw: false },
    { t: "A", x: x0, y: y0, cx, cy, cw: false },
  ];
}

/**
 * @param {string[]} lines
 * @param {GerberCmd[]} cmds
 * @param {boolean} [contourJump] 非首轮廓时 D02 跳到起点
 * @param {(x:number,y:number)=>void} [onPoint]
 * @param {boolean} [inchQ]
 */
function appendCmds(lines, cmds, contourJump, onPoint, inchQ, plot) {
  // G36 的快速写入与普通路径共享制片网格。原始起点保留到计算相对 I/J 之后。
  const X = v => coord(plot ? plot.x(v) : v, inchQ);
  const Y = v => coord(plot ? plot.y(v) : v, inchQ);
  const IJ = (x, y) => plot ? ij(plot.offset(x), plot.offset(y), false) : ij(x, y, inchQ);
  if (!cmds || cmds.length < 2) return;
  let curX = cmds[0].x;
  let curY = cmds[0].y;
  if (inchQ) {
    curX = Number(quantizeMmViaInch6(curX, inchQ).toFixed(5));
    curY = Number(quantizeMmViaInch6(curY, inchQ).toFixed(5));
  }
  lines.push(`G01X${X(cmds[0].x)}Y${Y(cmds[0].y)}D02*`);
  if (onPoint) onPoint(curX, curY);

  for (let i = 1; i < cmds.length; i++) {
    const c = cmds[i];
    if (c.t === "A" && c.cx != null && c.cy != null) {
      const g = c.cw ? "G02" : "G03";
      // G75 与 G02/G03 必须分行：不少对比/解析器按行读，
      // `G75*G03X…D01*` 会整行当 G01 直线，圆孔塌成零高度挖空失败。
      let nx = c.x;
      let ny = c.y;
      let cx = c.cx;
      let cy = c.cy;
      if (inchQ) {
        nx = Number(quantizeMmViaInch6(nx, inchQ).toFixed(5));
        ny = Number(quantizeMmViaInch6(ny, inchQ).toFixed(5));
        cx = Number(quantizeMmViaInch6(cx, inchQ).toFixed(5));
        cy = Number(quantizeMmViaInch6(cy, inchQ).toFixed(5));
      }
      lines.push("G75*");
      lines.push(
        `${g}X${X(c.x)}Y${Y(c.y)}${IJ(cx - curX, cy - curY)}D01*`
      );
      curX = nx;
      curY = ny;
      if (onPoint) onPoint(curX, curY);
      continue;
    }
    // B2/B3/L：折线（贝塞尔由调用方采样成 L）
    lines.push(`G01X${X(c.x)}Y${Y(c.y)}D01*`);
    curX = inchQ ? Number(quantizeMmViaInch6(c.x, inchQ).toFixed(5)) : c.x;
    curY = inchQ ? Number(quantizeMmViaInch6(c.y, inchQ).toFixed(5)) : c.y;
    if (onPoint) onPoint(curX, curY);
  }
}

/**
 * 外环 DARK + 多孔 CLEAR（%LPC*%）— 铜皮快路径。
 * 不做 earcut/cut-in：大板成千上万孔时三角化会把 toGerber 拖到分钟级。
 * @param {import('./image.js').Image} image
 * @param {GerberCmd[]} outerCmds
 * @param {GerberCmd[][]} holeCmdsList
 */
/**
 * 将命令坐标平移到图像 origin（与 nets 的 convertX/Y 一致）。
 * @param {GerberCmd[]} cmds
 * @param {number} ox
 * @param {number} oy
 * @returns {GerberCmd[]}
 */
function shiftCmds(cmds, ox, oy) {
  if (!ox && !oy) return cmds;
  return cmds.map((c) => {
    const out = { ...c, x: c.x - ox, y: c.y - oy };
    if (c.cx != null) out.cx = c.cx - ox;
    if (c.cy != null) out.cy = c.cy - oy;
    if (c.c1x != null) out.c1x = c.c1x - ox;
    if (c.c1y != null) out.c1y = c.c1y - oy;
    if (c.c2x != null) out.c2x = c.c2x - ox;
    if (c.c2y != null) out.c2y = c.c2y - oy;
    return out;
  });
}

/**
 * @param {object} image
 * @param {object[]} outerCmds
 * @param {object[][]} [holeCmdsList]
 * @param {{ collapseNearCircle?: boolean, clear?: boolean }} [opts]
 *   collapseNearCircle 默认 true。Altium 金标清铜孔多为 G01 弦多边形，
 *   收成真圆 G03 会多挖一圈 → 内层毛刺 XOR；AD 导出传 false。
 *   clear 为 true 时外环按 %LPC*% 清除，用于负片铜层上的图签实填。
 */
function appendRegionLpc(image, outerCmds, holeCmdsList, opts) {
  const holes = (holeCmdsList || []).filter((h) => h && h.length >= 2);
  const hasOuter = !!(outerCmds && outerCmds.length >= 2);
  // 允许仅孔：Cadence 正片「先全部 Dark 铺铜、再统一 Clear VOID」；
  // 外环可空，只写 %LPC*% G36（Allegro 邻网后画时勿被中途 LPC 打乱顺序）。
  if (!hasOuter && !holes.length) return;
  const ox = image.originX || 0;
  const oy = image.originY || 0;
  const lines = [];
  const onPoint = (x, y) => image.expandBBox(x, y);
  const doCollapse = !opts || opts.collapseNearCircle !== false;
  const inchQ = !(image.unit !== "inch" && image.inchApertureQuantize) ? false
    : image.inchCoordDigits && image.inchCoordDigits < 6 ? image.inchCoordDigits : true;

  if (hasOuter) {
    lines.push(opts && opts.clear ? "%LPC*%" : "%LPD*%");
    lines.push("G36*");
    appendCmds(lines, shiftCmds(outerCmds, ox, oy), false, onPoint, inchQ, image.plotGrid);
    lines.push("G37*");
    if (opts && opts.clear && !holes.length) lines.push("%LPD*%");
  }

  if (holes.length) {
    // 每孔独立 G36：多轮廓同区是 even-odd，大清铜与热焊盘孔重叠会
    // 「负负得正」。分次 %LPC*% = 清铜并集。
    for (let i = 0; i < holes.length; i++) {
      const raw = holes[i];
      const collapsed = doCollapse ? collapseNearCircle(raw) : null;
      lines.push("%LPC*%");
      lines.push("G36*");
      appendCmds(lines, shiftCmds(collapsed || raw, ox, oy), false, onPoint, inchQ, image.plotGrid);
      lines.push("G37*");
    }
    lines.push("%LPD*%");
  }

  image.appendRawGerber(lines.join("\n") + "\n");
}

module.exports = { appendRegionLpc, appendCmds, coord, collapseNearCircle };
