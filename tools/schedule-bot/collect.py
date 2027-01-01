#!/usr/bin/env python3
"""收集一段期間內各聊天室做了什麼，加上 GitLab 上我的 MR，輸出成一份文字摘要。

用法：python3 collect.py --since 2026-12-20 [--until 2026-12-30] [-o digest.md]
"""
import argparse, glob, json, os, re, subprocess, datetime as dt
from common import config

CFG = config()
PROJECTS = os.path.expanduser(CFG['projects_dir'])
GITLAB_HOST = CFG['gitlab_host']           # 空＝不查 GitLab
SKIP_TITLES = set(CFG['skip_sessions'])    # 跟排程無關的聊天室
TZ = dt.datetime.now().astimezone().tzinfo  # 本機時區
PROMPT_MAX, REPLY_MAX, SESSION_MAX = 300, 700, 14000


def parse_ts(s):
    return dt.datetime.fromisoformat(s.replace('Z', '+00:00')).astimezone(TZ)


def clean(text):
    text = re.sub(r'<(system-reminder|ide_[a-z_]+|command-[a-z-]+|local-command-[a-z]+)>.*?</\1>', '', text, flags=re.S)
    text = re.sub(r'<pasted_content[^>]*>.*?</pasted_content[^>]*>', '[貼上的內容]', text, flags=re.S)
    return re.sub(r'\s+', ' ', text).strip()


