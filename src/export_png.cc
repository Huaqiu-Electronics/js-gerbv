/**
 * 轻量 PNG 栅格化：线/弧/flash/区域；CLEAR 挖孔；按 net 着色；多层叠加。
 */
#include "export_png.h"

#include <cairo.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <vector>

// glib 2.90 的 gwin32.h 含 C++ 模板，必须在 extern "C" 之外先包含一次。
#include <glib.h>

extern "C" {
#include "gerbv.h"
}

namespace {

cairo_status_t PngWriteCb(void* closure, const unsigned char* data, unsigned int length) {
  auto* out = static_cast<std::string*>(closure);
  out->append(reinterpret_cast<const char*>(data), length);
  return CAIRO_STATUS_SUCCESS;
}

double ApertureWidth(gerbv_image_t* image, int aperIdx) {
  if (aperIdx < 0 || aperIdx >= APERTURE_MAX) return 0;
  gerbv_aperture_t* a = image->aperture[aperIdx];
  if (!a) return 0;
  return a->parameter[0];
}

bool IsClear(const gerbv_net_t* net) {
  return net && net->layer && net->layer->polarity == GERBV_POLARITY_CLEAR;
}

GerbvPngRgba ColorForNet(
    size_t netIndex, const GerbvPngRgba* netColors, size_t netColorCount,
    const GerbvPngRgba& fallback
) {
  if (netColors && netIndex < netColorCount) return netColors[netIndex];
  return fallback;
}

void ApplyPolarity(cairo_t* cr, bool clear, const GerbvPngRgba& fg) {
  if (clear) {
    cairo_set_operator(cr, CAIRO_OPERATOR_DEST_OUT);
    cairo_set_source_rgba(cr, 0, 0, 0, 1);
  } else {
    cairo_set_operator(cr, CAIRO_OPERATOR_OVER);
    cairo_set_source_rgba(cr, fg.r, fg.g, fg.b, fg.a);
  }
}

void StrokeLine(cairo_t* cr, double x1, double y1, double x2, double y2, double w) {
  if (!(w > 0)) return;
  cairo_set_line_width(cr, w);
  cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
  cairo_set_line_join(cr, CAIRO_LINE_JOIN_ROUND);
  cairo_move_to(cr, x1, y1);
  cairo_line_to(cr, x2, y2);
  cairo_stroke(cr);
}

void FillCircle(cairo_t* cr, double x, double y, double diam) {
  if (!(diam > 0)) return;
  cairo_arc(cr, x, y, diam * 0.5, 0, 2 * M_PI);
  cairo_fill(cr);
}

void FillRect(cairo_t* cr, double x1, double y1, double x2, double y2) {
  const double xmin = std::min(x1, x2);
  const double ymin = std::min(y1, y2);
  const double w = std::fabs(x2 - x1);
  const double h = std::fabs(y2 - y1);
  if (!(w > 0) || !(h > 0)) return;
  cairo_rectangle(cr, xmin, ymin, w, h);
  cairo_fill(cr);
}

void StrokeArc(cairo_t* cr, const gerbv_net_t* net, double w) {
  if (!net->cirseg || !(w > 0)) return;
  const double cx = net->cirseg->cp_x;
  const double cy = net->cirseg->cp_y;
  const double r = net->cirseg->width;
  if (!(r > 1e-12)) {
    StrokeLine(cr, net->start_x, net->start_y, net->stop_x, net->stop_y, w);
    return;
  }
  double a0 = net->cirseg->angle1 * (M_PI / 180.0);
  double a1 = net->cirseg->angle2 * (M_PI / 180.0);
  const bool cw = net->interpolation == GERBV_INTERPOLATION_CW_CIRCULAR;
  // start==end 表示整圆；cairo_arc(a,a) 为空路径，需显式 ±2π
  if (std::fabs(a0 - a1) < 1e-12) {
    a1 = cw ? a0 - 2 * M_PI : a0 + 2 * M_PI;
  }
  cairo_set_line_width(cr, w);
  cairo_set_line_cap(cr, CAIRO_LINE_CAP_ROUND);
  if (cw) cairo_arc_negative(cr, cx, cy, r, a0, a1);
  else cairo_arc(cr, cx, cy, r, a0, a1);
  cairo_stroke(cr);
}

void AppendPolyArcPts(
    std::vector<std::pair<double, double>>* pts, const gerbv_net_t* net
) {
  if (!net->cirseg) {
    pts->emplace_back(net->stop_x, net->stop_y);
    return;
  }
  const double cx = net->cirseg->cp_x;
  const double cy = net->cirseg->cp_y;
  const double r = net->cirseg->width;
  double a0 = net->cirseg->angle1;
  double a1 = net->cirseg->angle2;
  double diff = a1 - a0;
  const bool cw = net->interpolation == GERBV_INTERPOLATION_CW_CIRCULAR;
  if (cw) {
    while (diff > 0) diff -= 360;
    if (diff == 0) diff = -360;
  } else {
    while (diff < 0) diff += 360;
    if (diff == 0) diff = 360;
  }
  const int steps = std::max(1, static_cast<int>(std::fabs(diff)));
  for (int i = 1; i <= steps; i++) {
    const double a = (a0 + diff * i / steps) * (M_PI / 180.0);
    pts->emplace_back(cx + r * std::cos(a), cy + r * std::sin(a));
  }
}

void RenderNets(
    cairo_t* cr, gerbv_image_t* image, const GerbvPngRgba* netColors, size_t netColorCount,
    const GerbvPngRgba& defaultFg
) {
  bool inPoly = false;
  std::vector<std::vector<std::pair<double, double>>> polyContours;
  std::vector<std::pair<double, double>> polyPts;
  GerbvPngRgba polyFg = defaultFg;
  size_t netIndex = 0;

  auto flushContour = [&]() {
    if (polyPts.size() >= 3) polyContours.push_back(polyPts);
    polyPts.clear();
  };

  for (gerbv_net_t* net = image->netlist; net; net = net->next, ++netIndex) {
    const bool clear = IsClear(net);
    const GerbvPngRgba fg = ColorForNet(netIndex, netColors, netColorCount, defaultFg);

    if (net->interpolation == GERBV_INTERPOLATION_PAREA_START) {
      inPoly = true;
      polyContours.clear();
      polyPts.clear();
      polyFg = fg;
      continue;
    }
    if (net->interpolation == GERBV_INTERPOLATION_PAREA_END) {
      flushContour();
      if (!polyContours.empty()) {
        ApplyPolarity(cr, clear, polyFg);
        cairo_new_path(cr);
        // RS-274X 区域填充为 even-odd：同 G36 多轮廓即挖孔
        cairo_set_fill_rule(cr, CAIRO_FILL_RULE_EVEN_ODD);
        for (const auto& contour : polyContours) {
          cairo_move_to(cr, contour[0].first, contour[0].second);
          for (size_t i = 1; i < contour.size(); i++) {
            cairo_line_to(cr, contour[i].first, contour[i].second);
          }
          cairo_close_path(cr);
        }
        cairo_fill(cr);
      }
      inPoly = false;
      polyContours.clear();
      polyPts.clear();
      continue;
    }

    if (inPoly) {
      if (net->aperture_state == GERBV_APERTURE_STATE_OFF) {
        // D02：新轮廓起点（多轮廓挖孔）
        if (!polyPts.empty()) flushContour();
        polyPts.emplace_back(net->stop_x, net->stop_y);
        continue;
      }
      if (net->interpolation == GERBV_INTERPOLATION_LINEARx1 ||
          net->interpolation == GERBV_INTERPOLATION_CW_CIRCULAR ||
          net->interpolation == GERBV_INTERPOLATION_CCW_CIRCULAR) {
        if (polyPts.empty()) polyPts.emplace_back(net->start_x, net->start_y);
        if (net->interpolation == GERBV_INTERPOLATION_CW_CIRCULAR ||
            net->interpolation == GERBV_INTERPOLATION_CCW_CIRCULAR) {
          AppendPolyArcPts(&polyPts, net);
        } else {
          polyPts.emplace_back(net->stop_x, net->stop_y);
        }
      }
      continue;
    }

    ApplyPolarity(cr, clear, fg);
    const double w = ApertureWidth(image, net->aperture);

    if (net->aperture_state == GERBV_APERTURE_STATE_FLASH) {
      gerbv_aperture_t* a =
          (net->aperture >= 0 && net->aperture < APERTURE_MAX) ? image->aperture[net->aperture]
                                                              : nullptr;
      if (a && a->type == GERBV_APTYPE_RECTANGLE) {
        const double rw = a->parameter[0];
        const double rh = a->parameter[1];
        FillRect(
            cr, net->stop_x - rw / 2, net->stop_y - rh / 2, net->stop_x + rw / 2,
            net->stop_y + rh / 2
        );
      } else {
        FillCircle(cr, net->stop_x, net->stop_y, w > 0 ? w : 0.01);
      }
      continue;
    }

    if (net->aperture_state != GERBV_APERTURE_STATE_ON) continue;

    if (net->interpolation == GERBV_INTERPOLATION_CW_CIRCULAR ||
        net->interpolation == GERBV_INTERPOLATION_CCW_CIRCULAR) {
      StrokeArc(cr, net, w > 0 ? w : 0.01);
    } else if (
        net->interpolation == GERBV_INTERPOLATION_LINEARx1 ||
        net->interpolation == GERBV_INTERPOLATION_x10 ||
        net->interpolation == GERBV_INTERPOLATION_LINEARx01 ||
        net->interpolation == GERBV_INTERPOLATION_LINEARx001
    ) {
      if (std::fabs(net->start_x - net->stop_x) < 1e-12 &&
          std::fabs(net->start_y - net->stop_y) < 1e-12) {
        FillCircle(cr, net->stop_x, net->stop_y, w > 0 ? w : 0.01);
      } else {
        StrokeLine(cr, net->start_x, net->start_y, net->stop_x, net->stop_y, w > 0 ? w : 0.01);
      }
    }
  }
}

bool ImageBBox(gerbv_image_t* image, double* minX, double* minY, double* maxX, double* maxY) {
  if (!image || !image->info) return false;
  *minX = image->info->min_x;
  *minY = image->info->min_y;
  *maxX = image->info->max_x;
  *maxY = image->info->max_y;
  if (!std::isfinite(*minX) || !std::isfinite(*minY) || !std::isfinite(*maxX) ||
      !std::isfinite(*maxY) || *maxX <= *minX || *maxY <= *minY) {
    *minX = 1e300;
    *minY = 1e300;
    *maxX = -1e300;
    *maxY = -1e300;
    bool any = false;
    for (gerbv_net_t* net = image->netlist; net; net = net->next) {
      auto consider = [&](double x, double y) {
        *minX = std::min(*minX, x);
        *minY = std::min(*minY, y);
        *maxX = std::max(*maxX, x);
        *maxY = std::max(*maxY, y);
        any = true;
      };
      consider(net->start_x, net->start_y);
      consider(net->stop_x, net->stop_y);
      if (net->cirseg) {
        const double r = net->cirseg->width;
        consider(net->cirseg->cp_x - r, net->cirseg->cp_y - r);
        consider(net->cirseg->cp_x + r, net->cirseg->cp_y + r);
      }
    }
    if (!any) {
      *minX = 0;
      *minY = 0;
      *maxX = 1;
      *maxY = 1;
    }
  }
  return true;
}

bool UnionBBox(
    const std::vector<GerbvPngLayerInput>& layers, double* minX, double* minY, double* maxX,
    double* maxY
) {
  *minX = 1e300;
  *minY = 1e300;
  *maxX = -1e300;
  *maxY = -1e300;
  bool any = false;
  for (const auto& layer : layers) {
    auto* image = static_cast<gerbv_image_t*>(layer.image);
    if (!image) continue;
    double a, b, c, d;
    if (!ImageBBox(image, &a, &b, &c, &d)) continue;
    *minX = std::min(*minX, a);
    *minY = std::min(*minY, b);
    *maxX = std::max(*maxX, c);
    *maxY = std::max(*maxY, d);
    any = true;
  }
  if (!any) {
    *minX = 0;
    *minY = 0;
    *maxX = 1;
    *maxY = 1;
  }
  return true;
}

}  // namespace

