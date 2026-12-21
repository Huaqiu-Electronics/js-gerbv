/*
 * KiCad OUTLINE_FONT glyph dump:
 * faceSize = 16 * 64 * 1.4, FT_Set_Char_Size(..., 1152 dpi), FT_LOAD_NO_BITMAP.
 * Contours flattened with FontErrorSize=2, output in mm at text height 1.0, Y down.
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <math.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_OUTLINE_H
#include <hb.h>
#include <hb-ft.h>

#define MAXP 8192
#define MAXC 64

static double xs[MAXC][MAXP], ys[MAXC][MAXP];
static int np[MAXC], nc;
static double lastx, lasty;

static void addpt(double x, double y) {
    int c = nc;
    if (c < 0 || c >= MAXC) return;
    int n = np[c];
    if (n && fabs(xs[c][n - 1] - x) < 1e-12 && fabs(ys[c][n - 1] - y) < 1e-12) return;
    if (n < MAXP) {
        xs[c][n] = x;
        ys[c][n] = y;
        np[c] = n + 1;
    }
}

static double dist_pt_seg(double px, double py, double ax, double ay, double bx, double by) {
    double dx = bx - ax, dy = by - ay;
    double l2 = dx * dx + dy * dy;
    if (l2 < 1e-18) return hypot(px - ax, py - ay);
    double t = ((px - ax) * dx + (py - ay) * dy) / l2;
    if (t < 0) t = 0;
    if (t > 1) t = 1;
    return hypot(px - (ax + t * dx), py - (ay + t * dy));
}

static void flatten_quad(double x0, double y0, double x1, double y1, double x2, double y2, double err) {
    if (dist_pt_seg(x1, y1, x0, y0, x2, y2) <= err) {
        addpt(x2, y2);
        return;
    }
    double x01 = (x0 + x1) / 2, y01 = (y0 + y1) / 2;
    double x12 = (x1 + x2) / 2, y12 = (y1 + y2) / 2;
    double xm = (x01 + x12) / 2, ym = (y01 + y12) / 2;
    flatten_quad(x0, y0, x01, y01, xm, ym, err);
    flatten_quad(xm, ym, x12, y12, x2, y2, err);
}

static void flatten_cubic(double x0, double y0, double x1, double y1, double x2, double y2,
                          double x3, double y3, double err) {
    double dx = x3 - x0, dy = y3 - y0;
    double d1 = fabs((x1 - x3) * dy - (y1 - y3) * dx);
    double d2 = fabs((x2 - x3) * dy - (y2 - y3) * dx);
    if ((d1 + d2) * (d1 + d2) <= err * err * (dx * dx + dy * dy)) {
        addpt(x3, y3);
        return;
    }
    double x01 = (x0 + x1) / 2, y01 = (y0 + y1) / 2;
    double x12 = (x1 + x2) / 2, y12 = (y1 + y2) / 2;
    double x23 = (x2 + x3) / 2, y23 = (y2 + y3) / 2;
    double x012 = (x01 + x12) / 2, y012 = (y01 + y12) / 2;
    double x123 = (x12 + x23) / 2, y123 = (y12 + y23) / 2;
    double xm = (x012 + x123) / 2, ym = (y012 + y123) / 2;
    flatten_cubic(x0, y0, x01, y01, x012, y012, xm, ym, err);
    flatten_cubic(xm, ym, x123, y123, x23, y23, x3, y3, err);
}

static int move(const FT_Vector *p, void *u) {
    (void)u;
    nc++;
    if (nc >= MAXC) nc = MAXC - 1;
    np[nc] = 0;
    lastx = p->x;
    lasty = p->y;
    addpt(lastx, lasty);
    return 0;
}
static int line(const FT_Vector *p, void *u) {
    (void)u;
    lastx = p->x;
    lasty = p->y;
    addpt(lastx, lasty);
    return 0;
}
static int quad(const FT_Vector *c, const FT_Vector *p, void *u) {
    (void)u;
    flatten_quad(lastx, lasty, c->x, c->y, p->x, p->y, 2.0 / (72.0 / 1152.0));
    lastx = p->x;
    lasty = p->y;
    return 0;
}
static int cubic(const FT_Vector *c1, const FT_Vector *c2, const FT_Vector *p, void *u) {
    (void)u;
    flatten_cubic(lastx, lasty, c1->x, c1->y, c2->x, c2->y, p->x, p->y, 2.0 / (72.0 / 1152.0));
    lastx = p->x;
    lasty = p->y;
    return 0;
}

static void dump_contours(double gscale, double scale1mm) {
    int firstContour = 1;
    for (int ci = 0; ci <= nc; ci++) {
        if (np[ci] < 2) continue;
        if (!firstContour) printf(",");
        firstContour = 0;
        printf("[");
        for (int i = 0; i < np[ci]; i++) {
            double px = (xs[ci][i] * gscale) * scale1mm / 1e6;
            double py = -((ys[ci][i] * gscale) * scale1mm / 1e6);
            if (i) printf(",");
            printf("[%.8f,%.8f]", px, py);
        }
        printf("]");
    }
}

static int shape_text(FT_Face face, const char *text, double gscale, double scale1mm,
                      FT_Outline_Funcs *funcs, int synthetic_bold) {
    hb_buffer_t *buf = hb_buffer_create();
    hb_buffer_add_utf8(buf, text, -1, 0, -1);
    hb_buffer_guess_segment_properties(buf);
    hb_font_t *font = hb_ft_font_create_referenced(face);
    hb_ft_font_set_funcs(font);
    hb_shape(font, buf, NULL, 0);
    unsigned n = 0;
    hb_glyph_info_t *info = hb_buffer_get_glyph_infos(buf, &n);
    hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(buf, &n);
    printf("[");
    int first = 1;
    int cursor = 0;
    for (unsigned i = 0; i < n; i++) {
        if (i > 0 && info[i].cluster == info[i - 1].cluster) continue;
        if (FT_Load_Glyph(face, info[i].codepoint, FT_LOAD_NO_BITMAP)) continue;
        /* KiCad OUTLINE_FONT 合成粗体只改轮廓，HarfBuzz advance 保持原值。 */
        if (synthetic_bold) FT_Outline_Embolden(&face->glyph->outline, 1 << 6);
        nc = -1;
        for (int c = 0; c < MAXC; c++) np[c] = 0;
        FT_Outline_Decompose(&face->glyph->outline, funcs, NULL);
        if (!first) printf(",");
        first = 0;
        /* KiCad cursor 是 VECTOR2I：累加 x_advance*GLYPH_SIZE_SCALER 后向 0 截断。 */
        int next = (int)(cursor + pos[i].x_advance * gscale);
        double advMm = (next - cursor) * scale1mm / 1e6;
        cursor = next;
        printf("{\"advance\":%.8f,\"contours\":[", advMm);
        dump_contours(gscale, scale1mm);
        printf("]}");
    }
    printf("]\n");
    hb_buffer_destroy(buf);
    hb_font_destroy(font);
    return 0;
}

