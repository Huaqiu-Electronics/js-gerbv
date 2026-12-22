"use strict";

// The probe supplies FreeType paths in device pixels with a leading null.
// Keep that convention and cache only the unscaled, unrotated outline.
const outlines = new WeakMap();

// Each TrueType off-curve point produces a Q command. Consecutive controls
// share an implied endpoint. Use the font flags to distinguish that point
// from an explicit vertex which happens to lie at the midpoint.
function impliedEnds(points) {
  const ends = [];
  let start = 0;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const next = points[p.lastPointOfContour ? start : i + 1];
    if (!p.onCurve) ends.push(!!next && !next.onCurve);
    if (p.lastPointOfContour) start = i + 1;
  }
  return ends;
}

// Convert 28.4 fixed point to whole device pixels after subdivision.
function pixel(v) {
  return Math.round(Math.round(v * 16) / 16);
}

// The Altium plot path represents a TrueType quadratic as the cubic
// (start, start, control, end). Its second derivative is linear, so each
// coordinate reaches its largest absolute acceleration at an interval end.
function plotCurve(ax, ay, cx, cy, x, y, line) {
  const vx = 6 * (cx - ax), vy = 6 * (cy - ay);
  const wx = 6 * (x - 2 * cx + ax), wy = 6 * (y - 2 * cy + ay);
  function bound(t) {
    return Math.max(Math.abs(vx * (1 - t) + wx * t), Math.abs(vy * (1 - t) + wy * t));
  }

  function segment(a, b, left, right) {
    // Linear interpolation error per axis <= max |f''| * (b-a)^2 / 8.
    // Keep that bound within half a device pixel before grid rounding.
    const span = b - a;
    if (Math.max(left, right) * span * span > 4) {
      const mid = (a + b) / 2;
      const center = bound(mid);
      segment(a, mid, left, center);
      segment(mid, b, center, right);
      return;
    }
    const w = b * b * b, v = 3 * b * b * (1 - b), u = 1 - v - w;
    line(pixel(u * ax + v * cx + w * x), pixel(u * ay + v * cy + w * y));
  }

  segment(0, 1, bound(0), bound(1));
}

function altiumDeviceOutline(commands, points) {
  if (!points?.length) return commands;
  const cached = outlines.get(commands);
  if (cached) return cached;
  if (commands.some(c => c?.type === "C")) return commands;
  const implied = impliedEnds(points);
  const out = [null];
  let ax, ay, q = 0;

  // Remove duplicates and forward collinear segments within this contour.
  // A reversal at a cusp must survive, even if all three points are collinear.
  function line(x, y) {
    const b = out.at(-1);
    if (b.x === x && b.y === -y) return;
    const a = out.at(-2);
    if (a && b.type === "L") {
      const dx = b.x - a.x, dy = b.y - a.y;
      const ux = x - b.x, uy = -y - b.y;
      if (dx * uy === dy * ux && dx * ux + dy * uy > 0) out.pop();
    }
    out.push({ type: "L", x, y: -y });
  }

  // Integer parts are taken before interpolation, in the native Y-up
  // system. FreeType has already expanded the implied quadratic endpoints.
  for (let i = 1; i < commands.length; i++) {
    const c = commands[i];
    if (!c) continue;
    let x = Math.trunc(c.x), y = Math.trunc(-c.y);
    if (c.type === "M") {
      out.push({ type: "M", x, y: -y });
    } else if (c.type === "Q") {
      const cx = Math.trunc(c.x1), cy = Math.trunc(-c.y1);
      const next = commands[i + 1];
      if (implied[q++] && next?.type === "Q") {
        x = Math.trunc((cx + Math.trunc(next.x1)) / 2);
        y = Math.trunc((cy + Math.trunc(-next.y1)) / 2);
      }
      plotCurve(ax, ay, cx, cy, x, y, line);
    } else {
      line(x, y);
    }
    ax = x;
    ay = y;
  }
  outlines.set(commands, out);
  return out;
}

module.exports = { altiumDeviceOutline };
