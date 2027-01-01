#include <stdio.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#ifdef _WIN32
#include <fcntl.h>
#include <io.h>
#endif
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_MODULE_H
#include FT_OUTLINE_H
#include FT_SYNTHESIS_H
#include FT_MULTIPLE_MASTERS_H

static int point(const FT_Vector *p, void *u) {
    char *command = u;
    printf(",{\"type\":\"%c\",\"x\":%.8f,\"y\":%.8f}", *command, p->x / 64., -p->y / 64.);
    return 0;
}
static int move(const FT_Vector *p, void *u) { return point(p, "M"); }
static int line(const FT_Vector *p, void *u) { return point(p, "L"); }
static int quad(const FT_Vector *p, const FT_Vector *q, void *u) {
    printf(",{\"type\":\"Q\",\"x1\":%.8f,\"y1\":%.8f,\"x\":%.8f,\"y\":%.8f}",
           p->x/64.,-p->y/64.,q->x/64.,-q->y/64.);
    return 0;
}
static int cubic(const FT_Vector *p, const FT_Vector *q, const FT_Vector *r, void *u) {
    printf(",{\"type\":\"C\",\"x1\":%.8f,\"y1\":%.8f,\"x2\":%.8f,\"y2\":%.8f,\"x\":%.8f,\"y\":%.8f}",
           p->x/64.,-p->y/64.,q->x/64.,-q->y/64.,r->x/64.,-r->y/64.);
    return 0;
}

/* TrueType on-curve polyline（含连续 off 的隐含 on 中点），近似 GDI 折线口径。 */
static void emit_oncurve_polyline(FT_Outline *o) {
    for (int ci = 0; ci < o->n_contours; ci++) {
        int start = (ci == 0) ? 0 : (o->contours[ci - 1] + 1);
        int end = o->contours[ci];
        if (end < start) continue;
        int n = end - start + 1;
        /* collect on-curve vertices with implied midpoints */
        double xs[4096], ys[4096];
        int nout = 0;
        for (int k = 0; k < n && nout < 4090; k++) {
            int i = start + k;
            int on = o->tags[i] & 1;
            double x = o->points[i].x / 64.0;
            double y = -o->points[i].y / 64.0;
            if (on) {
                xs[nout] = x; ys[nout] = y; nout++;
            } else {
                int prev = start + ((k - 1 + n) % n);
                int next = start + ((k + 1) % n);
                int prev_on = o->tags[prev] & 1;
                int next_on = o->tags[next] & 1;
                /* consecutive offs: emit midpoint as on (once, when looking at second) */
                if (!prev_on) {
                    double px = o->points[prev].x / 64.0;
                    double py = -o->points[prev].y / 64.0;
                    xs[nout] = (px + x) / 2.0;
                    ys[nout] = (py + y) / 2.0;
                    nout++;
                }
                (void)next_on;
            }
        }
        if (nout < 2) continue;
        printf(",{\"type\":\"M\",\"x\":%.8f,\"y\":%.8f}", xs[0], ys[0]);
        for (int i = 1; i < nout; i++)
            printf(",{\"type\":\"L\",\"x\":%.8f,\"y\":%.8f}", xs[i], ys[i]);
        /* close */
        printf(",{\"type\":\"L\",\"x\":%.8f,\"y\":%.8f}", xs[0], ys[0]);
    }
}

/* 扩展输入只从标准输入读取。两个小端计数依次为字面字节数、额外码点数。 */
static int read_u32(uint32_t *value) {
    unsigned char p[4];
    if (fread(p, 1, 4, stdin) != 4) return 0;
    *value = p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
    return 1;
}

