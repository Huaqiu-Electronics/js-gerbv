#!/usr/bin/env python3
"""Run the two production KiCad imports independently and compare their copper tables."""

import argparse
import hashlib
import os
from pathlib import Path, PurePosixPath
import shutil
import subprocess
import sys
import tempfile
import zipfile


def archive_project(board, location, folder):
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
    parser.add_argument('--archive-board', help='verified ZIP source, e.g. designs.zip!/pcb/Board.kicad_pcb')
    parser.add_argument('--standalone', action='store_true',
                        help='use KiCad settings for a board without a project or custom rules')
    args = parser.parse_args()
    if args.direct and (args.project or args.rules or args.archive_board is not None or args.standalone):
        parser.error('--direct cannot be combined with project or refill options')
    if args.standalone and (args.project or args.rules or args.archive_board is not None):
        parser.error('--standalone cannot be combined with --project, --rules or --archive-board')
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
                args.project = standalone_project(args.board, Path(tmp), env['KICAD_PYTHON'])
            except (ValueError, OSError, subprocess.CalledProcessError) as exc:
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
        subprocess.run(command, env=env, check=True)
        result.rename(output)


if __name__ == '__main__':
    main()
