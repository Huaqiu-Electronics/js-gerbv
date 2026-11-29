# js-gerbv

Node N-API 封装 [efa/gerbv](https://github.com/efa/gerbv) 核心导出路径（RS-274X / Excellon）。

仓库：https://github.com/Huaqiu-Electronics/js-gerbv

> 与 libgerbv 一并使用时，整体按 **GPL-2.0-or-later** 义务理解（见 `package.json`）。根目录 `LICENSE` 为仓库初始文件。

## 布局

```text
prebuilds/<platform>-<arch>/gerbv_node.node   # CI / 本机 pack 产物
build/gerbv_node.node                         # 本地 cmake 输出
vendor/gerbv/                                 # 构建时浅克隆（gitignore）
index.js                                      # 按平台加载
```

`platform-arch` 例：`darwin-arm64`、`linux-x64`、`win32-x64`。Windows 还会拷贝 glib 等运行时 DLL 到同目录。

## 本机构建

| 平台 | 依赖 |
|------|------|
| macOS | `brew install glib pkg-config cmake ninja meson libpng`；Node ≥ 20 |
| Linux | `libglib2.0-dev pkg-config cmake ninja-build meson libpng-dev` |
| Windows | MSYS2 mingw64（`glib2`/`pkgconf`/`gcc`/`meson`/`ninja`；自动检测 `C:/msys64`），或 CMake + vcpkg `glib`/`cairo`（设 `VCPKG_ROOT`） |

```bash
npm install
npm run build    # ensure-gerbv → ensure-min-cairo → cmake → pack prebuild
npm run smoke
```

`ensure-min-cairo` 会编**精简静态 Cairo**（仅 image+png，无 X11/fontconfig）；Windows 上同样会把 cairo/pixman/png/zlib 静态链进 `.node`，prebuild 运行时只带 glib/intl/pcre2（darwin-x64 交叉另含 libiconv）与 C++ 运行时。跳过：`MIN_CAIRO_SKIP=1`。

可选：`GERBV_SRC=/path/to/gerbv` 指向已有 efa/gerbv 树，跳过克隆。

### 打 prebuild（下次怎么打）

| 目标 | 命令 | 说明 |
|------|------|------|
| 当前本机架构 | `npm run build` | 产出 `prebuilds/<platform>-<arch>/`（如 `darwin-arm64`） |
| 仅打包已编好的 `.node` | `npm run pack` | 读 `build/gerbv_node.node`（或 `GERBV_ADDON_PATH`） |
| **darwin-x64**（Apple Silicon 交叉） | `npm run build:darwin-x64` | 交叉编 pcre2/libiconv/libintl/glib + min-cairo → `prebuilds/darwin-x64/` |
| **darwin-x64**（Intel Mac） | `npm run build` | 原生 x64，与 arm64 同流程 |
| 全平台 | 推 CI / `workflow_dispatch` | `.github/workflows/ci.yml` 矩阵上传 artifact |

```bash
# 本机（arm64 / Intel）
npm run build
ls prebuilds/darwin-arm64/   # 或 darwin-x64

# Apple Silicon → 交叉打 darwin-x64（需 cmake / ninja / meson / pkg-config）
npm run build:darwin-x64
ls prebuilds/darwin-x64/
# gerbv_node.node + libglib + libintl + libiconv + libpcre2

# 强制重建交叉依赖前缀
DARWIN_X64_FORCE=1 npm run build:darwin-x64

# 仅重新 pack（少见）
GERBV_PREBUILD_ARCH=x64 GERBV_ADDON_PATH=./build-x86_64/gerbv_node.node npm run pack
```

注意：arm64 上的 Node **不能** `require` x64 的 `.node`；`darwin-x64` 用 CI Intel runner 或真机 x64 Node 做 smoke。交叉产物目录：`vendor/darwin-x64-deps/`、`vendor/min-cairo-prefix-x86_64/`、`build-x86_64/`（均 gitignore）。

## 在应用中使用

```js
const gerbv = require("@huaqiu/js-gerbv");
// unit: 输入单位（native 侧换算为 inch）；precision: 换算后 inch 小数位
const img = gerbv.createImage({ unit: "mm", precision: 6 });

// 多段线：起点在 createPolyline；add* 只给下一点
const pl = img.createPolyline(0, 0, 0.25);
pl.addPolylineLine(12.7, 0);
pl.addPolylineArc(6.35, 0, 6.35, 6.35, false);
pl.addPolylineSpline([[8, 8], [10, 4], [12, 6]], { degree: 3 });
pl.endPolyline();

// 区域：起点在 createPolygon；add* 只给下一点
const poly = img.createPolygon(0, 0);
poly.addPolygonLine(12.7, 0);
poly.addPolygonArc(12.7, 6.35, 12.7, 12.7, false);
poly.addPolygonBezier2(6.35, 15, 0, 12.7);

const hole = poly.createHole(3, 3); // 起点在 createHole
hole.addPolygonArc(5, 5, 7, 3, false);
hole.addPolygonSpline([[5.5, 7], [4, 6], [3, 3]], { degree: 3 });
hole.endHole();

poly.addCircleHole(9, 6, 2);
poly.endArea();

img.addRect(15, 0, 10, 8).addCircleHole(20, 4, 2.5).endArea();
img.addCircle(30, 4, 6).endArea();
img.addCircleRing(40, 4, 8, 1.5);
img.addText(0, 12, "SILK", { height: 2, strokeWidth: 0.2 });
// 中文：fontFile:"system"（或省略）用系统默认 TTF/OTF；也可传具体路径
img.addText(0, 8, "中文", { height: 2, fontFile: "system" });
// createPolygon + createHole：H/V cut-in 单轮廓挖空（兼容忽略 LPC 的在线查看器）

img.setLayerColor("#c9a227");
img.setObjectColor("#ff4d4f"); // 对象色
img.setNetColor("#40c463"); // 网络色（最高优先）
// 绘制后可 setObjectColor(null) / setNetColor(null) 清除

const gbr = img.exportRs274x();
const png = img.exportPng({
  dpi: 150,
  region: { x: 0, y: 0, width: 50, height: 30 },
  background: "#1a1a2e",
  padding: 24,
});

// 多层（zIndex 升序叠加，小的在下）
const doc = createDocument({ unit: "mm", precision: 6 });
const mask = doc.createLayer({ name: "F.Mask", color: "#1b4332", zIndex: 0 });
const copper = doc.createLayer({ name: "F.Cu", color: "#d4b21a", zIndex: 5 });
const multi = doc.exportPng({ dpi: 150, region: { minX: 0, minY: 0, maxX: 50, maxY: 30 } });
```

输入单位由 `createImage({ unit })` 指定（`inch` 默认 / `mm`）；内部与导出仍为 inch（`%MOIN*%`）。`precision` 为换算到 inch 后保留的小数位。

颜色优先级（绘制时写入每个图元）：**网络色 > 对象色 > 层色**。

`createPolygon` / `createHole` / `createPolyline` 均带**起点**；后续 `add*` 只传下一点/终点。

示例：

```bash
node examples/example.js          # 或 python3 examples/example.py
# → examples/out/
#   demo / shapes / holes / strokes / text / multi / drill  （.gbr|.png|.exc）
```

hqpcb-lite 工程另见 `PCB_V5/lite/samples/demo_gerbv_png.py`。

| API | 说明 |
|-----|------|
| `createImage({ unit?, precision? })` | 返回方法式 image；换算在 native 侧 |
| `createDocument({ unit?, precision? })` | 多图层文档 |
| `doc.createLayer({ name?, color?, zIndex? })` | 新建层（默认 zIndex=创建序） |
| `img.setLayerColor` / `setColor` | 层默认色 |
| `img.setObjectColor(c\|null)` | 对象色 |
| `img.setNetColor(c\|null)` | 网络色（最高优先） |
| `img.addText(x,y,text,opts?)` | 矢量文字；ASCII 默认 Hershey；`fontFile:"system"`/路径或非 ASCII 自动系统字体；`height`/`angle`/`\\n` |
| `img.createPolyline(x,y,w)` | 多段线起点 + 线宽 |
| `pl.addPolylineLine(x,y)` | 直线到点 |
| `pl.addPolylineArc(cx,cy,x,y,cw?)` | 圆弧到点 |
| `pl.addPolylineBezier2/3(...)` | 贝塞尔到点 |
| `pl.addPolylineSpline(points, opts?)` | B 样条到点；`points` 末点为终点；`degree`/`steps`/`knots` |
| `pl.endPolyline()` | 结束多段线 |
| `img.addLine` / `addArc` / `addBezier2/3` | 单段描边（完整起止） |
| `img.addFlashCircle(x,y,d)` | 光圈 flash |
| `img.addRect` / `addCircle` | 矩形/圆 region（需 `endArea`） |
| `img.addCircleRing(cx,cy,d,w)` | 圆环（外径 d、环宽 w） |
| `img.createPolygon(x,y)` | region 起点 |
| `poly/hole.addPolygonLine(x,y)` | 直线到点 |
| `poly/hole.addPolygonArc` / `Bezier2/3` | 弧/贝塞尔到点 |
| `poly/hole.addPolygonSpline(points, opts?)` | B 样条边（同 polyline） |
| `poly.createHole(x,y)` / `hole.endHole()` | 任意轮廓孔 |
| `poly.addCircleHole(cx,cy,d)` | 整圆孔 |
| `poly.endArea()` | 写出外环 + 孔 |
| `img.exportRs274x()` / `exportDrill()` | 导出 Buffer |
| `img.exportPng({ dpi?, region?, width?, … })` | 单层 PNG；可裁区域 / 按 DPI |
| `doc.exportPng` / `exportPngLayers([{image,zIndex},…], opts)` | 多层 PNG；按 zIndex 升序叠加 |

安装（含已发布的 **darwin-arm64** prebuild，无需本机编）：

```bash
npm install @huaqiu/js-gerbv
# 或尚未上 npm 时：
npm install github:Huaqiu-Electronics/js-gerbv#v0.1.3
```

本地联调可用 `"@huaqiu/js-gerbv": "file:../js-gerbv"`。

## CI

`.github/workflows/ci.yml` 矩阵：`darwin-arm64`（macos-14）、`darwin-x64`（macos-15-intel）、`linux-x64`、`win32-x64`；产物在 Actions artifact（`js-gerbv-<platform_key>` / `js-gerbv-prebuilds-all`）。
