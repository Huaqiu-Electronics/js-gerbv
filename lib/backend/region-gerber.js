"use strict";

/**
 * 将轮廓直接格式化为 RS-274X G36 片段（不经 nets），供铜皮多孔快路径使用。
 * 坐标单位：与 Image 一致（默认 mm；createImage({unit:'inch'}) 时为 inch）。
 */

const DEC = 1e6;

function coord(v) {
  const n = Math.round(v * DEC);
  const s = String(Math.abs(n)).padStart(7, "0");
  return (n < 0 ? "-" : "") + s;
}

function ij(dx, dy) {
  const ix = Math.round(dx * DEC);
  const iy = Math.round(dy * DEC);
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
 */
function appendCmds(lines, cmds, contourJump, onPoint) {
  if (!cmds || cmds.length < 2) return;
  let curX = cmds[0].x;
  let curY = cmds[0].y;
  if (contourJump) {
    lines.push(`G01X${coord(curX)}Y${coord(curY)}D02*`);
  } else {
    lines.push(`G01X${coord(curX)}Y${coord(curY)}D02*`);
  }
  if (onPoint) onPoint(curX, curY);

  for (let i = 1; i < cmds.length; i++) {
    const c = cmds[i];
    if (c.t === "A" && c.cx != null && c.cy != null) {
      const g = c.cw ? "G02" : "G03";
      // G75 与 G02/G03 必须分行：不少对比/解析器按行读，
      // `G75*G03X…D01*` 会整行当 G01 直线，圆孔塌成零高度挖空失败。
      lines.push("G75*");
      lines.push(
        `${g}X${coord(c.x)}Y${coord(c.y)}${ij(c.cx - curX, c.cy - curY)}D01*`
      );
      curX = c.x;
      curY = c.y;
      if (onPoint) onPoint(curX, curY);
      continue;
    }
    // B2/B3/L：折线（贝塞尔由调用方采样成 L）
    lines.push(`G01X${coord(c.x)}Y${coord(c.y)}D01*`);
    curX = c.x;
    curY = c.y;
    if (onPoint) onPoint(curX, curY);
  }
}

/**
 * 外环+孔铺铜快路径：优先 dark（cut-in / earcut），与 KiCad zone 一致；
 * 仅在三角化失败时回退 %LPC*%。函数名保留 appendRegionLpc 以兼容调用方。
 * @param {import('./image.js').Image} image
 * @param {GerberCmd[]} outerCmds
 * @param {GerberCmd[][]} holeCmdsList
 */
function appendRegionLpc(image, outerCmds, holeCmdsList) {
  if (!outerCmds || outerCmds.length < 2) return;
  const { fillWithHolesNoLpc } = require("../fill-holes.js");
  const lines = [];
  const onPoint = (x, y) => image.expandBBox(x, y);
  let lastClear = false;

  const drawContour = (cmds, clear) => {
    if (!cmds || cmds.length < 2) return;
    const useClear = !!clear;
    // LPC 回退时圆孔尽量收成圆弧，减小折线弦高
    const body =
      useClear && cmds.length >= 8 ? collapseNearCircle(cmds) || cmds : cmds;
    lines.push(useClear ? "%LPC*%" : "%LPD*%");
    lines.push("G36*");
    appendCmds(lines, body, false, onPoint);
    lines.push("G37*");
    lastClear = useClear;
  };

  const drawClearContours = (list) => {
    for (let i = 0; i < (list || []).length; i++) {
      const raw = list[i];
      if (raw && raw.length >= 2) drawContour(raw, true);
    }
  };

  const holes = (holeCmdsList || []).filter((h) => h && h.length >= 2);
  if (!holes.length) {
    drawContour(outerCmds, false);
  } else {
    fillWithHolesNoLpc(drawContour, outerCmds, holes, null, drawClearContours);
  }
  if (lastClear) lines.push("%LPD*%");

  image.appendRawGerber(lines.join("\n") + "\n");
}

module.exports = { appendRegionLpc, appendCmds, coord, collapseNearCircle };
