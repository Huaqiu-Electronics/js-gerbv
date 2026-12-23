"""Opt-in V5 GUI smoke test for KiCad boards with resolved hatch polygons."""

import argparse
from datetime import datetime
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time


def timings(log, source):
    """Use V5 event timestamps. Never count app launch or polling as scene time."""
    marks = {}
    copper = None
    for line in log.splitlines():
        if '[HqpcbFileOpen] schedule open path=' in line and source.name in line:
            marks = {'open': datetime.fromisoformat(line[:23])}
            copper = None
        if not marks:
            continue
        if '[HatchJson] GridFill start' in line or '[GridFill] bars=' in line:
            raise ValueError('V5 applied a second grid to imported copper')
        for name, marker in (('prepare', 'CommitStage=PrepareRaster'),
                             ('visible', '[OpenSceneOrch] scene_visible'),
                             ('ready', 'CommitStage=HideBusy')):
            if marker in line:
                marks[name] = datetime.fromisoformat(line[:23])
        if 'Imported KiCad PCB (memory)' in line:
            match = re.search(r'\bcopper=(\d+)', line)
            if match:
                copper = int(match[1])
        # project open done precedes the expensive deferred mesh build and upload.
        if '[RnViewEdit] finishOpenStream ColdBuild holeTess deferred' in line:
            marks['deferred'] = True
        if '[RnViewEdit] openFollow holeTess worker failed' in line:
            raise ValueError('V5 failed to tessellate imported copper')
        cpu = re.search(r'\[SceneBatch\] holeTess done .*\bhole_ms=(\d+)', line)
        if cpu and 'mesh_ms' not in marks:
            marks['cpu_ms'] = int(cpu[1])
        mesh = re.search(r'\[RnViewEdit\] openFollow holeTess done ms=(\d+) staTri=(\d+)', line)
        if mesh:
            marks['mesh_ms'], marks['triangles'] = map(int, mesh.groups())
        if '[HqpcbFileOpen] project open done' in line:
            if not {'prepare', 'visible', 'ready'} <= marks.keys():
                raise ValueError('Incomplete V5 scene commit')
            if source.suffix == '.kicad_pcb' and not copper:
                raise ValueError('Missing KiCad copper import')
            marks['opened'] = datetime.fromisoformat(line[:23])
        if '[RnViewEdit] openFollow tip_ms=' in line and 'pendingDefer=0' in line:
            marks['finished'] = datetime.fromisoformat(line[:23])
        if '[RnViewEdit] openFollow pending cleared postStyle' in line:
            marks['finished'] = datetime.fromisoformat(line[:23])
        if '[RnViewEdit] openFollowPickWarm ' in line:
            marks['pick'] = datetime.fromisoformat(line[:23])
    if {'opened', 'finished', 'pick'} <= marks.keys():
        if marks.get('deferred') and 'mesh_ms' not in marks:
            raise ValueError('Deferred copper mesh did not complete')
        return dict(file=source.name, copper=copper,
                    open_ms=round((marks['opened'] - marks['open']).total_seconds() * 1000),
                    scene_ms=round((marks['visible'] - marks['prepare']).total_seconds() * 1000),
                    cpu_ms=marks.get('cpu_ms'), mesh_ms=marks.get('mesh_ms'), triangles=marks.get('triangles'),
                    follow_ms=round((marks['finished'] - marks['opened']).total_seconds() * 1000),
                    total_ms=round((marks['finished'] - marks['open']).total_seconds() * 1000))
    return None


def verify(app, source, timeout):
    # Open an isolated copy so the app cannot modify the fixture or discover a sibling project.
    with tempfile.TemporaryDirectory() as temp:
        copy = Path(temp) / source.name
        shutil.copyfile(source, copy)
        log = Path(temp) / 'open.log'
        with log.open('wb') as output:
            proc = subprocess.Popen([str(app), str(copy)], cwd=app.parent,
                                    stdout=output, stderr=subprocess.STDOUT)
            try:
                end = time.monotonic() + timeout
                while time.monotonic() < end:
                    result = timings(log.read_text(errors='replace'), source)
                    if result:
                        return result
                    if proc.poll() is not None:
                        raise RuntimeError(f'{source.name} exited before project open completed')
                    time.sleep(.25)
                raise TimeoutError(f'{source.name} did not finish opening')
            finally:
                if proc.poll() is None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('app', type=Path, help='V5 desktop executable')
    parser.add_argument('boards', nargs='+', type=Path, help='resolved .kicad_pcb or .hqpcbx')
    parser.add_argument('--timeout', type=float, default=120)
    parser.add_argument('--max-follow-ms', type=int, help='fail on a slow post-open display update')
    args = parser.parse_args()
    for board in args.boards:
        if board.suffix not in {'.kicad_pcb', '.hqpcbx'}:
            parser.error('Expected a .kicad_pcb or .hqpcbx')
        result = verify(args.app.resolve(), board, args.timeout)
        print(json.dumps(result), flush=True)
        if args.max_follow_ms is not None and result['follow_ms'] > args.max_follow_ms:
            raise SystemExit(f'{board.name} post-open display update exceeded {args.max_follow_ms} ms')
