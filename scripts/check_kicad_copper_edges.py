"""Diagnose straight G36 edges on the worst direct copper layers, independently of scoring."""
import argparse
from collections import Counter
import csv
from hashlib import sha256
import json
from math import gcd
from pathlib import Path
import re

if __package__:
    from .check_kicad_copper_reports import copper_files, values
else:
    from check_kicad_copper_reports import copper_files, values


def region_edges(data):
    """Only accept the absolute metric, six-decimal, single-contour regions emitted by these plots."""
    if b"%MOMM*%" not in data or not re.search(rb"%FSLAX[34]6Y[34]6\*%", data):
        raise ValueError("expected absolute millimetres at nanometre precision")
    # Pin identifiers such as %TO.P,J1,G36*% and comments are not region commands.
    # Keep a marker so an unsupported block inside a contour still fails validation.
    commands = re.sub(rb"%[^%]*%|G04[^*]*\*", b"BLOCK*", data)
    regions = re.findall(rb"G36\*(.*?)G37\*", commands, re.S)
    if not regions or len(regions) != commands.count(b"G36*") or len(regions) != commands.count(b"G37*"):
        raise ValueError("missing or unbalanced G36 regions")
    edges = Counter()
    for region in regions:
        points = []
        linear = False
        for statement in region.split(b"*"):
            token = statement.strip()
            if not token:
                continue
            if token.startswith(b"G01"):
                linear = True
                token = token[3:]
                if not token:
                    continue
            match = re.fullmatch(rb"X(-?\d+)Y(-?\d+)D0([12])", token)
            if not match or bool(points) != (match[3] == b"1") or (points and not linear):
                raise ValueError(f"unsupported region command {token!r}")
            points.append((int(match[1]), int(match[2])))
        if len(set(points)) < 3:
            raise ValueError("degenerate contour")
        # Closing segments count once. Keep both directions of a return bridge and all repeats.
        edges.update((a, b) for a, b in zip(points, points[1:] + points[:1]) if a != b)
    return len(regions), edges


def boundary_delta(missing, extra):
    """Classify unequal edges without dropping their direction from the primary check."""
    undirected = Counter()
    events = Counter()
    for edges, sign in ((missing, 1), (extra, -1)):
        for (a, b), count in edges.items():
            undirected[tuple(sorted((a, b)))] += sign * count
            # Same infinite line iff primitive direction and cross product agree.
            # Signed endpoint events cancel return bridges and collinear splits.
            dx, dy = b[0] - a[0], b[1] - a[1]
            scale = gcd(dx, dy) * (1 if a < b else -1)
            dx, dy = dx // scale, dy // scale
            line = dx, dy, a[0] * dy - a[1] * dx
            events[line, a] += sign * count
            events[line, b] -= sign * count
    return dict(missingUndirected=sum((+undirected).values()),
                extraUndirected=sum((-undirected).values()),
                sameSignedBoundary=not any(events.values()))


def inspect(path, expected=None):
    data = path.read_bytes()
    digest = sha256(data).hexdigest()
    if expected and digest != expected:
        raise ValueError(f"file changed since direct comparison: {path}")
    count, edges = region_edges(data)
    encoded = json.dumps(sorted(edges.items()), separators=(",", ":")).encode()
    return dict(file=path.name, sha256=digest, regions=count, edges=sum(edges.values()),
                edgeSha256=sha256(encoded).hexdigest()), edges


def diagnose(root, receipt, native_dir):
    """Read pre-plotted diagnostic copies only. The original Gerbers remain the scoring reference."""
    ranks = {}
    for board in receipt["boards"]:
        for tag in ("lite", "v5"):
            for row in board["result"][tag]["layers"]:
                if row["label"].endswith(".Cu"):
                    key = board["id"], row["label"]
                    ranks[key] = max(ranks.get(key, 0), round(row["sig"] * 10000))
    by_id = {b["id"]: b for b in receipt["boards"]}
    for seq, label in sorted(ranks, key=lambda key: (-ranks[key], key))[:5]:
        board = by_id[seq]
        refs = root / board["reference"]
        pcb, = refs.parent.glob("*.kicad_pcb")
        native = native_dir / seq / label
        plot, = native.glob("*.gbr")
        for source in (pcb, native / pcb.name):
            if sha256(source.read_bytes()).hexdigest() != board["sourceSha256"]:
                raise ValueError(f"source mismatch: {source}")
        record = dict(board=seq, layer=label, sourceSha256=board["sourceSha256"],
                      referenceFolder=board["reference"], maxSignificantMm2=ranks[seq, label] / 10000)
        ref = board["layers"]["lite"][label]
        if refs.name != "Gerber" or not ref["refSha256"]:
            raise ValueError("expected same-directory Gerber reference")
        files = {"native": (plot, None), "reference": (refs / ref["ref"], ref["refSha256"])}
        for tag in ("lite", "v5"):
            layer = board["layers"][tag][label]
            if layer["ref"] != ref["ref"] or layer["refSha256"] != ref["refSha256"] or not layer["exportSha256"]:
                raise ValueError(f"unpaired artwork: {seq} {label}")
            path = root / "_dual_work" / pcb.parent.name / f"gerber_{tag}" / layer["export"]
            files[tag] = (path, layer["exportSha256"])
        for tag, (path, digest) in files.items():
            info, edges = inspect(path, digest)
            if tag == "native":
                original = edges
            info.update(missingVsNative=sum((original - edges).values()),
                        extraVsNative=sum((edges - original).values()))
            record[tag] = info
        yield record


