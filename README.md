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

`createPolyline`、`addLine` 和 `addArc` 接受线宽 0。RS-274X 写出圆形零孔径，栅格化不产生油墨。负值和 NaN 仍拒绝。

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
| `img.createPolyline(x,y,w)` | 多段线起点 + 线宽。`w` 可为 0，对应零孔径笔画。 |
| `img.createPolygon(x,y)` | region 起点 |
| `poly.createHole` / `addCircleHole` / `endArea` | 孔与闭合 |
| `img.exportRs274x()` / `exportDrill()` | 导出 Buffer |
| `img.exportPng({ dpi?, region?, width?, … })` | 单层 PNG（纯 JS 栅格） |
| `doc.exportPng` / `exportPngLayers` | 多层 PNG |

默认 KiCad 描边字体使用 Newstroke。随包基础表保留已有字形，缺失的表内字符从 KiCad 的完整描边表读取。显式指定的轮廓字体继续使用独立的字形路径。

常规 KiCad 轮廓字体文本中的 `~{…}` 按 KiCad 字形进宽定位上划线。上划线使用文本的线宽，并随文字一起对齐、旋转和镜像。

完整描边表取自 KiCad 10.0.0 的 `common/newstroke_font.cpp`（提交 `9ebcf62081014ae6480237526d6a8d13b393951e`）。用 `python3 scripts/import-kicad-newstroke.py /path/to/common/newstroke_font.cpp` 可重新生成数据和许可声明。

## 圆环光圈

`img.addFlashAnnulus(x, y, outer, inner, clear = false)` 在中心点闪一个圆环。外径和内径采用图像单位，须满足 `0 < inner < outer`。宏内的透明圆孔保留该处已有的铜，清除极性也只移除环带。

## 标准正多边形光圈

`img.addFlashRegularPolygon(x, y, diameter, sides, rotationDeg, clear)` 在中心点用标准 Gerber P 光圈闪一次。直径是外接圆直径，和坐标使用相同单位。边数取 3 至 12 的整数。角度从正 X 轴逆时针量到第一个顶点，默认为 0°。最后一个参数为 `true` 时清除该区域。

对边距为 3 mm、上下两边水平的正八边形可写成

```js
const img = gerbv.createImage({ unit: "mm" });
img.addFlashRegularPolygon(10, 20, 3 / Math.cos(Math.PI / 8), 8, 22.5);
```

## 多轮廓光圈

`img.addFlashMultiPoly(x, y, rings, rotationDeg, clear)` 把同一符号的多条实心外环作为一个光圈放置一次。每条环为局部 `{x, y}` 顶点数组，可省略重复的闭合点。角度单位为度，默认 0。轮廓取并集，`clear` 默认为 `false`，设为 `true` 时清除整个并集。环与环之间没有连边。内孔需用独立清除操作或带孔区域表示。

```js
const left = [{ x: -2, y: 0 }, { x: -1, y: -1 }, { x: -1, y: 1 }];
const right = left.map(({ x, y }) => ({ x: -x, y }));
img.addFlashMultiPoly(10, 20, [left, right], 90);
```

## Altium 已成面铜区

Lite 和 V5 在导入时分别保存设计边界（BASE）和实际出片轮廓（ACTUAL）。同一铺铜的多个岛共用一份 ACTUAL，每个岛各自持有外环与孔环。内电层的直连、避空和热隔离由正式焊盘栈按层表达。导出时使用这些几何和连接信息，不重新解释 AD 的铺铜选项。

二进制 Regions6 和 ASCII 的 MVX、MVY 及孔环坐标可以包含小数 AU（1 AU = 0.0001 mil）。实际成面坐标先在绝对 AU 上取最近整数，恰好半格时取偶数，再扣除原始图纸原点，转换到区域绘图网格。判定半格使用与扫描器相同的 AU 到毫米换算式。图纸原点为奇数 AU 时，交换取整和减法会改变结果。BASE 不做这次出片量化。

在相邻的 PCB_V5/lite 目录执行以下测试，可检查半格两侧、岛孔归属、正式表回读以及过孔连接。

```sh
node --import tsx --test tests/altiumCopper.test.ts tests/altiumPolygonGrid.test.ts tests/altiumViaConnectivity.test.ts
```

在 js-gerbv 根目录可复核 `REPORT_AD_ISLAND_GRID.json` 和对应的变化层归档。下列命令核对四条通路的输入、原件、原点和基线，解压变化层并与样例 Gerber 重新计算 XOR。省略板号可核验整批。未变化层沿用经摘要核对的上次结果。

```sh
../gerber_compare/.venv/bin/python scripts/check-ad-island-grid.py ../PCB_V5/temp-samples/Altium_400plus_2 AD056 AD076 AD084 AD032
```

## Altium 内电层长圆热焊盘

Lite 和 V5 按物理层处理长圆孔的四辐热隔离。端圆半跨距、内外半径和半辐宽先在整数 AU 中计算，再转成整数 nm 写入正式焊盘栈的四瓣轮廓。直连、避空和圆孔各自沿用既有路径。

出片端校验四个闭环的全部 24 段。对于可由整数 AU 精确还原的公制长圆热槽，js-gerbv 把旋转后的局部坐标取整为 AU，再按 127/500 换算为 X45 刻度。闪光中心沿用工程坐标。编辑后的轮廓若不再满足标准宏的几何条件，仍按实际轮廓绘制。

[四路复测报告](../PCB_V5/temp-samples/Altium_400plus_2/REPORT_AD_FOUR_SLOTS.md) 记录源尺寸、重开后的栈结构、宏几何和整层面积。下列命令从样例原件和出片归档复查。

~~~sh
node --test scripts/altium-slot.test.js
root=../PCB_V5/temp-samples/Altium_400plus_2
d="$root/AD_four_slots_20261223"
g=../gerber_compare
tmp=$(mktemp -d)
"$g/.venv/bin/python" -B "$d/thermal.py" "$root" "$g" "$tmp/thermal.json"
cmp "$tmp/thermal.json" "$d/thermal.json"
~~~

## AD1000 四路对照

[第二十九轮回归](REPORT_AD1000_29.md) · [千板进度](reports/ad1000-progress.csv) · [逐层 CSV](reports/ad1000-round29.csv) · [四路结果与复测证据](reports/ad1000-round29.json) · [第二十八轮](REPORT_AD1000_28.md)

本轮核对 129 板、893 个制造板层。729 层四路出片达标，125 层超限，39 层空原片缺输出。修正通孔钢网分面授权、独立钢网焊盘尺寸、挖空区开窗、外层铜线及圆弧锡膏、零孔径和自定义贴片阻焊后，37 个原先超限的板层转为四路达标。AD0943 双面钢网各从 257.3446 mm² 降至零，AD0817 底阻焊从 182.7718 降至 0.0044 mm²。AD0490、AD0009、AD0610 阻焊仍有大面积差异。

截至第 29 轮，1000 板均有四路高精度记录，累计覆盖 8276 / 9513 层。857 板测齐双面丝印，696 板双面面积达标。793 板测齐全部制造层，287 板逐层面积达标，其中 168 板无缺片。跨轮记录包含不同构建，仍有 1237 层待测。

[第十六轮字形嵌套实测](REPORT_AD1000_16.md) · [逐层 CSV](reports/ad1000-round16.csv) · [四路结果与原片摘要](reports/ad1000-round16.json)。子环按内部点判断是否落在父环内。重叠横笔仍保持实心，字腔里的实心岛重新填回。AD0892 底丝印四路回到 54.8737 / 37.8426 mm²。AD0948 顶丝印保持 1.1657 mm²。AD0492 顶丝印 Lite 从 3.7998 mm² 降到 3.5212 mm²。本轮 14 板、28 个丝印层位，10 个四路达标，17 个仍超限，1 个空原片缺输出。

子环的内部点落在父环内才算嵌套。分离横笔的内部点在竖笔外，仍按实心轮廓输出。

[第十五轮可变字体与换行实测](REPORT_AD1000_15.md) · [逐层 CSV](reports/ad1000-round15.csv) · [四路结果与原片摘要](reports/ad1000-round15.json)。标签声明的可变字体命名实例按该实例出轮廓，重叠横笔保持实心，单独的 CR 按换行导入。AD0948 顶丝印四路从 6.3066 mm² 降到 1.1657 mm²。AD0492 顶丝印 Lite 从 5.6854 mm² 降到 3.7998 mm²。本轮 13 板、26 个丝印层位，11 个四路达标，13 个仍超限，2 个空原片缺输出。

标签名与可变字体的家族名、命名实例名完全一致时，按该实例的轴坐标出轮廓。源文本的 CR、LF 和 CRLF 都收成换行。

[第十四轮居中框实测](REPORT_AD1000_14.md) · [逐层 CSV](reports/ad1000-round14.csv) · [四路结果与原片摘要](reports/ad1000-round14.json)。单行正片 TrueType 居中框在墨区整体高于基线时，按墨区高度放置基线。AD0160 底丝印四路从 13.2316 mm² 降到 2.0959 mm²。AD0010 顶丝印四路从 5.0217 mm² 降到 0.6237 mm²。本轮 6 板、12 个丝印层位，9 个四路达标，2 个仍超限，1 个空原片缺输出。

单行正片 TrueType 居中框在墨区底边高于基线时，基线落在框心下方半个墨区高度。墨区到达或低于基线时，仍把墨区中心放到框心。无框居中文字继续按墨区中心对齐。

[第十三轮大面积丝印核对](REPORT_AD1000_13.md)。该轮复测 6 板上下丝印，数值与第十二轮相同，没有改导入或出片。AD0892 底丝印的二进制与 ASCII 差来自 `.ProjectAuthor`、`.ProjectDate` 的源坐标。

[第十二轮 TrueType 底对齐框实测](REPORT_AD1000_12.md)。单行 TrueType 底对齐框按基线落在框底。AD0160 底丝印四路从 45.4986 mm² 降到 13.2316 mm²。该轮 15 板、30 个丝印层位，11 个四路达标，18 个仍超限，1 个空原片缺输出。AD0542 底丝印等大面积差仍在。

单行正片 TrueType 框在底对齐时保留基线到墨区底边的留白。左下、底中、底右使用同一条基线，不再把墨区底边贴到框底。

[第十一轮零宽笔画实测](REPORT_AD1000_11.md) · [逐层 CSV](reports/ad1000-round11.csv) · [四路结果与原片摘要](reports/ad1000-round11.json)。源 WIDTH=0 按零孔径出片。AD0315 顶丝印四路从 145.6089 mm² 降到 1.5859 mm²。本轮 37 板、76 个层位，48 个四路达标，23 个仍超限，5 个空原片缺输出。AD0542 底丝印等大面积差仍在。

Lite 与 V5 导入 Altium Track、Arc 时保留显式零线宽。正式 `graphic_path` 与 Gerber 圆形零孔径与样例原件一致，不把零宽改写成 0.15 mm。

[第十轮丝印与负片铜实测](REPORT_AD1000_10.md) · [逐层 CSV](reports/ad1000-round10.csv) · [原片摘要与四路核验 JSON](reports/ad1000-round10.json)。本轮 82 板、255 个层位，166 个四路达标，77 个仍超限，12 个空原片缺输出。AD0617 两层负片铜、AD0448 与 AD0690 双面丝印达标，AD0482 底丝印仍超限。累计高精度覆盖 365 板。

[第九轮丝印与负片铜实测](REPORT_AD1000_9.md) · [四路逐层 CSV](reports/ad1000-round9.csv) · [原片摘要、源字段和阶段对照 JSON](reports/ad1000-round9.json) · [负片回退线复核](scripts/ad1000-plane-tracks.py)。本轮 89 板高精度复测，新增 57 板。243 个非空层位中 144 个四路均达标，99 个仍超限。AD0099 双面丝印达标。AD0914 顶丝印和 AD0617 两层负片铜仅 ASCII 两路达标，AD0482 底丝印仍超限。累计高精度覆盖 306 板，[508 DPI 铜层表](reports/ad1000-copper508.csv)保留 1000 板最近一次实测。

