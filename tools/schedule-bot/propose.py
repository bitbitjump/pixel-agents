#!/usr/bin/env python3
"""讀 collect.py 的摘要和 schedule.json，請 Claude 提出排程修改建議（不會改檔）。

用法：python3 propose.py digest.md [-o proposal.json] [--model claude-sonnet-5-5]
輸出 proposal.json，並印出編號清單給人看。確認後用 apply.py 套用。
"""
import argparse, json, re, subprocess, sys, datetime as dt
from pathlib import Path

from common import DATA, config, load_schedule, malformed

PROMPT = """你在幫一位軟體工程師維護給主管看的工作排程。工作的需求常常變動，常有臨時修 bug，
所以每次都要根據「最近實際做了什麼」更新排程，同時記下接下來要做什麼。

今天是 {today}。下面有兩份資料：
1. 目前的排程（schedule.json）。
   - tracking：進度表，每列一件工作。欄位 project、group（項目分類）、details、start、done（預計或實際完成日）、
     progress（0～1）、status（Done／On going／Wait／Pending／Delay）、purpose（備註，短）、plan（選填：屬於哪個 plan 項目的 id）。
   - plan：甘特圖，每列一件工作。欄位 category、item、status（Done／On going／Wait／Pending）、start、end（預計）、
     actual_start、actual_end（實際；進行中的 actual_end 留 null）。
2. 這段期間的工作清單：已從使用者的各個 Claude 聊天室整理出來（每行：日期｜做了什麼｜狀態｜依據），加上使用者在 GitLab 開的 MR。

請找出排程要改的地方，只輸出一個 JSON（放在 ```json 區塊裡），格式：
{{
  "summary": ["這段期間做了什麼，3～8 點，每點一句中文"],
  "changes": [
    {{"op": "update", "sheet": "tracking" 或 "plan", "id": "既有列的 id", "fields": {{要改的欄位: 新值}},
      "reason": "一句中文說明", "evidence": "依據：哪個聊天室 幾月幾日，或 MR 編號"}},
    {{"op": "add", "sheet": "tracking" 或 "plan", "item": {{完整欄位，不用 id}}, "reason": "...", "evidence": "..."}}
  ],
  "questions": ["紀錄看不出來、需要使用者決定的事，沒有就空陣列"]
}}

規則：
- 只根據紀錄裡看得到的事。討論過、規劃過不等於做完；MR merged 或 Claude 明確說完成、驗證通過，才算 Done。
- 做完的工作：status 改 Done、progress 1、done 填實際完成日；plan 也要填 actual_end。開始做的工作填 actual_start。
- 兩張表分工（主管看甘特圖，要看得出有規劃）：
  甘特圖（plan）只放「規劃過的項目」：有預定時程的功能、里程碑、使用者說要排進計畫的事，通常每個類別 3～8 列。
  臨時來的需求、bug 修正、小調整、文件、部署，不要加到 plan；甘特圖會自動把它們合成一列「即時需求與修復（N 件）」。
  進度表（tracking）要列全部，要細：排程上沒有的工作都用 add 加上，一件事一列，不要把不同的工作合併成一列，同一件事分好幾天做完的才算一列。
  tracking 的列如果是某個 plan 項目底下的工作，加欄位 "plan": "那個 plan 的 id"；臨時需求不要加這個欄位。
  要新增 plan 列前先想：這是有預定完成日、會持續一段時間的規劃嗎？不是就只放 tracking。
- 狀態是「只討論」或「放棄」的不要加；「等待別人」用 Pending。
  放進最接近的既有 project／group 或 category，沒有合適的才開新的。
- 使用者說了以後要做的事（未來計畫、時程改變），也要更新 plan 或 tracking 的日期，或加新列。
- 跟工作排程無關的事（工具設定、辦公室軟體、聊天室管理、寫績效）不要放。
- 日期用 YYYY-MM-DD。文字用繁體中文，簡短，跟現有列的寫法一致：details／item 不超過 30 字，MR 編號放 purpose，不放 details。
- 不確定的寧可放進 questions，不要亂改。

=== 目前的排程 ===
{schedule}

=== 工作清單 ===
{digest}
"""


def ask_claude(prompt, model):
    cmd = ['claude', '-p', '--model', model, '--tools', '', '--no-session-persistence']
    r = subprocess.run(cmd, input=prompt, capture_output=True, text=True, timeout=1800)
    if r.returncode != 0:
        sys.exit(f'claude 執行失敗：{r.stderr or r.stdout}')
    m = re.search(r'```json\s*(.*?)```', r.stdout, re.S)
    raw = m.group(1) if m else r.stdout
    try:
        return json.loads(raw)
    except ValueError:
        Path(DATA / 'last_raw_reply.txt').write_text(r.stdout, encoding='utf-8')
        sys.exit('Claude 的回覆不是 JSON，原文存在 last_raw_reply.txt')


def describe(ch, sched):
    rows = {r['id']: r for r in sched[ch['sheet']]}
    sheet = '進度表' if ch['sheet'] == 'tracking' else '甘特圖'
    if ch['op'] == 'update':
        r = rows.get(ch['id'], {})
        name = r.get('details') or r.get('item') or ch['id']
        diff = '、'.join(f'{k}：{r.get(k)!r} → {v!r}' for k, v in ch['fields'].items())
        return f'［{sheet}］改「{name}」：{diff}'
    it = ch['item']
    where = it.get('project') or it.get('category')
    return f'［{sheet}］新增「{it.get("details") or it.get("item")}」（{where}，{it.get("start")}～{it.get("done") or it.get("end")}，{it.get("status")}）'


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('digest')
    ap.add_argument('-o', '--out', default=str(DATA / 'proposal.json'))
    ap.add_argument('--model', default=config()['model'])
    a = ap.parse_args()
    sched = load_schedule()
    prompt = PROMPT.format(today=dt.date.today().isoformat(),
                           schedule=json.dumps(sched, ensure_ascii=False, indent=1),
                           digest=Path(a.digest).read_text(encoding='utf-8'))
    notes = config().get('notes') or []
    if notes:
        prompt += '\n\n使用者的長期交代（一定要遵守，優先於上面的規則）：\n' + '\n'.join(f'- {n}' for n in notes)
    prop = ask_claude(prompt, a.model)
    for i, ch in enumerate(prop.get('changes', []), 1):
        if isinstance(ch, dict):
            ch['n'] = i
    Path(a.out).write_text(json.dumps(prop, ensure_ascii=False, indent=1), encoding='utf-8')
    # 給辦公室家具的紅點：要使用者決定的問題
    day = dt.date.today().isoformat()
    from common import save_json
    save_json('pending.json', [{'id': f'{day}-{i}', 'question': q, 'item': ''}
                               for i, q in enumerate(prop.get('questions', []), 1)])

    print('這段期間：')
    for s in prop.get('summary', []):
        print(f'  - {s}')
    print('\n建議修改：')
    for i, ch in enumerate(prop.get('changes', []), 1):
        bad = malformed(ch)
        if bad:
            print(f'  {i}. 格式不對（{bad}），套用時會略過')
            continue
        print(f'  {ch["n"]}. {describe(ch, sched)}\n     原因：{ch.get("reason", "")}｜{ch.get("evidence", "")}')
    if prop.get('questions'):
        print('\n要你決定：')
        for q in prop['questions']:
            print(f'  - {q}')
    print(f'\n建議存在 {a.out}。全部套用：./run.sh apply；只套部分：./run.sh apply --only 1,3,5（或 --skip 2）')


if __name__ == '__main__':
    main()
