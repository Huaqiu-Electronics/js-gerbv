/*
 * KiCad outline metrics with HarfBuzz advances:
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
#include <hb-ot.h>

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

/* KiCad BEZIER_POLY::getQuadPoly uses Raph Levien's parabola integral
 * and inverse. Work in FreeType units, with FontErrorSize scaled to match. */
static double parabola_integral(double x) {
    const double d = 0.6744897501960817;
    return x / (1.0 - d + sqrt(sqrt(d * d * d * d + x * x / 4.0)));
}

static double parabola_inverse(double x) {
    const double p = 0.39538816;
    return x * (1.0 - p + sqrt(p * p + x * x / 4.0));
}

static void flatten_quad(double x0, double y0, double x1, double y1, double x2, double y2, double err) {
    const double dx = 2 * x1 - x0 - x2, dy = 2 * y1 - y0 - y2;
    const double cross = (x2 - x0) * dy - (y2 - y0) * dx;
    /* Collinear controls have no invertible parabola. A retraced part
     * encloses no area, so the contour only needs the final endpoint. */
    if (cross != 0) {
        const double a = ((x1 - x0) * dx + (y1 - y0) * dy) / cross;
        const double b = ((x2 - x1) * dx + (y2 - y1) * dy) / cross;
        const double scale = fabs(cross) / (hypot(dx, dy) * fabs(b - a));
        const double start = parabola_integral(a), span = parabola_integral(b) - start;
        const double count = ceil(0.5 * fabs(span) * sqrt(scale / err));
        const double base = parabola_inverse(start), end = parabola_inverse(parabola_integral(b));
        for (int k = 1; k < count && k < MAXP && end != base; ++k) {
            const double t = (parabola_inverse(start + span * k / count) - base) / (end - base);
            const double s = 1.0 - t;
            addpt(s * s * x0 + 2 * s * t * x1 + t * t * x2,
                  s * s * y0 + 2 * s * t * y1 + t * t * y2);
        }
    }
    addpt(x2, y2);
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

/* OUTLINE_DECOMPOSER::winding runs on FreeType coordinates before the Y flip.
 * Classify each component before mirroring, translating or rounding the glyph. */
static void dump_fills(FT_Outline *outline) {
    FT_Orientation orientation = FT_Outline_Get_Orientation(outline);
    int first = 1;
    printf(",\"filled\":[");
    for (int c = 0; c <= nc; c++) {
        if (np[c] < 2) continue;
        double sum = 0;
        for (int i = 0; i < np[c]; i++) {
            int j = (i + 1) % np[c];
            sum += (xs[c][j] - xs[c][i]) * (ys[c][j] + ys[c][i]);
        }
        int filled = (orientation == FT_ORIENTATION_TRUETYPE && sum > 0) ||
                     (orientation == FT_ORIENTATION_POSTSCRIPT && sum < 0);
        if (!first) printf(",");
        printf("%s", filled ? "true" : "false");
        first = 0;
    }
    printf("]");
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
            /* Coordinates are normalized to 1 mm. Preserve the double until
             * the final glyph scale, placement and integer conversion. */
            printf("[%.17g,%.17g]", px, py);
        }
        printf("]");
    }
}

/* KiCad OUTLINE_FONT::GetTextAsGlyphs: apply the 12-degree transform
 * before FreeType loads the outline, after shaping the unmodified advances. */
static void set_italic(FT_Face face) {
    const float angle = (float)(-M_PI * 12.0f) / 180.0f;
    FT_Matrix matrix = {
        (FT_Fixed)(cos(angle) * 0x10000L), (FT_Fixed)(-sin(angle) * 0x10000L),
        0, 0x10000L
    };
    FT_Set_Transform(face, &matrix, NULL);
}

/* Only a single horizontal Microsoft format-0 pair table can be applied
 * directly by FT_Get_Kerning. Keep OpenType/AAT positioning with HarfBuzz. */
static int has_legacy_pairs(FT_Face face, hb_font_t *font, hb_buffer_t *buf) {
    if (!FT_HAS_KERNING(face) || hb_buffer_get_direction(buf) != HB_DIRECTION_LTR)
        return 0;
    hb_face_t *hf = hb_font_get_face(font);
    hb_blob_t *table = hb_face_reference_table(hf, HB_TAG('k','e','r','n'));
    unsigned length;
    const unsigned char *data = (const unsigned char *)hb_blob_get_data(table, &length);
    const int horizontal = length >= 18 && !memcmp(data, "\0\0\0\1\0\0", 6)
                           && data[8] == 0 && data[9] == 1;
    hb_blob_destroy(table);
    if (!horizontal) return 0;
    table = hb_face_reference_table(hf, HB_TAG('k','e','r','x'));
    length = hb_blob_get_length(table);
    hb_blob_destroy(table);
    if (length) return 0;
    unsigned start = 0, total;
    do {
        hb_tag_t tags[16];
        unsigned count = 16;
        total = hb_ot_layout_table_get_feature_tags(hf, HB_OT_TAG_GPOS, start, &count, tags);
        for (unsigned i = 0; i < count; i++)
            if (tags[i] == HB_TAG('k','e','r','n')) return 0;
        if (!count) break;
        start += count;
    } while (start < total);
    return 1;
}

