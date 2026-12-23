"use strict";

// 仅供独立的 AD 原生指令比对。无文件访问，不接收参考 Gerber。
// 常规出片不加载此模块。旧诊断工具和工程重开入口共享同一套逐笔校验。
function board(text) {
  const fields = new Map();
  for (const entry of text.split("|")) {
    const i = entry.indexOf("=");
    if (i <= 0) continue;
    const key = entry.slice(0, i);
    if (fields.has(key) && /^(?:ORIGIN[XY]|(?:KIND|V[XY]|C[XY]|R|SA|EA)\d+)$/.test(key))
      throw Error("重复板框字段 " + key);
    fields.set(key, entry.slice(i + 1).trim());
  }
  // 源 AU = 0.0001 mil。非法值和字段缺失不能默认为零，否则会掩盖首笔省轴。
  function au(key) {
    const m = /^(-?)(\d+)(?:\.(\d{1,4}))?mil$/i.exec(fields.get(key));
    if (!m) throw Error("缺失或非 AU 精度的字段 " + key);
    const value = (m[1] ? -1 : 1) * (Number(m[2]) * 10000 + Number((m[3] || "").padEnd(4, "0")));
    if (!Number.isInteger(value) || value < -2147483648 || value > 2147483647)
      throw Error("板框 AU 越界 " + key);
    return value;
  }
  const vertices = [];
  for (let i = 0; fields.has("VX" + i); i++) {
    const v = { x: au("VX" + i), y: au("VY" + i) };
    const kind = fields.get("KIND" + i);
    if (kind === "1") {
      v.i = au("CX" + i) - v.x;
      v.j = au("CY" + i) - v.y;
      v.r = au("R" + i);
      v.sa = Number(fields.get("SA" + i));
      v.ea = Number(fields.get("EA" + i));
      if (!fields.get("SA" + i) || !fields.get("EA" + i) ||
          !Number.isFinite(v.sa + v.ea) || v.r <= 0) throw Error("不完整的弧 " + i);
    } else if (kind !== "0") throw Error("未知顶点类型 " + kind);
    vertices.push(v);
  }
  if (vertices.length < 2 || vertices.length !== [...fields.keys()].filter(k => /^VX\d+$/.test(k)).length)
    throw Error("板框顶点缺失或不连续");
  return { ox: au("ORIGINX"), oy: au("ORIGINY"), vertices };
}

// 轴向端点可直接用整数 AU 验证。
function cardinalMode(p) {
  const dirs = [[p.r, 0], [0, p.r], [-p.r, 0], [0, -p.r]];
  const atEntry = angle => {
    const d = dirs[((angle % 360 + 360) % 360) / 90];
    return !!d && d[0] === -p.i && d[1] === -p.j;
  };
  return atEntry(p.sa) === atEntry(p.ea) ? null : atEntry(p.sa) ? 3 : 2;
}

// 顶点、圆心、半径各写入整数 AU。按各字段小于一格的量化区间
// 反推极角端点，两端同时相容或同时不相容时不推断旋向。
function arcMode(p) {
  const atEntry = angle => {
    const t = angle * Math.PI / 180;
    const fits = (delta, component) =>
      Math.abs(delta + p.r * component) < 2 + Math.abs(component);
    return fits(p.i, Math.cos(t)) && fits(p.j, Math.sin(t));
  };
  const sa = atEntry(p.sa), ea = atEntry(p.ea);
  return sa === ea ? null : sa ? 3 : 2;
}

// 与导入侧 auToMmTrack 相同。半格先从双精度毫米直接格式化，
// 其余值用有理数取 X45，随后单精度毫米再输出到五位小数。
function trackTicks(au) {
  const magnitude = Math.abs(au);
  const mm = magnitude % 500 === 250
    ? Number((magnitude * 0.0254 / 10000).toFixed(5))
    : Math.floor((magnitude * 127 + 250) / 500) / 100000;
  return Math.sign(au) * Math.round(Math.fround(mm) * 100000);
}

function trace({ ox, oy, vertices }, direction = arcMode) {
  const moves = [];
  let x = 0, y = 0;
  function push(v, op, index, arc) {
    const m = { index, op, mode: arc ? direction(arc) : 1 };
    if (arc || v.x !== x) m.x = trackTicks(v.x - ox);
    if (arc || v.y !== y) m.y = trackTicks(v.y - oy);
    if (arc) { m.i = trackTicks(arc.i); m.j = trackTicks(arc.j); }
    moves.push(m);
    x = v.x;
    y = v.y;
  }
  // 模态坐标在图纸坐标系中比较。圆弧独立落笔，总是同时写出 X、Y 和 IJ。
  for (let i = 0; i + 1 < vertices.length; i++) {
    const p = vertices[i];
    const arc = p.i == null ? null : p;
    if (!i || arc) push(p, 2, i);
    push(vertices[i + 1], 1, i, arc);
  }
  return moves;
}