def text_of(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return '\n'.join(b.get('text', '') for b in content if isinstance(b, dict) and b.get('type') == 'text')
    return ''


def cut(s, n):
    return s if len(s) <= n else s[:n] + '…'


def read_session(path, since, until):
    """回傳 (title, [(time, prompt, reply)])。每一輪只留使用者的話和 Claude 最後一段回覆。"""
    title = {}
    turns, cur = [], None
    with open(path, encoding='utf-8', errors='replace') as fh:
        for line in fh:
            if '"custom-title"' in line or '"ai-title"' in line or '"agent-name"' in line:
                try:
                    o = json.loads(line)
                except ValueError:
                    continue
                for k in ('customTitle', 'agentName', 'aiTitle'):
                    if o.get(k):
                        title[k] = o[k]
                continue
            if '"type":"user"' not in line and '"type":"assistant"' not in line:
                continue
            try:
                o = json.loads(line)
            except ValueError:
                continue
            if o.get('isSidechain') or 'timestamp' not in o:
                continue
            t = parse_ts(o['timestamp'])
            if t < since or t >= until:
                continue
            msg = o.get('message') or {}
            if o['type'] == 'user':
                origin = (o.get('origin') or {}).get('kind') or o.get('turnOrigin')
                txt = clean(text_of(msg.get('content')))
                if not txt or txt.startswith('[Request interrupted'):
                    continue
                if origin == 'human':
                    cur = [t, txt, '']
                    turns.append(cur)
                elif '<cross-session-message' in text_of(msg.get('content')) or origin in ('peer', 'cross-session'):
                    cur = [t, '［其他聊天室來訊］' + txt, '']
                    turns.append(cur)
            elif cur is not None:
                txt = clean(text_of(msg.get('content')))
                if txt:
                    cur[2] = txt
    name = title.get('customTitle') or title.get('agentName') or title.get('aiTitle') or os.path.basename(path)[:8]
    return name, turns


def sessions(since, until):
    out = []
    for path in glob.glob(os.path.join(PROJECTS, '*', '*.jsonl')):
        if dt.datetime.fromtimestamp(os.path.getmtime(path), TZ) < since:
            continue
        name, turns = read_session(path, since, until)
        if turns and name not in SKIP_TITLES:
            out.append((name, path, turns))
    return sorted(out, key=lambda x: x[2][0][0])


def merge_requests(since, until):
    if not GITLAB_HOST:
        return []
    env = dict(os.environ, GITLAB_HOST=GITLAB_HOST)
    q = f"merge_requests?scope=created_by_me&state=all&per_page=100&updated_after={since.astimezone(dt.timezone.utc):%Y-%m-%dT%H:%M:%SZ}"
    try:
        r = subprocess.run(['glab', 'api', q], capture_output=True, text=True, env=env, timeout=60)
        mrs = json.loads(r.stdout)
    except Exception as e:  # GitLab 連不上就只用聊天室紀錄
        return [f'（GitLab 查詢失敗：{e}）']
    if not isinstance(mrs, list):  # 登入過期、權限不足：glab 印出的是錯誤內容
        return [f'（GitLab 查詢失敗：{cut(r.stdout.strip() or r.stderr.strip(), 200)}）']
    mrs = [m for m in mrs if isinstance(m, dict) and (m.get('merged_at') or m.get('updated_at'))]
    lines = []
    for m in sorted(mrs, key=lambda m: m.get('merged_at') or m['updated_at']):
        when = m.get('merged_at') or m['updated_at']
        if parse_ts(when) >= until:
            continue
        lines.append(f"- {parse_ts(when):%m/%d} [{m['state']}] {m['references']['full']} {m['title']}")
    return lines


def render(since, until):
    parts = [f'# 期間 {since:%Y-%m-%d} ～ {(until - dt.timedelta(seconds=1)):%Y-%m-%d}\n']
    parts.append('## GitLab 我的 MR（merged＝已合併）\n' + ('\n'.join(merge_requests(since, until)) or '（無）') + '\n')
    for name, path, turns in sessions(since, until):
        body, size = [], 0
        rmax = REPLY_MAX
        if sum(len(p) + len(r) for _, p, r in turns) > SESSION_MAX:
            rmax = 250
        for t, p, r in turns:
            line = f'- {t:%m/%d %H:%M} 使用者：{cut(p, PROMPT_MAX)}\n  Claude：{cut(r, rmax) or "（沒有文字回覆）"}'
            size += len(line)
            if size > SESSION_MAX:
                body.append(f'- …（後面還有 {len(turns) - len(body)} 輪，省略）')
                break
            body.append(line)
        parts.append(f'## 聊天室「{name}」（{len(turns)} 輪）\n' + '\n'.join(body) + '\n')
    return '\n'.join(parts)


def dump_json(since, until, path):
    """給 summarize.py 用：每個聊天室的完整紀錄（不截斷輪數，只限制每段長度）。"""
    data = {'since': f'{since:%Y-%m-%d}', 'until': f'{(until - dt.timedelta(seconds=1)):%Y-%m-%d}',
            'mrs': merge_requests(since, until), 'sessions': []}
    for name, path_, turns in sessions(since, until):
        data['sessions'].append({'name': name, 'turns': [
            [f'{t:%m/%d %H:%M}', cut(p, 800), cut(r, 1500)] for t, p, r in turns]})
    open(path, 'w', encoding='utf-8').write(json.dumps(data, ensure_ascii=False, indent=1))
    n = sum(len(s['turns']) for s in data['sessions'])
    print(f'{path}：{len(data["sessions"])} 個聊天室、{n} 輪、{len(data["mrs"])} 個 MR')


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--since', required=True, help='YYYY-MM-DD（含）')
    ap.add_argument('--until', help='YYYY-MM-DD（含），預設今天')
    ap.add_argument('-o', '--out')
    ap.add_argument('--json', help='輸出完整紀錄 JSON（給 summarize.py）')
    a = ap.parse_args()
    since = dt.datetime.fromisoformat(a.since).replace(tzinfo=TZ)
    if a.until and 'T' in a.until:  # 給每日排程用：精確到時間點（不含）
        until = dt.datetime.fromisoformat(a.until).replace(tzinfo=TZ)
    else:
        until = (dt.datetime.fromisoformat(a.until) if a.until else dt.datetime.now(TZ).replace(tzinfo=None)).replace(
            hour=0, minute=0, second=0, microsecond=0, tzinfo=TZ) + dt.timedelta(days=1)
    if a.json:
        return dump_json(since, until, a.json)
    text = render(since, until)
    if a.out:
        open(a.out, 'w', encoding='utf-8').write(text)
        print(f'{a.out}：{len(text)} 字')
    else:
        print(text)


if __name__ == '__main__':
    main()
