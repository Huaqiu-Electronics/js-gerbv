"""确认 Markdown 与 CSV 共用的四路判定和轮次明细。"""
from importlib import import_module
import unittest

progress = import_module("ad1000-progress")


def row(board, **overrides):
    data = dict(board=board, measured=3, expected=3, unmeasured="", silk="within", all_layers="within",
                over="", missing_empty="", film_rounds="GBO=3|GTO=2|GTP=3", latest_round=3, last_full_round=2)
    return {**data, **overrides}


class ProgressMarkdown(unittest.TestCase):
    def test_missing_files_and_unmeasured_layers_are_separate(self):
        rows = [
            row("AD0001", missing_empty="GTP"),
            row("AD0002", missing_empty="GTO|GTP"),
            row("AD0003", measured=2, silk="over", all_layers="incomplete", unmeasured="GTP",
                over="GBO", film_rounds="GBO=3|GTO=2", last_full_round=""),
        ]
        text = progress.markdown(rows, 3, "progress.csv")
        self.assertIn("8 / 9 个制造板层（88.89%）", text)
        self.assertIn("| 全部制造层 | 2 | 2 | 0 | 0 | 1 |", text)
        self.assertIn("| 双面丝印 | 3 | 2 | 1 | 1 | 0 |", text)
        self.assertIn("GTO、GTP | — | 3 / 2 | R3（GBO、GTP）<br>R2（GTO）", text)
        self.assertIn("| AD0003 | 2 / 3 | 超限 | 缺测 | GBO | — | GTP | 3 / — |", text)
        self.assertIn("[原始进度 CSV](progress.csv)", text)

    def test_section_boundaries_and_empty_history(self):
        rows = [row(f"AD{n:04d}") for n in range(1, 102)]
        text = progress.markdown(rows, 3, "progress.csv")
        self.assertIn("[AD0101-AD0101](#ad0101-ad0101)", text)
        self.assertEqual(text.count("| AD0100 |"), 1)
        self.assertIn("全部测齐。", text)
        missing = row("AD0001", measured=0, silk="incomplete", all_layers="incomplete",
                      unmeasured="GBO|GTO|GTP", latest_round="", last_full_round="", film_rounds="")
        self.assertIn("GBO、GTO、GTP | — / — | — |", progress.markdown([missing], 1, "progress.csv"))


if __name__ == "__main__":
    unittest.main()
