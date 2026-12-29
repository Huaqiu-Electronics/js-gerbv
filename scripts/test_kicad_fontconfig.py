import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

from scripts.kicad_fontconfig import enabled_rules, generate, render


class ManufacturingFontConfig(unittest.TestCase):
    def test_defaults_exclude_available_but_disabled_templates(self):
        build = """
            conf_files = ['48-guessfamily.conf', '48-spacing.conf']
            conf_links = ['60-latin.conf', '48-spacing.conf']
            bitmap_conf_options = {'no-except-emoji': 'no-bitmaps-except-emoji'}
        """
        options = """
            option('default-hinting', value: 'slight')
            option('default-sub-pixel-rendering', value: 'none')
            option('bitmap-conf', value: 'no-except-emoji')
        """
        self.assertEqual(enabled_rules(build, options), [
            '10-hinting-slight.conf', '10-sub-pixel-none.conf', '48-spacing.conf',
            '60-latin.conf', '70-no-bitmaps-except-emoji.conf',
        ])

    def test_profile_preserves_directory_order_and_escapes_paths(self):
        template = ('<fontconfig>@FC_DEFAULT_FONTS@@FC_FONTPATH@'
                    '<include ignore_missing="yes">@CONFIGDIR@</include>'
                    '<cachedir>@FC_CACHEDIR@</cachedir></fontconfig>')
        rule = '<fontconfig><alias><family>sans</family></alias></fontconfig>'
        fonts = [Path('/fonts/A & B'), Path('~/Library/Fonts')]
        cfg = render(template, [('sample.conf', rule)], fonts, Path('/cache/<job>'))
        tree = ElementTree.fromstring(cfg)
        self.assertEqual([e.text for e in tree.findall('dir')], [str(p) for p in fonts])
        self.assertEqual(tree.findtext('cachedir'), '/cache/<job>')
        self.assertEqual(tree.findtext('alias/family'), 'sans')
        self.assertIsNone(tree.find('include'))

    def test_refuse_wrong_source_and_working_directory_dependent_paths(self):
        with TemporaryDirectory() as work:
            archive = Path(work) / 'archive.tar.gz'
            archive.write_bytes(b'incorrect version')
            with self.assertRaisesRegex(ValueError, 'digest'):
                generate(archive, [Path('/fonts')], Path('/cache'))
        with self.assertRaisesRegex(ValueError, 'absolute'):
            render('', [], [Path('fonts')], Path('/cache'))
