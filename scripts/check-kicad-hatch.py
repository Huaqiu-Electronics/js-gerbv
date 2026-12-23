#!/usr/bin/env python3
"""Locate grid copper differences separately from other artwork on the same layer."""

import argparse
from collections import Counter
from decimal import Decimal
import json
import os
from pathlib import Path
import re
import runpy
import subprocess
import tempfile

from gerber_viewer import GerberParser


def ring_edges(points):
    if len(points) < 3:
        raise ValueError("Incomplete polygon")
    for a, b in zip(points, points[1:] + [points[0]]):
        if a != b:
            yield a, b


def hatch_edges(data, children):
    """Read only the native filler's physical islands. Outline hatch styles are unrelated."""
    layers = {}
    for tag, start, end in children(data, b'kicad_pcb'):
        if tag != b'zone':
            continue
        zone = data[start:end]
        fields = list(children(zone, tag))
        if any(t == b'keepout' for t, _, _ in fields):
            continue
        modes = []
        for t, a, b in fields:
            if t == b'fill':
                fill = zone[a:b]
                modes += [fill[i + 1:j - 1].split()[1] for k, i, j in children(fill, t) if k == b'mode']
        if modes not in ([b'hatch'], [b'"hatch"']):
            continue
        for t, a, b in fields:
            if t != b'filled_polygon':
                continue
            # refill_zones.py emits a canonical layer and straight edges in mm.
            polygon = zone[a:b]
            name = json.loads(polygon.split(b'(layer ', 1)[1].split(b')', 1)[0])
            if name in ('F.SilkS', 'B.SilkS', 'F.Mask', 'B.Mask', 'F.Paste', 'B.Paste'):
                continue
            if not re.fullmatch(r'(F|B|In[0-9]+)\.Cu', name):
                raise ValueError(f'Expected a standard copper layer token, got {name}')
            points = [(int(Decimal(x.decode()) * 1000000), -int(Decimal(y.decode()) * 1000000))
                      for x, y in re.findall(rb'\(xy ([-.0-9]+) ([-.0-9]+)\)', polygon)]
            layers.setdefault(name, Counter()).update(ring_edges(points))
    if not layers:
        raise ValueError("No filled copper hatch islands")
    return layers


def matched(source, path):
    # Retain direction and multiplicity, including the two edges of each return bridge.
    parser = GerberParser(str(path))
    parser.parse()
    remaining = source.copy()
    for region in parser.regions:
        if region.polarity != 'D':
            continue
        for contour in region.contours:
            nm = [(round(x * 1e6), round(y * 1e6)) for x, y in contour]
            for edge in ring_edges(nm):
                if remaining[edge]:
                    remaining[edge] -= 1
    return sum(source.values()) - sum(remaining.values())


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("board", type=Path)
    parser.add_argument("export", type=Path)
    parser.add_argument("--project", type=Path)
    parser.add_argument("--rules", type=Path)
    args = parser.parse_args()
    lite = Path(os.environ.get("KICAD100_LITE_ROOT", Path(__file__).resolve().parents[2] / "PCB_V5/lite"))
    filler = lite / "dist/src/kicad/assets/refill_zones.py"
    compare = runpy.run_path(str(Path(__file__).with_name("compare-kicad-gerber.py")))
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp) / 'input'
        command = [os.environ.get("KICAD_PYTHON", "python3"), "-I", filler, args.board, folder]
        if args.project:
            command.extend(["--project", args.project])
        if args.rules:
            command.extend(["--rules", args.rules])
        subprocess.run(command, check=True)
        source = hatch_edges((folder / args.board.name).read_bytes(), runpy.run_path(str(filler))["children"])

    # The reference is opened only after all manufacturing geometry has been produced.
    layers = compare["reference_layers"](args.board)
    report = {}
    for name, (ref, function) in layers.items():
        if not function.startswith('Copper,'):
            continue
        _, index, side = function.split(',')[:3]
        layer = {"Top": "F.Cu", "Bot": "B.Cu", "Inr": f"In{int(index[1:]) - 1}.Cu"}[side]
        if layer not in source:
            continue
        edges = source.pop(layer)
        report[layer] = dict(edges=sum(edges.values()), reference=matched(edges, ref),
                             lite=matched(edges, args.export / 'lite' / name),
                             v5=matched(edges, args.export / 'v5' / name))
    if source:
        raise ValueError(f"Missing reference layers {sorted(source)}")
    print(json.dumps(report, indent=2))
    # This diagnostic tests edge identity. Area acceptance remains a separate command.
    return int(any(len(set(row.values())) != 1 for row in report.values()))


if __name__ == "__main__":
    raise SystemExit(main())
