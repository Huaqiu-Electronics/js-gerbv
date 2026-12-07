/**
 * FreeType mono bitmap → HV 轮廓（近似 GDI GGO_BITMAP 描边）。
 * 用法: ft-bitmap-outline font.ttf ppem "text..."
 * 输出 JSON：与 ft-glyph-outline 相同，commands 仅 M/L/Z，坐标为像素（+y down）。
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ft2build.h>
#include FT_FREETYPE_H

static int ink(const FT_Bitmap *b, int x, int y) {
    if (x < 0 || y < 0 || x >= (int)b->width || y >= (int)b->rows) return 0;
    if (b->pixel_mode == FT_PIXEL_MODE_MONO) {
        unsigned char byte = b->buffer[y * b->pitch + (x >> 3)];
        return (byte & (0x80u >> (x & 7))) != 0;
    }
    return b->buffer[y * b->pitch + x] > 127;
}

/* 4-邻域边界：墨点且有空白邻居 */
static int is_boundary(const FT_Bitmap *b, int x, int y) {
    if (!ink(b, x, y)) return 0;
    return !ink(b, x - 1, y) || !ink(b, x + 1, y) || !ink(b, x, y - 1) ||
           !ink(b, x, y + 1);
}

/*
 * Moore 邻域沿外轮廓走一圈（顺时针，像素中心）。
 * 简化：按边界像素的左/上边生成轴对齐环 —— 对每个边界像素输出其外边缘段，
 * 再串成环较复杂；这里用「边界像素中心折线」按行扫描近似，改为：
 * 对每个连通边界用方向跟踪。
 */
static const int DX[8] = {1, 1, 0, -1, -1, -1, 0, 1};
static const int DY[8] = {0, 1, 1, 1, 0, -1, -1, -1};

static void trace_one(const FT_Bitmap *b, unsigned char *seen, int sx, int sy,
                      double ox, double oy) {
    /* 起点：最左上边界像素 */
    int x = sx, y = sy;
    int dir = 0; /* 初始向右搜邻 */
    int first = 1;
    int guard = b->width * b->rows * 8 + 8;
    printf(",{\"type\":\"M\",\"x\":%.8f,\"y\":%.8f}", ox + x + 0.5, oy + y + 0.5);
    while (guard-- > 0) {
        seen[y * b->width + x] = 1;
        /* 从 dir+6 (左转) 起找下一个边界邻点 */
        int found = -1;
        for (int k = 0; k < 8; k++) {
            int nd = (dir + 6 + k) & 7;
            int nx = x + DX[nd], ny = y + DY[nd];
            if (nx < 0 || ny < 0 || nx >= (int)b->width || ny >= (int)b->rows)
                continue;
            if (is_boundary(b, nx, ny)) {
                found = nd;
                break;
            }
        }
        if (found < 0) break;
        x += DX[found];
        y += DY[found];
        dir = found;
        printf(",{\"type\":\"L\",\"x\":%.8f,\"y\":%.8f}", ox + x + 0.5, oy + y + 0.5);
        if (!first && x == sx && y == sy) break;
        first = 0;
    }
    printf(",{\"type\":\"Z\"}");
}

static void emit_bitmap_glyph(FT_GlyphSlot slot) {
    FT_Bitmap *b = &slot->bitmap;
    if (b->width == 0 || b->rows == 0) return;
    double ox = (double)slot->bitmap_left;
    /* path +y down：基线向下为正；FT bitmap_top 为基线以上像素 */
    double oy = -(double)slot->bitmap_top;
    size_t n = (size_t)b->width * (size_t)b->rows;
    unsigned char *seen = calloc(n, 1);
    if (!seen) return;
    for (int y = 0; y < (int)b->rows; y++) {
        for (int x = 0; x < (int)b->width; x++) {
            if (!is_boundary(b, x, y) || seen[y * b->width + x]) continue;
            /* 仅从「左侧为空」的边界点启动，减少孔洞重复 */
            if (ink(b, x - 1, y)) continue;
            trace_one(b, seen, x, y, ox, oy);
        }
    }
    free(seen);
}

int main(int argc, char **argv) {
    if (argc != 4) return 1;
    FT_Library ft;
    FT_Face face;
    if (FT_Init_FreeType(&ft)) return 2;
    if (FT_New_Face(ft, argv[1], 0, &face)) return 3;
    int ppem = atoi(argv[2]);
    if (FT_Set_Pixel_Sizes(face, 0, ppem)) return 4;
    const char *text = argv[3];
    printf("{");
    int first = 1;
    /* UTF-8 简易：仅 ASCII + 跳过非 ASCII 续字节，够 AD001 丝印 */
    for (const unsigned char *p = (const unsigned char *)text; *p; ) {
        unsigned cp;
        if (*p < 0x80) {
            cp = *p++;
        } else if ((*p & 0xE0) == 0xC0 && p[1]) {
            cp = ((*p & 0x1F) << 6) | (p[1] & 0x3F);
            p += 2;
        } else if ((*p & 0xF0) == 0xE0 && p[1] && p[2]) {
            cp = ((*p & 0x0F) << 12) | ((p[1] & 0x3F) << 6) | (p[2] & 0x3F);
            p += 3;
        } else {
            p++;
            continue;
        }
        if (FT_Load_Char(face, cp, FT_LOAD_RENDER | FT_LOAD_TARGET_MONO)) continue;
        if (!first) printf(",");
        first = 0;
        printf("\"%u\":{\"advance\":%.8f,\"commands\":[null", cp,
               face->glyph->advance.x / 64.);
        emit_bitmap_glyph(face->glyph);
        printf("]}");
    }
    printf("}\n");
    FT_Done_Face(face);
    FT_Done_FreeType(ft);
    return 0;
}