[第八轮实测及未对齐项](REPORT_AD1000_8.md) · [累计 1000 板铜层表](reports/ad1000-copper508.csv) · [本轮逐层四路 CSV](reports/ad1000-round8.csv) · [源字段和复测前后 JSON](reports/ad1000-round8.json)。本轮铜层初筛 561 板，新增 529 板，累计 3517 个层位。修复 ASCII 岛孔截断、含弧板框原点、负片无孔焊盘、单面盖油和反白文本框。71 板高精度复测覆盖 285 个非空层位，151 个四路均达标，134 个仍超限。累计表按整板最近一次实测合并，保留轮次和原片摘要。

[第七轮内层焊盘、铺铜归属及跨层图元复测](REPORT_AD1000_7.md) · [四路逐层 CSV](reports/ad1000-round7.csv) · [源记录及回归 JSON](reports/ad1000-round7.json) · [1000 板源记录清点](scripts/ad1000-material-audit.py)。本轮铜层初筛 127 板，新增 94 板，累计 471 板。41 板的 211 个非空高精度层位有 135 个四路均达标。AD0074、AD0307、AD0669 全层四路通过。AD0121 内层铜和 AD0356 丝印仍超限。

[第六轮内层铜、去盘及光圈精度复测](REPORT_AD1000_6.md) · [四路逐层 CSV](reports/ad1000-round6.csv) · [源记录和测量 JSON](reports/ad1000-round6.json)。AD0507 四路内层铜显著差异均为零，双面丝印缺源字体，仍未验收。AD0860 双面阻焊四路原始 XOR 均为零。铜层本轮覆盖 138 板，累计 377 板。28 板的高精度专项与全层对照覆盖 135 个非空层位，其中 78 个四路同时达标。AD0526 顶铜在光圈调整后回退，详见报告。详见[逐槽核对](scripts/ad1000-via-audit.cjs)、[光圈尺寸核对](scripts/ad1000-aperture-audit.cjs)和[闪点坐标核对](scripts/ad1000-flash-audit.py)。

[第五轮阻焊、钢网与弧形轮廓复测](REPORT_AD1000_5.md) · [逐层 CSV](reports/ad1000-round5.csv) · [源字段核验和四路记录](reports/ad1000-round5.json)。本轮覆盖 91 块板，其中 90 块做铜层初筛，81 块做高精度全层或专项复测。304 个非空高精度层位有 211 个四路同时达标。6 块重点板仍有超限层。

[第四轮丝印、钢网与光圈回归](REPORT_AD1000_4.md) · [第三轮搁置冲突与四路回归](REPORT_AD1000_3.md) · [第二轮四路复核](REPORT_AD1000_2.md) · [第一轮大面积差异报告](REPORT_AD1000.md) 单列 AD25 样例、通路、原始 XOR、连通域面积和失败原因。输入位于 `PCB_V5/temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards`。每块板的 `Gerber` 目录只供比较器读取。二进制和 ASCII 各走 Lite、V5 两套导入，分别重开 HQPCBX 后走常规出片。

两套导入器按同名工程中绑定当前文档的 Gerber 任务读取 `IncludeUnconnectedMidLayerPads`。所有适用任务都明确为 False 时才启用内信号层去盘。贯穿焊盘按物理首尾面区分内外层，过孔另外保留逻辑面和跨层信息。去盘时检查同一物理层上的走线、独立固定铜面、所属网络的实际铜岛和同心电镀孔壁。完整焊盘栈仍可编辑。BASE 保存编辑边界，ACTUAL 按父槽分组，分别保留成面岛、孔和热连接铜形。

