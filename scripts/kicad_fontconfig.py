"""Rebuild the isolated Fontconfig defaults used for KiCad 10.0.8 comparisons."""

import argparse
import hashlib
import io
from pathlib import Path
import re
import tarfile
from xml.sax.saxutils import escape


# The pinned source matters here. Installed templates (conf_files) include
# optional rules that upstream does not enable in conf_links. In particular
# applying every template would guess families from substrings of font names.
SOURCE = "https://codeload.github.com/fontconfig/fontconfig/tar.gz/refs/tags/2.17.1"
SHA256 = "82e73b26adad651b236e5f5d4b3074daf8ff0910188808496326bd3449e5261d"


def enabled_rules(build, options):
    def default(option):
        return re.search(r"option\('" + option + r"',.*?value: '([^']+)'", options)[1]

    links = build.split("conf_links = [", 1)[1].split("]", 1)[0]
    rules = re.findall(r"'([^']+\.conf)'", links)
    bitmap = re.search("'" + default("bitmap-conf") + "': '([^']+)'", build)[1]
    rules.extend((
        "10-hinting-" + default("default-hinting") + ".conf",
        "10-sub-pixel-" + default("default-sub-pixel-rendering") + ".conf",
        "70-" + bitmap + ".conf",
    ))
    return sorted(rules)


def render(template, rules, directories, cache):
    # Fontconfig resolves a literal ~/ in the account running the job.
    if not directories or any(not (path.is_absolute() or str(path).startswith("~/"))
                              for path in [*directories, cache]):
        raise ValueError("Specify absolute or home-relative font and cache directories")
    dirs = [f"<dir>{escape(str(path))}</dir>" for path in directories]
    # Inline in Fontconfig's filename order so moving the archived profile
    # cannot pick up a different host conf.d during either route's refill.
    definitions = []
    for name, xml in rules:
        body = xml.split("<fontconfig>", 1)[1].split("</fontconfig>", 1)[0]
        definitions.append(f"<!-- {name} -->\n{body}")
    return (template.replace("@FC_DEFAULT_FONTS@", dirs[0])
            .replace("@FC_FONTPATH@", "\n".join(dirs[1:]))
            .replace("@FC_CACHEDIR@", escape(str(cache)))
            .replace('<include ignore_missing="yes">@CONFIGDIR@</include>', "\n".join(definitions)))


def generate(archive, directories, cache):
    data = archive.read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise ValueError("Unexpected Fontconfig 2.17.1 source archive digest")
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as package:
        def source(name):
            return package.extractfile("fontconfig-2.17.1/" + name).read().decode()

        names = enabled_rules(source("conf.d/meson.build"), source("meson.options"))
        rules = [(name, source("conf.d/" + name)) for name in names]
        return render(source("fonts.conf.in"), rules, directories, cache), source("COPYING")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path, help=SOURCE)
    parser.add_argument("output", type=Path, help="new directory for fonts.conf and COPYING")
    parser.add_argument("--font-dir", action="append", type=Path, required=True)
    parser.add_argument("--cache-dir", type=Path, required=True)
    args = parser.parse_args()
    try:
        profile, license_text = generate(args.archive, args.font_dir, args.cache_dir)
        args.output.mkdir()
        (args.output / "COPYING").write_text(license_text, encoding="utf-8")
        (args.output / "fonts.conf").write_text(profile, encoding="utf-8")
    except (OSError, ValueError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
