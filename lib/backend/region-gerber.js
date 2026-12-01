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
      lines.push(
        `G75*${g}X${coord(c.x)}Y${coord(c.y)}${ij(c.cx - curX, c.cy - curY)}D01*`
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
 * 外环 DARK + 多孔 CLEAR（一次 %LPC*% 多轮廓）。
 * @param {import('./image.js').Image} image
 * @param {GerberCmd[]} outerCmds
 * @param {GerberCmd[][]} holeCmdsList
 */
function appendRegionLpc(image, outerCmds, holeCmdsList) {
  if (!outerCmds || outerCmds.length < 2) return;
  const lines = [];
  const onPoint = (x, y) => image.expandBBox(x, y);

  lines.push("%LPD*%");
  lines.push("G36*");
  appendCmds(lines, outerCmds, false, onPoint);
  lines.push("G37*");

  const holes = (holeCmdsList || []).filter((h) => h && h.length >= 2);
  if (holes.length) {
    lines.push("%LPC*%");
    lines.push("G36*");
    for (let i = 0; i < holes.length; i++) {
      appendCmds(lines, holes[i], i > 0, onPoint);
    }
    lines.push("G37*");
    lines.push("%LPD*%");
  }

  image.appendRawGerber(lines.join("\n") + "\n");
}

module.exports = { appendRegionLpc, appendCmds, coord };
