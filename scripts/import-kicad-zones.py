#!/usr/bin/env python3
"""Run the two production KiCad imports independently and compare their copper tables."""

import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile


def verify_refill_pair(log, plot_date=None):
    """Match the two isolated importers' file digests before publishing either output."""
    # refill_zones.py prints these records around each fill. Ordinary KiCad
    # diagnostics are not part of the protocol and can be localised.
    files = {}
    routes = []
    dates = []
    for line in log.splitlines():
        if line.startswith(b'KiCad plot date '):
            dates.append(line[len(b'KiCad plot date '):])
        key, sep, value = line.partition(b' SHA-256 ')
        if not sep or key not in (b'.kicad_pcb', b'.kicad_pro', b'.pro', b'.kicad_dru', b'Filled PCB'):
            continue
        if key in files or not re.fullmatch(b'[0-9a-f]{64}', value):
            raise ValueError('Invalid or duplicate KiCad refill digest')
        files[key] = value
        if key == b'Filled PCB':
            if b'.kicad_pcb' not in files or (b'.kicad_pro' in files) == (b'.pro' in files):
                raise ValueError('Expected one PCB and one project per KiCad refill')
            routes.append(files)
            files = {}
            if dates != ([] if plot_date is None else [plot_date.encode()]):
                raise ValueError('Unexpected or missing KiCad plot date')
            dates = []
    if files or dates or len(routes) != 2:
        raise ValueError('Expected complete Lite and V5 KiCad refill digests')
    for key in sorted(routes[0].keys() | routes[1].keys()):
        if routes[0].get(key) != routes[1].get(key):
            raise ValueError(f'Lite and V5 KiCad refill digests differ for {key.decode()}')


def archive_project(board, location, folder, *, standalone=False):
    """Resolve the exact PCB entry from a manifest ZIP path, without extracting a tree."""
    archive, separator, entry = location.partition('!/')
    key = PurePosixPath(entry)
    if (not archive or not separator or key.is_absolute() or '..' in key.parts
            or str(key) != entry or '\\' in entry or key.suffix != '.kicad_pcb'):
        raise ValueError("Expected archive.zip!/directory/board.kicad_pcb")

    def digest(file):
        value = hashlib.sha256()
        for chunk in iter(lambda: file.read(1024 * 1024), b''):
            value.update(chunk)
        return value.digest()

    with zipfile.ZipFile(archive) as source:
        names = source.namelist()
        if names.count(entry) != 1:
            raise ValueError(f"Missing or duplicate PCB entry {entry}")
        with source.open(entry) as original, board.open('rb') as local:
            if digest(original) != digest(local):
                raise ValueError("Archive PCB SHA-256 differs from the source board")
        # Only same-stem siblings are eligible. No member name becomes a local path.
        if standalone:
            # A separate input is selected explicitly. Never discard settings
            # shipped with that input or treat a missing project as consent.
            sidecars = {str(key.with_suffix(ext)) for ext in ('.kicad_pro', '.pro', '.kicad_dru')}
            sidecars.add(str(key.parent / 'kicad-source' / key.with_suffix('.sources.json').name))
            if sidecars.intersection(names):
                raise ValueError('Cannot ignore project or rules in the selected archive')
            copy = folder / board.name
            with source.open(entry) as data, copy.open('xb') as output:
                shutil.copyfileobj(data, output)
            return copy
        project = str(key.with_suffix('.kicad_pro'))
        if project not in names:
            project = str(key.with_suffix('.pro'))
        rules = str(key.with_suffix('.kicad_dru'))
        if names.count(project) != 1 or names.count(rules) > 1:
            raise ValueError(f"Missing project or ambiguous settings for {entry}")
        for name in [project, rules] if rules in names else [project]:
            target = folder / board.with_suffix(PurePosixPath(name).suffix).name
            with source.open(name) as data, target.open('xb') as output:
                shutil.copyfileobj(data, output)
        return folder / board.with_suffix(PurePosixPath(project).suffix).name


