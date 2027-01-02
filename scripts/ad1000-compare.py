"""从原始 PcbDoc 开始，四路独立导入并按原生 EXTREP 比较。"""
import argparse
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from hashlib import sha256
import json
import math
from PIL import Image
import os
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
BASE = HERE.parents[1]
DEFAULT_BOARDS = BASE / "PCB_V5/temp-samples/Altium_PCB_Gerber_1000/Altium_1000/boards"
sys.path.insert(0, os.environ.get("AD1000_COMPARATOR", str(BASE / "gerber_compare")))
import gerber_viewer as viewer
import numpy as np
from scipy.ndimage import label

ROUTES = ("lite", "lite_ascii", "v5", "v5_ascii")
FILMS = dict(GTL="CopperTop.GTL", GBL="CopperBottom.GBL", GTS="Soldermask_Top.GBR",
             GBS="Soldermask_Bottom.GBR", GTO="SilkTop.GTO", GBO="SilkBottom.GBO",
             GTP="Pastemask_Top.GBR", GBP="Pastemask_Bottom.GBR")


def digest(file):
    return sha256(file.read_bytes()).hexdigest()


def film_name(ext, copper_only):
    match = re.fullmatch(r"G(P?)([1-9][0-9]*)", ext)
    if match:
        plane, number = match.groups()
        name = "CopperPlane" + number if plane else "CopperConductor" + str(int(number) + 1)
        return name + "." + ext
    if not copper_only or ext in ("GTL", "GBL"):
        return FILMS.get(ext)


def native_layers(folder, copper_only):
    # AD25 标准 Gerber 的内信号层和负片层分别编号。只使用报告声明的扩展名。
    reports = list(folder.glob("*.EXTREP"))
    if len(reports) != 1:
        raise ValueError("expected one EXTREP")
    rows = re.findall(r"^\.(G\w+)\s+([^\r\n]+)", reports[0].read_text("latin1"), re.M)
    layers = {}
    for key, description in rows:
        name = film_name(key, copper_only)
        if not name:
            continue
        files = list(folder.glob("*." + key))
        if key in layers or len(files) != 1:
            raise ValueError("missing or duplicated native layer " + key)
        layers[key] = (description.strip(), files[0], name)
    if not {"GTL", "GBL"}.issubset(layers):
        raise ValueError("missing GTL or GBL")
    return layers


def apply_origin(parser, x_mm, y_mm):
    # 制片文件为 X36 mm。按整数纳米平移，保留每个文件自己的单位和光圈。
    if parser.unit != "mm":
        raise ValueError("expected millimetre export")
    x, y = round(x_mm * 1e6), round(y_mm * 1e6)

    def move(u, v):
        return (round(u * 1e6) - x) / 1e6, (round(v * 1e6) - y) / 1e6

    for f in parser.flashes:
        f.x, f.y = move(f.x, f.y)
    for d in parser.draws:
        d.x1, d.y1 = move(d.x1, d.y1)
        d.x2, d.y2 = move(d.x2, d.y2)
    for region in parser.regions:
        region.contours = [[move(u, v) for u, v in ring] for ring in region.contours]


def raster_508(parser, bounds):
    """对超出单幅 2 m 边长的铜层分块。保持 20 px/mm，拼回整图后再作 XOR。"""
    left, bottom, right, top = bounds
    if max(right - left, top - bottom) <= 2000:
        return viewer.rasterize_gerber(parser, bounds, 508, max_dim=None)[0]
    width = math.ceil((right - left) * 20) + 2
    height = math.ceil((top - bottom) * 20) + 2
    # 不增加单张可分配的总像素数。每片仍由原比较器检查尺寸。
    if width * height > 4_000_000_000:
        raise MemoryError("oversized copper raster")
    image = np.empty((height, width), dtype=np.uint8)
    # 整毫米起点和偶数像素步长保持半像素的取整方向。检查相邻片两像素重合区。
    stride = 1000 * 20
    for y in range(0, height - 2, stride):
        for x in range(0, width - 2, stride):
            w = min(stride, width - 2 - x)
            h = min(stride, height - 2 - y)
            x0, y0 = left + x / 20, top - y / 20
            tile, _ = viewer.rasterize_gerber(parser, (x0, y0 - h / 20, x0 + w / 20, y0),
                                             508, max_dim=None)
            dest = image[y:y+h+2, x:x+w+2]
            tile = tile[:h+2, :w+2]
            if (y and not np.array_equal(dest[:2], tile[:2])) or (x and not np.array_equal(dest[:, :2], tile[:, :2])):
                raise ValueError("raster tiles disagree at the seam")
            dest[:] = tile
    return image


