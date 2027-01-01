"""共用：資料目錄、設定檔、狀態檔。

資料目錄（預設 ~/.pixel-agents/schedule，可用環境變數 SCHEDULE_BOT_DATA 改）裡放：
  config.json    個人設定（GitLab 主機、跳過的聊天室、類別顏色…），不進 repo
  schedule.json  排程資料（唯一的資料來源）
  history/       每次套用前的備份
  reports/       每天的結果
  status.json    給辦公室家具看：是否正在更新、上次結果
  pending.json   給辦公室家具看：要使用者決定的問題
  schedule.html  給 VS Code 面板看的甘特圖
"""
import json, os, sys, time
from pathlib import Path

DATA = Path(os.environ.get('SCHEDULE_BOT_DATA', '~/.pixel-agents/schedule')).expanduser()

DEFAULTS = {
    'owner': '',
    'projects_dir': '~/.claude/projects',
    'gitlab_host': '',          # 空字串＝不查 GitLab
    'skip_sessions': [],        # 跟排程無關的聊天室名稱
    'model': 'claude-sonnet-5-5',
    'xlsx': '',                 # 空＝資料目錄/schedule.xlsx
    'category_colors': {},      # 類別 → 底色（RRGGBB）；沒列的依序用預設色
    'display_names': {},        # 類別 → 表格上顯示的名字（可含 \n 換行）
    'notes': [],                # 給 Claude 的長期交代（例如某些項目不要再加回來）
    'routine': None,            # {"id","name","at":"HH:MM","days":"daily|weekdays"}：寫 ~/.pixel-agents/routines/<id>.json 給辦公室的日曆（沒跑或失敗就亮紅點）
    'plan_done_buffer_days': 0, # >0：甘特圖項目做完先不標 Done，預計結束日抓完成日＋這麼多天、維持 On going，過了那天沒再改才 Done
}


def config():
    p = DATA / 'config.json'
    cfg = dict(DEFAULTS)
    if p.exists():
        cfg.update(json.loads(p.read_text(encoding='utf-8')))
    return cfg


def path(key):
    return Path(config()[key]).expanduser()


def load_schedule():
    p = DATA / 'schedule.json'
    if not p.exists():
        return {'updated': time.strftime('%Y-%m-%d'), 'owner': config()['owner'], 'tracking': [], 'plan': []}
    return json.loads(p.read_text(encoding='utf-8'))


def save_json(name, obj):
    DATA.mkdir(parents=True, exist_ok=True)
    tmp = DATA / f'.{name}.tmp'
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding='utf-8')
    tmp.replace(DATA / name)  # 原子寫入，家具讀的時候不會讀到一半


def malformed(ch):
    """模型給的一條建議缺東西時回傳原因；一條壞掉不該讓其他建議都套不上。"""
    if not isinstance(ch, dict):
        return '不是物件'
    if ch.get('sheet') not in ('tracking', 'plan'):
        return f'sheet={ch.get("sheet")!r}'
    if ch.get('op') == 'update':
        return None if ch.get('id') and isinstance(ch.get('fields'), dict) else '少了 id 或 fields'
    if ch.get('op') == 'add':
        return None if isinstance(ch.get('item'), dict) else '少了 item'
    return f'op={ch.get("op")!r}'


def set_status(running, ok=None, error=''):
    p = DATA / 'status.json'
    st = json.loads(p.read_text(encoding='utf-8')) if p.exists() else {}
    now = int(time.time() * 1000)
    if running:
        st.update(running=True, startedAt=now)
    else:
        st.update(running=False, lastRun=now, ok=bool(ok), error=error)
    save_json('status.json', st)
    write_routine(st)


def write_routine(st):
    r = config().get('routine')
    if not r or not r.get('id'):
        return
    d = Path('~/.pixel-agents/routines').expanduser()
    d.mkdir(parents=True, exist_ok=True)
    report = DATA / 'reports' / (time.strftime('%Y-%m-%d') + '.md')
    out = {'name': r.get('name') or r['id'], 'at': r.get('at', ''), 'days': r.get('days', 'daily'),
           'startedAt': st.get('startedAt'), 'lastRun': st.get('lastRun'), 'ok': st.get('ok', True),
           'error': st.get('error', ''), 'report': str(report) if report.exists() else ''}
    tmp = d / f'.{r["id"]}.json.tmp'
    tmp.write_text(json.dumps(out, ensure_ascii=False), encoding='utf-8')
    tmp.replace(d / f'{r["id"]}.json')


if __name__ == '__main__':  # daily.sh 用：python common.py start | done | fail "原因"
    cmd = sys.argv[1]
    if cmd == 'start':
        set_status(True)
    elif cmd == 'done':
        set_status(False, ok=True)
    elif cmd == 'fail':
        set_status(False, ok=False, error=sys.argv[2] if len(sys.argv) > 2 else '')
