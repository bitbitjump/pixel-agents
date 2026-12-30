#!/usr/bin/env bash
# 手動更新排程（會先問你，不自動套用）。資料目錄：$SCHEDULE_BOT_DATA，預設 ~/.pixel-agents/schedule
#   ./run.sh                      收集「上次更新～現在」→ 整理 → 印出建議（不改檔）
#   ./run.sh --since 2026-12-20   自訂起始日
#   ./run.sh apply [--only 1,3]   套用建議並重畫 xlsx／html
#   ./run.sh render               只重畫
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
export SCHEDULE_BOT_DATA="${SCHEDULE_BOT_DATA:-$HOME/.pixel-agents/schedule}"
PY="$HERE/.venv/bin/python"; [ -x "$PY" ] || PY=python3
mkdir -p "$SCHEDULE_BOT_DATA"; cd "$SCHEDULE_BOT_DATA"
case "${1:-}" in
  apply) shift; "$PY" "$HERE/apply.py" "$@"; "$PY" "$HERE/render.py" ;;
  render) "$PY" "$HERE/render.py" ;;
  *)
    since=$(cat .last_run 2>/dev/null || date -d '7 days ago' +%Y-%m-%d)
    [ "${1:-}" = "--since" ] && since="$2"
    "$PY" "$HERE/collect.py" --since "$since" --until "$(date +%Y-%m-%dT%H:%M:%S)" --json activity.json
    "$PY" "$HERE/summarize.py" activity.json -o worklog.md
    "$PY" "$HERE/propose.py" worklog.md
    ;;
esac