def strip_metrics(a, b, bounds, dpi, stride_mm=100):
    """超长板按整毫米分条，保留全幅坐标系和跨条带的四连通域。"""
    left, bottom, right, top = bounds
    ppm = dpi / 25.4
    vertical = top - bottom > right - left
    length = math.ceil(max(right - left, top - bottom) * ppm)
    stride = int(stride_mm * ppm)
    breadth = math.ceil(min(right - left, top - bottom) * ppm) + 2
    if (length + 2) * breadth > 4_000_000_000:
        raise MemoryError("oversized Gerber raster")
    # 用全局编号合并相邻条带两侧的分量。只有同一行相邻的像素能跨缝连接。
    sizes, parent = [0], [0]

    def root(index):
        while parent[index] != index:
            parent[index] = parent[parent[index]]
            index = parent[index]
        return index

    last, edges = None, [None, None]
    delta = count = 0
    for pos in range(0, length, stride):
        span = min(stride, length - pos)
        stop = span + (2 if pos + span == length else 0)
        if vertical:
            box = left, top - (pos + span) / ppm, right, top - pos / ppm
        else:
            box = left + pos / ppm, bottom, left + (pos + span) / ppm, top
        pair = []
        for i, parser in enumerate((a, b)):
            tile = viewer.rasterize_gerber(parser, box, dpi, max_dim=None)[0]
            if vertical:
                tile = tile.T
            # 两张片各自校验两像素重叠区，不能仅校验 XOR。最后一片包含全幅末尾留白。
            if pos and not np.array_equal(tile[:, :2], edges[i]):
                raise ValueError("raster strips disagree at the seam")
            edges[i] = tile[:, span:span + 2].copy()
            pair.append(tile[:, :stop])
        delta += int(np.count_nonzero(pair[0])) - int(np.count_nonzero(pair[1]))
        diff = pair[0] != pair[1]
        del pair, tile
        pixels = int(np.count_nonzero(diff))
        count += pixels
        if not pixels:
            last = None
            continue
        labels, n = label(diff)
        offset = len(sizes) - 1
        sizes.extend(np.bincount(labels[diff])[1:].tolist())
        parent.extend(range(offset + 1, offset + n + 1))
        if last is not None:
            shared = (last != 0) & (labels[:, 0] != 0)
            for prev, cur in zip(last[shared], labels[shared, 0]):
                x, y = root(int(prev)), root(int(cur) + offset)
                if x != y:
                    parent[y] = x
                    sizes[x] += sizes[y]
                    sizes[y] = 0
        last = labels[:, -1].astype(np.int64)
        last[last != 0] += offset
        del labels
    return count, delta, sum(n for n in sizes if n >= 4), max(sizes)


def measure(job):
    native, actual, x, y, dpi = job
    try:
        a = viewer.GerberParser(str(native))
        a.parse()
        if not actual.is_file():
            if a.flashes or a.draws or a.regions:
                raise ValueError("missing export " + actual.name)
            return dict(empty=True, xor=0, sig=0, missing=True)
        b = viewer.GerberParser(str(actual))
        b.parse()
        apply_origin(b, x, y)
        boxes = [viewer._bbox_to_mm(p.get_bounding_box(), p.unit)
                 for p in (a, b) if p.flashes or p.draws or p.regions]
        if not boxes:
            return dict(empty=True, xor=0, sig=0)
        bounds = [fn(axis) for axis, fn in zip(zip(*boxes), (min, min, max, max))]
        # Pillow 对内存画布的 crop 也执行文件解压检查。只在此进程绘制已解析的
        # 矢量时允许裁到本张画布的像素数，比较器原有尺寸上限与 DPI 保持不变。
        ppm = dpi / 25.4
        pixels = math.prod(math.ceil((bounds[i + 2] - bounds[i]) * ppm) + 2 for i in (0, 1))
        old_limit = Image.MAX_IMAGE_PIXELS
        try:
            if old_limit is not None:
                Image.MAX_IMAGE_PIXELS = max(old_limit, pixels)
            if dpi == 2540 and max(bounds[2] - bounds[0], bounds[3] - bounds[1]) > 2000:
                count, delta, sig, biggest = strip_metrics(a, b, bounds, dpi)
            else:
                if dpi == 508:
                    ref, out = raster_508(a, bounds), raster_508(b, bounds)
                else:
                    ref, _ = viewer.rasterize_gerber(a, bounds, dpi, max_dim=None)
                    out, _ = viewer.rasterize_gerber(b, bounds, dpi, max_dim=None)
                diff = ref != out
                delta = int(np.count_nonzero(ref)) - int(np.count_nonzero(out))
                del ref, out
                count = int(np.count_nonzero(diff))
                sig = biggest = 0
                if count:
                    ids, _ = label(diff)
                    sizes = np.bincount(ids[diff])
                    sig, biggest = int(sizes[sizes >= 4].sum()), int(sizes.max())

        finally:
            Image.MAX_IMAGE_PIXELS = old_limit

        def area(n):
            return round(n / (dpi / 25.4)**2, 4)

        return dict(xor=area(count), delta=area(delta), sig=area(sig), big=area(biggest),
                    reg=[len(a.regions), len(b.regions)], fl=[len(a.flashes), len(b.flashes)])
    except Exception as error:
        return dict(error=str(error))


