/**
 * 带孔填充：将外环+孔三角化为仅 dark 多边形，避免 Gerber %LPC*%。
 *
 * 孔与外环关系：
 * - 完全在内：正常挖孔
 * - 完全在外：丢弃（禁止 clear 打到其它铜皮 → 「负负得正」）
 * - 部分/压边相交：取 hole ∩ outer，只挖交集
 */
"use strict";

const { sampleSplineCmd } = require("./spline.js");

/**
 * @returns {((vertices:number[], holes?:number[], dim?:number)=>number[])|null}
 */
function loadEarcut() {
  try {
    const mod = require("earcut");
    const fn = typeof mod === "function" ? mod : mod.default || mod.earcut;
    return typeof fn === "function" ? fn : null;
  } catch (_) {
    return null;
  }
}

function loadPolygonClipping() {
  try {
    return require("polygon-clipping");
  } catch (_) {
    return null;
  }
}

/**
 * @param {number} cx
 * @param {number} cy
 * @param {number} x0
 * @param {number} y0
 * @param {number} x1
 * @param {number} y1
 * @param {boolean} cw
 * @param {number} [steps]
 */
function sampleArc(cx, cy, x0, y0, x1, y1, cw, steps) {
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  let a1 = Math.atan2(y1 - cy, x1 - cx);
  const r = Math.hypot(x0 - cx, y0 - cy);
  if (!(r > 1e-15)) return [{ x: x1, y: y1 }];
  let d = a1 - a0;
  if (cw) {
    while (d > 0) d -= Math.PI * 2;
    if (d === 0) d = -Math.PI * 2;
  } else {
    while (d < 0) d += Math.PI * 2;
    if (d === 0) d = Math.PI * 2;
  }
  // 弧采样：大弧更密；小弧不必强行 ≥16（铜皮上万微弧时点数会爆）
  const n = Math.max(
    4,
    steps || Math.ceil((Math.abs(d) / Math.PI) * 24)
  );
  const out = [];
  for (let i = 1; i <= n; i++) {
    const a = a0 + (d * i) / n;
    out.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
  }
  return out;
}

function sampleQuad(x0, y0, c1x, c1y, x1, y1, steps) {
  const out = [];
  const n = Math.max(1, steps | 0);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push({
      x: u * u * x0 + 2 * u * t * c1x + t * t * x1,
      y: u * u * y0 + 2 * u * t * c1y + t * t * y1,
    });
  }
  return out;
}

function sampleCubic(x0, y0, c1x, c1y, c2x, c2y, x1, y1, steps) {
  const out = [];
  const n = Math.max(1, steps | 0);
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    const u = 1 - t;
    out.push({
      x:
        u * u * u * x0 +
        3 * u * u * t * c1x +
        3 * u * t * t * c2x +
        t * t * t * x1,
      y:
        u * u * u * y0 +
        3 * u * u * t * c1y +
        3 * u * t * t * c2y +
        t * t * t * y1,
    });
  }
  return out;
}

/**
 * GDI 风格：按弦高（flatness）递归细分二次贝塞尔，直至偏差 ≤ flatnessMm。
 * @returns {{x:number,y:number}[]} 不含起点、含终点
 */
function sampleQuadFlatness(x0, y0, c1x, c1y, x1, y1, flatnessMm, depth) {
  const out = [];
  const tol = flatnessMm > 0 ? flatnessMm : 0;
  function rec(ax, ay, bx, by, cx, cy, d) {
    // 控制点到弦 (a→c) 的距离
    const dx = cx - ax;
    const dy = cy - ay;
    const len2 = dx * dx + dy * dy;
    let dist;
    if (len2 < 1e-24) dist = Math.hypot(bx - ax, by - ay);
    else {
      const t = ((bx - ax) * dx + (by - ay) * dy) / len2;
      const px = ax + t * dx;
      const py = ay + t * dy;
      dist = Math.hypot(bx - px, by - py);
    }
    if (dist <= tol || d >= 12) {
      out.push({ x: cx, y: cy });
      return;
    }
    // de Casteljau split
    const abx = (ax + bx) / 2;
    const aby = (ay + by) / 2;
    const bcx = (bx + cx) / 2;
    const bcy = (by + cy) / 2;
    const mx = (abx + bcx) / 2;
    const my = (aby + bcy) / 2;
    rec(ax, ay, abx, aby, mx, my, d + 1);
    rec(mx, my, bcx, bcy, cx, cy, d + 1);
  }
  rec(x0, y0, c1x, c1y, x1, y1, depth || 0);
  return out;
}

