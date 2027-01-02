#!/usr/bin/env python3
"""render.py 測試，用暫存資料夾的假資料。需要 openpyxl（用 .venv 的 python 跑）。

用法：tools/schedule-bot/.venv/bin/python -m unittest tools/schedule-bot/test_render.py
"""
import importlib.util, json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


def plan(id, start, end, **kw):
    return dict({'id': id, 'category': 'A', 'item': id, 'status': 'On going', 'start': start, 'end': end,
                 'actual_start': None, 'actual_end': None}, **kw)


@unittest.skipUnless(importlib.util.find_spec('openpyxl'), '沒有 openpyxl')
class RenderTest(unittest.TestCase):
    def render(self, sched):
        with tempfile.TemporaryDirectory() as t:
            data = Path(t)
            (data / 'config.json').write_text('{}', encoding='utf-8')
            (data / 'schedule.json').write_text(json.dumps(sched), encoding='utf-8')
            env = dict(os.environ, SCHEDULE_BOT_DATA=str(data))
            p = subprocess.run([sys.executable, str(HERE / 'render.py'), '-o', str(data / 's.xlsx')],
                               env=env, capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stderr)
            self.assertTrue((data / 's.xlsx').exists())
            return (data / 'schedule.html').read_text(encoding='utf-8')

    def test_plan_item_without_dates_still_renders(self):
        html = self.render({'updated': '2027-01-01', 'owner': 'x', 'tracking': [], 'plan': [
            plan('p1', '2026-12-20', '2027-01-10'),
            plan('p2', '2026-12-28', None, status='Pending'),
            plan('p3', None, '2027-01-20'),
            plan('p4', None, None, actual_start='2026-12-30'),
        ]})
        for i in ('p1', 'p2', 'p3', 'p4'):
            self.assertIn(f'>{i}<', html)

    def test_a_badly_written_date_does_not_stop_the_drawing(self):
        track = {'id': 't1', 'project': 'A', 'group': '', 'details': 'd', 'start': '2027-1-5', 'done': '1/8',
                 'progress': 1, 'status': 'Done', 'purpose': '', 'plan': None}
        html = self.render({'updated': '2027-01-01', 'owner': 'x', 'tracking': [track], 'plan': [
            plan('p1', '2026-12-20', '2027-01-10'),
            plan('p2', '2026/12/28', '下週', actual_start='12/30', actual_end='?'),
        ]})
        self.assertIn('>p2<', html)


if __name__ == '__main__':
    unittest.main()
