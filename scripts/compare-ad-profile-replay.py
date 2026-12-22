"""Compare isolated AD profile traces with their sample Gerbers, without fitting."""
import argparse
import hashlib
import json
import re
import sys
from pathlib import Path

from PIL import Image


def sha256(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def verify(entry, root, folder):
    board, route = entry["id"], entry["route"]
    if not re.fullmatch(r"AD\d{3}", board) or route not in ("lite", "v5", "lite_ascii", "v5_ascii"):
        raise ValueError("Invalid board or route")
    base = root / board
    source = base / ("Board_ASCII.PcbDoc" if route.endswith("_ascii") else "Board.PcbDoc")
    gerber = base / "Gerber"
    gold = gerber / "Board_Profile.gbr"
    export = gerber / route / "BoardOutline.GKO"
    trace = folder / f"{board}-{route}.comparison.txt"
    if not trace.read_bytes().startswith(b"G04 COMPARISON ONLY - NOT FOR FABRICATION*"):
        raise ValueError("Expected a comparison-only trace")
    official = json.loads((gerber / "compare_by_layer" / f"result_{route}.json").read_text())
    edge, = [r for r in official["rows"] if r["label"] == "Edge"]
    if (official["tag"] != route or official["comparison"] != "origin-only-v1" or
            official["dpi"] != 2540 or edge["gold"] != gold.name or edge["exp"] != export.name or
            edge["error"] or edge["sigMax"] != 0.05 or
            entry["inputSHA256"] != sha256(source) or entry["exportSHA256"] != sha256(export) or
            entry["traceSHA256"] != sha256(trace) or edge["expSHA256"] != entry["exportSHA256"] or
            edge["goldSHA256"] != sha256(gold)):
        raise ValueError(f"Stale input, export or comparison for {board} {route}")
    return gold, trace, edge, official["comparatorSHA256"]


def compare(viewer, gold, trace):
    # Trace coordinates already include the AD origin subtraction. Do not shift again.
    a, b = viewer.GerberParser(str(gold)), viewer.GerberParser(str(trace))
    a.parse()
    b.parse()
    if not a.draws or not b.draws:
        raise ValueError("No profile strokes")
    dpi = 2540
    pixel = (25.4 / dpi) ** 2
    _, _, left, right, _, _, sig, _ = viewer.compare_gerbers(a, b, 4 * pixel, dpi)
    return {"sig": int(sig) * pixel, "tot": int((left.astype(bool) ^ right.astype(bool)).sum()) * pixel}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--comparator", type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(args.comparator or args.root.resolve().parents[2] / "gerber_compare"))
    import gerber_viewer as viewer
    Image.MAX_IMAGE_PIXELS = None
    comparator = sha256(Path(viewer.__file__))
    manifest = json.loads((args.folder / "manifest.json").read_text())
    pairs = {(e["id"], e["route"]) for e in manifest}
    if not pairs or len(pairs) != len(manifest) or len(pairs) != 4 * len({b for b, _ in pairs}):
        raise ValueError("Expected four distinct routes per board")
    rows = []
    for entry in manifest:
        gold, trace, edge, version = verify(entry, args.root, args.folder)
        if comparator != version:
            raise ValueError("Comparator changed since the official run")
        trial = compare(viewer, gold, trace)
        rows.append({**entry, "goldSHA256": edge["goldSHA256"],
                     "official": {k: edge[k] for k in ("sig", "tot", "ok")}, "comparisonOnly": trial})
        print(entry["id"], entry["route"], trial, flush=True)
    result = {"mode": "comparison-only", "dpi": 2540, "comparatorSHA256": comparator, "rows": rows}
    with (args.folder / "comparison.json").open("x") as out:
        json.dump(result, out, indent=2)
        out.write("\n")


if __name__ == "__main__":
    main()
