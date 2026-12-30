#!/usr/bin/env python3
"""把 proposal.json 的建議套用到 schedule.json（先備份到 history/）。

用法：python3 apply.py [--only 1,3,5] [--skip 2] [proposal.json]
"""
import argparse, json, shutil, datetime as dt
from pathlib import Path

from common import DATA, load_schedule, save_json
TRACK_KEYS = ['project', 'group', 'details', 'start', 'done', 'progress', 'status', 'purpose']
PLAN_KEYS = ['category', 'item', 'status', 'start', 'end', 'actual_start', 'actual_end']


def nums(s):
    return {int(x) for x in s.split(',') if x.strip()} if s else set()


def next_id(rows, prefix):
    used = [int(r['id'][1:]) for r in rows if r['id'][1:].isdigit()]
    return f'{prefix}{max(used, default=0) + 1}'


def insert_pos(rows, key, value):
    """新列放在同一個 project／category 的最後一列後面，讓表格分組不會亂。"""
    idx = [i for i, r in enumerate(rows) if r.get(key) == value]
    return idx[-1] + 1 if idx else len(rows)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('proposal', nargs='?', default=str(DATA / 'proposal.json'))
    ap.add_argument('--only')
    ap.add_argument('--skip')
    a = ap.parse_args()
    prop = json.loads(Path(a.proposal).read_text(encoding='utf-8'))
    sched = load_schedule()
    only, skip = nums(a.only), nums(a.skip)

    stamp = dt.datetime.now().strftime('%Y%m%d-%H%M%S')
    (DATA / 'history').mkdir(parents=True, exist_ok=True)
    if (DATA / 'schedule.json').exists():
        shutil.copy(DATA / 'schedule.json', DATA / 'history' / f'schedule-{stamp}.json')

    done = []
    for ch in prop.get('changes', []):
        n = ch.get('n')
        if (only and n not in only) or n in skip:
            continue
        rows = sched[ch['sheet']]
        keys = TRACK_KEYS if ch['sheet'] == 'tracking' else PLAN_KEYS
        if ch['op'] == 'update':
            row = next((r for r in rows if r['id'] == ch['id']), None)
            if row is None:
                print(f'  {n}. 找不到 {ch["id"]}，略過')
                continue
            row.update({k: v for k, v in ch['fields'].items() if k in keys})
        elif ch['op'] == 'add':
            item = {k: ch['item'].get(k) for k in keys}
            item['id'] = next_id(rows, 't' if ch['sheet'] == 'tracking' else 'p')
            group_key = 'project' if ch['sheet'] == 'tracking' else 'category'
            rows.insert(insert_pos(rows, group_key, item[group_key]), item)
        done.append(n)
    sched['updated'] = dt.date.today().isoformat()
    save_json('schedule.json', sched)
    print(f'已套用 {len(done)} 項：{done}；舊版備份在 history/schedule-{stamp}.json')


if __name__ == '__main__':
    main()