function sampleCubicFlatness(x0, y0, c1x, c1y, c2x, c2y, x1, y1, flatnessMm, depth) {
  // 降阶：用两点弦高近似（取两控制点的最大偏距）
  const out = [];
  const tol = flatnessMm > 0 ? flatnessMm : 0;
  function rec(ax, ay, p1x, p1y, p2x, p2y, cx, cy, d) {
    const dx = cx - ax;
    const dy = cy - ay;
    const len2 = dx * dx + dy * dy;
    function distToChord(px, py) {
      if (len2 < 1e-24) return Math.hypot(px - ax, py - ay);
      const t = ((px - ax) * dx + (py - ay) * dy) / len2;
      return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
    }
    const dist = Math.max(distToChord(p1x, p1y), distToChord(p2x, p2y));
    if (dist <= tol || d >= 12) {
      out.push({ x: cx, y: cy });
      return;
    }
    const abx = (ax + p1x) / 2;
    const aby = (ay + p1y) / 2;
    const bcx = (p1x + p2x) / 2;
    const bcy = (p1y + p2y) / 2;
    const cdx = (p2x + cx) / 2;
    const cdy = (p2y + cy) / 2;
    const abcx = (abx + bcx) / 2;
    const abcy = (aby + bcy) / 2;
    const bcdx = (bcx + cdx) / 2;
    const bcdy = (bcy + cdy) / 2;
    const mx = (abcx + bcdx) / 2;
    const my = (abcy + bcdy) / 2;
    rec(ax, ay, abx, aby, abcx, abcy, mx, my, d + 1);
    rec(mx, my, bcdx, bcdy, cdx, cdy, cx, cy, d + 1);
  }
  rec(x0, y0, c1x, c1y, c2x, c2y, x1, y1, depth || 0);
  return out;
}

/**
 * 按弦长估贝塞尔步数。AD001 金标 Overlay TTF G36 边长众数 ≈0.00145mm。
 * @param {number} approxLenMm
 * @param {number} maxChordMm
 * @param {number} minSteps
 * @param {number} maxSteps
 */
function stepsForChord(approxLenMm, maxChordMm, minSteps, maxSteps) {
  if (!(maxChordMm > 0) || !(approxLenMm > 0)) return minSteps;
  return Math.max(
    minSteps,
    Math.min(maxSteps, Math.ceil(approxLenMm / maxChordMm))
  );
}

/**
 * 轮廓命令 → 折线点（不闭合重复首点）。
 * @param {object[]} cmds  {t:'L'|'A'|'B2'|'B3'|'S', ...}
 * @param {{maxChordMm?: number, maxSteps?: number}} [opts]
 *   贝塞尔最大弦长（mm）；TTF 用金标边长众数 0.00145，且需抬高 maxSteps 以免被 128 截断
 * @returns {{x:number,y:number}[]}
 */
function cmdsToRing(cmds, opts) {
  const maxChord =
    opts && typeof opts.maxChordMm === "number" && opts.maxChordMm > 0
      ? opts.maxChordMm
      : 0;
  const maxFlatness =
    opts && typeof opts.maxFlatnessMm === "number" && opts.maxFlatnessMm > 0
      ? opts.maxFlatnessMm
      : 0;
  const maxStepsCap =
    opts && typeof opts.maxSteps === "number" && opts.maxSteps > 0
      ? opts.maxSteps
      : 192;
  /** @type {{x:number,y:number}[]} */
  const pts = [];
  let curX = 0;
  let curY = 0;
  let has = false;

  function push(x, y) {
    if (pts.length) {
      const last = pts[pts.length - 1];
      if (Math.abs(last.x - x) < 1e-12 && Math.abs(last.y - y) < 1e-12) return;
    }
    pts.push({ x, y });
    curX = x;
    curY = y;
    has = true;
  }

  for (const c of cmds || []) {
    if (c.t === "L") {
      push(c.x, c.y);
    } else if (c.t === "A" && has) {
      for (const p of sampleArc(c.cx, c.cy, curX, curY, c.x, c.y, !!c.cw, 24)) {
        push(p.x, p.y);
      }
    } else if (c.t === "B2" && has) {
      if (maxFlatness > 0) {
        for (const p of sampleQuadFlatness(
          curX,
          curY,
          c.c1x,
          c.c1y,
          c.x,
          c.y,
          maxFlatness
        )) {
          push(p.x, p.y);
        }
      } else {
        const approx =
          Math.hypot(c.c1x - curX, c.c1y - curY) +
          Math.hypot(c.x - c.c1x, c.y - c.c1y);
        const n = stepsForChord(approx, maxChord, 8, maxStepsCap);
        for (const p of sampleQuad(curX, curY, c.c1x, c.c1y, c.x, c.y, n)) {
          push(p.x, p.y);
        }
      }
    } else if (c.t === "B3" && has) {
      if (maxFlatness > 0) {
        for (const p of sampleCubicFlatness(
          curX,
          curY,
          c.c1x,
          c.c1y,
          c.c2x,
          c.c2y,
          c.x,
          c.y,
          maxFlatness
        )) {
          push(p.x, p.y);
        }
      } else {
        const approx =
          Math.hypot(c.c1x - curX, c.c1y - curY) +
          Math.hypot(c.c2x - c.c1x, c.c2y - c.c1y) +
          Math.hypot(c.x - c.c2x, c.y - c.c2y);
        const n = stepsForChord(approx, maxChord, 12, maxStepsCap);
        for (const p of sampleCubic(
          curX,
          curY,
          c.c1x,
          c.c1y,
          c.c2x,
          c.c2y,
          c.x,
          c.y,
          n
        )) {
          push(p.x, p.y);
        }
      }
    } else if (c.t === "S" && has) {
      for (const p of sampleSplineCmd(curX, curY, c)) {
        push(p.x, p.y);
      }
    }
  }

  if (pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12) pts.pop();
  }
  return pts;
}

