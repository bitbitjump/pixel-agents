#!/usr/bin/env python3
"""把每個聊天室的紀錄整理成細的工作清單（第一段）。紀錄太長就切段，各段同時請 Claude 整理。

用法：python3 summarize.py activity.json [-o worklog.md] [--model claude-sonnet-5-5]
"""
import argparse, json, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from common import config

CHUNK = 60000  # 每段最多幾個字

PROMPT = """下面是一位軟體工程師在某個 Claude 聊天室「{name}」的對話紀錄（第 {part}/{parts} 段，{span}）。
每一輪是使用者說的話，和 Claude 做完後的最後回覆。

請列出這段紀錄裡使用者做過的每一件工作，要細：每個功能、每個 bug 修正、每份文件、每次部署或升級、
每個需求變更或決定，都各自一行，不要合併成「修正多項」。只列工作，不列閒聊、工具設定、聊天室管理。

每行格式：
- MM/DD｜做了什麼（一句，具體寫出功能或問題）｜狀態（完成／進行中／等待別人／只討論／放棄）｜依據（MR、issue、commit 或「對話」）

另外，如果使用者提到以後要做的事或時程變更，列在最後「接下來：」底下，每行「- 預計時間｜要做什麼」。
沒有就不用寫。只輸出清單。

=== 紀錄 ===
{body}
"""


def chunks(turns):
    out, cur, size = [], [], 0
    for t, p, r in turns:
        line = f'- {t} 使用者：{p}\n  Claude：{r}'
        if cur and size + len(line) > CHUNK:
            out.append(cur); cur, size = [], 0
        cur.append((t, line)); size += len(line)
    if cur:
        out.append(cur)
    return out


def ask(prompt, model):
    r = subprocess.run(['claude', '-p', '--model', model, '--tools', '', '--no-session-persistence'],
                       input=prompt, capture_output=True, text=True, timeout=1800)
    if r.returncode != 0:
        return f'（整理失敗：{(r.stderr or r.stdout)[:200]}）'
    return r.stdout.strip()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('activity')
    ap.add_argument('-o', '--out', default='worklog.md')
    ap.add_argument('--model', default=config()['model'])
    ap.add_argument('--workers', type=int, default=4)
    a = ap.parse_args()
    data = json.loads(Path(a.activity).read_text(encoding='utf-8'))
    jobs = []
    for s in data['sessions']:
        cs = chunks(s['turns'])
        for i, c in enumerate(cs, 1):
            span = f'{c[0][0]} ～ {c[-1][0]}'
            jobs.append((s['name'], i, PROMPT.format(name=s['name'], part=i, parts=len(cs), span=span,
                                                    body='\n'.join(l for _, l in c))))
    print(f'{len(data["sessions"])} 個聊天室，分成 {len(jobs)} 段整理…', file=sys.stderr)
    with ThreadPoolExecutor(a.workers) as ex:
        results = list(ex.map(lambda j: ask(j[2], a.model), jobs))
    parts = [f'# 期間 {data["since"]} ～ {data["until"]}\n',
             '## GitLab 我的 MR（merged＝已合併）\n' + ('\n'.join(data['mrs']) or '（無）') + '\n']
    cur = None
    for (name, i, _), res in zip(jobs, results):
        if name != cur:
            parts.append(f'## 聊天室「{name}」'); cur = name
        parts.append(res + '\n')
    Path(a.out).write_text('\n'.join(parts), encoding='utf-8')
    print(f'{a.out}：{sum(len(p) for p in parts)} 字', file=sys.stderr)


if __name__ == '__main__':
    main()
