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

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdio>
#include <filesystem>
#include <string>
#include <unistd.h>
#include <utility>

namespace {

struct ImageHandle {
  gerbv_image_t* image = nullptr;
  /** 用户单位 → inch 的乘数（inch=1，mm=1/25.4） */
  double toInch = 1.0;
  /** 换算到 inch 后保留的小数位；<0 表示不量化 */
  int precision = -1;
};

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

/** 切换到指定 polarity 的 layer，并挂一个继承该 layer 的净空 net，供后续 create_* 继承。 */
gerbv_layer_t* EnsurePolarity(gerbv_image_t* image, gerbv_polarity_t pol) {
  gerbv_net_t* current = LastNet(image);
  if (!current || !current->layer) return nullptr;
  if (current->layer->polarity == pol) return current->layer;
  gerbv_layer_t* layer = gerbv_image_return_new_layer(current->layer);
  layer->polarity = pol;
  current = gerber_create_new_net(current, layer, nullptr);
  current->interpolation = GERBV_INTERPOLATION_LINEARx1;
  current->aperture_state = GERBV_APERTURE_STATE_OFF;
  current->start_x = current->stop_x = 0;
  current->start_y = current->stop_y = 0;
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
    const double tx = cx + r * std::cos(a);
    const double ty = cy + r * std::sin(a);
    gerber_update_min_and_max(
        &currentNet->boundingBox, tx, ty, w / 2, w / 2, w / 2, w / 2);
  }
  gerber_update_image_min_max(&currentNet->boundingBox, 0, 0, h->image);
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
    return env.Undefined();
  }
  PolyAppendLine(p, x, y, true);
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
  currentNet = gerber_create_new_net(currentNet, p->layer, nullptr);
  currentNet->interpolation = GERBV_INTERPOLATION_PAREA_END;
  p->finished = true;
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
  exports.Set("endPolygon", Napi::Function::New(env, EndPolygon));
  exports.Set("exportRs274x", Napi::Function::New(env, ExportRs274x));
  exports.Set("exportDrill", Napi::Function::New(env, ExportDrill));
  exports.Set("backend", Napi::String::New(env, "libgerbv"));
  return exports;
}

}  // namespace

NODE_API_MODULE(gerbv_node, Init)