/**
 * @param {{x:number,y:number}[]} pts
 */
function signedArea(pts) {
  let a = 0;
  const n = pts.length;
  if (n < 3) return 0;
  for (let i = 0; i < n; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

function pointInPoly(x, y, poly, edges) {
  let inside = false;
  const count = edges ? edges.length : poly.length;
  for (let k = 0; k < count; k++) {
    const j = edges ? edges[k] : k;
    const i = (j + 1) % poly.length;
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi + 0.0) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/** @param {{x:number,y:number}[]} pts */
function toPcRing(pts) {
  const r = pts.map((p) => [p.x, p.y]);
  if (
    r.length &&
    (r[0][0] !== r[r.length - 1][0] || r[0][1] !== r[r.length - 1][1])
  ) {
    r.push([r[0][0], r[0][1]]);
  }
  return r;
}

/** @param {number[][]} ring */
function fromPcRing(ring) {
  /** @type {{x:number,y:number}[]} */
  const pts = [];
  for (const xy of ring || []) {
    if (!xy || xy.length < 2) continue;
    const x = xy[0];
    const y = xy[1];
    if (pts.length) {
      const last = pts[pts.length - 1];
      if (Math.abs(last.x - x) < 1e-12 && Math.abs(last.y - y) < 1e-12) continue;
    }
    pts.push({ x, y });
  }
  if (pts.length >= 2) {
    const a = pts[0];
    const b = pts[pts.length - 1];
    if (Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12) pts.pop();
  }
  return pts;
}

/**
 * hole ∩ outer → 若干环（仅保留落在外环内的挖孔区域）。
 * 孔完全在内时原样保留（不走 clipper，避免同心圆等被裁出细缝）。
 * @param {{x:number,y:number}[]} outer
 * @param {{x:number,y:number}[]} hole
 * @returns {{x:number,y:number}[][]}
 */
function clipHoleToOuter(outer, hole, outerBox) {
  if (hole.length < 3) return [];

  const ob = outerBox || ringBBox(outer);
  const hb = ringBBox(hole);
  // 孔 bbox 与外环完全分离 → 丢弃
  if (!bboxOverlaps(ob, hb, 1e-9)) return [];

  let allIn = true;
  let anyIn = false;
  for (const p of hole) {
    const inside = pointInPoly(p.x, p.y, outer);
    if (inside) anyIn = true;
    else allIn = false;
  }
  if (allIn) {
    // 孔完全在内：直接用，避免 polygon-clipping 数值缝
    return [hole];
  }
  if (!anyIn) {
    // 顶点全在外：若外环顶点也不在孔内，且 bbox 只是擦边，再走 clipper；
    // 多数 transient 孔 bbox 不相交已在上面返回
    let anyOuterInHole = false;
    for (const p of outer) {
      if (p.x < hb.minX || p.x > hb.maxX || p.y < hb.minY || p.y > hb.maxY) continue;
      if (pointInPoly(p.x, p.y, hole)) {
        anyOuterInHole = true;
        break;
      }
    }
    if (!anyOuterInHole) return [];
  }

  const pc = loadPolygonClipping();
  if (!pc || typeof pc.intersection !== "function") {
    // 无裁剪库：相交/在外一律丢弃（偏保守，禁止越界 clear）
    return [];
  }

  let inter;
  try {
    inter = pc.intersection([toPcRing(outer)], [toPcRing(hole)]);
  } catch (_) {
    return [];
  }
  if (!inter || !inter.length) return [];

  /** @type {{x:number,y:number}[][]} */
  const out = [];
  for (const poly of inter) {
    if (!poly || !poly[0]) continue;
    const ring = fromPcRing(poly[0]);
    if (ring.length >= 3 && Math.abs(signedArea(ring)) > 1e-18) {
      out.push(ring);
    }
  }
  return out;
}

/**
 * 规范化挖孔列表：丢弃外环外的孔；压边/部分相交的孔裁成交集。
 * @param {{x:number,y:number}[]} outer
 * @param {{x:number,y:number}[][]} holes
 * @returns {{x:number,y:number}[][]}
 */
function sanitizeHoles(outer, holes) {
  if (!outer || outer.length < 3) return [];
  const outerBox = ringBBox(outer);
  /** @type {{x:number,y:number}[][]} */
  const out = [];
  for (const h of holes || []) {
    if (!h || h.length < 3) continue;
    if (Math.abs(signedArea(h)) <= 1e-18) continue;
    const clipped = clipHoleToOuter(outer, h, outerBox);
    for (const c of clipped) {
      if (c.length >= 3 && Math.abs(signedArea(c)) > 1e-18) out.push(c);
    }
  }
  return unionHoles(out);
}

/** @param {{x:number,y:number}[]} ring */
function ringBBox(ring) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of ring) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, minY, maxX, maxY };
}