function exportedPath(text, slots = []) {
  const lines = text.split(/\r?\n/);
  const ops = [];
  let aperture, selected, ended = false, multiQuadrant = false, slotCount = 0;
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (!line) continue;
    if (ended) throw Error("M02 后存在指令");
    if (line === "%LPD*%" && lines[n + 1] === "G36*") {
      const slot = slots[slotCount++];
      if (!ops.length || !slot || slot.length < 4 || slot[0].x !== slot.at(-1).x ||
          slot[0].y !== slot.at(-1).y) throw Error("缺失或未闭合的独立挖槽");
      n++;
      for (const [i, p] of slot.entries()) {
        const m = /^G01X(-?\d+)Y(-?\d+)D0([12])\*$/.exec(lines[++n]);
        if (!m || +m[1] !== p.x || +m[2] !== p.y || +m[3] !== (i ? 1 : 2))
          throw Error("正式挖槽与源轮廓不符");
      }
      if (lines[++n] !== "G37*") throw Error("挖槽未结束");
      continue;
    }
    if (slotCount && line !== "M02*") throw Error("挖槽后存在未核验的指令");
    if (/^G04 /.test(line) || /^%IN[^*]*\*%$/.test(line) ||
        ["%MOMM*%", "%FSLAX36Y36*%", "%IPPOS*%"].includes(line)) continue;
    if (line === "G75*") { multiQuadrant = true; continue; }
    if (line === "M02*") { ended = true; continue; }
    const add = /^%ADD(\d+)C,(\d+\.\d+)\*%$/.exec(line);
    if (add && !aperture && Number(add[2]) > 0) { aperture = add; continue; }
    const tool = /^G54D(\d+)\*$/.exec(line);
    if (tool && tool[1] === aperture?.[1]) { selected = true; continue; }
    const m = /^G0([123])X(-?\d+)Y(-?\d+)(?:I(-?\d+)J(-?\d+))?D0([12])\*$/.exec(line);
    if (!m || !selected || (m[1] === "1") !== (m[4] == null)) throw Error("不支持的板框指令 " + line);
    if (m[1] !== "1" && !multiQuadrant) throw Error("圆弧缺少 G75");
    if ((ops.length === 0) !== (m[6] === "2") || (!ops.length && m[1] !== "1"))
      throw Error("仅支持单次起笔的外框");
    ops.push({ mode: +m[1], x: +m[2], y: +m[3], i: +m[4], j: +m[5] });
  }
  if (slotCount !== slots.length || !lines.includes("%MOMM*%") || !lines.includes("%FSLAX36Y36*%") || !ended ||
      ops.length < 2 || ops[0].x !== ops.at(-1).x || ops[0].y !== ops.at(-1).y)
    throw Error("需要完整闭合的公制 X36 外框");
  return { ops, width: aperture[2] };
}

// 每 AU 为 2.54 nm。要求正向量化到正式 X36 坐标完全相等，反向还原 AU 唯一。
// 圆弧按明确的 SA/EA 及圆心验证入口、旋向、IJ 和实际弧尾。若源表下一顶点
// 在弧后直线的终点，必须在正式外框里消费这条直线，不能把任意缺边解释成原生弧。
function reconcile(source, ops) {
  const nm = au => Math.sign(au) * Math.floor((Math.abs(au) * 127 + 25) / 50);
  const au = n => Math.round(n * 50 / 127);
  const at = (m, x, y) => m && m.x === nm(x) && m.y === nm(y);
  const vertices = [];
  let cursor = 0;
  for (const [index, p] of source.vertices.entries()) {
    if (!at(ops[cursor], p.x, p.y)) {
      if (!index || ops[cursor + 1]?.mode !== 1 || !at(ops[cursor + 1], p.x, p.y))
        throw Error("正式板框与源顶点不符 " + index);
      cursor++;
    }
    const v = { x: au(ops[cursor].x), y: au(ops[cursor].y) };
    vertices.push(v);
    if (p.i == null) continue;
    const mode = cardinalMode(p), arc = ops[++cursor];
    const end = mode === 3 ? p.ea : p.sa;
    const offset = [[p.r, 0], [0, p.r], [-p.r, 0], [0, -p.r]][((end % 360 + 360) % 360) / 90];
    if (!mode || !offset || !arc || arc.mode !== mode ||
        arc.i !== nm(p.i) || arc.j !== nm(p.j) ||
        !at(arc, p.x + p.i + offset[0], p.y + p.j + offset[1]))
      throw Error("不能精确核验轴向圆弧 " + index);
    Object.assign(v, { i: au(arc.i), j: au(arc.j), r: p.r, sa: p.sa, ea: p.ea });
  }
  if (cursor !== ops.length - 1 || vertices.at(-1).i != null)
    throw Error("存在未核验的正式边或末尾弧");
  return { ox: source.ox, oy: source.oy, vertices };
}

