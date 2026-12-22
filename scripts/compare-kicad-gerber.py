#!/usr/bin/env python3
"""Compare Lite/V5 output with every Gerber layer beside the source KiCad board."""

import argparse
import json
from pathlib import Path
import sys
import tempfile
import unicodedata
import zipfile

from gerber_viewer import GerberParser, compare_gerbers


DPI = 2540
# FileFunction is supplied by KiCad. Never infer a layer from the artwork or its filename.
OUTPUTS = {
    ("SolderPaste", "Top"): "Pastemask_Top.GBR",
    ("SolderPaste", "Bot"): "Pastemask_Bottom.GBR",
    ("SolderMask", "Top"): "Soldermask_Top.GBR",
    ("SolderMask", "Bot"): "Soldermask_Bottom.GBR",
    ("Legend", "Top"): "SilkTop.GTO",
    ("Legend", "Bot"): "SilkBottom.GBO",
    ("Profile",): "BoardOutline.GKO",
}


def output_name(function):
    fields = function.split(",")
    if fields[0] == "Copper":
        layer, side = fields[1:3]
        if layer.startswith("L") and layer[1:].isdigit():
            index = int(layer[1:])
            if side == "Top" and index == 1:
                return "CopperTop.GTL"
            if side == "Bot" and index > 1:
                return "CopperBottom.GBL"
            if side == "Inr" and index > 1:
                return f"CopperConductor{index}.G{index - 1}"
    key = tuple(fields[:1] if fields[0] == "Profile" else fields[:2])
    if key not in OUTPUTS:
        raise ValueError(f"Unsupported Gerber FileFunction {function!r}")
    return OUTPUTS[key]


def reference_layers(board):
    if board.suffix != ".kicad_pcb" or not board.is_file():
        raise ValueError(f"Missing source board {board}")
    folder = board.parent / "Gerber"
    jobs = list(folder.glob("*.gbrjob"))
    if len(jobs) != 1:
        raise ValueError(f"Expected exactly one .gbrjob in {folder}, got {len(jobs)}")
    job = jobs[0]
    files = json.loads(job.read_text(encoding="utf-8-sig"))["FilesAttributes"]
    # A macOS directory entry can be canonically decomposed while the job uses NFC.
    paths = [p for p in folder.iterdir() if p.is_file() and p.suffix.lower() == ".gbr"]
    names = {unicodedata.normalize("NFC", p.name): p for p in paths}
    declared = {unicodedata.normalize("NFC", item["Path"]) for item in files}
    if not names or names.keys() != declared or len(files) != len(names) or len(paths) != len(names):
        raise ValueError(f"Duplicate, missing or unlisted Gerber layers in {job}: {sorted(names.keys() ^ declared)}")
    layers = {}
    for item in files:
        function = item["FileFunction"]
        target = output_name(function)
        if target in layers:
            raise ValueError(f"Duplicate layer mapping for {target}")
        layers[target] = (names[unicodedata.normalize("NFC", item["Path"])], function)
    return layers


def significant_area(reference, exported):
    first = GerberParser(str(reference))
    first.parse()
    has_reference = bool(first.regions or first.draws or first.flashes)
    if not exported.is_file():
        # An omitted empty paste/silk file and an empty gold layer have the same image.
        if has_reference:
            raise ValueError(f"Missing non-empty layer {exported.name}")
        return 0.0
    second = GerberParser(str(exported))
    second.parse()
    if not (second.regions or second.draws or second.flashes):
        if has_reference:
            raise ValueError(f"Empty export for non-empty layer {reference.name}")
        return 0.0
    if not has_reference:
        raise ValueError(f"Unexpected artwork for empty layer {reference.name}")
    # An origin offset or a reflection is itself a manufacturing difference.
    # Use the same four-pixel component cutoff and uncapped resolution as the 1000-board run.
    *_, significant, transform = compare_gerbers(first, second, 4 * (25.4 / DPI) ** 2, DPI, max_dim=None)
    return float(significant) / transform[0] ** 2


def compare(layers, folder, route=""):
    passed = True
    for name, (reference, function) in layers.items():
        area = significant_area(reference, folder / name)
        limit = 1.0 if function.split(",")[0] == "Legend" else 0.05
        ok = area < limit
        passed &= ok
        print(f"{route}{'PASS' if ok else 'FAIL'}  {area:.4f} mm²  {function}  {reference.name}")
    return passed


def compare_both(layers, root):
    # Always check both conversions against the same immutable reference list.
    # An agreement between the two exports is not an acceptance criterion.
    for route in ("lite", "v5"):
        if not (root / route).is_dir():
            raise ValueError(f"Missing export directory {root / route}")
    passed = True
    for route in ("lite", "v5"):
        for name, item in layers.items():
            try:
                passed &= compare({name: item}, root / route, route + "  ")
            except (KeyError, OSError, ValueError) as error:
                passed = False
                print(f"{route}  ERROR  {name}  {error}", file=sys.stderr)
    return passed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("board", type=Path, help="original .kicad_pcb beside Gerber/")
    parser.add_argument("export", type=Path, help="exported Gerber directory or Lite ZIP")
    parser.add_argument("--both", action="store_true", help="check lite/ and v5/ in a dual import directory")
    args = parser.parse_args()
    try:
        layers = reference_layers(args.board)
        if args.both:
            return int(not compare_both(layers, args.export))
        if args.export.is_dir():
            return int(not compare(layers, args.export))
        # Lite ZIP uses one subdirectory. Copy only known leaf names into a private directory.
        with tempfile.TemporaryDirectory() as tmp, zipfile.ZipFile(args.export) as archive:
            folder = Path(tmp)
            for entry in archive.infolist():
                name = Path(entry.filename).name
                if entry.is_dir() or name not in layers:
                    continue
                dest = folder / name
                if dest.exists():
                    raise ValueError(f"Multiple exported layers named {name}")
                dest.write_bytes(archive.read(entry))
            return int(not compare(layers, folder))
    except (KeyError, OSError, ValueError, zipfile.BadZipFile) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    sys.exit(main())