/** @param {{minX:number,minY:number,maxX:number,maxY:number}} a */
function bboxOverlaps(a, b, pad) {
  const e = pad || 0;
  return !(
    a.maxX + e < b.minX ||
    b.maxX + e < a.minX ||
    a.maxY + e < b.minY ||
    b.maxY + e < a.minY
  );
}

/**
 * 将 bbox 相交的孔归到同一簇（并查集）。互不重叠的孔无需 clipper union。
 * @param {{minX:number,minY:number,maxX:number,maxY:number}[]} boxes
 * @returns {number[][]} 每簇的下标列表
 */
function overlapClusters(boxes) {
  const n = boxes.length;
  const parent = new Array(n);
  for (let i = 0; i < n; i++) parent[i] = i;
  function find(i) {
    let p = i;
    while (parent[p] !== p) p = parent[p];
    let x = i;
    while (parent[x] !== p) {
      const nxt = parent[x];
      parent[x] = p;
      x = nxt;
    }
    return p;
  }
  function uni(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  }
  // O(n²) bbox；n≈8k 时约 3e7 次比较，远小于串行 polygon-clipping
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (bboxOverlaps(boxes[i], boxes[j], 1e-9)) uni(i, j);
    }
  }
  /** @type {Map<number, number[]>} */
  const map = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    let list = map.get(r);
    if (!list) {
      list = [];
      map.set(r, list);
    }
    list.push(i);
  }
  return [...map.values()];
}

/**
 * 孔与孔重叠时合并为并集，避免 cut-in / even-odd 在重叠区「负负得正」。
 * 互不重叠（bbox）的孔直接保留，避免对上千 transient/via 孔做 O(n) 串行 clipper。
 * @param {{x:number,y:number}[][]} holes
 * @returns {{x:number,y:number}[][]}
 */
function unionHoles(holes) {
  if (!holes || holes.length <= 1) return holes || [];
  const pc = loadPolygonClipping();
  if (!pc || typeof pc.union !== "function") return holes;

  const boxes = holes.map(ringBBox);
  const clusters = overlapClusters(boxes);

  /** @type {{x:number,y:number}[][]} */
  const out = [];
  try {
    for (const idxs of clusters) {
      if (idxs.length === 1) {
        out.push(holes[idxs[0]]);
        continue;
      }
      // 同簇一次性 union（比逐个累加快得多）
      const geoms = idxs.map((i) => [toPcRing(holes[i])]);
      const acc = pc.union(...geoms);
      if (!acc || !acc.length) {
        for (const i of idxs) out.push(holes[i]);
        continue;
      }
      for (const poly of acc) {
        if (!poly || !poly[0]) continue;
        const ring = fromPcRing(poly[0]);
        if (ring.length >= 3 && Math.abs(signedArea(ring)) > 1e-18) out.push(ring);
      }
    }
    return out.length ? out : holes;
  } catch (_) {
    return holes;
  }
}

