# js-gerbv

纯 JS 实现：从几何构建导出 **RS-274X / Excellon / PNG**（原 Node N-API + [efa/gerbv](https://github.com/efa/gerbv) 路径的原地替换）。

仓库：https://github.com/Huaqiu-Electronics/js-gerbv

> `package.json` 仍标注 **GPL-2.0-or-later**（历史沿用）。本版本已不再链接 libgerbv。

## 布局

```text
index.js              # 对外 API（流式 image / document）
lib/backend/          # 纯 JS 场景图 + RS-274X / Drill / PNG
lib/add-text.js       # Hershey / OpenType 文字
lib/fill-holes.js     # 孔 sanitize + H/V cut-in
lib/spline.js         # B 样条采样
```

无 prebuild、无 CMake、无原生插件；`npm install` 即可用。

## 使用

```bash
npm install @huaqiu/js-gerbv
# 或本地：
npm install
npm run smoke
```

```js
const gerbv = require("@huaqiu/js-gerbv");
// unit: 输入单位（内部换算为 inch）；precision: 换算后 inch 小数位
const img = gerbv.createImage({ unit: "mm", precision: 6 });

const pl = img.createPolyline(0, 0, 0.25);
pl.addPolylineLine(12.7, 0);
pl.addPolylineArc(6.35, 0, 6.35, 6.35, false);
pl.addPolylineSpline([[8, 8], [10, 4], [12, 6]], { degree: 3 });
pl.endPolyline();

const poly = img.createPolygon(0, 0);
poly.addPolygonLine(12.7, 0);
poly.addPolygonArc(12.7, 6.35, 12.7, 12.7, false);
poly.addPolygonBezier2(6.35, 15, 0, 12.7);

const hole = poly.createHole(3, 3);
hole.addPolygonArc(5, 5, 7, 3, false);
hole.addPolygonSpline([[5.5, 7], [4, 6], [3, 3]], { degree: 3 });
hole.endHole();

poly.addCircleHole(9, 6, 2);
poly.endArea();

img.addRect(15, 0, 10, 8).addCircleHole(20, 4, 2.5).endArea();
img.addCircle(30, 4, 6).endArea();
img.addCircleRing(40, 4, 8, 1.5);
img.addText(0, 12, "SILK", { height: 2, strokeWidth: 0.2 });
img.addText(0, 8, "中文", { height: 2, fontFile: "system" });

img.setLayerColor("#c9a227");
img.setObjectColor("#ff4d4f");
img.setNetColor("#40c463");

const gbr = img.exportRs274x();
const png = img.exportPng({
  dpi: 150,
  region: { x: 0, y: 0, width: 50, height: 30 },
  background: "#1a1a2e",
  padding: 24,
});

const doc = gerbv.createDocument({ unit: "mm", precision: 6 });
const mask = doc.createLayer({ name: "F.Mask", color: "#1b4332", zIndex: 0 });
const copper = doc.createLayer({ name: "F.Cu", color: "#d4b21a", zIndex: 5 });
const multi = doc.exportPng({ dpi: 150, region: { minX: 0, minY: 0, maxX: 50, maxY: 30 } });
```

输入与导出单位由 `createImage({ unit })` 指定（默认 `mm` → `%MOMM*%`；`inch` → `%MOIN*%`）。坐标与孔径按该单位存储并写出；`precision` 为保留的小数位。PNG 的 `dpi` 仍按物理 inch 换算。

颜色优先级（绘制时写入每个图元）：**网络色 > 对象色 > 层色**。

`backend` 常量为 `"pure-js"`。

示例（按类别输出到 `examples/out/<category>/`，并同时写出预期）：

```bash
npm run example
# 只跑挖孔 + 曲线：
node examples/example.js examples/out holes curves
```

每个用例生成：

- `<stem>.gbr` / `.png`（钻孔为 `.exc`）
- `<stem>.expected.json` — 预期说明、`checks`、自动校验结果
- 汇总：`EXPECTED.md`、`expected-index.json`

| 目录 | 内容 |
|------|------|
| `demo/` | 综合概览 |
| `shapes/` | 基础图元、光圈复用、焊盘阵列、圆角矩形、圆环 |
| `holes/` | 单孔/多孔/压边/重叠并集/阵列/贴边/弧·贝塞尔重叠 |
| `curves/` | 弧·贝塞尔·样条、CW/CCW、花瓣孔、螺旋弧 |
| `strokes/` | 多段线、变宽、闭合环、线束 |
| `text/` | 丝印、对齐、多角度 |
| `colors/` | 层/对象/网络色优先级 |
| `layers/` | 多层叠图 |
| `drill/` | Excellon 钻孔、多刀具 |

| API | 说明 |
|-----|------|
| `createImage({ unit?, precision? })` | 返回方法式 image |
| `createDocument({ unit?, precision? })` | 多图层文档 |
| `doc.createLayer({ name?, color?, zIndex? })` | 新建层 |
| `img.setLayerColor` / `setColor` | 层默认色 |
| `img.setObjectColor(c\|null)` | 对象色 |
| `img.setNetColor(c\|null)` | 网络色（最高优先） |
| `img.addText(x,y,text,opts?)` | 矢量文字。默认 Newstroke，`fontFile:"system"` 或字体路径可启用轮廓字体。 |
| `img.createPolyline(x,y,w)` | 多段线起点 + 线宽 |
| `img.createPolygon(x,y)` | region 起点 |
| `poly.createHole` / `addCircleHole` / `endArea` | 孔与闭合 |
| `img.exportRs274x()` / `exportDrill()` | 导出 Buffer |
| `img.exportPng({ dpi?, region?, width?, … })` | 单层 PNG（纯 JS 栅格） |
| `doc.exportPng` / `exportPngLayers` | 多层 PNG |

默认 KiCad 描边字体使用 Newstroke。随包基础表保留已有字形，缺失的表内字符从 KiCad 的完整描边表读取。显式指定的轮廓字体继续使用独立的字形路径。

常规 KiCad 轮廓字体文本中的 `~{…}` 按 KiCad 字形进宽定位上划线。上划线使用文本的线宽，并随文字一起对齐、旋转和镜像。

完整描边表取自 KiCad 10.0.0 的 `common/newstroke_font.cpp`（提交 `9ebcf62081014ae6480237526d6a8d13b393951e`）。用 `python3 scripts/import-kicad-newstroke.py /path/to/common/newstroke_font.cpp` 可重新生成数据和许可声明。

## KiCad 铜层对比

正式验收直接导入样板包中的原始 `.kicad_pcb`。Lite 和 PCB_V5 分别生成 HQPCBX，各自重新打开、导出，逐层与样板同目录的 `Gerber/` 比对。两路数值相同仍需分别检查是否达标。原板流程无需调用 KiCad CLI。

铜区成面、同层分岛及热焊盘连接在导入侧处理。已有填充按实际轮廓保存，单个铜区同层的各岛共用 ACTUAL，导出只读取正式几何表。禁止按外观猜测热桥、补岛或从参考 Gerber 反推输入。

旧版描边缓存先按 KiCad 的 `SHAPE_LINE_CHAIN::Simplify` 简化闭合直线链，再拆开往返桥还原孔。延长候选边时，所有中间点都必须落在边的包围盒内，且到线段的平方距离按整数纳米平方取整为零。含弧轮廓保留原有弧段。随后按非零绕数合并，以整数纳米半线宽外扩。外扩后重新成面，从孔的最左点向左求交并接入往返桥，孔内独立铜岛单列。

导入时先展开 zone 的层集合。`filled_polygon` 指定了 `layer` 时只归入该层，省略时按 KiCad `GetFirstLayer()` 取集合中的首层。铜层从顶到底排序，工艺层按 KiCad 的锡膏、丝印和阻焊等层序排列。这个归属在旧版描边外扩前确定。可编辑边界来自源 `polygon`，即使有多个填充岛也只按源边界建 BASE。

Lite 的制造导入入口为 `convertKicadForGerber`。核验时应重新打开两路 HQPCBX，检查每层 ACTUAL 的区域、轮廓和段，再对照清单中的 Gerber 层数。双面锡膏和板框也纳入全层统计。

在 `PCB_V5/temp-samples/PCB_Gerber_1000` 目录执行 `node _dual_work/run_kicad1000_dual.mjs --only 0605 --paste --edge --skip-html`，可完整复测指定原板。已有全量基线时，脚本会把 2540 DPI 下完成转换、导出及全层比较的各通路结果写入 `_dual_work/timed-final`，重算主表和铜层显著差前五项。单路复测保留另一通路。使用 `--no-summary-report` 时仅生成分板结果和指定的 JSON，主表不会自动更新。

### 单独诊断重铺差异

如需解释制造时重铺造成的差异，可在临时目录用相同版本的 PCB、工程设置和自定义规则复现。脚本从同名文件读取 `.kicad_pro` 和 `.kicad_dru`，也可用参数指定来源。该诊断需要支持 `pcb drc --refill-zones --save-board` 的 KiCad CLI。

```bash
python3 scripts/prepare-kicad-gerber-source.py Board.kicad_pcb /tmp/board-prepared \
  --project original/Board.kicad_pro --kicad-cli /path/to/kicad-cli
```

临时副本会改变 `filled_polygon`，结果单列为诊断记录。保留原始 PCB 和同目录 Gerber，主报告仅统计原始输入。诊断时记录原板版本、工程文件版本和 KiCad CLI 版本。

### KiCad 原板逐层核对

使用已构建的 Lite 和安装了 `gerber_viewer` 依赖的 Python 环境。以下命令从原板生成新的制造用 HQPCBX 和 Gerber ZIP，比较时只读原板旁的 `Gerber/`。

```bash
../PCB_V5/lite/dist/hqpcb-lite-cli kicad-gerber --in Board.kicad_pcb \
  --hqpcbx /tmp/Board.hqpcbx --no-skip-hqpcbx --out /tmp/Board.zip
PYTHONPATH=../gerber_compare ../gerber_compare/.venv/bin/python \
  scripts/compare-kicad-gerber.py Board.kicad_pcb /tmp/Board.zip
```

第二个参数也可传入已导出的 Gerber 目录。脚本按唯一的 `.gbrjob` 中的 `FileFunction` 配对，逐一核对目录中的全部 `.gbr`。漏列、重复映射或缺少非空层都会报错。空参考层允许省略对应输出。比较保留文件原始坐标，平移和镜像造成的差异都计入结果。按 2540 DPI 和四像素连通域门槛计算显著差面积，丝印须小于 1 mm²，其余层须小于 0.05 mm²。

制造导入把源板边界和分层填充写入 BASE、ACTUAL 及轮廓段表，同一铜区同一层的多个岛共享 ACTUAL。导出不会按宿主热连接规则重铺。复验重铺副本时，仅替换第一条命令的输入及输出路径，比较命令仍指定原板和新 ZIP。

## 性能基准

```bash
npm run bench              # scale=1；PNG 仅跑 png-dense
npm run bench:png          # 各场景都导出 PNG
npm run bench:heavy        # scale=2 + 全 PNG
node scripts/bench.js --scale=4 --png --out=/tmp/gerbv-bench
```

报告写入 `examples/out/bench/bench-scaleN.json`（终端同步打表）。

## CI

`.github/workflows/ci.yml`：macOS / Linux / Windows 上 `npm install` + `npm run smoke`（无需原生工具链）。