def ranked_layers(root, boards):
    """Keep both physical layer scores, including two layers of the same board."""
    results = {}
    for seq in boards:
        for tag in ("lite", "v5"):
            path = root / "_dual_work" / "timed-final" / f"{seq}.{tag}.json"
            for layer in json.loads(path.read_text(encoding="utf-8"))["layers"]:
                if layer["label"].endswith(".Cu"):
                    pair = results.setdefault((seq, layer["label"]), {})
                    if tag in pair or layer.get("error"):
                        raise ValueError(f"invalid layer in {path}")
                    pair[tag] = round(layer["sig"] * 10000)
    if any(set(pair) != {"lite", "v5"} for pair in results.values()):
        raise ValueError("unpaired copper layers")
    return sorted(results.items(), key=lambda item: (-max(item[1].values()), item[0]))


def reference_delta(reference, actual):
    """Count directed edges against the physical Gerber, including repeated segments."""
    common = sum(min(count, reference.get(edge, 0)) for edge, count in actual.items())
    return dict(missingVsReference=sum(reference.values()) - common,
                extraVsReference=sum(actual.values()) - common)


def cached_diagnosis(root, limit):
    """Compare archived plots. Cache provenance is distinct from a fresh plot of a verified PCB."""
    with (root / "manifest.csv").open(encoding="utf-8-sig", newline="") as stream:
        boards = {b["序号"].zfill(4): b for b in csv.DictReader(stream)}
    work = root / "_dual_work"
    ranking = ranked_layers(root, boards)
    for rank, ((seq, label), scores) in enumerate(ranking[:limit], 1):
        board = boards[seq]
        pcb = root / board["包内 PCB 路径"]
        refs = root / board["包内 Gerber 目录"]
        source = sha256(pcb.read_bytes()).hexdigest()
        if refs != pcb.parent / "Gerber" or source != board["源 PCB SHA-256"]:
            raise ValueError(f"unverified input: {seq}")
        job, = refs.glob("*.gbrjob")
        files = copper_files(json.loads(job.read_text(encoding="utf-8-sig")), int(board["铜层数"]))
        paths = {"cachedPlot": work / "_kplot_cache" / pcb.parent.name / files[label],
                 "reference": refs / files[label]}
        for tag in ("lite", "v5"):
            report = pcb.parent / "compare_by_layer" / f"result_{tag}.json"
            rows = json.loads(report.read_text(encoding="utf-8"))["rows"]
            if values(rows, files, check_ref=True)[label][0] != scores[tag]:
                raise ValueError(f"stale {tag} score: {seq} {label}")
            row, = [item for item in rows if item["label"] == label]
            paths[tag] = work / pcb.parent.name / f"gerber_{tag}" / row["exp"]
        record = dict(rank=rank, board=seq, layer=label, sourceSha256=source, significantPixels=scores)
        for tag, path in paths.items():
            data = path.read_bytes()
            count, edges = region_edges(data)
            if tag == "cachedPlot":
                base = edges
            missing, extra = base - edges, edges - base
            record[tag] = dict(path=str(path.relative_to(root)), sha256=sha256(data).hexdigest(),
                               regions=count, edges=sum(edges.values()),
                               missingVsCached=sum(missing.values()), extraVsCached=sum(extra.values()))
            if tag == "reference":
                reference = edges
                record["cachedPlot"].update(reference_delta(reference, base))
            elif tag in ("lite", "v5"):
                record[tag].update(reference_delta(reference, edges))
                record[tag].update(boundary_delta(missing, extra))
                if tag == "lite":
                    lite = edges
                else:
                    record["sameDirectedEdges"] = lite == edges
        yield record


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("receipt", nargs="?", type=Path, help="verified-direct.json")
    parser.add_argument("native_dir", nargs="?", type=Path, help="<board number>/<layer>/ with PCB copy and plot")
    parser.add_argument("--cached-top", type=int, help="check the highest direct scores against archived plots")
    args = parser.parse_args()
    if args.cached_top is not None:
        if args.receipt or args.native_dir or args.cached_top < 1:
            parser.error("--cached-top requires a positive limit and no receipt or native directory")
        output = cached_diagnosis(args.root, args.cached_top)
    else:
        if not args.receipt or not args.native_dir:
            parser.error("provide a receipt and native directory, or --cached-top")
        batch = json.loads(args.receipt.read_text(encoding="utf-8"))
        output = diagnose(args.root, batch, args.native_dir)
    print(json.dumps(list(output), indent=2, ensure_ascii=False))
