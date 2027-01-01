#!/usr/bin/env python3
"""collect.py 測試：假的 glab、空的聊天室資料夾，不碰真的紀錄或 GitLab。

用法：python3 -m unittest tools/schedule-bot/test_collect.py
"""
import json, os, subprocess, sys, tempfile, unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent


class MergeRequestsTest(unittest.TestCase):
    def collect(self, glab_stdout, code=0):
        with tempfile.TemporaryDirectory() as t:
            t = Path(t)
            (t / 'projects').mkdir()
            (t / 'bin').mkdir()
            glab = t / 'bin' / 'glab'
            glab.write_text(f"#!/bin/sh\ncat <<'EOF'\n{glab_stdout}\nEOF\nexit {code}\n")
            glab.chmod(0o755)
            (t / 'config.json').write_text(json.dumps({'gitlab_host': 'gitlab.example', 'projects_dir': str(t / 'projects')}))
            env = dict(os.environ, SCHEDULE_BOT_DATA=str(t), PATH=f'{t / "bin"}:{os.environ["PATH"]}')
            p = subprocess.run([sys.executable, str(HERE / 'collect.py'), '--since', '2027-01-01',
                                '--until', '2027-01-02T00:00:00', '--json', str(t / 'a.json')],
                               env=env, capture_output=True, text=True)
            self.assertEqual(p.returncode, 0, p.stderr)
            return json.loads((t / 'a.json').read_text())['mrs']

    def test_error_body_from_gitlab_is_a_note_not_a_crash(self):
        mrs = self.collect('{"message":"401 Unauthorized"}', code=1)
        self.assertEqual(len(mrs), 1)
        self.assertIn('GitLab 查詢失敗', mrs[0])

    def test_merge_requests_are_listed(self):
        mr = {'state': 'merged', 'merged_at': '2027-01-01T03:00:00Z', 'updated_at': '2027-01-01T03:00:00Z',
              'references': {'full': 'g/p!1'}, 'title': 't'}
        self.assertEqual(self.collect(json.dumps([mr])), ['- 01/01 [merged] g/p!1 t'])


if __name__ == '__main__':
    unittest.main()
