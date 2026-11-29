/**
 * Node N-API 绑定：libgerbv 几何绘制 → RS-274X / Excellon。
 * 内部坐标：英寸（libgerbv）。createImage({ unit, precision }) 在 native 侧换算。
 */
#include <napi.h>

// glib 2.90 的 gwin32.h 含 C++ 模板，必须在 extern "C" 之外先包含一次；
// 之后 gerbv.h 内的 glib.h 会被 include guard 跳过。
// 同时让 libintl.h 在 config.h 定义 gettext 宏之前解析（Linux）。
#include <glib.h>

extern "C" {
#include "gerbv.h"
#include "gerber.h"
#include "gerb_image.h"
/* gerb_image.c 内部辅助，未进公开头文件 */
gerbv_net_t* gerb_image_return_aperture_index(
    gerbv_image_t* image, gdouble lineWidth, int* apertureIndex);
}

#include "export_png.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <string>
#include <unistd.h>
#include <utility>
#include <vector>

namespace {

struct ImageHandle {
  gerbv_image_t* image = nullptr;
  /** 用户单位 → inch 的乘数（inch=1，mm=1/25.4） */
  double toInch = 1.0;
  /** 换算到 inch 后保留的小数位；<0 表示不量化 */
  int precision = -1;
  GerbvPngRgba layerColor{0.85, 0.7, 0.1, 1};
  GerbvPngRgba objectColor{0, 0, 0, 1};
  bool hasObjectColor = false;
  GerbvPngRgba netColor{0, 0, 0, 1};
  bool hasNetColor = false;
  /** 与 netlist 顺序对齐的前景色（绘制时：网络 > 对象 > 层） */
  std::vector<GerbvPngRgba> netColors;
};

size_t CountNets(gerbv_image_t* image) {
  size_t n = 0;
  for (gerbv_net_t* net = image ? image->netlist : nullptr; net; net = net->next) ++n;
  return n;
}

/** 当前生效色：网络色 > 对象色 > 层色 */
GerbvPngRgba EffectiveColor(const ImageHandle* h) {
  if (h->hasNetColor) return h->netColor;
  if (h->hasObjectColor) return h->objectColor;
  return h->layerColor;
}

/** 为新增 net 补齐颜色条目 */
void SyncNetColors(ImageHandle* h) {
  if (!h || !h->image) return;
  const size_t n = CountNets(h->image);
  const GerbvPngRgba c = EffectiveColor(h);
  while (h->netColors.size() < n) h->netColors.push_back(c);
}

bool ColorNear(const GerbvPngRgba& a, const GerbvPngRgba& b, double eps = 1e-4) {
  return std::fabs(a.r - b.r) <= eps && std::fabs(a.g - b.g) <= eps &&
         std::fabs(a.b - b.b) <= eps && std::fabs(a.a - b.a) <= eps;
}

/** 把仍等于旧层色的图元刷成新层色（保留已用对象/网络色 stamp 的条目） */
void RecolorLayerNets(ImageHandle* h, const GerbvPngRgba& oldLayer) {
  if (!h) return;
  for (auto& c : h->netColors) {
    if (ColorNear(c, oldLayer)) c = h->layerColor;
  }
  SyncNetColors(h);
}

/** 导出时强制整层用同一前景色（忽略 stamp） */
std::vector<GerbvPngRgba> FlatNetColors(ImageHandle* h, const GerbvPngRgba& fg) {
  const size_t n = CountNets(h ? h->image : nullptr);
  return std::vector<GerbvPngRgba>(n, fg);
}

/** 用户坐标/长度 → libgerbv 内部 inch（可按 precision 量化） */
double ToInch(const ImageHandle* h, double v) {
  double x = v * h->toInch;
  if (h->precision >= 0) {
    const int p = std::min(15, h->precision);
    const double s = std::pow(10.0, p);
    x = std::round(x * s) / s;
  }
  return x;
}

std::string LowerAscii(std::string s) {
  for (char& c : s) c = static_cast<char>(std::tolower(static_cast<unsigned char>(c)));
  return s;
}

gerbv_net_t* LastNet(gerbv_image_t* image) {
  gerbv_net_t* n = image->netlist;
  for (; n && n->next; n = n->next) {
  }
  return n;
}

/** 取最后一个有意义坐标（跳过 G36/G37 标记 net，它们常为 0,0）。 */
void LastPenPosition(gerbv_image_t* image, double* x, double* y) {
  *x = 0;
  *y = 0;
  for (gerbv_net_t* n = image->netlist; n; n = n->next) {
    if (n->interpolation == GERBV_INTERPOLATION_PAREA_START ||
        n->interpolation == GERBV_INTERPOLATION_PAREA_END) {
      continue;
    }
    *x = n->stop_x;
    *y = n->stop_y;
  }
}

/** 切换到指定 polarity 的 layer，并挂一个继承该 layer 的净空 net，供后续 create_* 继承。 */
gerbv_layer_t* EnsurePolarity(gerbv_image_t* image, gerbv_polarity_t pol) {
  gerbv_net_t* current = LastNet(image);
  if (!current || !current->layer) return nullptr;
  if (current->layer->polarity == pol) return current->layer;
  // 保持当前坐标，禁止跳到 (0,0)——否则导出 G01X0Y0D02 易在查看器留下伪缝
  // PAREA_END 由 g_new0 产生，stop 常为 0，必须回看上一笔真实坐标
  double x = 0;
  double y = 0;
  LastPenPosition(image, &x, &y);
  gerbv_layer_t* layer = gerbv_image_return_new_layer(current->layer);
  layer->polarity = pol;
  current = gerber_create_new_net(current, layer, nullptr);
  current->interpolation = GERBV_INTERPOLATION_LINEARx1;
  current->aperture_state = GERBV_APERTURE_STATE_OFF;
  current->start_x = current->stop_x = x;
  current->start_y = current->stop_y = y;
  return layer;
}

void FreeImage(Napi::Env, ImageHandle* h) {
  if (h) {
    if (h->image) gerbv_destroy_image(h->image);
    delete h;
  }
}

using ImageExt = Napi::External<ImageHandle>;

ImageHandle* Unwrap(const Napi::Value& v) {
  if (!v.IsExternal()) return nullptr;
  return v.As<ImageExt>().Data();
}

/**
 * createImage() | createImage({ unit?: 'inch'|'mm', precision?: number })
 * unit：输入坐标单位（内部仍转成 inch 交给 libgerbv）
 * precision：转到 inch 后保留的小数位（省略则不量化）
 */
Napi::Value CreateImage(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  auto* h = new ImageHandle();
  h->toInch = 1.0;
  h->precision = -1;

  if (info.Length() >= 1 && info[0].IsObject()) {
    Napi::Object opts = info[0].As<Napi::Object>();
    if (opts.Has("unit") && !opts.Get("unit").IsUndefined() && !opts.Get("unit").IsNull()) {
      const std::string unit = LowerAscii(opts.Get("unit").ToString().Utf8Value());
      if (unit == "mm" || unit == "metric") {
        h->toInch = 1.0 / 25.4;
      } else if (unit == "inch" || unit == "in" || unit == "imperial") {
        h->toInch = 1.0;
      } else {
        delete h;
        Napi::TypeError::New(env, "createImage: unit must be 'inch' or 'mm'")
            .ThrowAsJavaScriptException();
        return env.Null();
      }
    }
    if (opts.Has("precision") && opts.Get("precision").IsNumber()) {
      h->precision = opts.Get("precision").As<Napi::Number>().Int32Value();
    }
  }

  h->image = gerbv_create_image(nullptr, "hqpcb-lite");
  if (!h->image) {
    delete h;
    Napi::Error::New(env, "gerbv_create_image failed").ThrowAsJavaScriptException();
    return env.Null();
  }
  return ImageExt::New(env, h, FreeImage);
}

Napi::Value AddLine(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 6) {
    Napi::TypeError::New(env, "addLine(image,x1,y1,x2,y2,width)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double x1 = ToInch(h, info[1].As<Napi::Number>().DoubleValue());
  const double y1 = ToInch(h, info[2].As<Napi::Number>().DoubleValue());
  const double x2 = ToInch(h, info[3].As<Napi::Number>().DoubleValue());
  const double y2 = ToInch(h, info[4].As<Napi::Number>().DoubleValue());
  const double w = ToInch(h, info[5].As<Napi::Number>().DoubleValue());
  EnsurePolarity(h->image, GERBV_POLARITY_DARK);
  gerbv_image_create_line_object(h->image, x1, y1, x2, y2, w, GERBV_APTYPE_CIRCLE);
  SyncNetColors(h);
  return env.Undefined();
}

/**
 * 圆弧描边。addArc(image, cx, cy, x1, y1, x2, y2, width, clockwise?=false)
 * 坐标单位由 createImage({ unit }) 决定；导出为 G02/G03。
 */
Napi::Value AddArc(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 8) {
    Napi::TypeError::New(
        env, "addArc(image,cx,cy,x1,y1,x2,y2,width,clockwise?=false)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double cx = ToInch(h, info[1].As<Napi::Number>().DoubleValue());
  const double cy = ToInch(h, info[2].As<Napi::Number>().DoubleValue());
  const double x1 = ToInch(h, info[3].As<Napi::Number>().DoubleValue());
  const double y1 = ToInch(h, info[4].As<Napi::Number>().DoubleValue());
  const double x2 = ToInch(h, info[5].As<Napi::Number>().DoubleValue());
  const double y2 = ToInch(h, info[6].As<Napi::Number>().DoubleValue());
  const double w = ToInch(h, info[7].As<Napi::Number>().DoubleValue());
  const bool clockwise = info.Length() >= 9 && info[8].ToBoolean().Value();

  const double r = std::hypot(x1 - cx, y1 - cy);
  if (!(r > 1e-12) || !(w > 0)) return env.Undefined();

  EnsurePolarity(h->image, GERBV_POLARITY_DARK);

  const double RAD2DEG = 180.0 / 3.14159265358979323846;
  const double a0 = std::atan2(y1 - cy, x1 - cx) * RAD2DEG;
  const double a1 = std::atan2(y2 - cy, x2 - cx) * RAD2DEG;

  int apertureIndex = 0;
  gerbv_net_t* currentNet =
      gerb_image_return_aperture_index(h->image, w, &apertureIndex);
  if (!currentNet) return env.Undefined();

  currentNet = gerber_create_new_net(currentNet, currentNet->layer, nullptr);
  currentNet->interpolation =
      clockwise ? GERBV_INTERPOLATION_CW_CIRCULAR : GERBV_INTERPOLATION_CCW_CIRCULAR;
  currentNet->aperture_state = GERBV_APERTURE_STATE_ON;
  currentNet->aperture = apertureIndex;
  currentNet->start_x = x1;
  currentNet->start_y = y1;
  currentNet->stop_x = x2;
  currentNet->stop_y = y2;
  currentNet->cirseg = g_new0(gerbv_cirseg_t, 1);
  currentNet->cirseg->cp_x = cx;
  currentNet->cirseg->cp_y = cy;
  currentNet->cirseg->width = r;
  currentNet->cirseg->height = r;

  double angleDiff = a1 - a0;
  if (clockwise) {
    while (angleDiff > 0) angleDiff -= 360.0;
    if (angleDiff == 0) angleDiff = -360.0;
  } else {
    while (angleDiff < 0) angleDiff += 360.0;
    if (angleDiff == 0) angleDiff = 360.0;
  }
  // 整圆：angle2 = angle1 ± 360，避免栅格化把 start==end 当成零弧
  currentNet->cirseg->angle1 = a0;
  currentNet->cirseg->angle2 = a0 + angleDiff;
  const int steps = std::max(1, static_cast<int>(std::fabs(angleDiff)));
  for (int i = 0; i <= steps; i++) {
    const double a = (a0 + (angleDiff * i) / steps) * (3.14159265358979323846 / 180.0);
    const double tx = cx + r * std::cos(a);
    const double ty = cy + r * std::sin(a);
    gerber_update_min_and_max(
        &currentNet->boundingBox, tx, ty, w / 2, w / 2, w / 2, w / 2);
  }
  gerber_update_image_min_max(&currentNet->boundingBox, 0, 0, h->image);
  SyncNetColors(h);
  return env.Undefined();
}

Napi::Value AddFlashCircle(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 4) {
    Napi::TypeError::New(env, "addFlashCircle(image,x,y,diam)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double x = ToInch(h, info[1].As<Napi::Number>().DoubleValue());
  const double y = ToInch(h, info[2].As<Napi::Number>().DoubleValue());
  const double d = ToInch(h, info[3].As<Napi::Number>().DoubleValue());
  EnsurePolarity(h->image, GERBV_POLARITY_DARK);
  // 同点起止 → libgerbv 走 FLASH
  gerbv_image_create_line_object(h->image, x, y, x, y, d, GERBV_APTYPE_CIRCLE);
  SyncNetColors(h);
  return env.Undefined();
}

Napi::Value AddRect(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 5) {
    Napi::TypeError::New(env, "addRect(image,x,y,width,height)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double x = ToInch(h, info[1].As<Napi::Number>().DoubleValue());
  const double y = ToInch(h, info[2].As<Napi::Number>().DoubleValue());
  const double w = ToInch(h, info[3].As<Napi::Number>().DoubleValue());
  const double ht = ToInch(h, info[4].As<Napi::Number>().DoubleValue());
  EnsurePolarity(h->image, GERBV_POLARITY_DARK);
  gerbv_image_create_rectangle_object(h->image, x, y, w, ht);
  SyncNetColors(h);
  return env.Undefined();
}

/** 区域多边形构建器（G36…G37）。贝塞尔在本侧采样为折线。 */
struct PolygonHandle {
  ImageHandle* owner = nullptr;
  gerbv_image_t* image = nullptr;
  gerbv_layer_t* layer = nullptr;
  double startX = 0;
  double startY = 0;
  double curX = 0;
  double curY = 0;
  bool hasPoint = false;
  bool finished = false;
};

double ToInch(const PolygonHandle* p, double v) {
  return p && p->owner ? ToInch(p->owner, v) : v;
}

void FreePolygon(Napi::Env, PolygonHandle* p) { delete p; }

using PolygonExt = Napi::External<PolygonHandle>;

PolygonHandle* UnwrapPoly(const Napi::Value& v) {
  if (!v.IsExternal()) return nullptr;
  return v.As<PolygonExt>().Data();
}

void PolyAppendLine(
    PolygonHandle* p, double x2, double y2, bool penOn) {
  gerbv_net_t* currentNet = LastNet(p->image);
  currentNet = gerber_create_new_net(currentNet, p->layer, nullptr);
  currentNet->interpolation = GERBV_INTERPOLATION_LINEARx1;
  currentNet->aperture_state =
      penOn ? GERBV_APERTURE_STATE_ON : GERBV_APERTURE_STATE_OFF;
  currentNet->start_x = p->curX;
  currentNet->start_y = p->curY;
  currentNet->stop_x = x2;
  currentNet->stop_y = y2;
  if (penOn) {
    gerber_update_min_and_max(
        &currentNet->boundingBox, x2, y2, 0, 0, 0, 0);
    gerber_update_image_min_max(&currentNet->boundingBox, 0, 0, p->image);
  }
  p->curX = x2;
  p->curY = y2;
}

void PolyAppendArc(
    PolygonHandle* p, double cx, double cy, double x2, double y2, bool clockwise) {
  const double x1 = p->curX;
  const double y1 = p->curY;
  const double r = std::hypot(x1 - cx, y1 - cy);
  if (!(r > 1e-12)) {
    PolyAppendLine(p, x2, y2, true);
    return;
  }
  const double RAD2DEG = 180.0 / 3.14159265358979323846;
  const double a0 = std::atan2(y1 - cy, x1 - cx) * RAD2DEG;
  const double a1 = std::atan2(y2 - cy, x2 - cx) * RAD2DEG;

  gerbv_net_t* currentNet = LastNet(p->image);
  currentNet = gerber_create_new_net(currentNet, p->layer, nullptr);
  currentNet->interpolation =
      clockwise ? GERBV_INTERPOLATION_CW_CIRCULAR : GERBV_INTERPOLATION_CCW_CIRCULAR;
  currentNet->aperture_state = GERBV_APERTURE_STATE_ON;
  currentNet->aperture = 0;
  currentNet->start_x = x1;
  currentNet->start_y = y1;
  currentNet->stop_x = x2;
  currentNet->stop_y = y2;
  currentNet->cirseg = g_new0(gerbv_cirseg_t, 1);
  currentNet->cirseg->cp_x = cx;
  currentNet->cirseg->cp_y = cy;
  currentNet->cirseg->width = r;
  currentNet->cirseg->height = r;
  currentNet->cirseg->angle1 = a0;
  currentNet->cirseg->angle2 = a1;

  double angleDiff = a1 - a0;
  if (clockwise) {
    while (angleDiff > 0) angleDiff -= 360.0;
    if (angleDiff == 0) angleDiff = -360.0;
  } else {
    while (angleDiff < 0) angleDiff += 360.0;
    if (angleDiff == 0) angleDiff = 360.0;
  }
  const int steps = std::max(1, static_cast<int>(std::fabs(angleDiff)));
  for (int i = 0; i <= steps; i++) {
    const double a = (a0 + (angleDiff * i) / steps) * (3.14159265358979323846 / 180.0);
    gerber_update_min_and_max(
        &currentNet->boundingBox, cx + r * std::cos(a), cy + r * std::sin(a), 0, 0, 0, 0);
  }
  gerber_update_image_min_max(&currentNet->boundingBox, 0, 0, p->image);
  p->curX = x2;
  p->curY = y2;
}

void PolyAppendBezierSampled(
    PolygonHandle* p, double c1x, double c1y, double c2x, double c2y, double x2,
    double y2, bool cubic, int steps) {
  const double x0 = p->curX;
  const double y0 = p->curY;
  const int n = std::max(4, steps);
  for (int i = 1; i <= n; i++) {
    const double t = static_cast<double>(i) / n;
    const double u = 1.0 - t;
    double x, y;
    if (cubic) {
      x = u * u * u * x0 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x2;
      y = u * u * u * y0 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y2;
    } else {
      x = u * u * x0 + 2 * u * t * c1x + t * t * x2;
      y = u * u * y0 + 2 * u * t * c1y + t * t * y2;
    }
    PolyAppendLine(p, x, y, true);
  }
}

bool PolyEnsureStart(PolygonHandle* p, double x, double y, Napi::Env env) {
  if (p->finished) {
    Napi::Error::New(env, "polygon already ended").ThrowAsJavaScriptException();
    return false;
  }
  if (p->hasPoint) return true;
  gerbv_net_t* currentNet = LastNet(p->image);
  currentNet = gerber_create_new_net(currentNet, p->layer, nullptr);
  currentNet->interpolation = GERBV_INTERPOLATION_PAREA_START;

  p->startX = p->curX = x;
  p->startY = p->curY = y;
  p->hasPoint = true;

  currentNet = gerber_create_new_net(LastNet(p->image), p->layer, nullptr);
  currentNet->interpolation = GERBV_INTERPOLATION_LINEARx1;
  currentNet->aperture_state = GERBV_APERTURE_STATE_OFF;
  currentNet->start_x = x;
  currentNet->start_y = y;
  currentNet->stop_x = x;
  currentNet->stop_y = y;
  return true;
}

/**
 * createPolygon(image, clear?=false) → polygon
 */
Napi::Value CreatePolygon(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1) {
    Napi::TypeError::New(env, "createPolygon(image, clear?=false)")
        .ThrowAsJavaScriptException();
    return env.Null();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Null();
  }
  const bool clear = info.Length() >= 2 && info[1].ToBoolean().Value();
  gerbv_layer_t* layer =
      EnsurePolarity(h->image, clear ? GERBV_POLARITY_CLEAR : GERBV_POLARITY_DARK);
  if (!layer) {
    Napi::Error::New(env, "empty netlist").ThrowAsJavaScriptException();
    return env.Null();
  }
  auto* poly = new PolygonHandle();
  poly->owner = h;
  poly->image = h->image;
  poly->layer = layer;
  return PolygonExt::New(env, poly, FreePolygon);
}

/** addPolygonLine(polygon, x, y) — 首点为起点，其后为直线边 */
Napi::Value AddPolygonLine(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 3) {
    Napi::TypeError::New(env, "addPolygonLine(polygon, x, y)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* p = UnwrapPoly(info[0]);
  if (!p || !p->image) {
    Napi::Error::New(env, "invalid polygon").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double x = ToInch(p, info[1].As<Napi::Number>().DoubleValue());
  const double y = ToInch(p, info[2].As<Napi::Number>().DoubleValue());
  if (!p->hasPoint) {
    if (!PolyEnsureStart(p, x, y, env)) return env.Undefined();
    if (p->owner) SyncNetColors(p->owner);
    return env.Undefined();
  }
  PolyAppendLine(p, x, y, true);
  if (p->owner) SyncNetColors(p->owner);
  return env.Undefined();
}

/** addPolygonArc(polygon, cx, cy, x, y, clockwise?=false) */
Napi::Value AddPolygonArc(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 5) {
    Napi::TypeError::New(env, "addPolygonArc(polygon, cx, cy, x, y, clockwise?=false)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* p = UnwrapPoly(info[0]);
  if (!p || !p->image) {
    Napi::Error::New(env, "invalid polygon").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  if (!p->hasPoint) {
    Napi::Error::New(env, "addPolygonArc needs a start point first")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  if (p->finished) {
    Napi::Error::New(env, "polygon already ended").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double cx = ToInch(p, info[1].As<Napi::Number>().DoubleValue());
  const double cy = ToInch(p, info[2].As<Napi::Number>().DoubleValue());
  const double x = ToInch(p, info[3].As<Napi::Number>().DoubleValue());
  const double y = ToInch(p, info[4].As<Napi::Number>().DoubleValue());
  const bool cw = info.Length() >= 6 && info[5].ToBoolean().Value();
  PolyAppendArc(p, cx, cy, x, y, cw);
  if (p->owner) SyncNetColors(p->owner);
  return env.Undefined();
}

bool PolyReadyForEdge(PolygonHandle* p, Napi::Env env, const char* api) {
  if (!p || !p->image) {
    Napi::Error::New(env, "invalid polygon").ThrowAsJavaScriptException();
    return false;
  }
  if (!p->hasPoint) {
    Napi::Error::New(env, std::string(api) + " needs a start point first")
        .ThrowAsJavaScriptException();
    return false;
  }
  if (p->finished) {
    Napi::Error::New(env, "polygon already ended").ThrowAsJavaScriptException();
    return false;
  }
  return true;
}

/** addPolygonBezier2(polygon, c1x, c1y, x, y) — 二次贝塞尔边（本侧采样） */
Napi::Value AddPolygonBezier2(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 5) {
    Napi::TypeError::New(env, "addPolygonBezier2(polygon, c1x, c1y, x, y)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* p = UnwrapPoly(info[0]);
  if (!PolyReadyForEdge(p, env, "addPolygonBezier2")) return env.Undefined();
  const double c1x = ToInch(p, info[1].As<Napi::Number>().DoubleValue());
  const double c1y = ToInch(p, info[2].As<Napi::Number>().DoubleValue());
  const double x = ToInch(p, info[3].As<Napi::Number>().DoubleValue());
  const double y = ToInch(p, info[4].As<Napi::Number>().DoubleValue());
  PolyAppendBezierSampled(p, c1x, c1y, c1x, c1y, x, y, false, 16);
  if (p->owner) SyncNetColors(p->owner);
  return env.Undefined();
}

/** addPolygonBezier3(polygon, c1x, c1y, c2x, c2y, x, y) — 三次贝塞尔边（本侧采样） */
Napi::Value AddPolygonBezier3(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 7) {
    Napi::TypeError::New(env, "addPolygonBezier3(polygon, c1x, c1y, c2x, c2y, x, y)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* p = UnwrapPoly(info[0]);
  if (!PolyReadyForEdge(p, env, "addPolygonBezier3")) return env.Undefined();
  const double c1x = ToInch(p, info[1].As<Napi::Number>().DoubleValue());
  const double c1y = ToInch(p, info[2].As<Napi::Number>().DoubleValue());
  const double c2x = ToInch(p, info[3].As<Napi::Number>().DoubleValue());
  const double c2y = ToInch(p, info[4].As<Napi::Number>().DoubleValue());
  const double x = ToInch(p, info[5].As<Napi::Number>().DoubleValue());
  const double y = ToInch(p, info[6].As<Napi::Number>().DoubleValue());
  PolyAppendBezierSampled(p, c1x, c1y, c2x, c2y, x, y, true, 20);
  if (p->owner) SyncNetColors(p->owner);
  return env.Undefined();
}

/**
 * addPolygonContour(polygon, x, y) — 同一 G36 内开启新轮廓（D02 跳刀）。
 * RS-274X even-odd：外环+内环同区即可挖孔，无需 %LPC*%。
 */
Napi::Value AddPolygonContour(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 3) {
    Napi::TypeError::New(env, "addPolygonContour(polygon, x, y)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* p = UnwrapPoly(info[0]);
  if (!p || !p->image) {
    Napi::Error::New(env, "invalid polygon").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  if (p->finished) {
    Napi::Error::New(env, "polygon already ended").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const double x = ToInch(p, info[1].As<Napi::Number>().DoubleValue());
  const double y = ToInch(p, info[2].As<Napi::Number>().DoubleValue());
  if (!p->hasPoint) {
    if (!PolyEnsureStart(p, x, y, env)) return env.Undefined();
    if (p->owner) SyncNetColors(p->owner);
    return env.Undefined();
  }
  // 先闭合当前轮廓
  if (std::fabs(p->curX - p->startX) > 1e-9 || std::fabs(p->curY - p->startY) > 1e-9) {
    PolyAppendLine(p, p->startX, p->startY, true);
  }
  gerbv_net_t* currentNet = LastNet(p->image);
  currentNet = gerber_create_new_net(currentNet, p->layer, nullptr);
  currentNet->interpolation = GERBV_INTERPOLATION_LINEARx1;
  currentNet->aperture_state = GERBV_APERTURE_STATE_OFF;
  currentNet->start_x = p->curX;
  currentNet->start_y = p->curY;
  currentNet->stop_x = x;
  currentNet->stop_y = y;
  p->startX = p->curX = x;
  p->startY = p->curY = y;
  if (p->owner) SyncNetColors(p->owner);
  return env.Undefined();
}

/** endPolygon(polygon) — 自动闭合并写 G37 */
Napi::Value EndPolygon(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1) {
    Napi::TypeError::New(env, "endPolygon(polygon)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* p = UnwrapPoly(info[0]);
  if (!p || !p->image) {
    Napi::Error::New(env, "invalid polygon").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  if (p->finished) return env.Undefined();
  if (!p->hasPoint) {
    Napi::Error::New(env, "empty polygon").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  if (std::fabs(p->curX - p->startX) > 1e-9 || std::fabs(p->curY - p->startY) > 1e-9) {
    PolyAppendLine(p, p->startX, p->startY, true);
  }
  gerbv_net_t* currentNet = LastNet(p->image);
  const double endX = currentNet ? currentNet->stop_x : p->curX;
  const double endY = currentNet ? currentNet->stop_y : p->curY;
  currentNet = gerber_create_new_net(currentNet, p->layer, nullptr);
  currentNet->interpolation = GERBV_INTERPOLATION_PAREA_END;
  // 继承闭合点，避免后续 EnsurePolarity 读到 (0,0)
  currentNet->start_x = currentNet->stop_x = endX;
  currentNet->start_y = currentNet->stop_y = endY;
  p->finished = true;
  if (p->owner) SyncNetColors(p->owner);
  return env.Undefined();
}

void StrokeBezierSampled(
    gerbv_image_t* image, double x1, double y1, double c1x, double c1y, double c2x,
    double c2y, double x2, double y2, double w, bool cubic, int steps) {
  const int n = std::max(4, steps);
  double px = x1, py = y1;
  for (int i = 1; i <= n; i++) {
    const double t = static_cast<double>(i) / n;
    const double u = 1.0 - t;
    double x, y;
    if (cubic) {
      x = u * u * u * x1 + 3 * u * u * t * c1x + 3 * u * t * t * c2x + t * t * t * x2;
      y = u * u * u * y1 + 3 * u * u * t * c1y + 3 * u * t * t * c2y + t * t * t * y2;
    } else {
      x = u * u * x1 + 2 * u * t * c1x + t * t * x2;
      y = u * u * y1 + 2 * u * t * c1y + t * t * y2;
    }
    gerbv_image_create_line_object(image, px, py, x, y, w, GERBV_APTYPE_CIRCLE);
    px = x;
    py = y;
  }
}

/** addBezier2(image, x1,y1, c1x,c1y, x2,y2, widthInch) — 二次描边 */
Napi::Value AddBezier2(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 8) {
    Napi::TypeError::New(env, "addBezier2(image, x1,y1, c1x,c1y, x2,y2, widthInch)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  EnsurePolarity(h->image, GERBV_POLARITY_DARK);
  const double c1x = ToInch(h, info[3].As<Napi::Number>().DoubleValue());
  const double c1y = ToInch(h, info[4].As<Napi::Number>().DoubleValue());
  StrokeBezierSampled(
      h->image, ToInch(h, info[1].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[2].As<Napi::Number>().DoubleValue()), c1x, c1y, c1x, c1y,
      ToInch(h, info[5].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[6].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[7].As<Napi::Number>().DoubleValue()), false, 16);
  SyncNetColors(h);
  return env.Undefined();
}

/** addBezier3(image, x1,y1, c1x,c1y, c2x,c2y, x2,y2, width) — 三次描边 */
Napi::Value AddBezier3(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 10) {
    Napi::TypeError::New(
        env, "addBezier3(image, x1,y1, c1x,c1y, c2x,c2y, x2,y2, width)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  EnsurePolarity(h->image, GERBV_POLARITY_DARK);
  StrokeBezierSampled(
      h->image, ToInch(h, info[1].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[2].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[3].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[4].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[5].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[6].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[7].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[8].As<Napi::Number>().DoubleValue()),
      ToInch(h, info[9].As<Napi::Number>().DoubleValue()), true, 20);
  SyncNetColors(h);
  return env.Undefined();
}

std::string ReadFileBytes(const char* path) {
  FILE* f = std::fopen(path, "rb");
  if (!f) return {};
  std::fseek(f, 0, SEEK_END);
  long n = std::ftell(f);
  std::fseek(f, 0, SEEK_SET);
  if (n <= 0) {
    std::fclose(f);
    return {};
  }
  std::string out(static_cast<size_t>(n), '\0');
  const size_t got = std::fread(out.data(), 1, static_cast<size_t>(n), f);
  std::fclose(f);
  out.resize(got);
  return out;
}

std::string TempPath(const char* suffix) {
  static unsigned counter = 0;
  const auto name =
      "hqpcb-gerbv-" + std::to_string(getpid()) + "-" +
      std::to_string(counter++) + suffix;
  return (std::filesystem::temp_directory_path() / name).string();
}

Napi::Value ExportRs274x(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1) {
    Napi::TypeError::New(env, "exportRs274x(image)").ThrowAsJavaScriptException();
    return env.Null();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Null();
  }
  const std::string path = TempPath(".gbr");
  if (!gerbv_export_rs274x_file_from_image(path.c_str(), h->image, nullptr)) {
    Napi::Error::New(env, "gerbv_export_rs274x_file_from_image failed").ThrowAsJavaScriptException();
    return env.Null();
  }
  std::string data = ReadFileBytes(path.c_str());
  std::remove(path.c_str());
  return Napi::Buffer<char>::Copy(env, data.data(), data.size());
}

Napi::Value ExportDrill(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1) {
    Napi::TypeError::New(env, "exportDrill(image)").ThrowAsJavaScriptException();
    return env.Null();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Null();
  }
  const std::string path = TempPath(".drl");
  if (!gerbv_export_drill_file_from_image(path.c_str(), h->image, nullptr)) {
    Napi::Error::New(env, "gerbv_export_drill_file_from_image failed").ThrowAsJavaScriptException();
    return env.Null();
  }
  std::string data = ReadFileBytes(path.c_str());
  std::remove(path.c_str());
  return Napi::Buffer<char>::Copy(env, data.data(), data.size());
}

int HexNibble(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  if (c >= 'A' && c <= 'F') return c - 'A' + 10;
  return -1;
}

bool ParseHexColor(const std::string& sIn, GerbvPngRgba* out) {
  std::string s = sIn;
  if (!s.empty() && s[0] == '#') s = s.substr(1);
  auto byteAt = [&](size_t i) -> int {
    if (i + 1 >= s.size()) return -1;
    const int hi = HexNibble(s[i]);
    const int lo = HexNibble(s[i + 1]);
    if (hi < 0 || lo < 0) return -1;
    return (hi << 4) | lo;
  };
  if (s.size() == 3 || s.size() == 4) {
    // #rgb / #rgba
    int r = HexNibble(s[0]);
    int g = HexNibble(s[1]);
    int b = HexNibble(s[2]);
    if (r < 0 || g < 0 || b < 0) return false;
    out->r = (r * 16 + r) / 255.0;
    out->g = (g * 16 + g) / 255.0;
    out->b = (b * 16 + b) / 255.0;
    out->a = 1.0;
    if (s.size() == 4) {
      int a = HexNibble(s[3]);
      if (a < 0) return false;
      out->a = (a * 16 + a) / 255.0;
    }
    return true;
  }
  if (s.size() == 6 || s.size() == 8) {
    const int r = byteAt(0);
    const int g = byteAt(2);
    const int b = byteAt(4);
    if (r < 0 || g < 0 || b < 0) return false;
    out->r = r / 255.0;
    out->g = g / 255.0;
    out->b = b / 255.0;
    out->a = 1.0;
    if (s.size() == 8) {
      const int a = byteAt(6);
      if (a < 0) return false;
      out->a = a / 255.0;
    }
    return true;
  }
  return false;
}

bool ParseColorValue(const Napi::Value& v, GerbvPngRgba* out, std::string* err) {
  if (v.IsString()) {
    const std::string s = LowerAscii(v.ToString().Utf8Value());
    if (s == "black") {
      *out = {0, 0, 0, 1};
      return true;
    }
    if (s == "white") {
      *out = {1, 1, 1, 1};
      return true;
    }
    if (s == "transparent" || s == "none") {
      *out = {0, 0, 0, 0};
      return true;
    }
    if (!ParseHexColor(v.ToString().Utf8Value(), out)) {
      if (err) *err = "invalid color string (use #RRGGBB / #RRGGBBAA)";
      return false;
    }
    return true;
  }
  if (v.IsObject()) {
    Napi::Object o = v.As<Napi::Object>();
    auto num = [&](const char* k, double defV) {
      if (!o.Has(k) || !o.Get(k).IsNumber()) return defV;
      return o.Get(k).As<Napi::Number>().DoubleValue();
    };
    double r = num("r", 0), g = num("g", 0), b = num("b", 0), a = num("a", 1);
    // 若任一通道 >1，按 0..255 理解
    if (r > 1 || g > 1 || b > 1 || a > 1) {
      r /= 255.0;
      g /= 255.0;
      b /= 255.0;
      if (a > 1) a /= 255.0;
    }
    *out = {r, g, b, a};
    return true;
  }
  if (err) *err = "color must be string or {r,g,b,a}";
  return false;
}

/** setLayerColor(image, color) — 层默认色；并刷新仍为旧层色的已有图元 */
Napi::Value SetLayerColor(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2) {
    Napi::TypeError::New(env, "setLayerColor(image, color)").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  const GerbvPngRgba oldLayer = h->layerColor;
  std::string cerr;
  if (!ParseColorValue(info[1], &h->layerColor, &cerr)) {
    Napi::TypeError::New(env, "setLayerColor: " + cerr).ThrowAsJavaScriptException();
    return env.Undefined();
  }
  RecolorLayerNets(h, oldLayer);
  return env.Undefined();
}

/** setObjectColor(image, color|null) — 对象色（次于网络、高于层）；null 清除 */
Napi::Value SetObjectColor(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2) {
    Napi::TypeError::New(env, "setObjectColor(image, color|null)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  if (info[1].IsNull() || info[1].IsUndefined()) {
    h->hasObjectColor = false;
    return env.Undefined();
  }
  std::string cerr;
  if (!ParseColorValue(info[1], &h->objectColor, &cerr)) {
    Napi::TypeError::New(env, "setObjectColor: " + cerr).ThrowAsJavaScriptException();
    return env.Undefined();
  }
  h->hasObjectColor = true;
  return env.Undefined();
}

/** setNetColor(image, color|null) — 网络色（最高优先）；null 清除 */
Napi::Value SetNetColor(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 2) {
    Napi::TypeError::New(env, "setNetColor(image, color|null)")
        .ThrowAsJavaScriptException();
    return env.Undefined();
  }
  auto* h = Unwrap(info[0]);
  if (!h) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Undefined();
  }
  if (info[1].IsNull() || info[1].IsUndefined()) {
    h->hasNetColor = false;
    return env.Undefined();
  }
  std::string cerr;
  if (!ParseColorValue(info[1], &h->netColor, &cerr)) {
    Napi::TypeError::New(env, "setNetColor: " + cerr).ThrowAsJavaScriptException();
    return env.Undefined();
  }
  h->hasNetColor = true;
  return env.Undefined();
}

bool ParsePngOpts(
    Napi::Env env, const Napi::Object& opts, ImageHandle* unitRef, GerbvPngExportOpts* out,
    std::string* err
) {
  if (opts.Has("width") && opts.Get("width").IsNumber())
    out->widthPx = opts.Get("width").As<Napi::Number>().Int32Value();
  if (opts.Has("height") && opts.Get("height").IsNumber())
    out->heightPx = opts.Get("height").As<Napi::Number>().Int32Value();
  if (opts.Has("padding") && opts.Get("padding").IsNumber())
    out->paddingPx = opts.Get("padding").As<Napi::Number>().Int32Value();
  if (opts.Has("dpi") && opts.Get("dpi").IsNumber())
    out->dpi = opts.Get("dpi").As<Napi::Number>().DoubleValue();

  if (opts.Has("background") && !opts.Get("background").IsUndefined()) {
    if (!ParseColorValue(opts.Get("background"), &out->background, err)) return false;
  }
  if (opts.Has("region") && opts.Get("region").IsObject()) {
    Napi::Object r = opts.Get("region").As<Napi::Object>();
    auto num = [&](const char* k, bool* ok) -> double {
      if (!r.Has(k) || !r.Get(k).IsNumber()) {
        *ok = false;
        return 0;
      }
      *ok = true;
      return r.Get(k).As<Napi::Number>().DoubleValue();
    };
    bool ok = true;
    double minX, minY, maxX, maxY;
    if (r.Has("minX")) {
      minX = num("minX", &ok);
      minY = num("minY", &ok);
      maxX = num("maxX", &ok);
      maxY = num("maxY", &ok);
    } else if (r.Has("x")) {
      const double x = num("x", &ok);
      const double y = num("y", &ok);
      const double w = num("width", &ok);
      const double h = num("height", &ok);
      minX = x;
      minY = y;
      maxX = x + w;
      maxY = y + h;
    } else {
      if (err) *err = "region needs minX..maxY or x,y,width,height";
      return false;
    }
    if (!ok) {
      if (err) *err = "region fields must be numbers";
      return false;
    }
    const double s = unitRef ? unitRef->toInch : 1.0;
    // 若有 precision，区域也量化
    auto conv = [&](double v) {
      double x = v * s;
      if (unitRef && unitRef->precision >= 0) {
        const double p = std::pow(10.0, std::min(15, unitRef->precision));
        x = std::round(x * p) / p;
      }
      return x;
    };
    out->region.enabled = true;
    out->region.minX = conv(minX);
    out->region.minY = conv(minY);
    out->region.maxX = conv(maxX);
    out->region.maxY = conv(maxY);
  }
  (void)env;
  return true;
}

GerbvPngLayerInput LayerFromHandle(
    ImageHandle* h, const GerbvPngRgba& fallbackFg, int zIndex = 0
) {
  GerbvPngLayerInput layer;
  layer.image = h->image;
  layer.defaultFg = fallbackFg.a > 0 || fallbackFg.r + fallbackFg.g + fallbackFg.b > 0
                        ? fallbackFg
                        : h->layerColor;
  layer.zIndex = zIndex;
  if (!h->netColors.empty()) {
    layer.netColors = h->netColors.data();
    layer.netColorCount = h->netColors.size();
  }
  return layer;
}

/**
 * exportPng(image, opts?)
 * opts: width/height/padding/background/foreground/dpi/region
 */
Napi::Value ExportPng(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1) {
    Napi::TypeError::New(env, "exportPng(image, opts?)").ThrowAsJavaScriptException();
    return env.Null();
  }
  auto* h = Unwrap(info[0]);
  if (!h || !h->image) {
    Napi::Error::New(env, "invalid image").ThrowAsJavaScriptException();
    return env.Null();
  }

  GerbvPngExportOpts opts;
  opts.widthPx = 800;
  GerbvPngRgba fg = h->layerColor;
  bool forceFg = false;
  if (info.Length() >= 2 && info[1].IsObject()) {
    Napi::Object o = info[1].As<Napi::Object>();
    std::string cerr;
    if (!ParsePngOpts(env, o, h, &opts, &cerr)) {
      Napi::TypeError::New(env, "exportPng: " + cerr).ThrowAsJavaScriptException();
      return env.Null();
    }
    if (o.Has("foreground") && !o.Get("foreground").IsUndefined()) {
      if (!ParseColorValue(o.Get("foreground"), &fg, &cerr)) {
        Napi::TypeError::New(env, "exportPng foreground: " + cerr)
            .ThrowAsJavaScriptException();
        return env.Null();
      }
      forceFg = true;
    }
  }

  // flat 必须活到 Render 结束（指针指向其 data）
  std::vector<GerbvPngRgba> flat;
  GerbvPngLayerInput layer = LayerFromHandle(h, fg);
  if (forceFg) {
    flat = FlatNetColors(h, fg);
    layer.defaultFg = fg;
    layer.netColors = flat.empty() ? nullptr : flat.data();
    layer.netColorCount = flat.size();
  }
  std::vector<GerbvPngLayerInput> layers;
  layers.push_back(layer);

  std::string png;
  std::string err;
  if (!GerbvRenderLayersToPng(layers, opts, &png, &err)) {
    Napi::Error::New(env, "exportPng failed: " + err).ThrowAsJavaScriptException();
    return env.Null();
  }
  return Napi::Buffer<char>::Copy(env, png.data(), png.size());
}

/**
 * exportPngLayers([image|{image,zIndex}, ...], opts?)
 * 多层叠加；按 zIndex 升序绘制（低在下）；共用 region/dpi/background。
 */
Napi::Value ExportPngLayers(const Napi::CallbackInfo& info) {
  Napi::Env env = info.Env();
  if (info.Length() < 1 || !info[0].IsArray()) {
    Napi::TypeError::New(env, "exportPngLayers([image|{image,zIndex},...], opts?)")
        .ThrowAsJavaScriptException();
    return env.Null();
  }
  Napi::Array arr = info[0].As<Napi::Array>();
  if (arr.Length() == 0) {
    Napi::Error::New(env, "exportPngLayers: empty layers").ThrowAsJavaScriptException();
    return env.Null();
  }

  ImageHandle* unitRef = nullptr;
  std::vector<GerbvPngLayerInput> layers;
  layers.reserve(arr.Length());
  for (uint32_t i = 0; i < arr.Length(); i++) {
    Napi::Value item = arr.Get(i);
    ImageHandle* h = nullptr;
    int zIndex = static_cast<int>(i);
    if (item.IsObject()) {
      Napi::Object o = item.As<Napi::Object>();
      if (o.Has("image")) {
        h = Unwrap(o.Get("image"));
        if (o.Has("zIndex") && o.Get("zIndex").IsNumber())
          zIndex = o.Get("zIndex").As<Napi::Number>().Int32Value();
      } else if (o.Has("zIndex") && o.Get("zIndex").IsNumber()) {
        // 允许直接传带 __handle + zIndex 的层对象
        h = Unwrap(item);
        zIndex = o.Get("zIndex").As<Napi::Number>().Int32Value();
      } else {
        h = Unwrap(item);
      }
    } else {
      h = Unwrap(item);
    }
    if (!h || !h->image) {
      Napi::Error::New(env, "exportPngLayers: invalid image in layers")
          .ThrowAsJavaScriptException();
      return env.Null();
    }
    if (!unitRef) unitRef = h;
    layers.push_back(LayerFromHandle(h, h->layerColor, zIndex));
  }

  GerbvPngExportOpts opts;
  opts.widthPx = 800;
  if (info.Length() >= 2 && info[1].IsObject()) {
    std::string cerr;
    if (!ParsePngOpts(env, info[1].As<Napi::Object>(), unitRef, &opts, &cerr)) {
      Napi::TypeError::New(env, "exportPngLayers: " + cerr).ThrowAsJavaScriptException();
      return env.Null();
    }
  }

  std::string png;
  std::string err;
  if (!GerbvRenderLayersToPng(layers, opts, &png, &err)) {
    Napi::Error::New(env, "exportPngLayers failed: " + err).ThrowAsJavaScriptException();
    return env.Null();
  }
  return Napi::Buffer<char>::Copy(env, png.data(), png.size());
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
  exports.Set("createImage", Napi::Function::New(env, CreateImage));
  exports.Set("addLine", Napi::Function::New(env, AddLine));
  exports.Set("addArc", Napi::Function::New(env, AddArc));
  exports.Set("addBezier2", Napi::Function::New(env, AddBezier2));
  exports.Set("addBezier3", Napi::Function::New(env, AddBezier3));
  exports.Set("addFlashCircle", Napi::Function::New(env, AddFlashCircle));
  exports.Set("addRect", Napi::Function::New(env, AddRect));
  exports.Set("createPolygon", Napi::Function::New(env, CreatePolygon));
  exports.Set("addPolygonLine", Napi::Function::New(env, AddPolygonLine));
  exports.Set("addPolygonArc", Napi::Function::New(env, AddPolygonArc));
  exports.Set("addPolygonBezier2", Napi::Function::New(env, AddPolygonBezier2));
  exports.Set("addPolygonBezier3", Napi::Function::New(env, AddPolygonBezier3));
  exports.Set("addPolygonContour", Napi::Function::New(env, AddPolygonContour));
  exports.Set("endPolygon", Napi::Function::New(env, EndPolygon));
  exports.Set("setLayerColor", Napi::Function::New(env, SetLayerColor));
  exports.Set("setObjectColor", Napi::Function::New(env, SetObjectColor));
  exports.Set("setNetColor", Napi::Function::New(env, SetNetColor));
  exports.Set("exportRs274x", Napi::Function::New(env, ExportRs274x));
  exports.Set("exportDrill", Napi::Function::New(env, ExportDrill));
  exports.Set("exportPng", Napi::Function::New(env, ExportPng));
  exports.Set("exportPngLayers", Napi::Function::New(env, ExportPngLayers));
  exports.Set("backend", Napi::String::New(env, "libgerbv"));
  return exports;
}

}  // namespace

NODE_API_MODULE(gerbv_node, Init)
