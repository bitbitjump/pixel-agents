#!/usr/bin/env python3
"""把 proposal.json 的建議套用到 schedule.json（先備份到 history/）。

用法：python3 apply.py [--only 1,3,5] [--skip 2] [proposal.json]
"""
import argparse, json, shutil, datetime as dt
from pathlib import Path

from common import DATA, config, load_schedule, malformed, save_json
TRACK_KEYS = ['project', 'group', 'details', 'start', 'done', 'progress', 'status', 'purpose', 'plan']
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


def day(s):
    try:
        return dt.date.fromisoformat(str(s)[:10])
    except ValueError:
        return None


def hold_done(row, fields, buffer, today):
    """固定規則：甘特圖項目做完先維持 On going，預計結束日＝完成日＋buffer 天；完成日記在 held_done。"""
    if buffer <= 0 or fields.get('status') != 'Done':
        return None
    finished = day(fields.get('actual_end')) or today
    fields.update(status='On going', end=(finished + dt.timedelta(days=buffer)).isoformat(), actual_end=None)
    row['held_done'] = finished.isoformat()
    return f'依固定規則改成 On going，預計結束日 {fields["end"]}（完成日 {finished}＋{buffer} 天），過了那天沒再改才標 Done'


def as_tracking(it):
    """單天或沒有預定結束日的甘特圖新增項目＝臨時工作，改放進度表。"""
    finished = it.get('status') == 'Done'
    return {'project': it.get('category'), 'group': '', 'details': it.get('item'), 'start': it.get('start'),
            'done': (it.get('actual_end') or it.get('end')) if finished else None,
            'progress': 1 if finished else 0, 'status': it.get('status'), 'purpose': ''}


def release_held(plan, touched, today):
    """過了預計結束日、這次沒再被改的 held 項目，標回 Done。"""
    out = []
    for r in plan:
        if r.get('held_done') and r['id'] not in touched and day(r.get('end')) and day(r['end']) < today:
            r.update(status='Done', actual_end=r.pop('held_done'))
            out.append(f'「{r["item"]}」過了 {r["end"]} 沒再改，依固定規則標 Done（完成日 {r["actual_end"]}）')
    return out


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

    buffer = int(config().get('plan_done_buffer_days') or 0)
    today = dt.date.today()
    done, notes, touched = [], [], set()
    for i, ch in enumerate(prop.get('changes', []), 1):
        n = ch.get('n', i) if isinstance(ch, dict) else i
        if (only and n not in only) or n in skip:
            continue
        bad = malformed(ch)
        if bad:
            print(f'  {n}. 格式不對（{bad}），略過')
            continue
        rows = sched[ch['sheet']]
        keys = TRACK_KEYS if ch['sheet'] == 'tracking' else PLAN_KEYS
        if ch['op'] == 'update':
            row = next((r for r in rows if r['id'] == ch['id']), None)
            if row is None:
                print(f'  {n}. 找不到 {ch["id"]}，略過')
                continue
            fields = {k: v for k, v in ch['fields'].items() if k in keys}
            if ch['sheet'] == 'plan':
                touched.add(row['id'])
                held = row.get('held_done')
                if held and fields.get('status') == 'Done':
                    if day(row.get('end')) and day(row['end']) <= today:
                        # 緩衝期已過，再說做完就真的標 Done，不再延一次
                        fields.setdefault('actual_end', row.pop('held_done'))
                    else:
                        # 還在緩衝期：已經記過完成日，維持原樣
                        fields = {k: v for k, v in fields.items() if k not in ('status', 'end', 'actual_end')}
                elif 'status' in fields and fields['status'] != 'On going':
                    row.pop('held_done', None)
                    why = hold_done(row, fields, buffer, today)
                    if why:
                        notes.append(f'{n}. {why}')
            row.update(fields)
        elif ch['op'] == 'add':
            src = ch['item']
            if ch['sheet'] == 'plan' and buffer > 0 and (not day(src.get('end')) or day(src.get('end')) == day(src.get('start'))):
                ch = dict(ch, sheet='tracking', item=as_tracking(src))
                rows, keys = sched['tracking'], TRACK_KEYS
                notes.append(f'{n}. 「{src.get("item")}」是單天／沒有預定結束日的工作，依固定規則只加到進度表')
            item = {k: ch['item'].get(k) for k in keys}
            if ch['sheet'] == 'plan':
                why = hold_done(item, item, buffer, today)
                if why:
                    notes.append(f'{n}. {why}')
            item['id'] = next_id(rows, 't' if ch['sheet'] == 'tracking' else 'p')
            group_key = 'project' if ch['sheet'] == 'tracking' else 'category'
            rows.insert(insert_pos(rows, group_key, item[group_key]), item)
        done.append(n)
    notes += release_held(sched['plan'], touched, today) if buffer > 0 else []
    sched['updated'] = today.isoformat()
    save_json('schedule.json', sched)
    print(f'已套用 {len(done)} 項：{done}；舊版備份在 history/schedule-{stamp}.json')
    for line in notes:
        print(f'  {line}')


if __name__ == '__main__':
    main()
