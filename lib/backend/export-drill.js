"use strict";

const { ApertureState, Aptype } = require("./image.js");

/**
 * @param {import('./image.js').Image} image
 * @returns {Buffer}
 */
function exportDrill(image) {
  const lines = [];
  lines.push("M48");
  lines.push("INCH,TZ");

  /** @type {number[]} */
  const tools = [];
  const sorted = [...image.apertures.entries()].sort((a, b) => a[0] - b[0]);
  for (const [idx, ap] of sorted) {
    if (ap.type !== Aptype.CIRCLE) continue;
    lines.push(`T${idx}C${ap.params[0].toFixed(3)}`);
    tools.push(idx);
  }
  lines.push("%");

  for (const apertureIdx of tools) {
    lines.push(`T${apertureIdx}`);
    for (const net of image.nets) {
      if (net.aperture !== apertureIdx) continue;
      if (net.apertureState === ApertureState.FLASH) {
        lines.push(
          `X${fmtDrill(net.stopX)}Y${fmtDrill(net.stopY)}`
        );
      } else if (net.apertureState === ApertureState.ON) {
        lines.push(
          `X${fmtDrill(net.startX)}Y${fmtDrill(net.startY)}G85X${fmtDrill(net.stopX)}Y${fmtDrill(net.stopY)}`
        );
      }
    }
  }

  lines.push("M30");
  lines.push("");
  return Buffer.from(lines.join("\n"), "utf8");
}

/** @param {number} v */
function fmtDrill(v) {
  const n = Math.round(v * 10000);
  const s = String(Math.abs(n)).padStart(6, "0");
  return (n < 0 ? "-" : "") + s;
}

module.exports = { exportDrill };