/** @param {{x:number,y:number}[]} pts */
function dedupeConsecutive(pts) {
  /** @type {{x:number,y:number}[]} */
  const out = [];
  for (const p of pts) {
    if (!out.length) {
      out.push(p);
      continue;
    }
    const last = out[out.length - 1];
    if (Math.abs(last.x - p.x) < 1e-12 && Math.abs(last.y - p.y) < 1e-12) continue;
    out.push(p);
  }
  if (out.length >= 2) {
    const a = out[0];
    const b = out[out.length - 1];
    if (Math.abs(a.x - b.x) < 1e-12 && Math.abs(a.y - b.y) < 1e-12) out.pop();
  }
  return out;
}

/**
 * 保证环绕向：ccw=true → 面积≥0。
 * @param {{x:number,y:number}[]} ring
 * @param {boolean} ccw
 */
function ensureWinding(ring, ccw) {
  const a = signedArea(ring);
  if (ccw && a < 0) return ring.slice().reverse();
  if (!ccw && a > 0) return ring.slice().reverse();
  return ring;
}

function dist2(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

const RAY_EPS = 1e-9;

// 沿环的原始边序分治。每个节点覆盖连续边的包围盒，查询只剔除投影
// 不可能相交的子树。按原序访问保证共顶点、重合桥的等距命中顺序不变。
function edgeIndex(ring, begin = 0, end = ring.length) {
  if (end - begin === 1) {
    const a = ring[begin], b = ring[end % ring.length];
    // 求交允许 u 在 [-eps, 1+eps]，投影包围盒也须包含延长的两端。
    const pad = (1 + RAY_EPS + Number.EPSILON) - 1;
    const dx = Math.abs(b.x - a.x) * pad, dy = Math.abs(b.y - a.y) * pad;
    return {
      x0: Math.min(a.x, b.x) - dx, x1: Math.max(a.x, b.x) + dx,
      y0: Math.min(a.y, b.y) - dy, y1: Math.max(a.y, b.y) + dy, begin,
    };
  }
  const mid = Math.floor((begin + end) / 2);
  const left = edgeIndex(ring, begin, mid), right = edgeIndex(ring, mid, end);
  return {
    x0: Math.min(left.x0, right.x0), x1: Math.max(left.x1, right.x1),
    y0: Math.min(left.y0, right.y0), y1: Math.max(left.y1, right.y1), left, right,
  };
}

function scanEdges(node, horizontal, value, edges = []) {
  if (horizontal ? value < node.y0 || value > node.y1 : value < node.x0 || value > node.x1)
    return edges;
  if (!node.left) edges.push(node.begin);
  else {
    scanEdges(node.left, horizontal, value, edges);
    scanEdges(node.right, horizontal, value, edges);
  }
  return edges;
}

/**
 * 射线与多边形边求交：o + t*d 与边 a→b，t>eps, u∈[0,1]。
 * @returns {{x:number,y:number,edge:number,t:number}|null}
 */
function raycastPoly(poly, ox, oy, dx, dy, edges) {
  const n = poly.length;
  let bestT = Infinity;
  /** @type {{x:number,y:number,edge:number,t:number}|null} */
  let best = null;
  const eps = RAY_EPS;
  const count = edges ? edges.length : n;
  for (let k = 0; k < count; k++) {
    const i = edges ? edges[k] : k;
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const det = dx * ey - dy * ex;
    if (Math.abs(det) < 1e-15) continue;
    const sx = a.x - ox;
    const sy = a.y - oy;
    const t = (sx * ey - sy * ex) / det;
    const u = (sx * dy - sy * dx) / det;
    if (t > eps && u >= -eps && u <= 1 + eps && t < bestT) {
      bestT = t;
      const uu = Math.max(0, Math.min(1, u));
      best = {
        x: a.x + ex * uu,
        y: a.y + ey * uu,
        edge: i,
        t,
      };
    }
  }
  return best;
}

/**
 * 在边 edge 上插入点 p，返回新环（不闭合重复）。
 * @param {{x:number,y:number}[]} ring
 * @param {number} edge
 * @param {{x:number,y:number}} p
 */
function insertOnEdge(ring, edge, p) {
  const out = ring.slice();
  const a = out[edge];
  const b = out[(edge + 1) % out.length];
  if (Math.abs(a.x - p.x) < 1e-12 && Math.abs(a.y - p.y) < 1e-12) return { ring: out, index: edge };
  if (Math.abs(b.x - p.x) < 1e-12 && Math.abs(b.y - p.y) < 1e-12)
    return { ring: out, index: (edge + 1) % out.length };
  out.splice(edge + 1, 0, { x: p.x, y: p.y });
  return { ring: out, index: edge + 1 };
}

/**
 * Gerber 规范 cut-in：仅水平/垂直桥接，往返两段完全重合（Ucamco 4.10.3 / 4.10.4.7）。
 * 外环 CCW + 孔 CW；单轮廓 dark G36，不依赖 %LPC*%（部分在线查看器忽略 polarity）。
 * @param {{x:number,y:number}[]} outer
 * @param {{x:number,y:number}[][]} holes
 * @returns {{x:number,y:number}[]|null}
 */
function ringsToCutIn(outer, holes) {
  if (!outer || outer.length < 3) return null;
  let result = ensureWinding(
    outer.map((p) => ({ x: p.x, y: p.y })),
    true
  );
  /** @type {{x:number,y:number}[][]} */
  const pending = (holes || [])
    .filter((h) => h && h.length >= 3)
    .map((h) => ensureWinding(h.map((p) => ({ x: p.x, y: p.y })), false));

  const dirs = [
    { dx: -1, dy: 0 },
    { dx: 1, dy: 0 },
    { dx: 0, dy: -1 },
    { dx: 0, dy: 1 },
  ];

  const holeIndices = pending.map(h => edgeIndex(h));
  while (pending.length) {
    // 每接入一孔都生成一条新环，旧环的边号不能复用。
    const index = edgeIndex(result);
    let best = null;
    let bestH = 0;
    for (let h = 0; h < pending.length; h++) {
      const hole = pending[h];
      for (let j = 0; j < hole.length; j++) {
        const hj = hole[j];
        const horizontal = scanEdges(index, true, hj.y);
        const vertical = scanEdges(index, false, hj.x);
        for (const d of dirs) {
          const hit = raycastPoly(result, hj.x, hj.y, d.dx, d.dy, d.dx ? horizontal : vertical);
          if (!hit || !(hit.t > 1e-6) || (best && hit.t >= best.t)) continue;
          const mx = (hj.x + hit.x) / 2;
          const my = (hj.y + hit.y) / 2;
          if (!pointInPoly(mx, my, result, scanEdges(index, true, my))) continue;
          if (pointInPoly(mx, my, hole, scanEdges(holeIndices[h], true, my))) continue;
          // 水平或垂直
          if (
            Math.abs(hj.x - hit.x) > 1e-9 &&
            Math.abs(hj.y - hit.y) > 1e-9
          ) {
            continue;
          }
          if (!best || hit.t < best.t) {
            best = { hit, j, t: hit.t, hx: hj.x, hy: hj.y };
            bestH = h;
          }
        }
      }
    }
    if (!best) return null;

    holeIndices.splice(bestH, 1);
    const hole = pending.splice(bestH, 1)[0];
    const { ring: withHit, index: oi } = insertOnEdge(
      result,
      best.hit.edge,
      best.hit
    );
    // 桥接点用同一坐标对象，保证往返完全重合
    const bridge = { x: withHit[oi].x, y: withHit[oi].y };
    withHit[oi] = bridge;
    const holePt = { x: best.hx, y: best.hy };
    let hj = best.j;
    // 对齐到孔上最近点（数值）
    for (let j = 0; j < hole.length; j++) {
      if (
        Math.abs(hole[j].x - holePt.x) < 1e-12 &&
        Math.abs(hole[j].y - holePt.y) < 1e-12
      ) {
        hj = j;
        hole[j] = holePt;
        break;
      }
    }

    const outerRot = withHit.slice(oi).concat(withHit.slice(0, oi));
    const holeRot = hole.slice(hj).concat(hole.slice(0, hj));
    /** @type {{x:number,y:number}[]} */
    const joined = [];
    joined.push(bridge);
    for (let k = 0; k < holeRot.length; k++) joined.push(holeRot[k]);
    joined.push(holePt); // 闭合孔
    joined.push(bridge); // 沿 cut-in 返回（与去程重合）
    for (let k = 1; k < outerRot.length; k++) joined.push(outerRot[k]);
    joined.push(bridge); // 闭合外环
    result = dedupeConsecutive(joined);
    // 不要把 bridge 去重掉往返——dedupeConsecutive 只去连续重复
    if (result.length < 3) return null;
  }
  return result;
}

/**
 * KiCad Fracture：按孔的最左点排序，向左射线接入已连接的轮廓。
 * 尚未连接的孔都在桥线右侧。往返边使用同一对端点，桥不改变填充面积。
 * @param {{x:number,y:number}[]} outer
 * @param {{x:number,y:number}[][]} holes 已规范化、互不重叠的内孔
 * @returns {{x:number,y:number}[]|null} 无法用左向桥接入时返回 null
 */
function ringsToLeftCutIn(outer, holes) {
  let ring = ensureWinding(outer.slice(), true);
  const pending = holes.map((points) => {
    const hole = ensureWinding(points.slice(), false);
    const first = hole.reduce((left, point, i) => {
      const current = hole[left];
      return point.x < current.x || (point.x === current.x && point.y < current.y)
        ? i : left;
    }, 0);
    return { hole, first, point: hole[first] };
  });
  pending.sort((a, b) => a.point.x - b.point.x || a.point.y - b.point.y);
  for (const { hole, first, point } of pending) {
    const hit = raycastPoly(ring, point.x, point.y, -1, 0);
    if (!hit) return null;
    const joined = insertOnEdge(ring, hit.edge, hit);
    const bridge = joined.ring[joined.index];
    ring = [
      ...joined.ring.slice(0, joined.index + 1),
      ...hole.slice(first),
      ...hole.slice(0, first),
      point,
      bridge,
      ...joined.ring.slice(joined.index + 1),
    ];
  }
  return ring;
}

/**
 * 外环+孔 → 单条 keyhole 轮廓（任意角度桥接，仅作回退）。
 * @param {{x:number,y:number}[]} outer
 * @param {{x:number,y:number}[][]} holes
 * @returns {{x:number,y:number}[]|null}
 */
function ringsToKeyhole(outer, holes) {
  if (!outer || outer.length < 3) return null;
  let result = ensureWinding(outer.slice(), true);
  /** @type {{x:number,y:number}[][]} */
  const pending = (holes || [])
    .filter((h) => h && h.length >= 3)
    .map((h) => ensureWinding(h.slice(), false));

  while (pending.length) {
    let bestH = 0;
    let bestI = 0;
    let bestJ = 0;
    let bestD = Infinity;
    for (let h = 0; h < pending.length; h++) {
      const hole = pending[h];
      for (let i = 0; i < result.length; i++) {
        for (let j = 0; j < hole.length; j++) {
          const d = dist2(result[i], hole[j]);
          if (d < bestD) {
            bestD = d;
            bestH = h;
            bestI = i;
            bestJ = j;
          }
        }
      }
    }
    const hole = pending.splice(bestH, 1)[0];
    const outerRot = result.slice(bestI).concat(result.slice(0, bestI));
    const holeRot = hole.slice(bestJ).concat(hole.slice(0, bestJ));
    /** @type {{x:number,y:number}[]} */
    const joined = [];
    for (let k = 0; k < outerRot.length; k++) joined.push(outerRot[k]);
    joined.push(outerRot[0]);
    for (let k = 0; k < holeRot.length; k++) joined.push(holeRot[k]);
    joined.push(holeRot[0]);
    joined.push(outerRot[0]);
    result = dedupeConsecutive(joined);
    if (result.length < 3) return null;
  }
  return result;
}

/**
 * 已 sanitize 的外环+孔 → 三角形（每项 3 点）。
 * @param {{x:number,y:number}[]} outer
 * @param {{x:number,y:number}[][]} holes
 */
function triangulateRings(outer, holes) {
  const earcut = loadEarcut();
  if (!earcut || !outer || outer.length < 3) return [];

  const vertices = [];
  const holeIndices = [];
  for (const p of outer) vertices.push(p.x, p.y);
  for (const h of holes || []) {
    if (!h || h.length < 3) continue;
    holeIndices.push(vertices.length / 2);
    for (const p of h) vertices.push(p.x, p.y);
  }
  let idx;
  try {
    idx = earcut(
      vertices,
      holeIndices.length ? holeIndices : undefined,
      2
    );
  } catch (_) {
    return [];
  }
  /** @type {{x:number,y:number}[][]} */
  const tris = [];
  for (let i = 0; i + 2 < idx.length; i += 3) {
    const a = idx[i] * 2;
    const b = idx[i + 1] * 2;
    const c = idx[i + 2] * 2;
    tris.push([
      { x: vertices[a], y: vertices[a + 1] },
      { x: vertices[b], y: vertices[b + 1] },
      { x: vertices[c], y: vertices[c + 1] },
    ]);
  }
  return tris;
}

/**
 * @param {{x:number,y:number}[]} outer
 * @param {{x:number,y:number}[][]} holes
 * @returns {{x:number,y:number}[][]} 三角形点列（每项 3 点）
 */
function triangulate(outer, holes) {
  if (!outer || outer.length < 3) return [];
  return triangulateRings(outer, sanitizeHoles(outer, holes));
}

/** 孔数超过此值时跳过 O(n²) cut-in，改 earcut 三角化（仍为 dark，无 LPC）。
 *  8→32：KiCad Mask zone 常 9–20 孔（0519=13）；earcut 碎三角 vs 金标单块 G36。 */
const CUTIN_HOLE_LIMIT = 32;

/**
 * 带孔填充 → 单条 dark 轮廓（优先 H/V cut-in）。
 *
 * 为什么少孔不用 %LPC*%：
 * onlinegerberviewer 等基于 tracespace 的查看器会解析 LP，但 plot 区域时不应用
 * clear polarity，导致挖空消失。Gerber 规范 cut-in（4.10.4.7）不依赖 polarity。
 *
 * 铜皮多孔请走 appendRegionLpc（直接 %LPC*%），禁止在此 earcut 海量三角。
 *
 * @param {(cmds:object[], clear?:boolean)=>void} drawContour
 * @param {object[]} outerCmds
 * @param {object[][]} holeCmdsList
 * @param {unknown} [_nativePoly] 保留参数兼容旧调用，忽略
 * @param {(contours:object[][])=>void} [drawClearContours] 多孔时一次 CLEAR 多轮廓
 * @returns {boolean}
 */
/** 超过此孔数时跳过逐顶点 sanitize / cut-in / earcut，直接 LPC */
const TRUST_HOLES_FROM = 32;
/** earcut 仅用于中等孔数（TTF 字等）；再高直接 LPC */
const EARCUT_HOLE_LIMIT = 64;

function fillWithHolesNoLpc(
  drawContour,
  outerCmds,
  holeCmdsList,
  _nativePoly,
  drawClearContours
) {
  // 超多孔（铜皮）：直接 LPC，避免 earcut 写出上万 dark 三角拖垮导出
  if ((holeCmdsList || []).length >= TRUST_HOLES_FROM) {
    if (!outerCmds || outerCmds.length < 2) return false;
    drawContour(outerCmds, false);
    if (typeof drawClearContours === "function") {
      drawClearContours(holeCmdsList);
    } else {
      for (const h of holeCmdsList) {
        if (h && h.length >= 2) drawContour(h, true);
      }
    }
    return true;
  }

  const outer = cmdsToRing(outerCmds);
  if (outer.length < 3) return false;

  const rawHoles = (holeCmdsList || [])
    .map((h) => cmdsToRing(h))
    .filter((h) => h.length >= 3);
  const holes = sanitizeHoles(outer, rawHoles);

  if (!holes.length) {
    drawContour(
      ensureWinding(outer, true).map((p) => ({ t: "L", x: p.x, y: p.y })),
      false
    );
    return true;
  }

  // 少孔：H/V cut-in（单轮廓，兼容忽略 LPC 的查看器）
  if (holes.length <= CUTIN_HOLE_LIMIT) {
    const cut =
      ringsToCutIn(outer, holes) || ringsToKeyhole(outer, holes);
    if (cut && cut.length >= 3) {
      drawContour(
        cut.map((p) => ({ t: "L", x: p.x, y: p.y })),
        false
      );
      return true;
    }
  }

  // 中等孔数：earcut → 仅 dark 三角（文件仍可控）
  if (holes.length <= EARCUT_HOLE_LIMIT) {
    const tris = triangulateRings(
      ensureWinding(outer, true),
      holes.map((h) => ensureWinding(h, true))
    );
    if (tris.length) {
      for (const tri of tris) {
        if (tri.length < 3) continue;
        drawContour(
          tri.map((p) => ({ t: "L", x: p.x, y: p.y })),
          false
        );
      }
      return true;
    }
  }

  // 多孔：规范 %LPC*%
  drawContour(
    ensureWinding(outer, true).map((p) => ({ t: "L", x: p.x, y: p.y })),
    false
  );
  const clearCmds = holes.map((h) =>
    ensureWinding(h, false).map((p) => ({ t: "L", x: p.x, y: p.y }))
  );
  if (typeof drawClearContours === "function") {
    drawClearContours(clearCmds);
  } else {
    for (const cmds of clearCmds) drawContour(cmds, true);
  }
  return true;
}

module.exports = {
  cmdsToRing,
  triangulate,
  triangulateRings,
  ringsToKeyhole,
  ringsToCutIn,
  ringsToLeftCutIn,
  sanitizeHoles,
  unionHoles,
  clipHoleToOuter,
  fillWithHolesNoLpc,
  loadEarcut,
  signedArea,
  pointInPoly,
  CUTIN_HOLE_LIMIT,
  EARCUT_HOLE_LIMIT,
  TRUST_HOLES_FROM,
};
