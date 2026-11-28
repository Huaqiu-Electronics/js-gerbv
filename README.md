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
const img = gerbv.createImage();
gerbv.addLine(img, 0, 0, 0.5, 0, 0.01);
const buf = gerbv.exportRs274x(img);
```

安装（含已发布的 **darwin-arm64** prebuild，无需本机编）：

```bash
npm install @huaqiu/js-gerbv
# 或尚未上 npm 时：
npm install github:Huaqiu-Electronics/js-gerbv#v0.1.2
```

GitHub Release 资产：`js-gerbv-v*-darwin-arm64.tar.gz`、`js-gerbv-v*-win32-x64.tar.gz`（见 Releases）。

本地联调可用 `"@huaqiu/js-gerbv": "file:../js-gerbv"`。

### 发布 mac prebuild

```bash
npm run build && npm run smoke   # 产出 prebuilds/darwin-arm64（含捆绑 dylib）
git add prebuilds/darwin-arm64
git commit -m "chore: add darwin-arm64 prebuild"
git tag v0.1.2 && git push origin main --tags   # 触发 release workflow
# npm（需登录或仓库 secret NPM_TOKEN；scoped 包需 public）：
npm publish --access public
```

## CI

`.github/workflows/ci.yml`：`macos-14` / `ubuntu-22.04` / `windows-2022` 矩阵编 prebuild 并上传 artifact。

不支持单机交叉编译到 Windows；请在对应 OS runner 上编。