int main(int argc, char **argv) {
    int synthetic_bold = argc > 2 && strcmp(argv[1], "--embolden") == 0;
    if (synthetic_bold) {
        --argc;
        ++argv;
    }
    if (argc != 2 && argc != 3) return 1;
    FT_Library ft;
    FT_Face face;
    if (FT_Init_FreeType(&ft)) return 2;
    if (FT_New_Face(ft, argv[1], 0, &face)) return 3;
    const int faceSize = (int)(16 * 64 * 1.4);
    if (FT_Set_Char_Size(face, 0, faceSize, 1152, 0)) return 4;
    const double gscale = 72.0 / 1152.0;
    const double scale1mm = (1.0e6) / (double)faceSize * 1.4;
    const FT_Int32 flags = FT_LOAD_NO_BITMAP;
    FT_Outline_Funcs funcs = { move, line, quad, cubic, 0, 0 };

    if (argc == 3) {
        int rc = shape_text(face, argv[2], gscale, scale1mm, &funcs, synthetic_bold);
        FT_Done_Face(face);
        FT_Done_FreeType(ft);
        return rc;
    }

    printf("{");
    int firstGlyph = 1;
    for (unsigned c = 32; c <= 8212; c++) {
        if (c > 127 && c < 8192) continue;
        if (FT_Load_Char(face, c, flags)) continue;
        /* 单字形表与 shaped 路径共享相同的合成粗体强度。 */
        if (synthetic_bold) FT_Outline_Embolden(&face->glyph->outline, 1 << 6);
        nc = -1;
        for (int i = 0; i < MAXC; i++) np[i] = 0;
        FT_Outline_Decompose(&face->glyph->outline, &funcs, NULL);
        if (!firstGlyph) printf(",");
        firstGlyph = 0;
        double advMm = ((int)(face->glyph->advance.x * gscale)) * scale1mm / 1e6;
        printf("\"%u\":{\"advance\":%.8f,\"contours\":[", c, advMm);
        dump_contours(gscale, scale1mm);
        printf("]}");
    }
    printf("}\n");
    FT_Done_Face(face);
    FT_Done_FreeType(ft);
    return 0;
}
