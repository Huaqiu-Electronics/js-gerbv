/**
 * 开均匀夹紧 B 样条（Cox–de Boor）采样 → 折线点。
 * 控制点语义对齐 PCB GeometryNext：段起点为当前点，controls 为中间点，最后一点为终点。
 */
"use strict";

/**
 * @param {unknown} p
 * @returns {{x:number,y:number}}
 */
function parsePt(p) {
  if (Array.isArray(p) && p.length >= 2) {
    const x = Number(p[0]);
    const y = Number(p[1]);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  } else if (p && typeof p === "object") {
    const x = Number(/** @type {{x?:unknown}} */ (p).x);
    const y = Number(/** @type {{y?:unknown}} */ (p).y);
    if (Number.isFinite(x) && Number.isFinite(y)) return { x, y };
  }
  throw new Error("spline point must be [x,y] or {x,y}");
}

/**
 * @param {unknown} points
 * @returns {{x:number,y:number}[]}
 */
function parsePoints(points) {
  if (!Array.isArray(points) || points.length < 1) {
    throw new Error("spline requires a non-empty points array");
  }
  return points.map(parsePt);
}

/**
 * 开均匀夹紧节点：长度 n+p+2（控制点下标 0..n，次数 p）。
 * @param {number} n
 * @param {number} p
 * @returns {number[]}
 */
function openUniformKnots(n, p) {
  const m = n + p + 1;
  /** @type {number[]} */
  const U = new Array(m + 1);
  for (let i = 0; i <= p; i++) U[i] = 0;
  for (let i = m - p; i <= m; i++) U[i] = 1;
  const internal = n - p;
  for (let j = 1; j <= internal; j++) {
    U[p + j] = j / (internal + 1);
  }
  return U;
}

/**
 * @param {number} n
 * @param {number} p
 * @param {number} u
 * @param {number[]} U
 */
function findSpan(n, p, u, U) {
  if (u >= U[n + 1]) return n;
  if (u <= U[p]) return p;
  let low = p;
  let high = n + 1;
  let mid = (low + high) >> 1;
  while (u < U[mid] || u >= U[mid + 1]) {
    if (u < U[mid]) high = mid;
    else low = mid;
    mid = (low + high) >> 1;
  }
  return mid;
}

/**
 * @param {number} i span
 * @param {number} u
 * @param {number} p
 * @param {number[]} U
 * @returns {number[]}
 */
function basisFuns(i, u, p, U) {
  /** @type {number[]} */
  const N = new Array(p + 1).fill(0);
  /** @type {number[]} */
  const left = new Array(p + 1);
  /** @type {number[]} */
  const right = new Array(p + 1);
  N[0] = 1;
  for (let j = 1; j <= p; j++) {
    left[j] = u - U[i + 1 - j];
    right[j] = U[i + j] - u;
    let saved = 0;
    for (let r = 0; r < j; r++) {
      const denom = right[r + 1] + left[j - r];
      const temp = denom !== 0 ? N[r] / denom : 0;
      N[r] = saved + right[r + 1] * temp;
      saved = left[j - r] * temp;
    }
    N[j] = saved;
  }
  return N;
}

/**
 * @param {{x:number,y:number}[]} ctrlPts 完整控制多边形（含起点与终点）
 * @param {{ degree?: number, knots?: number[], steps?: number }} [opts]
 * @returns {{x:number,y:number}[]} 不含起点的采样点（含终点）
 */
function sampleBSpline(ctrlPts, opts) {
  const o = opts || {};
  const n = ctrlPts.length - 1;
  if (n < 1) return [];
  if (n === 1) return [ctrlPts[1]];

  let p = typeof o.degree === "number" && o.degree >= 1 ? (o.degree | 0) : Math.min(3, n);
  if (p > n) p = n;
  if (p < 1) p = 1;

  let U;
  if (Array.isArray(o.knots) && o.knots.length === n + p + 2) {
    U = o.knots.map(Number);
  } else {
    U = openUniformKnots(n, p);
  }

  const nSteps = Math.max(4, typeof o.steps === "number" && o.steps > 0 ? (o.steps | 0) : n * 10);
  const u0 = U[p];
  const u1 = U[n + 1];
  /** @type {{x:number,y:number}[]} */
  const out = [];

  for (let s = 1; s <= nSteps; s++) {
    if (s === nSteps) {
      out.push({ x: ctrlPts[n].x, y: ctrlPts[n].y });
      continue;
    }
    const u = u0 + ((u1 - u0) * s) / nSteps;
    const span = findSpan(n, p, u, U);
    const N = basisFuns(span, u, p, U);
    let x = 0;
    let y = 0;
    for (let i = 0; i <= p; i++) {
      const pt = ctrlPts[span - p + i];
      x += N[i] * pt.x;
      y += N[i] * pt.y;
    }
    out.push({ x, y });
  }
  return out;
}

/**
 * 从当前点 + 追加点采样 B 样条。
 * @param {number} curX
 * @param {number} curY
 * @param {unknown} points 追加控制点（末点为终点）
 * @param {{ degree?: number, knots?: number[], steps?: number }} [opts]
 */
function sampleSplineFrom(curX, curY, points, opts) {
  const rest = parsePoints(points);
  const ctrl = [{ x: curX, y: curY }, ...rest];
  return sampleBSpline(ctrl, opts);
}

/**
 * 规范化为轮廓命令。
 * @param {unknown} points
 * @param {{ degree?: number, knots?: number[], steps?: number }} [opts]
 */
function splineCmd(points, opts) {
  const rest = parsePoints(points);
  const o = opts || {};
  const last = rest[rest.length - 1];
  const mid = rest.slice(0, -1).map((p) => [p.x, p.y]);
  /** @type {object} */
  const cmd = {
    t: "S",
    controls: mid,
    x: last.x,
    y: last.y,
  };
  if (typeof o.degree === "number") cmd.degree = o.degree | 0;
  if (Array.isArray(o.knots)) cmd.knots = o.knots.map(Number);
  if (typeof o.steps === "number" && o.steps > 0) cmd.steps = o.steps | 0;
  return cmd;
}

/**
 * @param {number} curX
 * @param {number} curY
 * @param {object} cmd  {t:'S', controls, x, y, degree?, knots?, steps?}
 */
function sampleSplineCmd(curX, curY, cmd) {
  const mid = Array.isArray(cmd.controls) ? cmd.controls : [];
  const points = [...mid, [cmd.x, cmd.y]];
  return sampleSplineFrom(curX, curY, points, {
    degree: cmd.degree,
    knots: cmd.knots,
    steps: cmd.steps,
  });
}

module.exports = {
  parsePt,
  parsePoints,
  openUniformKnots,
  sampleBSpline,
  sampleSplineFrom,
  sampleSplineCmd,
  splineCmd,
};
