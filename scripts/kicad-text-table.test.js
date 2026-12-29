"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");

const skip = !process.env.KICAD100_LITE_ROOT || !process.env.HQPCB_CLI;

// 逐路重新打开正式表，避免只覆盖扫描器而漏掉封装归属、变量展开或几何写入。
function checkBoth(t, body, check) {
  const dist = path.resolve(process.env.KICAD100_LITE_ROOT, "dist");
  const { convertKicadForGerber } = require(path.join(dist, "src/kicad/convert"));
  const { loadProject } = require(path.join(dist, "orm"));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kicad-text-table-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kicadPath = path.join(dir, "text.kicad_pcb");
  fs.writeFileSync(kicadPath, `(kicad_pcb (version 20241229) (generator pcbnew)
    (layers (0 "F.Cu" signal) (31 "B.Cu" signal) (37 "F.SilkS" user))
    ${body})`);
  for (const route of ["lite", "v5"]) {
    const hqpcbxPath = path.join(dir, route + ".hqpcbx");
    if (route === "lite") convertKicadForGerber({ kicadPath, hqpcbxPath, refillZones: false });
    else execFileSync(process.env.HQPCB_CLI, ["convert", kicadPath, hqpcbxPath, "--no-refill-zones"],
      { timeout: 60000, env: { ...process.env, QT_QPA_PLATFORM: "offscreen" } });
    check(loadProject(hqpcbxPath), route);
  }
}

test("裸 locked 是旧版锁定标记，引号内的 locked 是正文", { skip }, t => {
  checkBoth(t, `(footprint "Demo" (layer "F.Cu") (at 20 30)
      (fp_text reference locked "U9" (at 0 0) (layer "F.SilkS"))
      (fp_text value locked "ADC" (at 1 1) (layer "F.SilkS"))
      (fp_text user locked "\${REFERENCE}/\${VALUE}" (at 1 2) (layer "F.SilkS"))
      (fp_text user "locked" (at 1 3) (layer "F.SilkS")))
    (gr_text "locked" (at 9 10) (layer "F.SilkS"))
    (gr_text locked "locked" (at 10 12) (layer "F.SilkS"))`, (p, route) => {
    assert.deepEqual(p.rows("component_instance").map(c => [c.refdes, c.instance_name]), [["U9", "ADC"]], route);
    assert.deepEqual(p.rows("graphic_label").map(c => c.text).sort(),
      ["ADC", "U9", "U9/ADC", "locked", "locked", "locked"], route);
  });
});

function tableSegments(project) {
  const widths = new Map(project.rows("graphic_path").map(g => [g.id, +g.line_width_mm]));
  return project.rows("graphic_path_segment").map(s =>
    [+s.x1_mm, +s.y1_mm, +s.x2_mm, +s.y2_mm, widths.get(s.graphic_path_id)]);
}

test("表格边线随首格角度旋转，合并格无内部线，表头笔宽优先", { skip }, t => {
  const expected = [];
  const tables = [0, 90, 180, -90, 45].map((angle, index) => {
    // 用正向坐标变换构造源格及期望的有向线段，独立于导入器的角点排序。
    const radians = angle * Math.PI / 180;
    const cos = Math.cos(radians), sin = Math.sin(radians);
    const point = (x, y) => [20 * (index + 1) + x * cos + y * sin, 20 - x * sin + y * cos]
      .map(n => Math.round(n * 1e6) / 1e6);
    function cell(x, y, right, bottom, span) {
      const a = point(x, y), b = point(right, bottom);
      const shape = angle % 90 === 0 ? `(start ${a.join(" ")}) (end ${b.join(" ")})`
        : `(pts ${[a, point(right, y), b, point(x, bottom)].map(pt => "(xy " + pt.join(" ") + ")").join(" ")})`;
      return `(table_cell "" ${shape} (span ${span}) (angle ${angle}) (layer "F.SilkS"))`;
    }
    function line(x, y, u, v, width) {
      // KiCad 的 Y 轴向下，正式表采用 Y 轴向上的整数纳米坐标。
      const [x1, y1] = point(x, y), [x2, y2] = point(u, v);
      expected.push([x1, -y1, x2, -y2, width].map(n => Math.round(n * 1e6)));
    }
    // 首行横跨前两列。第三列的左边线在首行使用外框笔宽。
    line(6, 0, 6, 2, 0.2);
    line(3, 2, 3, 5, 0.1);
    line(6, 2, 6, 5, 0.1);
    line(6, 2, 0, 2, 0.2);
    line(9, 2, 6, 2, 0.2);
    line(0, 0, 9, 0, 0.2);
    line(9, 0, 9, 5, 0.2);
    line(9, 5, 0, 5, 0.2);
    line(0, 5, 0, 0, 0.2);
    return `(table (column_count 3) (layer "F.SilkS")
      (border (external yes) (header yes) (stroke (width 0.2) (type solid)))
      (separators (rows yes) (cols yes) (stroke (width 0.1) (type solid)))
      (column_widths 3 3 3) (row_heights 2 3)
      (cells ${cell(0, 0, 6, 2, "2 1")} ${cell(3, 0, 6, 2, "0 0")} ${cell(6, 0, 9, 2, "1 1")}
        ${cell(0, 2, 3, 5, "1 1")} ${cell(3, 2, 6, 5, "1 1")} ${cell(6, 2, 9, 5, "1 1")}))`;
  });
  checkBoth(t, tables.join("\n"), (p, route) => {
    assert.deepEqual(tableSegments(p).sort(), expected.sort(), route);
  });
});

test("关闭常规分隔线时，跨行表头仍沿合并格右侧和下沿绘制", { skip }, t => {
  checkBoth(t, `(table (column_count 2) (layer "F.SilkS")
    (border (external no) (header yes) (stroke (width 0.2) (type solid)))
    (separators (rows no) (cols no) (stroke (width 0.1) (type solid)))
    (column_widths 3 3) (row_heights 2 2 2)
    (cells
      (table_cell "" (start 1 1) (end 4 5) (span 1 2) (layer "F.SilkS"))
      (table_cell "" (start 4 1) (end 7 3) (span 1 1) (layer "F.SilkS"))
      (table_cell "" (start 1 3) (end 4 5) (span 0 0) (layer "F.SilkS"))
      (table_cell "" (start 4 3) (end 7 5) (span 1 1) (layer "F.SilkS"))
      (table_cell "" (start 1 5) (end 4 7) (span 1 1) (layer "F.SilkS"))
      (table_cell "" (start 4 5) (end 7 7) (span 1 1) (layer "F.SilkS"))))`, (p, route) => {
    const lines = tableSegments(p).map(line => line.map(x => x / 1e6));
    assert.deepEqual(lines.sort(), [[4, -1, 4, -5, 0.2], [4, -5, 1, -5, 0.2], [7, -3, 4, -3, 0.2]].sort(), route);
  });
});
