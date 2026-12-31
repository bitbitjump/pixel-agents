#!/usr/bin/env python3
"""apply.py 的固定規則（甘特圖做完＋緩衝天數）測試，用暫存資料夾的假資料。

用法：python3 -m unittest tools/schedule-bot/test_apply.py
"""
import datetime as dt, json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
TODAY = dt.date.today()


def d(days):
    return (TODAY + dt.timedelta(days=days)).isoformat()


class HeldDoneTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = Path(self.tmp.name)
        (self.data / 'config.json').write_text(json.dumps({'plan_done_buffer_days': 14}), encoding='utf-8')

    def tearDown(self):
        self.tmp.cleanup()

    def apply(self, plan, changes):
        (self.data / 'schedule.json').write_text(
            json.dumps({'updated': '', 'owner': '', 'tracking': [], 'plan': plan}), encoding='utf-8')
        (self.data / 'proposal.json').write_text(json.dumps({'changes': changes}), encoding='utf-8')
        env = dict(os.environ, SCHEDULE_BOT_DATA=str(self.data))
        subprocess.run([sys.executable, str(HERE / 'apply.py')], env=env, check=True, capture_output=True)
        return json.loads((self.data / 'schedule.json').read_text(encoding='utf-8'))['plan'][0]

    def row(self, **kw):
        return dict({'id': 'p1', 'category': 'A', 'item': 'x', 'status': 'On going',
                     'start': d(-30), 'end': d(10), 'actual_start': None, 'actual_end': None}, **kw)

    def test_first_done_is_held(self):
        r = self.apply([self.row()], [{'n': 1, 'sheet': 'plan', 'op': 'update', 'id': 'p1',
                                       'fields': {'status': 'Done'}}])
        self.assertEqual((r['status'], r['end'], r['held_done']), ('On going', d(14), d(0)))

    def test_done_after_buffer_is_not_held_again(self):
        held = self.row(end=d(-1), held_done=d(-15))
        r = self.apply([held], [{'n': 1, 'sheet': 'plan', 'op': 'update', 'id': 'p1',
                                 'fields': {'status': 'Done'}}])
        self.assertEqual((r['status'], r['actual_end']), ('Done', d(-15)))
        self.assertNotIn('held_done', r)

    def test_done_again_inside_buffer_keeps_the_first_hold(self):
        held = self.row(end=d(3), held_done=d(-11))
        r = self.apply([held], [{'n': 1, 'sheet': 'plan', 'op': 'update', 'id': 'p1',
                                 'fields': {'status': 'Done', 'end': d(20)}}])
        self.assertEqual((r['status'], r['end'], r['held_done']), ('On going', d(3), d(-11)))

    def test_small_edit_keeps_the_hold(self):
        held = self.row(end=d(3), held_done=d(-11))
        r = self.apply([held], [{'n': 1, 'sheet': 'plan', 'op': 'update', 'id': 'p1',
                                 'fields': {'end': d(5)}}])
        self.assertEqual((r['status'], r['end'], r.get('held_done')), ('On going', d(5), d(-11)))

    def test_reopened_drops_the_hold(self):
        held = self.row(end=d(3), held_done=d(-11))
        r = self.apply([held], [{'n': 1, 'sheet': 'plan', 'op': 'update', 'id': 'p1',
                                 'fields': {'status': 'Pending'}}])
        self.assertNotIn('held_done', r)

    def test_untouched_past_end_is_released(self):
        r = self.apply([self.row(end=d(-1), held_done=d(-15))], [])
        self.assertEqual((r['status'], r['actual_end']), ('Done', d(-15)))


if __name__ == '__main__':
    unittest.main()