def standalone_project(board, folder, python):
    """Ask KiCad to persist the settings it loads for an explicitly standalone PCB."""
    if board.suffix != '.kicad_pcb' or not board.is_file():
        raise ValueError('Expected a standalone .kicad_pcb file')
    index = board.parent / 'kicad-source' / board.with_suffix('.sources.json').name
    if index.exists() or index.is_symlink():
        raise ValueError(f'--standalone cannot ignore {index.name}')
    for suffix in ('.kicad_pro', '.pro', '.kicad_dru'):
        sibling = board.with_suffix(suffix)
        if sibling.exists() or sibling.is_symlink():
            raise ValueError(f'--standalone cannot ignore {sibling.name}')
    # Load only a private copy. KiCad may write both project and local settings.
    copy = folder / board.name
    shutil.copyfile(board, copy)
    project = copy.with_suffix('.kicad_pro')
    subprocess.run([python, '-I', '-c', """
import pcbnew
import sys
board = pcbnew.LoadBoard(sys.argv[1])
if not board or not board.GetProject():
    raise SystemExit('KiCad could not load the standalone board settings')
pcbnew.GetSettingsManager().SaveProjectAs(sys.argv[2], board.GetProject())
""", str(copy), str(project)], check=True)
    if not project.is_file():
        raise ValueError('KiCad did not save the standalone board settings')
    return project


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('board', type=Path)
    parser.add_argument('output', type=Path, help='new directory for HQPCBX and Gerber files')
    parser.add_argument('--direct', action='store_true', help='import the original PCB without refilling zones')
    parser.add_argument('--project', type=Path, help='same-revision .kicad_pro or legacy .pro (default next to PCB)')
    parser.add_argument('--rules', type=Path, help='same-revision .kicad_dru (default next to project)')
    parser.add_argument('--plot-date', help='explicit manufacturing date for CURRENT_DATE (YYYY-MM-DD)')
    parser.add_argument('--silk-text', choices=('saved', 'redraw'), help='board and footprint silkscreen outline source')
    parser.add_argument('--archive-board', help='verified ZIP source, e.g. designs.zip!/pcb/Board.kicad_pcb')
    parser.add_argument('--standalone', action='store_true',
                        help='use KiCad settings for an independent PCB, optionally from --archive-board')
    args = parser.parse_args()
    if args.direct and (args.project or args.rules or args.archive_board is not None or args.standalone
                        or args.plot_date is not None or args.silk_text is not None):
        parser.error('--direct cannot be combined with project or refill options')
    if args.standalone and (args.project or args.rules):
        parser.error('--standalone cannot be combined with --project or --rules')
    if args.archive_board is not None and (args.project or args.rules):
        parser.error('--archive-board supplies both project and rules')
    output = args.output.absolute()
    if output.exists() or output.is_symlink():
        parser.error(f'Output already exists at {output}')

    # Each importer reads the original PCB and, unless direct, performs its own isolated fill.
    env = dict(os.environ)
    env.setdefault('KICAD_PYTHON', sys.executable)
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        result = Path(tmp) / 'output'
        result.mkdir()
        if args.standalone:
            try:
                if args.archive_board is not None:
                    source_dir = Path(tmp) / 'source'
                    source_dir.mkdir()
                    args.board = archive_project(args.board, args.archive_board, source_dir, standalone=True)
                args.project = standalone_project(args.board, Path(tmp), env['KICAD_PYTHON'])
            except (ValueError, OSError, zipfile.BadZipFile, subprocess.CalledProcessError) as exc:
                parser.error(str(exc))
        elif args.archive_board is not None:
            try:
                args.project = archive_project(args.board, args.archive_board, Path(tmp))
            except (ValueError, OSError, zipfile.BadZipFile) as exc:
                parser.error(str(exc))
        command = ['node', Path(__file__).with_suffix('.js'), args.board.absolute(), result]
        if args.direct:
            command.append('--direct')
        if args.project:
            command.extend(['--kicad-project', args.project.absolute()])
        if args.rules:
            command.extend(['--kicad-rules', args.rules.absolute()])
        if args.plot_date is not None:
            command.extend(['--kicad-plot-date', args.plot_date])
        if args.silk_text is not None:
            command.extend(['--kicad-silk-text', args.silk_text])
        if args.direct:
            subprocess.run(command, env=env, check=True)
        else:
            # Both exporters may agree at raster precision even if one KiCad
            # process generated a different thermal bridge or teardrop edge.
            child = subprocess.run(command, env=env, stderr=subprocess.PIPE)
            sys.stderr.buffer.write(child.stderr)
            child.check_returncode()
            try:
                verify_refill_pair(child.stderr, args.plot_date)
            except ValueError as exc:
                parser.error(str(exc))
        result.rename(output)


if __name__ == '__main__':
    main()