bool GerbvRenderLayersToPng(
    const std::vector<GerbvPngLayerInput>& layers,
    const GerbvPngExportOpts& opts,
    std::string* outPng,
    std::string* errMsg
) {
  if (!outPng) {
    if (errMsg) *errMsg = "invalid output";
    return false;
  }
  if (layers.empty()) {
    if (errMsg) *errMsg = "no layers";
    return false;
  }
  outPng->clear();

  double minX, minY, maxX, maxY;
  if (opts.region.enabled) {
    minX = opts.region.minX;
    minY = opts.region.minY;
    maxX = opts.region.maxX;
    maxY = opts.region.maxY;
    if (!(maxX > minX) || !(maxY > minY)) {
      if (errMsg) *errMsg = "invalid region";
      return false;
    }
  } else {
    UnionBBox(layers, &minX, &minY, &maxX, &maxY);
  }

  const double bw = std::max(1e-9, maxX - minX);
  const double bh = std::max(1e-9, maxY - minY);
  const int paddingPx = std::max(0, opts.paddingPx);

  int widthPx = opts.widthPx;
  int heightPx = opts.heightPx;
  if (opts.dpi > 0) {
    widthPx = static_cast<int>(std::lround(bw * opts.dpi)) + 2 * paddingPx;
    heightPx = static_cast<int>(std::lround(bh * opts.dpi)) + 2 * paddingPx;
  } else {
    if (widthPx <= 0) widthPx = 800;
    if (heightPx <= 0) {
      heightPx = static_cast<int>(std::lround(
          (widthPx - 2.0 * paddingPx) * (bh / bw) + 2.0 * paddingPx
      ));
    }
  }
  if (widthPx < 1) widthPx = 1;
  if (heightPx < 1) heightPx = 1;

  cairo_surface_t* surface =
      cairo_image_surface_create(CAIRO_FORMAT_ARGB32, widthPx, heightPx);
  if (cairo_surface_status(surface) != CAIRO_STATUS_SUCCESS) {
    if (errMsg) *errMsg = "cairo_image_surface_create failed";
    cairo_surface_destroy(surface);
    return false;
  }
  cairo_t* cr = cairo_create(surface);

  cairo_set_operator(cr, CAIRO_OPERATOR_SOURCE);
  cairo_set_source_rgba(
      cr, opts.background.r, opts.background.g, opts.background.b, opts.background.a
  );
  cairo_paint(cr);
  cairo_set_operator(cr, CAIRO_OPERATOR_OVER);

  const double drawW = std::max(1.0, widthPx - 2.0 * paddingPx);
  const double drawH = std::max(1.0, heightPx - 2.0 * paddingPx);
  const double scale = std::min(drawW / bw, drawH / bh);
  const double ox = paddingPx + (drawW - bw * scale) * 0.5;
  const double oy = paddingPx + (drawH - bh * scale) * 0.5;

  cairo_translate(cr, ox, oy + bh * scale);
  cairo_scale(cr, scale, -scale);
  cairo_translate(cr, -minX, -minY);

  // 按 zIndex 升序绘制（低在下、高在上）；稳定排序保传入相对序
  std::vector<size_t> order(layers.size());
  for (size_t i = 0; i < order.size(); ++i) order[i] = i;
  std::stable_sort(order.begin(), order.end(), [&](size_t a, size_t b) {
    return layers[a].zIndex < layers[b].zIndex;
  });

  for (size_t idx : order) {
    const auto& layer = layers[idx];
    auto* image = static_cast<gerbv_image_t*>(layer.image);
    if (!image) continue;
    cairo_save(cr);
    RenderNets(cr, image, layer.netColors, layer.netColorCount, layer.defaultFg);
    cairo_restore(cr);
  }

  cairo_destroy(cr);
  const cairo_status_t st =
      cairo_surface_write_to_png_stream(surface, PngWriteCb, outPng);
  cairo_surface_destroy(surface);
  if (st != CAIRO_STATUS_SUCCESS) {
    if (errMsg) *errMsg = cairo_status_to_string(st);
    outPng->clear();
    return false;
  }
  return true;
}