int main(int argc, char **argv) {
    /* font ppem interpreter target [embolden_26_6|embX,embY]
       target: 0=normal 1=mono 2=light 3=lcd 4=nohint 5=oncurve-polyline
       embolden: optional isotropic FT_Outline_Embolden, or "x,y" → EmboldenXY */
    int subset = argc == 7 && strcmp(argv[6], "--subset") == 0;
    if (argc != 5 && argc != 6 && !subset) return 1;
    unsigned char *sfnt = NULL;
    uint32_t length = 0, extra = 0;
    if (subset) {
#ifdef _WIN32
        _setmode(_fileno(stdin), _O_BINARY);
#endif
        if (!read_u32(&length) || !read_u32(&extra) || length > INT32_MAX || extra > 0x110000) return 1;
        if (length) {
            sfnt = malloc(length);
            if (!sfnt || fread(sfnt, 1, length, stdin) != length) return 1;
        }
    }
    FT_Library ft; FT_Face face;
    if (FT_Init_FreeType(&ft)) return 2;
    FT_UInt version = atoi(argv[3]);
    FT_Property_Set(ft, "truetype", "interpreter-version", &version);
    /* 同一份已校验的独立目录供 OpenType 与 FreeType 使用，内存只在本进程有效。 */
    if (sfnt ? FT_New_Memory_Face(ft, sfnt, length, 0, &face) : FT_New_Face(ft, argv[1], 0, &face)) return 3;
    /* 标签声明的命名实例通过轴坐标选择。未给出坐标时保持字体默认实例。 */
    const char *vars = getenv("JSGERBV_FT_VARIATIONS");
    if (vars && *vars) {
        FT_MM_Var *mm = NULL;
        if (!FT_Get_MM_Var(face, &mm) && mm && mm->num_axis) {
            FT_Fixed *coords = calloc(mm->num_axis, sizeof(FT_Fixed));
            if (!coords) { FT_Done_MM_Var(ft, mm); return 6; }
            for (FT_UInt i = 0; i < mm->num_axis; i++) coords[i] = mm->axis[i].def;
            const char *p = vars;
            while (*p) {
                char tag[5] = {0};
                double value = 0;
                int used = 0;
                if (sscanf(p, "%4[^=]=%lf%n", tag, &value, &used) != 2) { free(coords); FT_Done_MM_Var(ft, mm); return 6; }
                for (FT_UInt i = 0; i < mm->num_axis; i++) {
                    char axis[5] = {
                        (char)(mm->axis[i].tag >> 24),
                        (char)(mm->axis[i].tag >> 16),
                        (char)(mm->axis[i].tag >> 8),
                        (char)mm->axis[i].tag,
                        0
                    };
                    if (!strcmp(axis, tag)) coords[i] = (FT_Fixed)(value * 65536.0);
                }
                p += used;
                if (*p == ',') p++;
                else if (*p) { free(coords); FT_Done_MM_Var(ft, mm); return 6; }
            }
            if (FT_Set_Var_Design_Coordinates(face, mm->num_axis, coords)) {
                free(coords); FT_Done_MM_Var(ft, mm); return 6;
            }
            free(coords);
            FT_Done_MM_Var(ft, mm);
        }
    }
    int ppem = atoi(argv[2]);
    if (FT_Set_Pixel_Sizes(face, 0, ppem)) return 4;
    FT_Outline_Funcs funcs = { move, line, quad, cubic, 0, 0 };
    FT_Int32 flags = FT_LOAD_NO_BITMAP;
    int target = atoi(argv[4]);
    FT_Pos embX = 0, embY = 0;
    if (argc >= 6) {
        const char *e = argv[5];
        const char *comma = strchr(e, ',');
        if (comma) {
            embX = (FT_Pos)atoi(e);
            embY = (FT_Pos)atoi(comma + 1);
        } else {
            embX = embY = (FT_Pos)atoi(e);
        }
    }
    if (target == 1) flags |= FT_LOAD_TARGET_MONO;
    else if (target == 2) flags |= FT_LOAD_TARGET_LIGHT;
    else if (target == 3) flags |= FT_LOAD_TARGET_LCD;
    else if (target == 4) flags |= FT_LOAD_NO_HINTING;
    else if (target == 5) flags |= FT_LOAD_TARGET_NORMAL;
    else if (target == 6) { flags |= FT_LOAD_FORCE_AUTOHINT | FT_LOAD_TARGET_NORMAL; }
    else flags |= FT_LOAD_TARGET_NORMAL;
    printf("{");
    for (uint32_t slot=32;slot<=8212+extra;slot++) {
        if (slot>127 && slot<8192) continue;
        uint32_t c=slot;
        if (slot>8212) {
            if (!read_u32(&c) || c>0x10ffff || (c>=0xd800 && c<=0xdfff)) return 1;
            /* 保留字体缺字行为，不能把 .notdef 当作该码点的正式字形。 */
            if (!FT_Get_Char_Index(face, c)) continue;
        }
        if (FT_Load_Char(face, c, flags)) return 5;
        /* strength in 26.6 font units (≈ ppem×64/24 for GDI-ish fake bold). */
        if (embX != 0 || embY != 0) {
            if (embX == embY) FT_Outline_Embolden(&face->glyph->outline, embX);
            else FT_Outline_EmboldenXY(&face->glyph->outline, embX, embY);
            /* Outline_Embolden 不改 advance。AD003 A/B：+embX 全量→49、1/8→7.1，均差于
               不加（3.19）；默认不改。FT_EMBOLDEN_ADV_NUM/DEN>0 时再加 emb*num/den。 */
            {
                const char *num_s = getenv("FT_EMBOLDEN_ADV_NUM");
                const char *den_s = getenv("FT_EMBOLDEN_ADV_DEN");
                int num = num_s ? atoi(num_s) : 0;
                int den = den_s ? atoi(den_s) : 1;
                if (den <= 0) den = 1;
                if (num > 0) {
                    face->glyph->advance.x += (embX * num) / den;
                    if (face->glyph->advance.y)
                        face->glyph->advance.y += (embY * num) / den;
                }
            }
        }
        if(c!=32) printf(",");
        printf("\"%u\":{\"advance\":%.8f,\"commands\":[null",c, face->glyph->advance.x/64.);
        if (target == 5)
            emit_oncurve_polyline(&face->glyph->outline);
        else
            FT_Outline_Decompose(&face->glyph->outline, &funcs, NULL);
        printf("]}");
    }
    printf("}\n");
    FT_Done_Face(face);
    free(sfnt);
    FT_Done_FreeType(ft);
}
