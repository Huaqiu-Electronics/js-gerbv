"use strict";

// 独立对照样例的 APR 表和实际出片表。只在回归时读原件，结果不参与生产量化。
const fs = require("node:fs");
const path = require("node:path");
const { Image } = require("../lib/backend/image.js");

const boards = process.argv[2] || path.resolve(__dirname,
  "../../PCB_V5/temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards");
const { plotGrid } = new Image({ unit: "mm", plotGridNm: 254 });
const split = { outer: new Map(), inner: new Map(), all: new Map() };
const films = { outer: 0, inner: 0 };
const numeric = /^\d+(?:\.\d+)?$/;

function scaled(text, factor) {
  if (!numeric.test(text)) throw Error("invalid axis " + text);
  const value = Number(text) * factor;
  if (Math.abs(value - Math.round(value)) > 1e-6) throw Error("extra decimal places " + text);
  return Math.round(value);
}

function record(group, input, expected) {
  if (!group.has(input)) group.set(input, new Map());
  const values = group.get(input);
  values.set(expected, (values.get(expected) || 0) + 1);
}

function census(id) {
  const dir = path.join(boards, id, "Gerber");
  const files = fs.readdirSync(dir);
  const tables = files.filter(name => /\.apr$/i.test(name));
  if (!tables.length) return;
  if (tables.length !== 1) throw Error("ambiguous APR " + id);
  const table = new Map();
  for (const line of fs.readFileSync(path.join(dir, tables[0]), "latin1").split(/\r?\n/)) {
    const row = line.trim().split(/\s+/);
    if (row.length < 7 || !/^D\d+$/.test(row[0]) || !row.slice(2, 4).every(v => numeric.test(v))) continue;
    table.set(row[0].slice(1), row.slice(2, 4).map(t => scaled(t, 1000)).sort((a, b) => a - b));
  }
  for (const file of files) {
    const group = /\.G[1-9]\d*$/.test(file) ? "inner" : /\.G[TB][LSOP]$/.test(file) ? "outer" : null;
    if (!group) continue;
    const data = fs.readFileSync(path.join(dir, file), "latin1");
    if (!data.includes("%MOIN") || !data.includes("%FSLAX25Y25*%")) continue;
    films[group]++;
    for (const [, code, x, y] of data.matchAll(/%ADD(\d+)[CRO],([\d.]+)(?:X([\d.]+))?\*%/g)) {
      if (!table.has(code)) continue;
      // 矩形与长圆的两轴独立比较，旋转不改变两轴长度的多重集。
      const dims = [x, y || x].map(t => scaled(t, 100000)).sort((a, b) => a - b);
      table.get(code).forEach((n, axis) => {
        record(split[group], n, dims[axis]);
        record(split.all, n, dims[axis]);
      });
    }
  }
}

function report(items) {
  const result = { unique: items.size, ambiguous: 0, axes: 0, previousMisses: 0,
    previousDimensions: 0, missed: 0, differences: [] };
  for (const [n, values] of items) {
    if (values.size !== 1) result.ambiguous++;
    const prior = Math.round((n / 1000 / 1000) * 1e5);
    const current = Math.round(plotGrid.length(n * 0.0000254) / 0.000254);
    if (!values.has(prior)) result.previousDimensions++;
    for (const [expected, count] of values) {
      result.axes += count;
      if (expected !== prior) result.previousMisses += count;
      if (expected === current) continue;
      result.missed += count;
      result.differences.push({ microInches: n, expected, current, count });
    }
  }
  return result;
}

const ids = fs.readdirSync(boards).filter(id => /^AD\d{4}$/.test(id)).sort();
for (const id of ids) census(id);
console.log(JSON.stringify({ boards: ids.length, films, outer: report(split.outer),
  inner: report(split.inner), all: report(split.all) }, null, 2));
