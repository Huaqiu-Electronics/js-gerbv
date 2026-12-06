#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ft2build.h>
#include FT_FREETYPE_H
#include FT_MODULE_H
#include FT_OUTLINE_H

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
int main(int argc, char **argv) {
    /* font ppem interpreter target
       target: 0=normal 1=mono 2=light 3=lcd 4=nohint */
    if (argc != 5) return 1;
    FT_Library ft; FT_Face face;
    if (FT_Init_FreeType(&ft)) return 2;
    FT_UInt version = atoi(argv[3]);
    FT_Property_Set(ft, "truetype", "interpreter-version", &version);
    if (FT_New_Face(ft, argv[1], 0, &face)) return 3;
    if (FT_Set_Pixel_Sizes(face, 0, atoi(argv[2]))) return 4;
    FT_Outline_Funcs funcs = { move, line, quad, cubic, 0, 0 };
    FT_Int32 flags = FT_LOAD_NO_BITMAP;
    int target = atoi(argv[4]);
    if (target == 1) flags |= FT_LOAD_TARGET_MONO;
    else if (target == 2) flags |= FT_LOAD_TARGET_LIGHT;
    else if (target == 3) flags |= FT_LOAD_TARGET_LCD;
    else if (target == 4) flags |= FT_LOAD_NO_HINTING;
    else flags |= FT_LOAD_TARGET_NORMAL;
    printf("{");
    for (unsigned c=32;c<=8212;c++) {
        if (c>127 && c<8192) continue;
        if (FT_Load_Char(face, c, flags)) return 5;
        if(c!=32) printf(",");
        printf("\"%u\":{\"advance\":%.8f,\"commands\":[null",c, face->glyph->advance.x/64.);
        FT_Outline_Decompose(&face->glyph->outline, &funcs, NULL);
        printf("]}");
    }
    printf("}\n");
    FT_Done_Face(face);
    FT_Done_FreeType(ft);
}
