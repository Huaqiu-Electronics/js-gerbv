#!/usr/bin/env python3
"""Save a KiCad board with refreshed zone caches for manufacturing comparison."""

import argparse
from pathlib import Path
import shutil
import subprocess
import tempfile


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("board", type=Path, help="source .kicad_pcb file")
    parser.add_argument("output_dir", type=Path, help="new directory for the prepared source")
    parser.add_argument("--project", type=Path, help="matching .kicad_pro from the source revision")
    parser.add_argument("--rules", type=Path, help="matching .kicad_dru from the source revision")
    parser.add_argument("--kicad-cli", default="kicad-cli", help="path to the KiCad CLI")
    args = parser.parse_args()

    board = args.board.resolve()
    output = args.output_dir.absolute()
    if board.suffix != ".kicad_pcb" or not board.is_file():
        parser.error(f"source board must be an existing .kicad_pcb: {board}")
    if output.exists() or output.is_symlink():
        parser.error(f"output directory already exists: {output}")
    executable = shutil.which(args.kicad_cli)
    if executable is None:
        parser.error(f"KiCad CLI executable was not found: {args.kicad_cli}")
    kicad_cli = str(Path(executable).absolute())

    # KiCad finds project settings and custom rules by the board's basename.
    companions = {}
    for suffix, supplied in ((".kicad_pro", args.project), (".kicad_dru", args.rules)):
        name = board.with_suffix(suffix).name
        source = supplied if supplied is not None else board.with_suffix(suffix)
        if supplied is not None and not source.is_file():
            parser.error(f"source file does not exist: {source}")
        if source.is_file():
            companions[name] = source

    try:
        with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
            work = Path(tmp)
            prepared = work / "source"
            prepared.mkdir()
            prepared_board = prepared / board.name
            shutil.copyfile(board, prepared_board)
            for name, source in companions.items():
                shutil.copyfile(source, prepared / name)

            # Save the regular KiCad filled_polygon cache on this copy using source rules.
            subprocess.run(
                [
                    kicad_cli, "pcb", "drc", "--refill-zones", "--save-board",
                    "--format", "json", "--output", str(work / "drc.json"),
                    str(prepared_board),
                ],
                cwd=prepared,
                check=True,
                stdout=subprocess.DEVNULL,
            )
            # Publish only the source inputs that the two importers consume.
            for path in prepared.glob("*.kicad_prl"):
                path.unlink()
            output.mkdir()
            try:
                prepared.replace(output)
            except OSError:
                output.rmdir()
                raise
    except (OSError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"Cannot prepare KiCad source: {error}\n")

    print(output / board.name)


if __name__ == "__main__":
    main()
