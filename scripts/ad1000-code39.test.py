"""离线条码审计对照。测试不依赖生产导入代码和样例工程。"""
from importlib import import_module
from itertools import accumulate
import unittest

decode = import_module("ad1000-code39").decode


class Code39Test(unittest.TestCase):
    def setUp(self):
        # *A* 的两个间隔为一个窄模块。按 254 nm 网格投影非整数宽度。
        bits = "010010100" + "0" + "100001001" + "0" + "010010100"
        self.edges = [round(v*61347/254)*254 for v in accumulate([0]+[int(b)+1 for b in bits])]

    def test_directions(self):
        self.assertEqual(decode(self.edges, False, 254), dict(symbols="*A*", bars=15, modules=38))
        mirror = [-x for x in self.edges[::-1]]
        self.assertEqual(decode(mirror, True, 254)["symbols"], "*A*")
        self.assertIsNone(decode(mirror, False, 254))

    def test_incomplete_or_invalid(self):
        self.assertIsNone(decode(self.edges[2:], False, 254))
        self.assertIsNone(decode([0]*30, False, 254))
        self.edges[9] -= 10000
        self.assertIsNone(decode(self.edges, False, 254))


if __name__ == "__main__":
    unittest.main()