static int shape_text(FT_Face face, const char *text, double gscale, double scale1mm,
                      FT_Outline_Funcs *funcs, int synthetic_bold, int synthetic_italic,
                      int kern_advance) {
    hb_buffer_t *buf = hb_buffer_create();
    hb_buffer_add_utf8(buf, text, -1, 0, -1);
    hb_buffer_guess_segment_properties(buf);
    hb_font_t *font = hb_ft_font_create_referenced(face);
    const int legacy = kern_advance && has_legacy_pairs(face, font, buf);
    hb_feature_t no_kern = {HB_TAG('k','e','r','n'), 0, 0, HB_FEATURE_GLOBAL_END};
    hb_shape(font, buf, &no_kern, legacy ? 1 : 0);
    if (synthetic_italic) set_italic(face);
    unsigned n = 0;
    hb_glyph_info_t *info = hb_buffer_get_glyph_infos(buf, &n);
    hb_glyph_position_t *pos = hb_buffer_get_glyph_positions(buf, &n);
    printf("[");
    int first = 1;
    int cursor = 0;
    for (unsigned i = 0; i < n; i++) {
        /* A cluster maps to source text. KiCad draws every shaped glyph,
         * including combining marks and repeated missing-glyph outlines. */
        if (FT_Load_Glyph(face, info[i].codepoint, FT_LOAD_NO_BITMAP)) continue;
        /* KiCad OUTLINE_FONT 合成粗体只改轮廓，HarfBuzz advance 保持原值。 */
        if (synthetic_bold) FT_Outline_Embolden(&face->glyph->outline, 1 << 6);
        /* KiCad 10 OUTLINE_FONT places an unshifted glyph at the current cursor. */
        nc = -1;
        for (int c = 0; c < MAXC; c++) np[c] = 0;
        FT_Outline_Decompose(&face->glyph->outline, funcs, NULL);
        if (!first) printf(",");
        first = 0;
        /* The advance profile charges the entire pair to the leading glyph,
         * once, before truncating KiCad's cursor. No outline offsets. */
        FT_Vector delta = {0, 0};
        if (legacy && i + 1 < n &&
            FT_Get_Kerning(face, info[i].codepoint, info[i+1].codepoint,
                           FT_KERNING_UNFITTED, &delta)) {
            hb_buffer_destroy(buf);
            hb_font_destroy(font);
            return 5;
        }
        int next = (int)(cursor + (pos[i].x_advance + delta.x) * gscale);
        double advMm = (next - cursor) * scale1mm / 1e6;
        cursor = next;
        printf("{\"advance\":%.17g,\"contours\":[", advMm);
        dump_contours(gscale, scale1mm);
        printf("]");
        dump_fills(&face->glyph->outline);
        printf("}");
    }
    printf("]\n");
    hb_buffer_destroy(buf);
    hb_font_destroy(font);
    return 0;
}

int main(int argc, char **argv) {
    int synthetic_bold = 0, synthetic_italic = 0, script = 0;
    int face_index = 0, kern_advance = 0;
    while (argc > 2) {
        if (strcmp(argv[1], "--embolden") == 0) synthetic_bold = 1;
        else if (strcmp(argv[1], "--script") == 0) script = 1;
        else if (strcmp(argv[1], "--kern-advance") == 0) kern_advance = 1;
        else if (strcmp(argv[1], "--italic") == 0) synthetic_italic = 1;
        else if (strcmp(argv[1], "--face") == 0 && argc > 3) {
            face_index = atoi(argv[2]);
            --argc;
            ++argv;
        } else break;
        --argc;
        ++argv;
    }
    if (argc != 2 && argc != 3) return 1;
    FT_Library ft;
    FT_Face face;
    if (FT_Init_FreeType(&ft)) return 2;
    // KiCad FONTCONFIG::FindFont 返回 TTC 内的字面序号，不能固定取第 0 面。
    if (FT_New_Face(ft, argv[1], face_index, &face)) return 3;
    const int faceSize = (int)(16 * 64 * 1.4);
    const int glyphSize = script ? (int)floor(faceSize * 0.64 + 0.5) : faceSize;
    if (FT_Set_Char_Size(face, 0, glyphSize, 1152, 0)) return 4;
    const double gscale = 72.0 / 1152.0;
    const double scale1mm = (1.0e6) / (double)faceSize * 1.4;
    const FT_Int32 flags = FT_LOAD_NO_BITMAP;
    FT_Outline_Funcs funcs = { move, line, quad, cubic, 0, 0 };

    if (argc == 3) {
        int rc = shape_text(face, argv[2], gscale, scale1mm, &funcs, synthetic_bold, synthetic_italic,
                            kern_advance);
        FT_Done_Face(face);
        FT_Done_FreeType(ft);
        return rc;
    }

    printf("{");
    if (synthetic_italic) set_italic(face);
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
        double advMm = ((int)(face->glyph->metrics.horiAdvance * gscale)) * scale1mm / 1e6;
        printf("\"%u\":{\"advance\":%.17g,\"contours\":[", c, advMm);
        dump_contours(gscale, scale1mm);
        printf("]");
        dump_fills(&face->glyph->outline);
        printf("}");
    }
    printf("}\n");
    FT_Done_Face(face);
    FT_Done_FreeType(ft);
    return 0;
}