// 非轴向弧的极角端点可能不在整数 AU 上。先独立核对源 VX 的方向和圆心，
// 再逐笔验证导入器还原的边界与正式文件，不能对 X36 设置误差容限。
function verifyOutline(source, ops, points) {
  if (points.length < 2) throw Error("源外框不完整");
  const nm = mm => Math.sign(mm) * Math.round(Math.abs(mm) * 1e6);
  const arcs = source.vertices.filter(p => p.i != null);
  const modes = trace(source).filter(m => m.mode !== 1);
  let cursor = 0, arc = 0;
  for (let i = 0; i <= points.length; i++) {
    const p = points[i % points.length], prev = points[i - 1];
    const x = nm(p.xMm), y = nm(p.yMm);
    if (prev && !p.isArc && x === nm(prev.xMm) && y === nm(prev.yMm)) continue;
    const m = ops[cursor++];
    if (!m || m.x !== x || m.y !== y) throw Error("正式板框与还原端点不符 " + i);
    if (!prev || !p.isArc) {
      if (m.mode !== 1) throw Error("正式直线被替换");
      continue;
    }
    const a = arcs[arc], mode = modes[arc++]?.mode;
    const cx = nm(p.cxMm), cy = nm(p.cyMm);
    if (!a || mode !== m.mode || mode !== (p.clockwise ? 2 : 3) ||
        cx !== nm((a.x + a.i) / 10000 * 0.0254) || cy !== nm((a.y + a.j) / 10000 * 0.0254) ||
        cx !== nm(prev.xMm) + m.i || cy !== nm(prev.yMm) + m.j)
      throw Error("正式圆弧与源圆心或方向不符 " + i);
  }
  if (cursor !== ops.length || arc !== arcs.length) throw Error("存在未核验的边或弧");
}

// 挖槽沿用正式导入侧的相对原点网格。只接收能无损转换到 X45 的直线闭环。
function plotSlots(slots, ox, oy) {
  const tick = n => Math.sign(n) * Math.floor((Math.abs(n) * 127 + 250) / 500);
  const lines = [];
  for (const slot of slots) {
    lines.push("G36*");
    for (const [i, p] of slot.entries()) {
      if (p.x % 10 || p.y % 10) throw Error("挖槽未落在 X45 网格上");
      const prev = slot[i - 1];
      const x = prev?.x === p.x ? "" : "X" + (p.x / 10 - tick(ox));
      const y = prev?.y === p.y ? "" : "Y" + (p.y / 10 - tick(oy));
      lines.push(x + y + (i ? "D01*" : "D02*"));
    }
    lines.push("D02*", "G37*");
  }
  return lines;
}

// 输入仅含对应通路的源记录与正式出片，原生参考文件只由后续独立比较器读取。
function replay(source, exported, geometry) {
  const slots = geometry?.slots ?? [];
  const { ops, width } = exportedPath(exported, slots);
  if (geometry) verifyOutline(source, ops, geometry.points);
  const moves = geometry ? trace(source) : trace(reconcile(source, ops), cardinalMode);
  if (moves.some(m => m.mode == null)) throw Error("入口无法唯一确定圆弧旋向");
  const out = ["G04 COMPARISON ONLY - NOT FOR FABRICATION*", "%FSLAX45Y45*%", "%MOMM*%",
    "G01*", "G75*", "%ADD10C," + width + "*%", ...plotSlots(slots, source.ox, source.oy), "D10*"];
  for (const m of moves) {
    if (m.mode !== 1) out.push("G0" + m.mode + "*");
    const fields = [..."xyij"].map(k => k in m ? k.toUpperCase() + m[k] : "");
    out.push(fields.join("") + "D0" + m.op + "*");
    if (m.mode !== 1) out.push("G01*");
  }
  return out.concat("M02*", "").join("\n");
}

// 工程重开只允许逐笔可逆的轴向轮廓。源表提供顺序和重复顶点，
// 指令坐标取自已导出的工程轮廓。图纸原点必须与工程内整数 AU 一致。
function comparisonProfile(record, origin, exported) {
  const source = board(record);
  if (!origin || source.ox !== origin.x || source.oy !== origin.y)
    throw Error("工程与源板框的图纸原点不一致");
  return replay(source, exported);
}

module.exports = { comparisonProfile, board, trace, cardinalMode, arcMode, trackTicks, replay };
