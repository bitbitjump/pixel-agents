#!/usr/bin/env bash
# 收集「上次執行～現在」的聊天室紀錄（和 GitLab MR），自動套用建議並更新排程（xlsx＋schedule.html）。
# cron 每天跑一次，辦公室的日曆「現在更新」也是跑這個。同時只會有一個在跑（flock）。
# 結果寫在 資料目錄/reports/YYYY-MM-DD.md；套錯了：從 資料目錄/history/ 複製回 schedule.json，再跑 render.py。
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
DATA="${SCHEDULE_BOT_DATA:-$HOME/.pixel-agents/schedule}"
export SCHEDULE_BOT_DATA="$DATA"
export PATH="/usr/local/bin:/usr/bin:/bin:$HOME/.local/bin:$PATH"
PY="$HERE/.venv/bin/python"; [ -x "$PY" ] || PY=python3
mkdir -p "$DATA/reports" "$DATA/logs"

exec 9>"$DATA/.lock"
if ! flock -n 9; then echo "已經有一個更新在跑，這次不跑"; exit 0; fi

cd "$DATA"
"$PY" "$HERE/common.py" start
trap '"$PY" "$HERE/common.py" fail "第 $LINENO 行出錯"; exit 1' ERR
set -e

now=$(date +%Y-%m-%dT%H:%M:%S)
since=$(cat .last_run 2>/dev/null || date -d yesterday +%Y-%m-%dT%H:%M:%S)
report="reports/$(date +%Y-%m-%d).md"

"$PY" "$HERE/collect.py" --since "$since" --until "$now" --json activity.json
turns=$("$PY" -c "import json;print(sum(len(s['turns']) for s in json.load(open('activity.json'))['sessions']))")
if [ "$turns" = 0 ]; then
  echo "# $(date +%Y-%m-%d) 排程更新：$since ～ $now 沒有聊天室紀錄，沒改任何東西" >> "$report"
else
  "$PY" "$HERE/summarize.py" activity.json -o worklog.md
  {
    echo "# $(date +%Y-%m-%d) 排程更新（$since ～ $now）"
    echo
    "$PY" "$HERE/propose.py" worklog.md
    echo
    "$PY" "$HERE/apply.py"
    "$PY" "$HERE/render.py"
  } >> "$report" 2>&1
fi
echo "$now" > .last_run
"$PY" "$HERE/common.py" done