两套导入器从 Classes6 和 ASCII Class 读取器件类成员。完整的 `InComponent`、`InComponentClass` 谓词按源优先级求值，手动阻焊和钢网开窗优先。导入后只用正式焊盘几何出片。复核脚本逐路检查几何表和铜区属性包，发现几何或填充规则快照即报错。详见[复现方法](REPORT_AD1000_3.md#验证与复现)、[初筛索引](reports/ad1000-scan.json)、[第三轮四路汇总](reports/ad1000-round3.csv)和[逐层测量与源记录核验](reports/ad1000-round3.json)。

[1000 对源文档核验](scripts/ad1000-source-audit.cjs)确认 25 板的 89 条搁置声明在 ASCII 副本中发生变化。仅在同目录工程唯一绑定原板、板与对象身份及完整轮廓一致时使用原板显式搁置声明，独立文档沿用自身状态。[过孔核验](scripts/ad1000-via-audit.cjs)另核对 414852 个孔的分面盖油及孔边外扩字段。审计结果不参与制片。

第三轮四路铜层回归覆盖 172 板。AD0233、AD0946、AD0229、AD0047 四板每路 508 DPI 铜层原始 XOR 合计较第二轮下降约 86.92%。31 板 2540 DPI 复核中，331 个非空层位有 177 个四路同时达标。仅 AD0501 达到全部非空层面积要求，若计入缺少的空片，整板完整通过数为 0/31。

## Altium 丝印整圆

Lite 和 V5 导入器从 Arcs6 或 ASCII Arc 读取丝印整圆时保留设计坐标精度。在源 AU 上将圆心 X 与半径相加得到右端起点，扣图纸原点后按 D01 网格量化。半径独立量化，由起点和半径还原正式图形的圆心、包围盒与路径段。导出器沿用正式圆形路径。部分圆弧、禁布和铜层走线不经过这一分支。

在 js-gerbv 根目录可回读四板归档，核对原件、出片摘要及整圆的起点和半径。原生 X45 与导出 X36 用整数纳米比较，保留同坐标重复图元。

```sh
python3 ../PCB_V5/temp-samples/Altium_400plus_2/AD_four_circles_20261223/verify.py
```

## Altium 字形与反白框

Lite 与 V5 从 Texts6 和 ASCII Text 读取不带框、非反白的笔画字和 TrueType 文字时，按原始 AU 换算落笔点和正字高。自由 TrueType 文字使用显式对齐点时，两轴也保留源精度。字形变换前不吸附公制网格。缺失、零值、负值仍按原有字高规则处理。

单行正片 TrueType 文本框在底对齐时，基线落在框底。字形底边高于基线的留白留在框内，只有下伸部低于基线时才抬高基线。左下、底中和底右使用同一规则。

单行正片 TrueType 文本框在居中对齐时，若墨区整体高于基线，基线落在框心下方半个墨区高度。墨区到达或低于基线时，墨区中心落在框心。无框居中文字仍按墨区中心对齐。

内置笔画字库中部分顶点只保存四位小数。Default 的字格除数为 6.00194，Sans 和 Serif 为 21.0045。以十分格为单位反解后，只有重新编码与原值完全相等才恢复字格坐标。字距保持原值。完成排版、镜像和旋转后才按绘图网格取整。例如 Sans 的 0.8093 不能由第 17 格精确回写，按原值绘制。解码时不读取样例文件。

源文件同时声明 ORIGINX、ORIGINY 时，两种导入器另存整数 `altium_origin_x_au` 和 `altium_origin_y_au`。导出器通过 `altiumStrokeOriginAu: { x, y }` 交给普通笔画字。每个字符的进给独立量化到 AU，测宽、居中和绘制共用该进给。端点先镜像、旋转，再在图纸相对坐标系按 D01 的 X45 网格取整，最后加回图纸毫米偏移。两个相邻 AU 可以对应同一个毫米绘图格，缺轴时不能从毫米值倒推。普通笔画框在局部坐标完成排版后也使用这个图纸原点。原点不完整的工程和反白字沿用原路径。

Default 笔画字的逗号尾笔计入墨区和框底对齐，行进给下伸量为零。同行的下伸字母仍贡献各自的下伸量。左下锚定的自由 TrueType 文字保留显式首尾空格的进给。基线字按同一制造层和同一字面核验设备网格，每个字号都必须能精确重现已存墨宽、墨高，存在冲突时保留作业设备值。

二进制 Classes6 和 ASCII Class 中 KIND=3 的焊盘类用于阻焊和钢网规则。仅 SUPERCLASS 明确为真时匹配全集。普通类使用源位号与焊盘名拼接的完整成员标识，和器件类独立。手动开窗不参与规则竞争。

自由 TrueType 单行文字沿用该原点。完成墨区测量、排版、镜像和旋转后，先将局部位移还原到 AU，再按相对图纸原点的成面坐标换算 X45。半格按定点绝对值进位，恢复正负号后经过单精度绘图坐标，最后加回毫米原点。笔画字的 D01 半格规则独立保留。

AD 丝印的非整圆弧由 Lite 和 V5 在导入时换算。扫描器保留源圆心和半径精度，写入器按源角度在整数 AU 上构造起终点。两端分别扣除图纸原点并换算到 X45，圆心偏移 I、J 作为向量独立换算。将起点加上偏移即可得到工程中的绝对圆心。缺原点或投影会把短弧变成整圆时保留源几何。js-gerbv 直接消费现有图形段。

在 AD 顶底丝印层上，非禁布直线与圆弧的笔宽由源 WIDTH 决定。Lite 和 V5 使用光圈尺寸换算，1 AU 等于 127/500 个 X45 刻度。笔宽不随图纸原点平移，也不吸附到邻近的四位小数。圆心、半径和笔宽分别换算。

[丝印笔宽四路报告](../PCB_V5/temp-samples/Altium_400plus_2/REPORT_AD_FOUR_WIDTHS.md) 和[百板总览](../PCB_V5/temp-samples/Altium_400plus_2/REPORT_OVERALL_INDEX.md) 分别记录指令和面积结果。前次[丝印开弧](../PCB_V5/temp-samples/Altium_400plus_2/REPORT_AD_FOUR_ARCS.md)、[单行反白字](../PCB_V5/temp-samples/Altium_400plus_2/REPORT_AD_FOUR_KNOCKOUT.md)及[自由 TrueType](../PCB_V5/temp-samples/Altium_400plus_2/REPORT_AD_FOUR_TTF.md)复测保留在各自归档。以下命令从样例原件和出片归档复查。

```sh
node --test scripts/altium-stroke-quote.test.js scripts/altium-metrics.test.js
d=../PCB_V5/temp-samples/Altium_400plus_2/AD_four_widths_20261223
g=../gerber_compare
node "$d/check-origin.cjs"
python3 "$d/verify.py"
"$g/.venv/bin/python" -B "$d/recheck.py" "$g" --all
work=$(mktemp -d)
python3 "$d/apertures.py" > "$work/apertures.json"
cmp "$work/apertures.json" "$d/apertures.json"
python3 "$d/arcs.py" > "$work/arcs.json"
cmp "$work/arcs.json" "$d/arcs.json"
"$g/.venv/bin/python" -B "$d/endpoints.py" "$g" "$work/endpoints.json"
cmp "$work/endpoints.json" "$d/endpoints.json"
"$g/.venv/bin/python" -B "$d/vertices.py" "$g" "$work/vertices.json"
cmp "$work/vertices.json" "$d/vertices.json"
```

启用 Altium 设备网格时，TrueType 曲线按设备坐标细分。在每个参数区间用二阶导数的端点值约束弦插值误差，各轴上限为半个设备像素，再按 28.4 定点和整像素顺序量化。固定步数无法对不同字号提供相同的误差上限。

同一轮廓只合并连续重合的设备点。保留直线上的中间点，直到每个点分别转换到 Gerber 绘图网格。设备间距为 101 AU 时，横坐标 0、1、2 对应 0、257、513 nm，纵坐标 0、2、4 对应 0、513、1026 nm。提前省去中间点会改变成像边界。该规则适用于所有经此路径绘制的 Altium 字形，包括铜层文字。

对带独立框角和基线原点的单行反白文字，Lite 和 V5 保留两个锚点、字号和框尺寸的 AU 精度。导出时先反转正交旋转和镜像，扣除等宽边距，再用字面宽、高及基线下方的高度约束像素间距。框角和基线分别按自己的原点转换到 X45。

同一工程、同一字体族有多个字号时，逐段求解 `pitch = floor(sizeAU / deviceHeight)`，每一项尺寸必须整除于对应的像素间距。只保留唯一一组间距，再按字重和斜体分别用实际提示轮廓及 hmtx 进给逐字核对。所有标签的三项尺寸均精确匹配，且只有一个 em 像素值满足时才使用联合结果。为限制外部字体探针开销，超过 16 个候选时跳过整组联合求解，不截取前 16 个挑选。联合求解未给出唯一解时仍按原来的单字框规则验证。合成样式沿用原设备配置。求解只读取工程和字体数据。

```sh
node --test scripts/altium-device-outline.test.js scripts/altium-metrics.test.js
```

## Altium 阻焊顺序隔离对照

独立脚本对同一份 HQPCBX 出片两次。先走正式顺序，再在进程内的新阻焊图像上逐个绘制带孔区域的外环和清除孔，之后绘制独立焊盘、过孔和其他图元。只接收单外环、线段首尾闭合的已成面区域。所有顶点来自正式区域段表，禁用近圆收缩。多个区域彼此覆盖时，后画的孔可以清除前面的区域，因此对照文件仅供诊断。脚本核对其他输出文件未变，退出后不会改变正式导出顺序。

从本仓库根目录运行，第二个参数指向同时包含 ORM、导出模块及其依赖的 Lite 构建目录。每次使用新的输出目录。重复验证历史数据时先核对工程、构建和字体版本。

~~~sh
root=../PCB_V5/temp-samples/Altium_400plus_2
work=$(mktemp -d)
HQPCB_FONT_DIR="$root/AD001/fonts_extracted" node scripts/ad-mask-order-check.js --comparison-only \
  ../PCB_V5/lite/dist "$root/AD032/Board.lite.hqpcbx" "$work/order"
~~~

输出为带有 `COMPARISON ONLY` 标记的文本和 `order.json`，包含各层图元、孔数和前后摘要。样例根目录的 `REPORT_AD_FOUR_LOCATIONS.md` 提供四路结果及独立复算命令。隔离结果不计入制造层通过率。

## Altium 板框原生指令复核

正式导出保留闭合板框。下列命令只用于诊断样例 Gerber 中的初始省轴和弧后顶点问题，默认关闭。复现文件带有 `COMPARISON ONLY` 标记，可能含初始坐标未定义或两端半径不同的圆弧，**不可用于生产**。

### 从重开的工程单独验收

Lite 的 `projectToAltiumProfileComparison` 需要当前通路的 HQPCBX 及其原始 PcbDoc。常规的 `projectToGerberFiles` 仍只返回制造文件。下例在 Lite 的构建目录下运行，第二个参数传入同一次导入的二进制或 ASCII 源文件。

```js
const { loadProject } = require("./orm");
const { projectToAltiumProfileComparison } = require("./src/export/toGerbv");
const { manufacturing, comparison } = projectToAltiumProfileComparison(
  loadProject(projectPath), pcbDocPath
);
// manufacturing.files 包含正常闭合板框。独立文本只写入另建的验收目录。
require("node:fs").writeFileSync(
  require("node:path").join(reviewDirectory, comparison.name), comparison.text, { flag: "wx" }
);
```

源顶点表提供合并前的顶点顺序和重复次数。兼容入口核对整数 AU 原点、闭合轮廓、直线、轴向弧的入口、旋向、圆心和弧尾，再用工程出片坐标生成 X45。遇到非轴向弧、额外轮廓、原点缺失或不一致时停止。比对文本已扣图纸原点，和样例原件比较时无需再平移。生产文件始终使用工程坐标。

### 四板四路批量验收

在当前仓库运行下列命令，输出目录须为尚未创建的新目录。普通百板命令及制造出片默认值不变。

```sh
root=../PCB_V5/temp-samples/Altium_400plus_2
node "$root/run_ad001_four_paths.mjs" --four-acceptance ./ad-four-review
node --test scripts/ad-four-acceptance.test.mjs
```

批处理从原始 PcbDoc 生成 16 份工程，再独立导入授权的 6 份补充输入。所有工程均经重开出片，每层都与对应样例的 Gerber 原件比较。只在当前运行中复用原件、导出、原点、比较器、分辨率、层名和限值相同的栅格结果。无需历史工程、出片压缩包或历史成绩。输出目录中的 `REPORT.md`、`summary.json`、`layers.json` 和 `inputs.json` 分别记录验收表、汇总、逐层指标及导入摘要。

| 输出列 | 输入及板框 | 通过条件 |
|---|---|---|
| original | 样例原档，闭合板框 | 单列默认成绩 |
| supplemented | 013 指定标签用板内 Arial，032 的 ASCII 副本补入同版二进制三个外扩值，仍保留闭合板框 | 单列补充输入成绩 |
| compatibility | 在补充列基础上，024、048 的板框另用独立指令文本比对 | 四路全部制造层达标才返回 0 |

此开关单独使用。程序拒绝跳过导入、调整阈值或只跑部分通路。独立文本位于 `comparison-only/`，禁止用于生产。样例、工程或输出缺失，非授权层变化，或兼容列任何一项超限，均返回非零。默认超限会如实记录并继续其余通路。

需要当前 Lite 构建、V5 CLI、gerber_compare 的虚拟环境和安装了 olefile 的 Python 3。可通过 `AD100_LITE_ROOT`、`AD100_V5_CLI`、`AD100_COMPARATOR`、`OLE_PYTHON` 指定路径。若本仓库与 PCB_V5 不在同一父目录，可设置 `AD100_JS_GERBV_ROOT`。样例中的 `AD_four_reopen_20261223` 提供输入清单和副本生成脚本。详见[批量验收报告](../PCB_V5/temp-samples/Altium_400plus_2/REPORT_AD_FOUR_BATCH.md)。

### 四板工程归档复核

在本地 Altium 样例根目录，`REPORT_AD_FOUR_REOPEN.md` 分列原始输入、补充输入后重开工程的常规出片、独立板框兼容比对。复核脚本解压到临时目录并校验归档摘要。先重开 16 份工程，检查全部常规文件和独立比对文本，再与各样例的 Gerber 原件逐层比较。

```sh
cd ../PCB_V5/temp-samples/Altium_400plus_2
export HQPCB_FONT_DIR="$PWD/AD001/fonts_extracted"
../../../gerber_compare/.venv/bin/python -B AD_four_reopen_20261223/check_archive.py
```

013 的字族和 032 的外扩值仅在明确指定的输入副本中提供。重开过程不修改工程，常规导出不读取另一种源格式或参考 Gerber。024、048 的兼容文本只供比较，制造目录仍保留闭合板框。

### 命令行诊断

在 js-gerbv 根目录执行。样例目录应有两种 PcbDoc、当前版本的四路正式导出和逐层报告。V5 ASCII 旧版曾因 AU 到毫米的乘除顺序在半纳米处跨格，需先重新导入出片。脚本默认使用相邻 PCB_V5 的 Lite 构建和 gerber_compare 环境。可用 `AD100_LITE_ROOT` 指定 Lite 构建根目录。

```sh
root=../PCB_V5/temp-samples/Altium_400plus_2
work=$(mktemp -d)
node scripts/ad-profile-trace.js "$root" > "$work/trace.jsonl"
node scripts/ad-profile-replay.js --comparison-only "$work/isolated" "$root" AD013 AD024 AD032 AD048
../gerber_compare/.venv/bin/python scripts/compare-ad-profile-replay.py "$root" "$work/isolated"
node --test scripts/ad-profile-replay.test.js
```

第一步独立检查两种输入的外框顶点、指令字段及坐标，不计 G36/G37 内的挖槽。坐标按导入器的线段绘图规则转换，保留半格处理和单精度毫米量化。每行记录一块板，`different` 为不同指令数，`maxDelta` 以 0.00001 mm 计，`uncheckedDirection` 为入口量化区间无法唯一确定旋向的弧数。两项计数都为零才表示完整核验。

复现步骤逐通路核对正式 X36 单外框。非轴向弧还要逐笔验证扫描器从源文件还原的端点、圆心、IJ 和旋向。独立直线挖槽须与源轮廓逐点相等、闭合且能无损表示为 X45。任一通路不符即停止。输出目录必须为新目录。生成时不读取参考 Gerber，后续比较器独立读取样例、核对文件哈希，在 2540 DPI 下直接比较已扣除图纸原点的 X45 指令。结果写入独立的 `comparison.json`，不计入正式通过率。

## KiCad 铜层对比

制造导出从样板包的原始 `.kicad_pcb` 开始。Lite 和 PCB_V5 发现同名工程或 `kicad-source` 锁定的同提交设置时，分别在临时目录用 KiCad 重铺，导入实际铜岛，生成并重开各自的 HQPCBX。两个导出结果分别与原板旁的 `Gerber/` 逐层比较。重铺失败会报错。保留原板缓存做对照时，Lite 传 `refillZones: false`，V5 用 `--no-refill-zones`，双路脚本用 `--direct`。

[正式主表](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000.md)优先使用已有的完整双路重铺实测。工程重铺、已核实的独立板重铺都按整板计入，包含未达标和回退的层。缺少这类记录的板使用原板结果。两路、所有层都取自同一组测量，不按差异大小选数据。

**复现制造字库**。若 KiCad 使用 Fontconfig 2.17.1，可用 [配置生成脚本](scripts/kicad_fontconfig.py)从[对应版本的源码包](https://codeload.github.com/fontconfig/fontconfig/tar.gz/refs/tags/2.17.1)读取默认启用清单。脚本核对归档摘要，保留目录次序和默认的字距规则，不启用按字族名子串猜测类别的可选配置。它只生成配置和许可文件。实际字体由运行环境提供。重铺和两路出片使用同一份配置。历史记录还需核对轮廓工具版本，同一字体的排版也可能随构建变化。

```bash
python3 scripts/kicad_fontconfig.py "$FC_ARCHIVE" "$NEW_PROFILE" \
  --font-dir "$SYSTEM_FONTS" --font-dir "$JOB_FONTS" --cache-dir "$FC_CACHE"
FONTCONFIG_FILE="$NEW_PROFILE/fonts.conf" python3 scripts/import-kicad-zones.py "$BOARD" "$NEW_RUN"
```

[0305 反白铜字](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#0305-反白铜字与-sitka-粗体)和 [0016 字距](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#0305-和-0016-同配置重铺)分别记录了重铺输入与实测值。参考 Gerber 只用于验收。

[最接近 PASS 的工程](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/timed-final/closest-to-pass.json)随主表更新。先按 Lite、V5 未通过的物理层并集数量升序，再按最大超限像素数、板号升序。每块板标明采用的工程重铺、独立板重铺或原板数据。显著差等于门槛时仍保留在队列中。[第 291–310 块](../PCB_V5/temp-samples/PCB_Gerber_1000/Kicad-Min-Zone-291-310.md)、[第 311–330 块](../PCB_V5/temp-samples/PCB_Gerber_1000/Kicad-Min-Zone-311-330.md)、[第 331–350 块](../PCB_V5/temp-samples/PCB_Gerber_1000/Kicad-Min-Zone-331-350.md)和[第 351–370 块](../PCB_V5/temp-samples/PCB_Gerber_1000/Kicad-Min-Zone-351-370.md)记录了新增重铺结果及已有重铺工程的复查。

[第 371–424 块及五块文字复验](../PCB_V5/temp-samples/PCB_Gerber_1000/Kicad-Min-Zone-371-424.md)记录了同提交重铺、变量优先级和出片日期复现。工程 `text_variables` 中的字符串优先于同名旧板属性，显式空字符串也生效。`${REV}` 使用普通变量，`${REVISION}` 读取标题栏修订号。

复现含 `${CURRENT_DATE}` 的历史作业时，向 Lite 的 `kicad-gerber` 或 V5 的 `convert` 显式传入 `--kicad-plot-date YYYY-MM-DD`。Lite API 使用 `refillZones: { plotDate: "2026-12-11" }`。日期采用出片当地的公历日，在隔离副本中先展开文字再重铺。省略时沿用当天日期。此参数仅供制造重铺，不能与保留旧缓存的选项合用。生产导入器不读取参考 Gerber 或作业文件。

双路导入和独立铜区核验应传入相同的作业日期。以下示例假定原板旁有同名工程或已验证的 `kicad-source`，并已设置 `KICAD_PYTHON`。

```sh
python3 scripts/import-kicad-zones.py board.kicad_pcb out --plot-date 2026-12-11
node scripts/check-kicad-copper.js out/lite.hqpcbx out/v5.hqpcbx board.kicad_pcb --plot-date 2026-12-11
python3 scripts/compare-kicad-gerber.py board.kicad_pcb out --both --report out/both.json
```

板级和封装丝印文字默认按本机字体重绘。需要使用源板保存的轮廓时，Lite 的 `kicad-gerber` 和 V5 的 `convert` 均可显式指定 `--kicad-silk-text saved`。Lite API 对应 `refillZones: { silkText: "saved" }`。两端都在制造重铺的私有副本中执行。省略或指定 `redraw` 保留重新排版行为。该选项不能与编辑导入或 `--no-refill-zones` 混用。

[0720 与 0077 丝印复测](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#0720-和-0077-丝印重绘)使用同一份[制造字体配置](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/silk-redraw-20261230/production/fonts.conf)和 `--silk-text redraw`。两路从原始文字和同提交工程重新铺铜、转换并出片。复跑时应核对字体文件 SHA-256 和完整字面索引。即使版本号相同，字形的网格对齐指令也可能不同。字体只保存在本机私有缓存，报告中记录[文件摘要和来源](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/silk-redraw-20261230/production/sources.json)。

```sh
python3 scripts/import-kicad-zones.py board.kicad_pcb out-silk --silk-text saved
node scripts/check-kicad-copper.js out-silk/lite.hqpcbx out-silk/v5.hqpcbx board.kicad_pcb --silk-text saved
```

正反丝印支持板级 `gr_text`、封装图形文字 `fp_text user` 和无边框 `fp_text_box` 的 `render_cache`。按归属、类型和对象标识匹配，逐字核对 KiCad 展开后的完整字符串和绘制角度。文本框按 KiCad 分行结果核对，保留制表符。缺少轮廓或不匹配时仍走原文字路径。位号、数值、带边框的文本框、铜区和阻焊沿用既有处理。

每个字形的第一组点为外环，后续点组为孔。反白字先建立旋转外框，再扣除字形。封装缓存已含平移、旋转和镜像，按板坐标将各岛和孔作为非铜层面写入正式表。该选项不会根据字体是否存在或比对分数自动启用。源板轮廓可能来自较早的字体版本，应将选项与实测结果一同记录。

铜区成面、同层分岛及热焊盘连接在导入侧处理。已有填充按实际轮廓保存，单个铜区同层的各岛共用 ACTUAL，导出只读取正式几何表。禁止按外观猜测热桥、补岛或从参考 Gerber 反推输入。

整板重铺确认某铜区没有实际岛时，制造导入保留 BASE 边界，清除旧填充，并且只在临时副本中移除该区 `fill` 的直接 `yes` 标记。这样 V5 不会把空区当作缺少缓存再单独补铺。热桥、分岛、网格选项及编辑态设置保持不变。未参与重铺的铜区保留原始内容。对附有 HQPCBX 回读数据的记录，发布前还要核对两路铜岛和分组等几何结果，避免重叠铜岛在逐层图像比较中漏检。见 [0238 和 0542 的双路回读对照](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#整板重铺后空区的双路回读)。

KiCad 制造导入将描边圆写为 `graphic_path`，填充圆写为 `area_figure`。出片沿描边圆的中心线按原笔宽画两段半圆，即使笔宽超过直径也保留原光圈。两种圆的外沿可能相同，光圈和半径由正式对象决定。见 [0983 六层铜及 25 板重新出片记录](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#描边圆与实心圆的复测)。

制造重铺遇到板级阻焊区和普通圆形、椭圆形或矩形焊盘时，若两面所有开窗都能由这些对象完整表示，导入器按 KiCad 的最小阻焊桥宽合并开窗。原始开窗和外扩后的开窗分别计算，各岛和所属孔写入正式面表。仅制造副本移除已经成面的焊盘阻焊层声明，防止重复出片。编辑重铺保留焊盘开窗归属。存在其他开窗来源或混合层时，继续使用原有对象导入路径。[阻焊与焊盘回归记录](../PCB_V5/temp-samples/PCB_Gerber_1000/Kicad-Min-Mask-Pad-Zone.md)

两路制造工程都用 CPR1 的轮廓和有向段表达铜面。圆弧用有符号的 `sweep_angle_deg` 表示方向。V5 回读文本工程时，直线缺省的整组圆弧参数和空精度包恢复为 SQL NULL，圆弧圆心坐标为零时保留零。制造铜区的主表和属性中都不写 `raw_geom_json` 或 `fill_options_json`。回归测试会把两份 HQPCBX 各自在 V5 回读为 SQLite 工程，检查分岛、直线空值和半圆方向。

KiCad 从文件版本 `20221018` 起支持 `zone_layer_connections`。对更早版本中开启 `remove_unused_layers` 且缺少连接表的过孔和镀通孔焊盘，两路在制造导入时按物理层检查禁铺区、BASE 孔洞和优先级。同级优先同网，随后用同网 ACTUAL 逐岛检查钻孔接触。孔中心在实铜内或孔壁与有限边相交、相切才算接触。过孔还按 KiCad 6 的 `IsConnectedOnLayer` 排除完全位于过孔盘内的孤岛。显式空表、已有连接表和新版文件均不补算。判定只影响正式盘栈的铜层集合，不修改热桥、开窗或铜岛轮廓。

解析铜区时，`*.Cu` 选取所有导体，`*In.Cu` 只选取实际内层，`F&B.Cu` 只选取两个外层。先按板内叠层合并通配、标准层名和同层别名，再按物理层归集 `filled_polygon`。省略层名的岛归入该铜区的首个启用层。若旧文件需要按最小线宽外扩，各层独立成面。验证见 Lite 的 `tests/kicadZoneLayers.test.ts`，包括物理层重名、同层多岛、热焊盘策略变化和有无描边两种缓存。

同网过孔的连接按 KiCad 的 `ConditionallyFlashed` 和 `IsConnectedOnLayer` 处理。先求两个孔的共同层区间，再逐层判断圆的交叠。常驻层取铜盘半径，条件层取钻孔半径，直径以整数纳米除以二。圆心重合或圆心距小于半径和时建立对象连接，恰好相切不建立连接。一个共同层接触后，只有共同跨度内的层能由这对过孔保留。端层、显式铜区连接和其他导体的连接分别处理。栈键使用纳米盘径、孔径、起止层和实际保留层集。

启用最小阻焊桥合并时，开窗并集中的孔只属于自己的外环。按 KiCad 的整数坐标和向左求交规则，在同一条 G36 轮廓内用往返线连接这些孔。孔内的独立开窗单独输出。整层清除极性会擦掉先画的岛。可用 Lite 的 `tests/kicadMaskPolygon.test.ts` 检查环内、孔内、孔中岛和环外四个位置。

普通板级及封装多边形、矩形和圆在制造导入时按 KiCad 的 `PlotShape` 分支处理。线型为 `dash`、`dot`、`dash_dot` 或 `dash_dot_dot` 时只画边线，即使图形声明了实心填充。零宽虚线没有出片面积。编辑导入保留填充定义，网格填充单独展开，启用最小桥宽的阻焊继续整层成面。双路回归见 `scripts/kicad-zone-isolation.test.js`。

封装内的矩形 `fp_text_box` 按局部坐标导入。边框开关、线宽和线型决定是否落笔，空正文仍可有边框。正文锚点按局部角度与边距计算，再随封装旋转、平移一次。曲线细分和虚线生成的直线段在写入正式表时按 KiROUND 对称取整，负半纳米也远离零。双路回归见 Lite 的 `tests/kicadFootprintBox.test.ts`。

自定义焊盘在导入时以整数纳米合并锚盘和原语。无显式圆角的实心 `gr_rect` 包含矩形本体，有笔宽时再并入四条圆帽笔画。实心 `gr_circle` 取圆心到端点的整数半径，加上笔宽整除二的结果，再离散和平移。旧式 `gr_arc` 的 `start` 表示圆心，`end` 表示弧起点，负扫角需交换端点。围成单岛时，内孔通过零宽往返桥写入正式焊盘轮廓，多个外环仍走复合路径。

自定义焊盘中的空心 `gr_circle` 按 KiCad 的 `TransformRingToPolygon` 计算内半径。先把圆心、端点和笔宽转为整数纳米，取整圆心到端点的距离，再减去笔宽整除二的值。内半径非正时按实心圆与其他原语求并，正内半径仍保留环孔。边界回归见 Lite 的 `tests/kicadPadRing.test.ts`。

检查自定义焊盘时可按闪光中心核对 Gerber 的 FreePoly 局部顶点和旋转角。比较闭环可消去相邻重复点、循环移动起点或整体反向，必须保留桥端的非相邻重复点。该检查用于定位差异，整层是否通过仍按同目录 Gerber 的显著差判断。

带 `remove_unused_layers` 的镀通孔焊盘按 KiCad 的 `PAD::FlashLayer` 和 `NEVER_FLASHED` 判断条件铜环。保留 `keep_end_layers` 指定的端层和 `zone_layer_connections` 指定的铜层。检查其他层的同网走线时，使用实际圆孔或旋转槽孔和有限线段、圆弧的笔画。只触及外圈、与孔壁相切或穿过弧的弦均不产生连接。铜形偏移不移动钻孔。钻孔及工艺层独立写入。

焊盘栈的 `front_inner_back` 和 `custom` 模式可按层给出独立的 `primitives`。单个无孔轮廓按本层尺寸和锚区成面，坐标只翻转一次，同侧阻焊和锡膏从该层轮廓计算。焊盘栈去重包含各层的实际轮廓，防止锚区尺寸相同的不同铜形共用定义。

独立的 `gr_arc` 和 `fp_arc` 若起点、中点和终点在整数纳米下完全重合，按 KiCad 最小 1 nm 半径保留整圆和原笔宽。多边形内的弧仍按点链规则处理。

读取 `polygon` 和 `filled_polygon` 时，每条轮廓独立建链。按 KiCad 的 `parseOutlinePoints` 和 `SHAPE_LINE_CHAIN::Append`，仅当直线终点与前一点的整数纳米坐标完全相同时才跳过该点。保留 1 纳米短边、弧的到达边和非连续重复点。往返桥两端会被再次访问，整环去重会破坏孔的连通关系。

边界中途回到起点时继续读取，直到 `pts` 结束。仅去掉与首点重合的显式尾点，闭合弧的参数随闭合边保留。共点的直线环按非零绕数成面，可在同一 BASE 下生成多个区域。V5 对已通过拓扑校验的单外环曲面及其直接孔保留原生线弧，避免再次做多边形并集时把圆弧离散为弦。ACTUAL 独立取自分层填充。

Lite 制造导入先在原生线弧上检查非相邻边。简单曲边保留圆弧，自交曲边按 V5 的 100 DBU 弦高离散。若单个真交点分出内部互斥的两条闭链，则用整数有理交点直接恢复两个非零面，保留一格高的三角形。其他自交路径使用非零绕数布尔。只有 BASE 参与此步骤，ACTUAL 的岛、孔和热桥仍按源层与源区写入。

两路制造导入对直边虚线矩形按 KiCad 绘图语义只输出描边，即使图形声明填充。编辑态填充和启用最小桥宽的阻焊仍按各自原有规则处理。

重铺脚本在展开贝塞尔曲线前先读取图元声明的全部层。仅包含 KiCad 标准绘图、注释、工程变更、边距及编号用户层时，保留原曲线及标识。层清单由标准层名和 KiCad 的 `UserDefinedLayersMask` 确定，混合层及未知层仍走原绘图转换。

自定义焊盘可由矩形或圆形锚盘、实心 `gr_poly`、带宽 `gr_line` 和三点 `gr_arc` 组成。两路在导入时按整数纳米做非零绕数并集。矩形由左上角加完整宽高构造，保留奇数纳米的余量。原语与锚盘共边时不放大锚盘或补描边。只有全部原语均可转换且结果为单个无孔外环时才使用该轮廓，有孔、多外环和其他原语仍由复合原语解析器处理。

多边形点列内的弧按 KiCad 的 `SHAPE_LINE_CHAIN::Append` 和 `SHAPE_ARC::ConvertToPolyline` 转换，使用 1000 nm 的弧链误差、原始起终点和半步角采样。实心多边形有笔宽时，按整数半宽外扩。独立 `gr_arc` 按 `TransformArcToPolygon` 由弦长和弓高计算笔画，外缘内接、内缘外切，两端各加半圆端帽。按 KiCad 的 `SEG::Distance` 计算中点到有限弦段的距离，先将平方距离舍入为整数，再开方取整。距离不超过 1 nm 的独立弧按直线笔画处理，笔宽增加该距离。以上步骤只用于焊盘原语，铜区已有的热桥及分层填充仍使用 ACTUAL。

旧版描边缓存先按 KiCad 的 `SHAPE_LINE_CHAIN::Simplify` 简化闭合直线链，再拆开往返桥还原孔。延长候选边时，所有中间点都必须落在边的包围盒内，且到线段的平方距离按整数纳米平方取整为零。含弧轮廓保留原有弧段。随后按非零绕数合并，以整数纳米半线宽外扩。外扩后重新成面，从孔的最左点向左求交并接入往返桥，孔内独立铜岛单列。

导入时先展开 zone 的层集合。`filled_polygon` 指定了 `layer` 时只归入该层，省略时按 KiCad `GetFirstLayer()` 取集合中的首层。铜层从顶到底排序，工艺层按 KiCad 的锡膏、丝印和阻焊等层序排列。这个归属在旧版描边外扩前确定。可编辑边界来自源 `polygon`，即使有多个填充岛也只按源边界建 BASE。

Lite 的制造导入入口为 `convertKicadForGerber`。核验时应重新打开两路 HQPCBX，检查每层 ACTUAL 的区域、轮廓和段，再对照清单中的 Gerber 层数。双面锡膏和板框也纳入全层统计。

设置 `KICAD100_LITE_ROOT`（包含 `dist` 的 Lite 目录）及 `HQPCB_CLI`（原生 CLI 可执行文件路径）后，在 js-gerbv 运行 `node --test scripts/kicad-zone-isolation.test.js`。测试在临时目录交错写入两层的填充岛。只改热连接方式、间隙和孤岛策略时，两次导入的正式铜形和铜层文件应保持一致。只移动顶层一个实际铜岛的边时，顶层输出必须改变，底层保持不变。缺少任一运行环境时测试显示跳过。

同一测试还会核对制造文件中的禁铺区内环、机械孔和细铜线。Lite 的 `convertKicadForGerber` 与 V5 的 `HQPCB_CLI convert 输入.kicad_pcb 输出.hqpcbx` 用正式焊盘层、路径和轮廓表达几何。禁铺区第一个 polygon 是外环，后续 polygon 是孔。只在制图层声明的机械孔保留钻孔，不生成铜盘。KiCad 走线和图形按正式线宽出光圈，测试会逐条核对 0.001 mm 走线和 0.00254 mm 图形。引脚局部热连接参数和禁铺规则只供编辑，制造转换不保存这些快照。测试在重新打开文件后监控字段访问，防止导出器在数据为空时仍尝试从快照回填。

在 `PCB_V5/temp-samples/PCB_Gerber_1000` 运行 `python3 _dual_work/run_timed_batch.py --run timed-final --only 0338 --redo` 可按原始输入复测两路并更新主表。也可运行 `node _dual_work/run_kicad1000_dual.mjs --only 0338 --paste --edge --skip-html`。仅有单路新结果时保留上一次完整的重铺记录。`--no-summary-report` 只写逐板报告和指定 JSON。

### 用工程规则计算铜区、丝印、阻焊和锡膏区并分别导入

板级和封装内的圆、矩形在导入时区分省略 `fill` 和显式 `(fill no)`。省略时按 KiCad 的初始零线宽和实际笔宽判定，零宽为实心，正宽为描边。显式空心且笔宽为零时使用 KiCad 默认的 0.10 mm 描边。两路将结果写入正式图形表，导出时无需读取源图元。

多边形、矩形同时声明外层铜和同侧阻焊时，阻焊描边宽度等于源笔宽加两倍外扩量，最低为零。显式 `solder_mask_margin` 优先，缺省时继承板级设置。单独的阻焊图形和铜层保留各自的笔宽。自定义焊盘的负余量对合并后的轮廓按整数纳米内缩。锡膏取 X 向余量，工程圆弧公差仅用于离散圆角。

两路在导入时逐面解析过孔盖油。过孔上的扁平 `(tenting front)` 只指定正面，背面沿用板级设置。嵌套写法中 `yes` 盖油、`no` 开窗、`none` 继承。导出直接读取正式过孔表的正背面状态。

启用最小阻焊桥宽时，普通自定义焊盘的实心直边多边形若有正线宽，两路先按半线宽和外侧误差计算该原语的描边，再对整盘并集施加有符号阻焊余量和外侧误差。零线宽原语不增加描边。铜与锡膏沿用各自的轮廓。可在设置 `KICAD100_LITE_ROOT` 和 `HQPCB_CLI` 后运行 `node --test scripts/kicad-zone-isolation.test.js`，复查正式表轮廓和实际开窗坐标。

旧版铜区同时声明 `net` 和 `net_name` 时，两路在导入阶段按显式名称查板级网络表。名称为空表示无网，新名称单独登记，缺少 `net_name` 时才沿用网号。BASE、各层 ACTUAL 及其所有岛使用同一网络身份。旧版条件铜环按该身份检查同层实际铜与孔的接触，热桥保留在实际轮廓中。

同名 `.kicad_pro` 的 `text_variables` 提供后备文本值。板属性即使为空也优先，封装局部字段仍在所属实例下展开。没有工程文件时保留未知占位符。仅凭板内字符串 `"board"` 不能把 `.kicad_pcb` 识别为工程。

正式轮廓只有在四条非零直边按顺序闭合、水平和垂直交替时才允许用轴对齐矩形替代。端点相差 1 DBU 的斜边和断口都保留原始段序。可在 Lite 运行 `node --import tsx --test tests/kicadExactRect.test.ts` 验证。

显式重铺时，临时副本还会刷新启用了 `remove_unused_layers` 的通孔焊盘及过孔的 `zone_layer_connections`。按对象类型和 KiCad 标识匹配，逐层读取重铺后的 `GetZoneLayerOverride`，只记录 `ZLO_FORCE_FLASHED`。空列表清除旧连接。端层保留、同网走线接触仍由各自规则处理。焊盘按 UUID、所属封装、焊盘号和局部纳米坐标对应。封装未写 UUID 时，其余标识必须唯一。歧义或未匹配的连接会报错。原板直导保留原始连接信息。

旧版过孔省略钻径时，显式重铺入口在载入工程后读取 KiCad 的 `GetDrillValue()`。同一网络的普通过孔和微孔分别取其生效的网络类钻径，保留单孔显式指定的正钻径。重开 HQPCBX 后比较两端的正式钻孔、网络、层跨度和逐层铜环。

带轮廓字体的工程需要在导入和 Gerber 导出时使用相同的字体目录和 Fontconfig 配置。KiCad 同时请求粗体、斜体时依次传入两个 `FC_STYLE` 值。可以用 `fc-match 'Family:style=Bold,Italic'` 检查实际字面。缺少指定字体时，记录字体文件和配置版本，单列不同环境的比对结果。

千板批测中，已记录 `fontConfig` 的工程会在转换前核对配置文件及 `fc-match` 选中字面的 SHA-256。两路都需使用记录中的配置。独立复验 0968、0591 时将 `FONTCONFIG_FILE` 设为 [字库复验记录](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/font7-20261229/profile.json) 中相对于样例集根目录的配置文件绝对路径，保持到两路导出结束。更换环境后须从原板重铺，文字避让也可能改变实际铜区。应用日常打开文件的字体设置保持不变。

双路重铺脚本从原板及同版工程计算制造区域。使用带 `pcbnew` 的 KiCad Python、已构建的 Lite 和 PCB_V5。工程文件须与板同版本。默认查找同目录的同名 `.kicad_pro`，缺失时查找同名 `.pro`。两者都没有时检查下述同提交工程清单，仍找不到工程则报错。可用 `--project` 指定确切文件。`.kicad_dru` 默认从工程文件旁读取，也可用 `--rules` 指定。可通过 `KICAD100_LITE_ROOT` 和 `KICAD100_V5_CLI` 指定构建路径。

清单中的上游路径指向 ZIP 内的板时，可用 `--archive-board 'original.zip!/hw/Board.kicad_pcb'` 代替 `--project` 和 `--rules`。提供清单固定提交的 ZIP 及精确条目路径。脚本先核对 ZIP 内 PCB 与本地原板的 SHA-256，再将包内同目录、同名的工程设置和可选规则复制到临时目录，优先使用 `.kicad_pro`。PCB 或设置条目重复、缺少同名工程或原板字节不同时会报错。两个导入器读取本地原板。参考 Gerber 始终取自该原板旁的 Gerber 目录。

旧版 `.pro` 的 `version` 可位于文件头或 `[pcbnew]` 段。仅在其他分区声明版本号的文件无法通过校验。KiCad 的设置管理器在临时目录中迁移工程。工程设计设置从版本 1 迁移到版本 2 时，阻焊外扩、最小阻焊桥宽、锡膏余量及比例回到板级 setup。导入脚本读取 KiCad 的实际值，长度按整数纳米转换，保留封装和焊盘覆盖值。

```bash
export KICAD_PYTHON=/Applications/KiCad/KiCad.app/Contents/Frameworks/Python.framework/Versions/Current/bin/python3
python3 scripts/import-kicad-zones.py Board.kicad_pcb /tmp/board-zones \
  --project original/Board.kicad_pro
PYTHONPATH=../gerber_compare ../gerber_compare/.venv/bin/python \
  scripts/compare-kicad-gerber.py --both Board.kicad_pcb /tmp/board-zones
```

`--both` 只读取一次原板旁的 Gerber 层清单。Lite 与 V5 依次对照同一组参考文件，任一通路有失败层或缺失非空层都会返回非零退出码。两份输出若发生相同的偏移，也会分别报差。

[工程规则双路复验](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_PROJECT.md)列出原始 PCB 和对应提交的工程设置、规则及逐层结果。完整双路重铺记录按板号去重后计入[千板主表](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000.md)。V5 命令行在另存 HQPCBX 前等待后台空间索引重建结束，避免 SQLite 共享库的表锁干扰导出。

铜区按原板层表中的文件标识回填，保留自定义铜层名，忽略可选显示别名。丝印、阻焊、锡膏区取各自的实际岛和往返桥，按 KiCad 文件标识（如 `B.SilkS`）写层。阻焊和锡膏仍应用各自的开窗规则。启用最小阻焊桥合并时，圆形焊盘和整数半轴相等的椭圆焊盘在板上形心采样，焊盘角度只影响非圆腰孔的轴向。

也可分别调用生产入口。Lite 的 `kicad-hqpcbx` 同样支持这些重铺参数。

```bash
../PCB_V5/lite/dist/hqpcb-lite-cli kicad-gerber --in Board.kicad_pcb \
  --out /tmp/Board.zip --hqpcbx /tmp/Board.lite.hqpcbx \
  --refill-zones --kicad-project original/Board.kicad_pro
../PCB_V5/cmake-build-release/Runtime/App/HQPCB_CLI convert Board.kicad_pcb \
  /tmp/Board.v5.hqpcbx --refill-zones --kicad-project original/Board.kicad_pro
```

两端独立启动各自随包的 `refill_zones.py`，可用 `--kicad-rules FILE` 指定自定义规则。普通铜区按 KiCad 的 `uuid` 或旧版 `tstamp` 精确匹配。旧式十六进制时间戳重复时先按板上物理层名区分。同一层仍重复时，按源 polygon 的外环和内孔顺序逐点核对 KiCad 整数纳米坐标。匹配只使用设计边界，不读取缓存岛、填充结果或参考图形。边界仍重名、坐标不一致、标识缺失或无法匹配时中止导入。禁布区参与规则计算，保留其原始定义。脚本在隔离目录更新实际填充，保留原始边界、网络、连接规则、各层铜岛和往返桥。更新旧式描边填充时同步标记实际边界，避免导入后再次扩张。

对于包含泪滴区或启用了泪滴的焊盘、走线和过孔，两端在另一份临时副本上调用 KiCad 10 的 `pcb drc --refill-zones --save-board`。KiCad 会先更新泪滴，再计算普通区。导入器只取计算出的填充和带有 `(attr (teardrop ...))` 的生成区集合。旧版数字网络按原板声明的网络名精确还原，找不到唯一网络时报错。可用 `KICAD_CLI` 指定可执行文件，macOS 自带 Python 默认使用同一 KiCad.app 中的 CLI，其他环境从 PATH 查找。重铺不读取参考 Gerber。

双路脚本的输出目录须为新目录。两路分别生成 `lite.hqpcbx` 和 `v5.hqpcbx`，重新打开并核对 BASE、ACTUAL、网络及分岛后，导出到 `lite/` 和 `v5/`。比较命令始终指向原始 PCB，复核它旁边的全部 Gerber 层。重铺结果通过完整性校验后整板计入正式报告。

对于已核实没有同名工程和自定义规则的独立 PCB，可显式执行 `python3 scripts/import-kicad-zones.py Board.kicad_pcb /tmp/board-zones --standalone`。脚本让 `KICAD_PYTHON` 中的 pcbnew 在私有副本上载入并另存本板设置，再由两端分别从原板重铺。所选来源存在同名工程、规则或固定提交清单时拒绝执行。`--standalone` 不能与 `--project` 或 `--rules` 合用。主表对这类记录标注“独立板重铺”。

若解压后另补了上游工程，又明确要求重现 ZIP 中的独立板，可同时指定原包的精确条目。以下命令保留本地补充的设置，导入只使用包内独立板，比较仍读取本地原板旁的 Gerber。

```bash
python3 scripts/import-kicad-zones.py Board.kicad_pcb /tmp/board-archive \
  --standalone --archive-board 'original.zip!/hw/Board.kicad_pcb'
python3 scripts/compare-kicad-gerber.py Board.kicad_pcb /tmp/board-archive --both
```

ZIP 内的 PCB 条目必须唯一，内容摘要必须与本地原板一致。脚本检查该条目的同名设置、规则和 `kicad-source` 清单，仅复制 PCB 到隔离目录。[0608 的复验和上游对照](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#0608-按原包独立重铺)分别保留两套输入。批测复跑按归档摘要核验独立板和生成的工程。另有明确制造日期的记录会校验同目录作业单，重铺前两路使用相同的日期。

显式重铺时，Lite 和 V5 的共享导入脚本也会处理 `gr_curve` 和 `fp_curve` 的点线、虚线和点划线。用 KiCad 的有效设计公差离散曲线，按出图参数和笔宽连续推进描边，跨顶点保留未走完的墨段和间隙。转换结果作为板级或封装局部直线进入常规导入，实线曲线保持原有路径。这个步骤依赖 pcbnew，普通直导不会执行。

### 单独诊断重铺差异

如需解释制造时重铺造成的差异，可在临时目录用相同版本的 PCB、工程设置和自定义规则复现。脚本从同名文件读取 `.kicad_pro` 和 `.kicad_dru`，也可用参数指定来源。该诊断需要支持 `pcb drc --refill-zones --save-board` 的 KiCad CLI。

```bash
python3 scripts/prepare-kicad-gerber-source.py Board.kicad_pcb /tmp/board-prepared \
  --project original/Board.kicad_pro --kicad-cli /path/to/kicad-cli
```

临时副本会改变 `filled_polygon`，结果单列为诊断记录。保留原始 PCB 和同目录 Gerber，单独的 KiCad 直绘诊断不能代替两路导入导出的结果。诊断时记录原板版本、工程文件版本和 KiCad CLI 版本。

### KiCad 原板逐层核对

发布后运行 `python3 scripts/check_kicad_copper_reports.py ../PCB_V5/temp-samples/PCB_Gerber_1000`。检查器按清单定位原板，同目录 `Gerber/*.gbrjob` 的物理层号决定参考文件。它分别核对 Lite、V5 的主表可见失败项、`timed-final` 逐层数据、逐板 Markdown 及已有的结果 JSON。即使仍为 FAIL，显著差变化一个像素也会报出。空列表表示记录一致，实际达标情况见[千板报告快照](REPORT_Kicad1000_DIRECT.md)。

需要定位大铜差时，可在独立目录 `<直绘目录>/<四位板号>/<物理层名>/` 放入原板的逐字节副本和该层的 KiCad 直绘文件。每层只放一个 Gerber。直接绘制使用 `kicad-cli pcb export gerbers --no-protel-ext --layers <物理层名> -o <该层目录>/ <原板副本>`，不重铺。执行以下只读检查可复核该批次显著差最大的五个铜层。

```sh
root=../PCB_V5/temp-samples/PCB_Gerber_1000
python3 scripts/check_kicad_copper_edges.py "$root" \
  "$root/_dual_work/timed-cu-sync-20261226/verified-direct.json" "$native_dir"
```

`native_dir` 指向直绘目录。脚本核对原板、参考文件和双路导出文件的摘要，比较 G36 区域中以纳米为单位的有向直边及其重数。仅支持本批次的毫米制六位小数、单轮廓直线区域。检查不更新成绩，达标判定始终使用同目录参考的全层像素差。

归档复核可运行 `python3 scripts/check_kicad_copper_edges.py "$root" --cached-top 100`。按主表各板层两路显著差的较大值取前 100 层，分别比较归档输出、同目录 Gerber 和 `_kplot_cache`。输出中 `missingVsCached` 与 `extraVsCached` 记录相对缓存缺失和多出的有向边数。缓存只供诊断，缺少缓存或遇到不支持的区域命令时会报错。

优先看 `lite`、`v5` 下的 `missingVsReference` 和 `extraVsReference`。它们分别统计与同目录物理层 Gerber 相比缺失和多出的 G36 有向边，包括重复边。`cachedPlot` 下的同名字段可定位原板直绘就存在的差异。`sameDirectedEdges` 只核对 Lite 与 V5 彼此的有向边和重数。每路另对直绘缓存计算 `missingUndirected`、`extraUndirected` 和 `sameSignedBoundary`。前两项只忽略端点顺序。后一项按整数方向和叉积区分直线，沿每条直线累计带符号的起止事件，往返切口和共线分段可精确抵消。这些字段不参与评分，也不判断焊盘、走线或不同极性的叠加效果。

KiCad 的直线填充铜图形（`fp_poly`、`gr_poly`）在两路导入时按单个对象处理。在 KiCad 板坐标系以整数纳米求非零绕数并集，逐岛写入 `area_figure`，外环和直属孔共享面 ID，孔内岛另建面。导出时只串接正式段，按所属外环向左切孔，避免局部孔清除相邻铜图形。板级直角实心铜矩形按 KiCad 的 `PCB_SHAPE::Normalize` 规范起止角。封装实心直角铜矩形先转换到板坐标，旋转角为 90° 的整数倍时从左上角向右出边，其他角度按单个多边形成面。圆角弧段和已保存的 `filled_polygon` 保留各自的导入流程。两路导入都区分板级制造区与封装禁布区，后者直接保留板坐标、层和用途。封装内普通区的缓存岛不作为独立铜面、阻焊或锡膏开窗输出。验证 V5 时应显式构建 `BuiltinKicadImportPlugin`，核对应用加载的插件与构建产物是否相同，再重新打开 HQPCBX 核对岛孔归属。

[前 500 个直导铜层的逐边核对](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/timed-cu-fprect-20261226/top500.json)覆盖 234 板。运行 `--cached-top 500` 可按当前主表复核。检查器区分 Gerber 扩展属性、注释和成面命令，避免把引脚名 `G36` 或 `G37` 算作区域起止。实测成绩见[16 板复跑说明](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#fp-rect-20261226)。

KiCad 轮廓字体阴文以整数纳米坐标旋转，按 KiROUND 构造包围框，并用整数有向面积恢复 Gerber 外环绕向。该规则只作用于 KiCad。两路输出仍按原板同目录 Gerber 验收，见[阴文几何修复与隔离复测](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#knockout-iu-20261226)。

[后续大铜差复测](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#cu-next-20261226)记录当前生产构建的双路实测及逐层增减，原板直导成绩与工程复验成绩各自保留。

[大铜差第十批](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_CU10.md)按原板单层最大差排序。复验同一工程时，在累计表中替换旧测量，并保留原批次归属。归档中保留当时的工程复验批次，主表只采用各板已核验的完整双路结果。

显式重铺时，板级文本框由 KiCad 在隔离副本内计算显示行。按 UUID 核对原文，在显示行与字形键一致时使用实际换行。两路仍校验角度并把字形轮廓转换为正式几何。普通直导不调用 KiCad 排版。

铜区审核兼容 V5 四列轮廓表和旧表。两种结构都按正式段检查相邻端点和首尾闭合，旧表还检查 `is_closed`。CPR1 的有符号扫角决定弧向，旧表按 `clockwise` 核对。

[铜层显著差前五](REPORT_Kicad1000_DIRECT.md#铜层显著差前五)按每个物理层对同目录参考的两路较大显著差排序。每行标明实际采用的输入，同一块板的不同层可同时上榜。[早期四板复查及可打开的工程](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_TOP5.md)保留原板缓存的对照数据。

在 js-gerbv 目录下设置好 `KICAD_PYTHON` 和两路运行环境后，可用同一块原板分别生成两组输出。下例使用 0338 的固定提交工程。直导对比有未达标层时返回非零退出码。请分别运行两组命令。

```bash
pcb=../PCB_V5/temp-samples/PCB_Gerber_1000/0338_KC-95555F8762F128_keyboard-ch32x-75/keyboard-ch32x-75.kicad_pcb
out=$(mktemp -d)
python3 scripts/import-kicad-zones.py "$pcb" "$out/direct" --direct
python3 scripts/compare-kicad-gerber.py "$pcb" "$out/direct" --both

python3 scripts/import-kicad-zones.py "$pcb" "$out/project"
python3 scripts/compare-kicad-gerber.py "$pcb" "$out/project" --both --report "$out/project.json"
```

`--direct` 保留原板填充缓存，不能与工程、规则、归档或独立板重铺选项合用。两组均从原板转换，重开正式工程导出后才读取同目录 Gerber。

`--both --report` 新建逐层 JSON，记录原板、参考文件和两路导出的 SHA-256，以及物理层、显著差、判定和错误。仅在参考与导出两份文件的摘要分别相同时复用已算出的 XOR，`xorSource` 标明计算来源。单层失败会保留两路明细并返回非零退出码。已有报告不会被覆盖。

启用最小阻焊桥宽时，两路共用的 `refill_zones.py` 在临时副本中按层合并有明确标识的单层阻焊实心多边形和板级文字。KiCad 的 `GenerateLayerPoly` 关闭笔画端点的圆弧半径补偿。导入时用 `ERROR_INSIDE` 还原笔画，普通文字按 `PCB_TEXT::TransformTextToPolySet` 的规则另加一次工程公差，反白文字沿用原间距。合并后按岛写入标准非铜区的外环、内环和填充面，避免把已成面的轮廓作为普通绘图再次外扩。原板直导不经过该步骤。见 [0118 两路复测及铜层对照](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#12-月-29-日按铜差复测的-14-块板)。

封装内的线性尺寸端点及标注文字已使用板坐标，沿用板级尺寸解析。KiCad 光绘遍历板级铜区和非铜区，封装内部的填充缓存不再重复出图，禁铺规则和设计边界仍保留。见[第十一批逐板证据](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_CU11.md)。

KiCad 的网格铜若已有本层 `filled_polygon`，网孔和热桥就已经存在于实际轮廓中。V5 只绘制这些轮廓，避免给同一层再生成一遍默认网格。未填充的层保留源网格模式。需要按工程规则重新出图时，使用同提交工程重铺。打开速度和缓存与参考之间的差异分开验收，见 [0338 复验](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_0338.md)。

#### 网格铜按同提交工程重铺

当原板和工程分开存放时，可在原板旁的 `kicad-source/` 放置 `Board.sources.json`、同名工程（`.kicad_pro` 或 `.pro` 只放一份）和可选的 `Board.kicad_dru`。清单中的 `commit` 记录 40 位提交号，`sha256` 以完整文件名为键，列出原板、工程和规则的 SHA-256。清单只记录来源和摘要，不存填充数据。[0338 的实际清单](../PCB_V5/temp-samples/PCB_Gerber_1000/0338_KC-95555F8762F128_keyboard-ch32x-75/kicad-source/keyboard-ch32x-75.sources.json)

显式工程和原板旁的同名工程优先。使用清单时，Lite 和 V5 分别在自己的隔离副本上校验输入。缺件、摘要不符、工程不唯一或混用外部规则时中止。`--standalone` 不能忽略所选来源内的已有清单。普通打开与原板直导继续读取板内缓存。

`import-kicad-zones.py` 在发布重铺结果前还会核对两路原板、工程、可选规则和重铺后 PCB 的 SHA-256。任一路摘要缺失、重复、格式错误或与另一路不符时，命令退出并清理临时目录。原板直导 `--direct` 不产生重铺摘要。

```sh
out="$(mktemp -d)/result"
python3 scripts/import-kicad-zones.py Board.kicad_pcb "$out"
node scripts/check-kicad-copper.js "$out/lite.hqpcbx" "$out/v5.hqpcbx" Board.kicad_pcb --refill-zones
export PYTHONPATH=../gerber_compare
../gerber_compare/.venv/bin/python scripts/compare-kicad-gerber.py --both Board.kicad_pcb "$out"
../gerber_compare/.venv/bin/python scripts/check-kicad-hatch.py Board.kicad_pcb "$out"
```

最后一条命令用于采用标准铜层名的 KiCad 板。独立重铺后，从显式网格填充区读取每条有向边，按整数纳米、方向和重数核对参考及两份 Gerber 的深色 G36 轮廓。未逐条匹配时返回 1。此项检查用于定位网格差异，整层验收仍以同目录 Gerber 的显著差为准。详见[14 板逐层与逐边报告](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_HATCH.md)。

可选的 V5 桌面回归命令为 `python3 scripts/check-kicad-hatch-open.py "/path/to/HQ PCB" Board.kicad_pcb Board.hqpcbx`。使用已有网格填充的板，脚本逐个打开临时副本，检查场景提交和重复铺网，等待延迟孔洞剖分、显示收尾及拾取预热。可用 `--max-follow-ms` 对打开事件后的显示收尾设置回归上限。计时不含程序启动，结束后仅关闭本次启动的测试进程。

`open_ms` 计到 V5 报告打开完成。`cpu_ms` 记录工作线程的孔洞剖分。`mesh_ms` 还包含等待和上传。`follow_ms` 从打开完成计到显示收尾，`total_ms` 从发起打开计到显示收尾。拾取预热另有定时延迟，检查其完成事件，不将等待时间计入显示耗时。

V5 显示单环时，端点完全相同且方向相反的割线在偶奇填充中抵消。按扫描带配对左右边，相邻带使用同一对边时共享一个梯形。保留原始折点，显式孔和带内交叉继续使用原有剖分器。该优化仅作用于显示网格。

[千板逐层进度](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000.md#逐层进度)按板号和物理层配对。原板 SHA-256、固定提交、同目录 `.gbrjob` 声明的物理层、参考文件摘要、阈值及两路全层完整性均须通过核验。正式数据保存在 `_dual_work/verified-refills/<板号>.json`。同一批次的两路新重铺通过核验后更新该板记录。新批处理日志还核对重铺副本摘要。

发布时从整板记录同步生成两路逐层 JSON、逐板报告和主表。未测量的耗时显示为 —。固定快照和最近一次变化都保留回退的层。`timed-final/remaining-copper.json` 包含所有仍未达标的板，包括已重铺的板，每板列出最大铜差层。

样板目录的 `_dual_work/` 部署 `scripts/kicad_layer_progress.py` 和 `scripts/kicad_refill_results.py`。运行 `python3 _dual_work/run_timed_batch.py --run timed-final --publish-only` 重新发布。单独直导或重发旧缓存不会覆盖已核验的重铺报告。在 js-gerbv 运行 `python3 -m unittest scripts.test_kicad_refill_results scripts.test_kicad_layer_progress scripts.test_check_kicad_copper_reports` 检查发布和比对逻辑。

V5 写入的 `|/` 可表示网名中的竖线，也可表示列分隔符后跟斜线。Lite 的 HQPCBX 表读取器按正式网络类的成员 ID、类名和表头列位置核验。有类表时要求成员唯一，无类表时要求两列间距均精确引用正式规则。只有拆分唯一才重绑定，缺引用或仍有歧义时保留原解析，由双路过孔及网络核验暴露差异。

使用已构建的 Lite 和安装了 `gerber_viewer` 依赖的 Python 环境。以下命令从原板生成新的制造用 HQPCBX 和 Gerber ZIP，比较时只读原板旁的 `Gerber/`。

```bash
../PCB_V5/lite/dist/hqpcb-lite-cli kicad-gerber --in Board.kicad_pcb \
  --hqpcbx /tmp/Board.hqpcbx --no-skip-hqpcbx --out /tmp/Board.zip
PYTHONPATH=../gerber_compare ../gerber_compare/.venv/bin/python \
  scripts/compare-kicad-gerber.py Board.kicad_pcb /tmp/Board.zip
```

第二个参数也可传入已导出的 Gerber 目录。脚本按唯一的 `.gbrjob` 中的 `FileFunction` 配对，逐一核对目录中的全部 `.gbr`。漏列、重复映射或缺少非空层都会报错。空参考层允许省略对应输出。比较保留文件原始坐标，平移和镜像造成的差异都计入结果。按 2540 DPI 和四像素连通域门槛计算显著差面积，丝印须小于 1 mm²，其余层须小于 0.05 mm²。

制造导入把源板边界和分层填充写入 BASE、ACTUAL 及轮廓段表，同一铜区同一层的多个岛共享 ACTUAL。导出不会按宿主热连接规则重铺。复验重铺副本时，仅替换第一条命令的输入及输出路径，比较命令仍指定原板和新 ZIP。

用下面的命令单独核对两份制造用 HQPCBX。默认从相邻的 `PCB_V5/lite` 加载已构建的 ORM，可用 `KICAD100_LITE_ROOT` 指定其他 Lite 目录。

```bash
node scripts/check-kicad-copper.js Board.lite.hqpcbx Board.v5.hqpcbx
node scripts/check-kicad-copper.js Board.lite.hqpcbx Board.v5.hqpcbx Board.kicad_pcb
KICAD_PYTHON=/path/to/kicad/python3 node scripts/check-kicad-copper.js \
  Board.lite.hqpcbx Board.v5.hqpcbx Board.kicad_pcb --refill-zones
KICAD_PYTHON=/path/to/kicad/python3 node scripts/check-kicad-copper.js \
  Board.lite.hqpcbx Board.v5.hqpcbx Board.kicad_pcb --project Board.kicad_pro
node --test scripts/check-kicad-copper.test.js
```

核对工程重铺时，`--refill-zones` 使用原板配套的工程或 `kicad-source` 清单。`--project` 可显式指定同提交的 `.kicad_pro` 或 `.pro`。规则文件默认随工程读取，也可用 `--rules` 指定。核验器在单独的临时目录用 KiCad 重新计算源填充，再按区和物理层检查两路正式表。即使两路同时沿用了错误的热连接或同时漏岛，也会报错。该检查不修改原板、工程或导出结果。见[14 板分岛与有向段核验记录](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/cu-priority14-20261229/source-groups.json)。

原板直导可以在最后传入原始 `.kicad_pcb`。此时脚本用 Lite 的扫描器读板并翻转 Y 坐标，按源区与铜层建立预期的分岛清单。它对照两份回读工程的 ACTUAL，逐项核对网络名、泪滴标记、岛的重数和有向边，包括孔的往返切口与热桥。相同层、相同网络下的两个区仍分别比较。旧式描边填充按扫描后的成面结果检查。通过后两路都返回 `sourceGroupsSha256`。这一步验证从扫描到持久化的过程，不能独立验证 Lite 扫描器本身，也不适用于拿原板检查重铺后的工程。

核验覆盖引脚、焊盘、走线、面、图形路径、线图元，以及铜区主表和下属几何、区域、轮廓、段表。既检查正式列，也检查 `properties_json` 内嵌对象及数组中的字段，拒绝非空的 `raw_geom_json`、`fill_options_json`、`fill_options`、`raw_pin_obj` 和 `raw_vx_item`。网络名等普通文本可以与字段同名。

同一铜区同层的实际铜岛共用一个 ACTUAL。BASE 和 ACTUAL 的每个区域都必须恰有一个外环，孔归到所属外环。多个外环合并成一个区域、孤立内孔、未归属的记录和断边都会使核验失败。按层、铜区、岛及轮廓类型比较有向段，允许数据库 ID 和岛的存储顺序不同。两路仍需各自导出 Gerber，与原板同目录的参考逐层比较。

自定义焊盘的圆环先按整数纳米计算内半径。内半径为正时，内孔用外切多边形，外缘用内接多边形，外半径等于内半径加完整线宽。将内孔反向，与锚盘、外缘和其他笔画一次按非零绕数求并，再按实际孔数写入往返段。内半径非正时按实心圆处理。多行文字的开头空行参与整段定位，空行不单独写标签，末尾仅移除一个存储换行符。

`netGeometrySha256` 将每个铜区的层、BASE、ACTUAL 和泪滴标记与 `constraint_net` 中的网络名配对。无网区单独表示，非零网络 ID 必须能解析。这样可发现同一组填充岛被移到另一网络的情况。两路网络序号允许不同。

板级文本框的 `angle` 只旋转文字，`start`、`end` 已在板坐标中。两路在导入时按文字方向计算锚点和排版宽度，核验字形时依照 KiCad 分行规则保留空行，仅去掉一个终止换行。匹配的轮廓进入正式面和有向段。文字或角度不符时按标签重绘。参见[铜层文本框复测及未对齐项](Test.md#2026-12-22-旋转文本框与实际铜岛直导复测)。

### 核对带切口的自定义焊盘

已有分板报告和两路出图后，可用以下命令复核 [12 板圆环记录](Test.md#圆环焊盘逐层核验)。

```bash
python3 scripts/kicad_bridged_pads.py ../PCB_V5/temp-samples/PCB_Gerber_1000 \
  0219 0230 0378 0402 0574 0594 0794 0833 0953 0955 0969 0991
```

命令只读分板结果、同目录 Gerber 和两路输出。它检查毫米制、六位小数的 FreePoly 宏，按同一条边的正向和反向记录识别往返切口。对每个铜层分别比较闪绘中心、旋转角、闭环顶点和重数，允许换起点、整体反向和去除连续重复点。缺失或多出闪绘时返回非零。此项只能验证带切口的闪绘，整层仍按显著差面积判定。

### KiCad 旋转长圆光圈

Lite 和 V5 导入后共用的 KiCad 光绘路径按 `GERBER_PLOTTER::FlashPadOval` 生成 `AMHorizOval`。竖长盘先交换长短轴，源角加 90°，大于 180° 时减一次 180°。长短轴之差先按整数纳米除以二，再旋转正、负两端。输出保留正端在前的有向参数。两端对调时理想轮廓相同，比较器在栅格化宏的过程中可能产生边缘像素差。测试同时核对铜层和阻焊层的完整光圈参数。

泪滴由源文件的 `(attr (teardrop (type padvia)))` 或 `track_end` 声明。制造导入把直线边界及其孔按整数非零绕数成面，同一源边界可以有多个 BASE 区域。含弧边界保留正式弧段。每个铜层的已有填充独立写入 ACTUAL，空层不会补画泪滴。热焊盘的连接状态取自实际铜形，不根据孔径、名称或优先级推断。

当布尔运算后的 BASE 在完全相同的整数顶点上形成多个闭环时，导入器拆出有向闭环，按相对绕向和包含关系区分同向的岛、共点的孔与孔内岛。该步骤只处理设计边界。ACTUAL 中表示热桥或内孔的往返段保留原序，独立填充岛仍归入同一源铜区和目标层。

`sha256` 对照实际铜形，`baseActualSha256` 核对每个铜区的边界与实际填充配对，`teardropSha256` 另核验泪滴的层、BASE 与 ACTUAL 的归属，包括未填充的泪滴。BASE 闭环允许换起边，方向和整数坐标仍须相同。任一摘要不同，核验命令返回非零。

`viaLayersSha256` 通过对象树关联过孔、焊盘栈、铜环与钻孔。每个过孔按实际坐标、网络名、跨度、钻径及各层铜环尺寸核对，保留重数。铜环可能被同层实心铜区覆盖，所以还要单独核验这些表。两路导出的面积都通过也不能替代这项检查。

KiCad 10 的具名走线和过孔直接按对象内的网名关联。旧格式按板级编号查找，零号保持无网。路径负责保存网络，走线段只写几何列。未指定正钻径的旧式过孔使用板内网络类的普通孔或微孔钻径，显式钻径优先。制造导入重铺后，按对象身份更新条件铜环的区域连接，清除失效的旧层列表，独立保留走线连接。可用 `scripts/kicad-zone-isolation.test.js` 和 `scripts/test_import_kicad_zones.py` 验证两路重新打开工程后的关联及闪绘位置。

### 查看千板对齐进度

[KiCad1000 主报告](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000.md)分别统计整板和逐层成绩。按板号与层名配对后，“仅一路达标”表示两路的通过判定不同。即使此项为零，仍需查看每层对同目录 Gerber 的显著差。主报告保留固定快照以来的累计变化和最近一次成绩变化，重复发布不会抹掉上一次分层差值。

自定义焊盘的正余量在导入时按整数纳米外扩。两路按半径和弦高确定圆角分段，按外环与孔写入正式开窗轮廓。阻焊最小桥宽只作用于阻焊。锡膏层独立计算本层余量。[分批复测记录](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md)区分旧主表和代码改动前的即时基线。

### KiCad 图形网格

制造导入在封装放置后展开 `hatch`、`reverse_hatch` 和 `cross_hatch`。斜线截距和交叉网格的原点取自板坐标。原图形保留描边，填充岛、直属孔和孔内的独立岛写入正式面、轮廓和段表。铜区的实际填充仍由各层已有的铜岛决定。

配置 `KICAD100_LITE_ROOT` 和 `HQPCB_CLI` 后运行 `node --test scripts/kicad-hatch.test.js`，可验证负坐标的网格相位、反向斜线、交叉填充和孔内岛的归属。两路都重新打开 HQPCBX 再导出。

单行 Newstroke 的网格避让使用字进和墨迹边界。更新 `lib/hershey-newstroke.json` 后，运行 `node scripts/kicad-hatch-ink.js` 可从同一份字体表重新生成原生导入器的 `KicadHatchInk.inc` 内容。输出只包含字体度量，与具体板和 Gerber 无关。

### KiCad 轮廓文字和非铜区

板级文字按 KiCad 的完整内建名展开。标题栏日期用 `${ISSUE_DATE}`，文件名用 `${FILENAME}`，工程名用 `${PROJECTNAME}`。`${DATE}`、`${FILE}` 和 `${PROJECT}` 由普通变量定义，未定义时保留原文，显式空值仍展开为空串。

缺少指定字体时，Lite 保留 Fontconfig 选中的文件和字面索引。复验前用 `fc-match -f '%{file} %{index}\n' 'DejaVu Sans Mono'` 等命令核对实际选择。搬移配置目录后，用 `fc-conflist` 确认加载的是原来的规则目录，再核对字体文件哈希。

两路导入均在解析时处理文本缓存的有效期。普通板级文字、封装文字和属性按正式标签重绘。文本框和表格只在声明了字体、缓存文字与角度均相符时转换缓存轮廓。阴文先扣除字形，孔内的实心岛单独建面。阻焊、锡膏和丝印区域只转换已有的分层填充，缺少填充时不从边界补面。

复现实心轮廓字时，两路共用同一份 FreeType 探针和 Fontconfig 配置。探针需要 FreeType、HarfBuzz、pkg-config，样式读取需要 `fc-scan`。在 js-gerbv 源目录执行以下命令。

```bash
cc -O2 scripts/ft-kicad-outline.c $(pkg-config --cflags --libs freetype2 harfbuzz) -lm -o scripts/ft-kicad-outline
export JSGERBV_KICAD_FT_PROBE="$PWD/scripts/ft-kicad-outline"
node --test scripts/kicad-outline.test.js
```

如需补充本机字体目录，在独立的 Fontconfig XML 中用 `include` 引入系统配置，用 `dir` 指定字体目录，并将 `FONTCONFIG_FILE` 指向该 XML。整批使用同一个环境。记录实际的字体文件和版本，缺字时的系统替代会影响所有含文字的层，包括铜和阻焊。未随 npm 包分发探针或字体。

当出片环境将字重为 `FC_WEIGHT_BLACK`、首个样式名为 `Regular` 的字面标记为 `Black` 时，在上述 XML 的 `</fontconfig>` 前加入 `<include>/绝对路径/js-gerbv/scripts/kicad-manufacturing-fonts.conf</include>`。该配置同时作用于 `fc-match` 和 `fc-scan`，避免对已有 Black 字重的字面再次合成粗体。原生对照、Lite 和 V5 使用同一配置，复验时核对配置、字体文件的 SHA-256 和字面索引。

更换探针源码后先重新编译，再在 PCB_V5 的 `lite` 目录运行 `npm run build`，使两路使用相同版本。KiCad 轮廓字的归一化坐标以 17 位有效数字传递。按 KiCad 的整数行框和行宽对齐，镜像、旋转和平移完成后再向零截断到整数纳米。正片带孔字形由 Lite 的 `kicadGlyphRegions` 分字求非零绕数并集，在各自外环内向左切孔。此过程只处理文字，铜区的成面、岛孔和热焊盘连接由导入侧解析。

KiCad 请求斜体而匹配的字体族缺少该样式时，探针在 HarfBuzz 排版后使用 KiCad 的 12° FreeType 矩阵。字形轮廓改变，字距保持不变。已匹配的斜体字面不再倾斜。验证时以原板同目录的 Gerber 为准，局部原生出图仅用于定位差异。

轮廓文字在制表符处分段排版，制表位间距为四个空格。测量行宽时从板上实际 X 坐标出发，以板坐标原点为基准。确定行对齐偏移后，再以文字锚点为基准计算制表位，最后执行镜像和旋转。负坐标使用与 KiCad 相同的有符号余数。

与 KiCad 10 的 `OUTLINE_FONT::GetTextAsGlyphs` 一致，逐个绘制 HarfBuzz 返回的字形，同一字符簇内的附加符号也参与绘制。每个轮廓放在当前游标位置，再将包含字距调整的 `x_advance` 加到整数游标。探针不额外用 `x_offset` 或 `y_offset` 平移轮廓。TrueType 二次曲线按 KiCad 的抛物线积分分段方法及默认 `FontErrorSize=2` 计算采样位置。

默认 `JSGERBV_KICAD_KERNING=native` 保留本机 HarfBuzz 的排版。需要把旧式字距全部计入前一个字形的制造环境可显式设置 `JSGERBV_KICAD_KERNING=advance`。探针的 `--kern-advance` 只处理从左到右、单个水平 format 0 子表的版本 0 `kern`。若有 GPOS 的 `kern` 特性或 AAT 的 `kerx` 表，仍由 HarfBuzz 排版。符合条件时先关闭 HarfBuzz 的字距调整，再用 FreeType 的 `FT_KERNING_UNFITTED` 读取整对字距，在整数游标截断前计入一次。字距模式参与排版缓存键。重铺复测时两路整板共用登记的 `fontConfig.legacyKerning`，未登记此项的字体配置沿用 `native`。导入器和导出器均不读取参考 Gerber 来决定排版。

KiCad 反白笔画字使用正式文字表里的声明笔宽定位。Lite 将它作为内存参数 `layoutStrokeWidth` 传入，挖空轮廓和外框边距使用限宽后的 `strokeWidth`。例如字宽和字高均为 3.5 mm、声明笔宽为 1 mm 时，定位用 1 mm，挖空用 0.875 mm。省略排版笔宽时，两者均使用 `strokeWidth`。

KiCad 字形探针在镜像、旋转和取整前，按 FreeType 原轮廓方向和各闭环绕向标记实心笔画。孔归入包含首顶点的第一个外环，无归属的轮廓独立保留。这样交叠的同向笔画仍是独立实心轮廓。修改探针源码后请重新编译，再构建 Lite。

KiCad 反白轮廓字按字形保留外环和内孔。两条出片路径共用 Lite 的 `kicadKnockoutRegions`，先在整数纳米坐标中逐字处理字孔，再从反白框扣除笔画的并集。相减后重新分岛，保留切口在共线边上的交点，逐岛把孔接回所属外环。只输出局部实心区域，避免清除已有铜面。这个步骤只处理文字，铜区仍使用导入时转换好的分岛与实际填充面。

核对反白铜字时，将同目录 Gerber 的整层验收和本机 KiCad 的几何核对分开记录。若两路和本机 KiCad 共用同一替代字体，即使区域逐边一致，仍可能与随板出片不同。

KiCad 字体集合与可变字体共用 `fontFaceIndex`。传递 Fontconfig 的完整索引，保留集合内字面编号和命名实例编号。轮廓、排版和合成粗斜体判断均区分字面。省略时取第 0 面，指定非零索引且 FreeType 无法读取时会报错。

使用与重铺相同的 `FONTCONFIG_FILE`，从两份工程核对反白铜字。下例的 `OUT` 指向双路导入目录。

```sh
node scripts/check-kicad-knockout-fonts.js "$OUT/lite.hqpcbx" "$OUT/v5.hqpcbx"
```

输出按铜层和字体声明列出文字数量、实际文件摘要、字面索引、字族、样式和字重。两路选择不一致时命令失败。两路相同仍应检查 `exactFamily` 和实际样式。该字段只核对字体内部的字族名称，不能确认参考机的字体版本。脚本不读参考 Gerber，也不改变选字。若字库更新，需用同一配置重铺两路并核验整层，单独替换导出时的字形会留下旧的铺铜避让。

[0305 的制造配置](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/sitka-ttc-20261229/fonts.conf)在原字库上增加一个私有目录。原板声明 `Sitka:style=Bold`，Fontconfig 从 `SitkaB.ttc` 1.10 选出 Sitka Text Bold，集合索引为 1。两路重新铺铜后，[底铜显著差](../PCB_V5/temp-samples/PCB_Gerber_1000/REPORT_Kicad1000_NOTES.md#0305-反白铜字与-sitka-粗体)从 118.2661 降为 0 mm²。字体文件未随仓库分发。换机或清理缓存后，复测需恢复有权使用的同摘要文件，按[登记记录](../PCB_V5/temp-samples/PCB_Gerber_1000/_dual_work/verified-refills/0305.json)核对实际字面、配置与字距模式。

不同 FreeType、HarfBuzz 版本可能影响轮廓和字距。macOS 上复现 KiCad 10.0.7 的出图环境时，可用下列命令改为链接该应用随附的动态库。生成的程序依赖该安装路径。修改探针后重新编译并构建使用它的 Lite 运行包。

```bash
frameworks="/Applications/KiCad/KiCad.app/Contents/Frameworks"
cc -O2 scripts/ft-kicad-outline.c $(pkg-config --cflags freetype2 harfbuzz) \
  "$frameworks/libfreetype.6.dylib" "$frameworks/libharfbuzz.0.dylib" \
  -Wl,-rpath,"$frameworks" -lm -o scripts/ft-kicad-outline
export JSGERBV_KICAD_FT_PROBE="$PWD/scripts/ft-kicad-outline"
node --test scripts/kicad-outline.test.js
```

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
