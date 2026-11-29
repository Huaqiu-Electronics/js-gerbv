/**
 * 将 gerbv_image 栅格化为 PNG（Cairo）。
 * 支持：区域裁剪、DPI、按 net 前景色、多 image 叠加。
 */
#pragma once

#include <cstddef>
#include <string>
#include <vector>

struct GerbvPngRgba {
  double r = 0;
  double g = 0;
  double b = 0;
  double a = 1;
};

struct GerbvPngRegion {
  bool enabled = false;
  double minX = 0;  // inch
  double minY = 0;
  double maxX = 0;
  double maxY = 0;
};

struct GerbvPngLayerInput {
  void* image = nullptr;
  /** 与 net 顺序对齐；空则整层用 defaultFg */
  const GerbvPngRgba* netColors = nullptr;
  size_t netColorCount = 0;
  GerbvPngRgba defaultFg{0.85, 0.7, 0.1, 1};
  /** 绘制顺序：小的在下、大的在上；相等时保持传入顺序 */
  int zIndex = 0;
};

struct GerbvPngExportOpts {
  int widthPx = 0;     // dpi 未设时的目标宽；0=自动
  int heightPx = 0;    // 0=按比例
  int paddingPx = 16;
  double dpi = 0;      // >0 时按 region/bbox 物理尺寸×dpi 定像素
  GerbvPngRegion region;
  GerbvPngRgba background{0, 0, 0, 1};
};

bool GerbvRenderLayersToPng(
    const std::vector<GerbvPngLayerInput>& layers,
    const GerbvPngExportOpts& opts,
    std::string* outPng,
    std::string* errMsg
);