def export(job):
    boards, dest, board, route, dpi, exclude_silk, silk_films = job
    try:
        heap = int(os.environ.get("AD1000_HEAP_MB", "5500"))
        if heap < 1:
            raise ValueError("AD1000_HEAP_MB must be positive")
        subprocess.run(["node", f"--max-old-space-size={heap}", HERE / "ad1000-export.cjs",
                        boards, dest, board, route], check=True,
                       env=dict(os.environ, AD1000_COPPER_ONLY="1" if dpi == 508 else "0",
                                AD1000_EXCLUDE_SILK_LABELS="1" if exclude_silk else "0",
                                AD1000_SILK_ONLY="1" if silk_films else "0",
                                AD1000_SILK_FILMS=",".join(sorted(silk_films))))
        return None
    except subprocess.CalledProcessError as error:
        failure = dest / board / route / "error.txt"
        return failure.read_text().splitlines()[0] if failure.exists() else str(error)


def run(args):
    boards = args.boards.resolve()
    dest = args.output.resolve()
    if dest == boards or boards in dest.parents:
        raise ValueError("output must be outside the sample tree")
    ids = list(dict.fromkeys(args.ids))
    if args.jobs < 1 or any(not re.fullmatch(r"AD\d{4}", i) or not (boards / i).is_dir() for i in ids):
        raise ValueError("invalid jobs or board")
    selected = getattr(args, "films", None)
    if selected:
        selected = set(selected.upper().split(","))
        if any(not film_name(key, args.dpi == 508) for key in selected):
            raise ValueError("invalid film for requested DPI")
    silk_only = getattr(args, "silk_only", False)
    if silk_only and (not selected or not selected <= {"GTO", "GBO"}):
        raise ValueError("--silk-only requires --films GTO,GBO or a single overlay")
    also_copper = getattr(args, "also_508", False)
    if also_copper and (args.dpi != 2540 or silk_only):
        raise ValueError("--also-508 requires a 2540 dpi run with copper output")
    dest.mkdir(parents=True, exist_ok=False)
    jobs = [(boards, dest, i, r, args.dpi) for i in ids for r in ROUTES]
    with ThreadPoolExecutor(args.jobs) as pool:
        exclude_silk = bool(selected and selected.isdisjoint({"GTO", "GBO"}))
        silk_films = selected if silk_only else set()
        errors = list(pool.map(export, [(*job, exclude_silk, silk_films) for job in jobs]))

    # 两种分辨率共享同一批出片、原点和字体。单独写出初筛摘要，不能按面积选择版本。
    status = compare_files(args.dpi, args.jobs, dest, jobs, errors, selected, "summary.json")
    if also_copper:
        status |= compare_files(508, args.jobs, dest, jobs, errors, None, "copper508.json")
    return status


def compare_files(dpi, workers, dest, jobs, errors, selected, filename):
    # 缓存只在本次调用内共享。必须同时满足两份文件、原点、DPI 均相同。
    unique, links = {}, []
    summary = dict(dpi=dpi, comparator=digest(Path(viewer.__file__)), boards={})
    if selected:
        summary["requestedFilms"] = sorted(selected)
    for (base, root, board, route, _), error in zip(jobs, errors):
        folder = root / board / route
        group = summary["boards"].setdefault(board, {})
        if error:
            group[route] = dict(error=error)
            continue
        try:
            meta = json.loads((folder / "meta.json").read_text())
            coords = meta["meta"]
            if not all("altium_origin_" + a + "_au" in coords for a in "xy"):
                raise ValueError("missing design origin")
            x, y = (coords["altium_sheet_" + a + "_mm"] for a in "xy")
            layers = native_layers(base / board / "Gerber", dpi == 508)
            if selected:
                layers = {k: v for k, v in layers.items() if k in selected}
                if not layers:
                    raise ValueError("none of the requested films in EXTREP")
        except (ValueError, KeyError, OSError) as exc:
            group[route] = dict(error=str(exc))
            continue
        record = group[route] = dict(meta=meta, films={})
        for key, (description, golden, film_file) in layers.items():
            actual = folder / film_file
            h, k = digest(golden), digest(actual) if actual.exists() else None
            token = (h, k, x, y, dpi)
            unique.setdefault(token, (golden, actual, x, y, dpi))
            row = record["films"][key] = dict(description=description, native=h, out=k)
            links.append((token, key, row))
    with ProcessPoolExecutor(workers) as pool:
        results = dict(zip(unique, pool.map(measure, unique.values())))
    failed = any("error" in rec for group in summary["boards"].values() for rec in group.values())
    for token, key, row in links:
        row.update(results[token])
        failed |= "error" in row or row.get("missing", False)
        if dpi == 2540:
            failed |= row.get("sig", 0) > (1 if key in ("GTO", "GBO") else 0.05)
    (dest / filename).write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n")
    return int(failed)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--boards", type=Path, default=DEFAULT_BOARDS)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--jobs", type=int, default=1)
    parser.add_argument("--dpi", type=int, choices=(508, 2540), default=2540)
    parser.add_argument("--also-508", action="store_true", help="measure all copper from the same export at 508 dpi")
    parser.add_argument("--films", help="comma-separated EXTREP layers, e.g. GTO,GBO or GTP,GBP")
    parser.add_argument("--silk-only", action="store_true", help="render only overlay labels and write only GTO/GBO")
    parser.add_argument("ids", nargs="+")
    sys.exit(run(parser.parse_args()))
