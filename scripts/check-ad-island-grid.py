"""Check a four-route island report against sample originals and rerasterize changed copper."""
import argparse
import hashlib
import json
import sys
import tempfile
import zipfile
from decimal import Decimal
from pathlib import Path


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def require(ok, message):
    if not ok:
        raise ValueError(message)


def translate(parser, origin):
    # Keep Gerber decimal coordinates exact until after origin subtraction.
    require(parser.unit == "mm", "Expected metric AD copper")
    dx, dy = map(lambda v: Decimal(str(v)), origin)

    def move(x, y):
        return float(Decimal(str(x)) + dx), float(Decimal(str(y)) + dy)

    for flash in parser.flashes:
        flash.x, flash.y = move(flash.x, flash.y)
    for line in parser.draws:
        line.x1, line.y1 = move(line.x1, line.y1)
        line.x2, line.y2 = move(line.x2, line.y2)
    for region in parser.regions:
        region.contours = [[move(x, y) for x, y in ring] for ring in region.contours]


def measure(viewer, golden, exported, origin):
    a, b = (viewer.GerberParser(str(path)) for path in (golden, exported))
    a.parse()
    b.parse()
    translate(b, origin)
    regions, _, x, y, _, _, significant, _ = viewer.compare_gerbers(a, b, 0.0004, 2540)
    return int(significant) / 10000, int((x.astype(bool) ^ y.astype(bool)).sum()) / 10000, len(regions)


def check(root, report_dir, boards, viewer):
    current = json.loads((report_dir / 'REPORT_AD_ISLAND_GRID.json').read_text())
    previous = json.loads((root / 'REPORT_AD_DEVICE_GRID.json').read_text())
    profiles = json.loads((root / 'AD_profile_grid_20261223/matrix.json').read_text())['after']
    require(current['dpi'] == previous['dpi'] == 2540 and
            current['translation'] == previous['translation'] == 'origin-only-v1 decimal-mm-v1' and
            current['comparatorSHA256'] == previous['comparatorSHA256'] == digest(Path(viewer.__file__)),
            'Different comparator or coordinate convention')

    def key(row):
        return row['board'], row['route'], row['label']

    prior = {key(r): r for r in previous['layers']}
    rows = {key(r): r for r in current['layers']}
    selected = set(boards) or {b for b, _, _ in prior}
    require(selected <= {b for b, _, _ in prior}, 'Unknown board')
    require(len(rows) == len(current['layers']) and rows.keys() <= prior.keys() and
            all(k in rows for k in prior if k[0] in selected), 'Duplicate, missing or unexpected layers')
    archive = report_dir / 'AD_island_grid_20261223/changed.zip'
    require(digest(archive) == current['archiveSHA256'], 'Archive checksum mismatch')
    checked, measured = set(), {}
    changes = 0
    with zipfile.ZipFile(archive) as z, tempfile.TemporaryDirectory() as tmp:
        for k, r in rows.items():
            b, route, label = k
            if b not in selected:
                continue
            old = prior[k]
            entry = b + '-' + route
            src = current['inputs'][entry]
            origin = src['origin']
            if entry not in checked:
                file = 'Board_ASCII.PcbDoc' if route.endswith('_ascii') else 'Board.PcbDoc'
                require(src['source'] == digest(root / b / file) and
                        origin == previous['inputs'][entry]['origin'], entry)
                checked.add(entry)
            golden = root / b / 'Gerber' / old['native']
            require(digest(golden) == r['nativeSHA256'] == old['nativeSHA256'] and
                    r['native'] == old['native'] and r['export'] == old['export'], k)
            before = profiles[b][route] if label == 'Edge' else old['exportSHA256']
            after = r['exportSHA256']
            require(r['priorSHA256'] == before and r['changed'] == (before != after)
                    and r['priorSig'] == old['sig'] and r['priorTot'] == old['tot'], k)
            metrics = (r['sig'], r['tot'], r['regions'])
            if not r['changed']:
                require(metrics == (old['sig'], old['tot'], old['regions']) and
                        r['passed'] == old['passed'] and r['limit'] == old['limit'], k)
                continue
            require(label.endswith('.Cu') and r['limit'] == 0.05 and
                    r['passed'] == (r['sig'] <= 0.05), k)
            pair = (r['nativeSHA256'], after, tuple(origin))
            if pair not in measured:
                path = Path(tmp) / 'export.gbr'
                path.write_bytes(z.read(after + '.gbr'))
                require(digest(path) == after, k)
                measured[pair] = measure(viewer, golden, path, origin)
            require(measured[pair] == metrics, (k, measured[pair], metrics))
            changes += 1
    require(len(checked) == len(selected) * 4, 'Missing routes')
    print(f'{len(selected)} boards, {len(checked)} routes, {changes} changed layers, '
          f'{len(measured)} distinct raster comparisons verified')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('boards', nargs='*')
    parser.add_argument('--report-dir', type=Path)
    args = parser.parse_args()
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'gerber_compare'))
    import gerber_viewer
    from PIL import Image

    Image.MAX_IMAGE_PIXELS = None
    check(args.root, args.report_dir or args.root, args.boards, gerber_viewer)
