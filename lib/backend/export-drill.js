"use strict";

const { ApertureState, Aptype } = require("./image.js");

/**
 * @param {import('./image.js').Image} image
 * @returns {Buffer}
 */
function exportDrill(image) {
  const metric = image.unit !== "inch";
  const lines = [];
  lines.push("M48");
  lines.push(metric ? "METRIC,TZ" : "INCH,TZ");

  /** @type {number[]} */
  const tools = [];
  const sorted = [...image.apertures.entries()].sort((a, b) => a[0] - b[0]);
  for (const [idx, ap] of sorted) {
    if (ap.type !== Aptype.CIRCLE) continue;
    lines.push(`T${idx}C${ap.params[0].toFixed(3)}`);
    tools.push(idx);
  }
  lines.push("%");

  const fmt = metric ? fmtDrillMetric : fmtDrillInch;
  for (const apertureIdx of tools) {
    lines.push(`T${apertureIdx}`);
    for (const net of image.nets) {
      if (net.aperture !== apertureIdx) continue;
      if (net.apertureState === ApertureState.FLASH) {
        lines.push(`X${fmt(net.stopX)}Y${fmt(net.stopY)}`);
      } else if (net.apertureState === ApertureState.ON) {
        lines.push(
          `X${fmt(net.startX)}Y${fmt(net.startY)}G85X${fmt(net.stopX)}Y${fmt(net.stopY)}`
        );
      }
    }
  }

  lines.push("M30");
  lines.push("");
  return Buffer.from(lines.join("\n"), "utf8");
}

/** inch 2.4：×10000 */
function fmtDrillInch(v) {
  const n = Math.round(v * 10000);
  const s = String(Math.abs(n)).padStart(6, "0");
  return (n < 0 ? "-" : "") + s;
}

/** metric 3.3：×1000 */
function fmtDrillMetric(v) {
  const n = Math.round(v * 1000);
  const s = String(Math.abs(n)).padStart(6, "0");
  return (n < 0 ? "-" : "") + s;
}

module.exports = { exportDrill };
