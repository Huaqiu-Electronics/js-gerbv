"""Find copper layers whose per-board report disagrees with the dual-route main table."""
import argparse
import csv
import json
import math
from pathlib import Path
import unicodedata


def copper_files(job, count):
    """Use the KiCad job's physical layer numbers, including boards with custom layer names."""
    functions = {"Copper,L1,Top": "F.Cu", f"Copper,L{count},Bot": "B.Cu"}
    functions.update({f"Copper,L{i},Inr": f"In{i-1}.Cu" for i in range(2, count)})
    files = {}
    for item in job["FilesAttributes"]:
        fn = item["FileFunction"]
        if not fn.startswith("Copper,"):
            continue
        label = functions[fn]
        name = unicodedata.normalize("NFC", item["Path"])
        if label in files or name in files.values():
            raise ValueError(f"duplicate copper reference {name}")
        files[label] = name
    if len(files) != count:
        raise ValueError("incomplete copper job")
    return files


def values(rows, files, *, check_ref=False):
    """Report units are whole pixels at 2540 DPI. Never equate two failures by verdict alone."""
    result = {}
    for item in rows:
        label = item["label"]
        if not label.endswith(".Cu"):
            continue
        if label in result or item.get("error") or not math.isfinite(item["sig"]) or item["sig"] < 0:
            raise ValueError(f"invalid copper result {label}")
        if check_ref and unicodedata.normalize("NFC", item["ref"]) != files[label]:
            raise ValueError(f"wrong reference for {label}")
        if item["ok"] != (item["sig"] < .05):
            raise ValueError(f"wrong verdict for {label}")
        result[label] = (round(item["sig"] * 10000), item["ok"], item["missingExport"])
    if result.keys() != files.keys():
        raise ValueError("incomplete copper results")
    return result


def report_rows(report):
    """Read the visible table, including earlier batches without a result JSON."""
    for line in report.splitlines():
        cells = line.split(" | ")
        if not line.startswith("| ") or not cells[0].endswith(".Cu"):
            continue
        if len(cells) != 8 or cells[-1] not in ("PASS |", "FAIL |"):
            raise ValueError(f"invalid layer row {line}")
        yield dict(label=cells[0][2:], ref=cells[1].strip("`"), sig=float(cells[3]),
                   ok=cells[-1] == "PASS |", missingExport=cells[2] == "（未生成，按空层比较）")


def published_rows(report):
    """Read each route's visible failure list. A fresh timed-final alone isn't a published update."""
    _, marker, table = report.partition("## 逐板结果\n")
    if not marker:
        raise ValueError("missing main report table")
    results = {}
    for line in table.splitlines():
        if not line.startswith("| ") or not line[2:6].isdigit():
            continue
        fields = line[2:-2].split(" | ")
        if len(fields) != 12 or fields[0] in results:
            raise ValueError(f"invalid or duplicate main row {fields[0]}")
        routes = {}
        for tag, idx in (("lite", 6), ("v5", 11)):
            failed = {}
            for item in fields[idx].split("<br>"):
                label, _, sig = item.partition(":")
                if label.endswith(".Cu"):
                    if label in failed:
                        raise ValueError(f"duplicate {fields[0]} {tag} {label}")
                    failed[label] = sig
            routes[tag] = failed
        results[fields[0]] = routes
    return results


def check(root, board, tag, published):
    seq = board["序号"].zfill(4)
    folder = (root / board["包内 PCB 路径"]).parent
    refs = root / board["包内 Gerber 目录"]
    if refs != folder / "Gerber":
        raise ValueError("Gerber directory is not beside the PCB")
    job, = refs.glob("*.gbrjob")
    files = copper_files(json.loads(job.read_text(encoding="utf-8-sig")), int(board["铜层数"]))
    if not set(files.values()) <= {unicodedata.normalize("NFC", p.name) for p in refs.iterdir() if p.is_file()}:
        raise ValueError("missing reference artwork")
    main = root / "_dual_work" / "timed-final" / f"{seq}.{tag}.json"
    local = folder / "compare_by_layer"
    report = (local / f"REPORT_{tag}.md").read_text(encoding="utf-8")
    official = values(json.loads(main.read_text(encoding="utf-8"))["layers"], files)
    failures = {k: f"{pixels / 10000:.4f}" for k, (pixels, ok, _) in official.items() if not ok}
    if failures != published[folder.name][tag]:
        raise ValueError("published copper failures disagree with timed-final")
    detail = values(report_rows(report), files, check_ref=True)
    raw = local / f"result_{tag}.json"
    if raw.exists() and detail != values(json.loads(raw.read_text(encoding="utf-8"))["rows"], files, check_ref=True):
        raise ValueError("per-board Markdown and JSON disagree")
    return [dict(board=seq, route=tag, layer=k, main=official[k], detail=detail[k])
            for k in files if official[k] != detail[k]]


def run(root):
    issues = []
    published = published_rows((root / "REPORT_Kicad1000.md").read_text(encoding="utf-8"))
    with (root / "manifest.csv").open(encoding="utf-8-sig", newline="") as stream:
        for board in csv.DictReader(stream):
            for tag in ("lite", "v5"):
                try:
                    issues.extend(check(root, board, tag, published))
                except (OSError, ValueError, KeyError, TypeError) as error:
                    issues.append(dict(board=board["序号"].zfill(4), route=tag, error=str(error)))
    return issues


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    problems = run(parser.parse_args().root)
    print(json.dumps(problems, ensure_ascii=False, indent=2))
    raise SystemExit(bool(problems))
