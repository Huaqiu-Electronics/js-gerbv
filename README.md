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
| macOS | `brew install glib pkg-config cmake`；Node ≥ 20 |
| Linux | `libglib2.0-dev pkg-config cmake` |
| Windows | CMake + vcpkg `glib:x64-windows`（设 `VCPKG_ROOT`），或 MSYS2 mingw64（自动检测 `C:/msys64`，需 `glib2`/`pkgconf`/`gcc`） |

```bash
npm install
npm run build    # ensure-gerbv → cmake → pack prebuild
npm run smoke
```

可选：`GERBV_SRC=/path/to/gerbv` 指向已有 efa/gerbv 树，跳过克隆。

## 在应用中使用

```js
const gerbv = require("@huaqiu/js-gerbv");
// unit: 输入单位（native 侧换算为 inch）；precision: 换算后 inch 小数位
const img = gerbv.createImage({ unit: "mm", precision: 6 });

// 多段线：起点在 createPolyline；add* 只给下一点
const pl = img.createPolyline(0, 0, 0.25);
pl.addPolylineLine(12.7, 0);
pl.addPolylineArc(6.35, 0, 6.35, 6.35, false);
pl.endPolyline();

// 区域：起点在 createPolygon；add* 只给下一点
const poly = img.createPolygon(0, 0);
poly.addPolygonLine(12.7, 0);
poly.addPolygonArc(12.7, 6.35, 12.7, 12.7, false);
poly.addPolygonBezier2(6.35, 15, 0, 12.7);

const hole = poly.createHole(3, 3); // 起点在 createHole
hole.addPolygonArc(5, 5, 7, 3, false);
hole.addPolygonBezier2(5.5, 7, 3, 6);
hole.endHole();

poly.addCircleHole(9, 6, 2);
poly.endArea();

img.addRect(15, 0, 10, 8).addCircleHole(20, 4, 2.5).endArea();
img.addCircle(30, 4, 6).endArea();
img.addCircleRing(40, 4, 8, 1.5);

const buf = img.exportRs274x();
```

输入单位由 `createImage({ unit })` 指定（`inch` 默认 / `mm`）；内部与导出仍为 inch（`%MOIN*%`）。`precision` 为换算到 inch 后保留的小数位。

`createPolygon` / `createHole` / `createPolyline` 均带**起点**；后续 `add*` 只传下一点/终点。

| API | 说明 |
|-----|------|
| `createImage({ unit?, precision? })` | 返回方法式 image；换算在 native 侧 |
| `img.createPolyline(x,y,w)` | 多段线起点 + 线宽 |
| `pl.addPolylineLine(x,y)` | 直线到点 |
| `pl.addPolylineArc(cx,cy,x,y,cw?)` | 圆弧到点 |
| `pl.addPolylineBezier2/3(...)` | 贝塞尔到点 |
| `pl.endPolyline()` | 结束多段线 |
| `img.addLine` / `addArc` / `addBezier2/3` | 单段描边（完整起止） |
| `img.addFlashCircle(x,y,d)` | 光圈 flash |
| `img.addRect` / `addCircle` | 矩形/圆 region（需 `endArea`） |
| `img.addCircleRing(cx,cy,d,w)` | 圆环（外径 d、环宽 w） |
| `img.createPolygon(x,y)` | region 起点 |
| `poly/hole.addPolygonLine(x,y)` | 直线到点 |
| `poly/hole.addPolygonArc` / `Bezier2/3` | 弧/贝塞尔到点 |
| `poly.createHole(x,y)` / `hole.endHole()` | 任意轮廓孔 |
| `poly.addCircleHole(cx,cy,d)` | 整圆孔 |
| `poly.endArea()` | 写出外环 + 孔 |
| `img.exportRs274x()` / `exportDrill()` | 导出 Buffer |

安装（含已发布的 **darwin-arm64** prebuild，无需本机编）：

```bash
npm install @huaqiu/js-gerbv
# 或尚未上 npm 时：
npm install github:Huaqiu-Electronics/js-gerbv#v0.1.3
```

本地联调可用 `"@huaqiu/js-gerbv": "file:../js-gerbv"`。

## CI

`.github/workflows/ci.yml`：`macos-14` / `ubuntu-22.04` / `windows-2022` 矩阵编 prebuild 并上传 artifact。
