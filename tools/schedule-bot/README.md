# schedule-bot：從 Claude 聊天室紀錄自動更新工作排程

讀 Claude Code 各聊天室的紀錄（`~/.claude/projects/*/*.jsonl`），以及（可選）你在 GitLab 開的 MR，
先把每個聊天室整理成細的工作清單，再請 Claude 對照目前的排程提出修改建議，套用後畫成兩張表：

- **甘特圖**：週欄，每項工作分 Plan／Actual 兩列，類別有各自的底色，並標出本週。
- **進度表**：Start／Done／Progress／狀態點／Purpose。

輸出 Excel（xlsx）和 `schedule.html`。辦公室裡的日曆家具會顯示 html 版本。

需要：Python 3、`openpyxl`、LibreOffice（`soffice`）、Claude Code CLI（`claude`），要查 MR 的話還要 `glab`。

## 安裝

    cd tools/schedule-bot
    python3 -m venv .venv && .venv/bin/pip install openpyxl
    mkdir -p ~/.pixel-agents/schedule
    cp examples/config.json ~/.pixel-agents/schedule/config.json   # 改成你自己的設定

## 資料目錄

預設是 `~/.pixel-agents/schedule`，可以用環境變數 `SCHEDULE_BOT_DATA` 改。**所有個人資料都在這裡，不在 repo 裡。**

| 檔案 | 內容 |
|---|---|
| `config.json` | 個人設定，見下一節 |
| `schedule.json` | 排程資料（唯一的資料來源），格式見 `examples/schedule.json` |
| `history/` | 每次套用前的備份 |
| `reports/YYYY-MM-DD.md` | 每次自動更新的結果：做了什麼、改了哪些、要你決定的事 |
| `status.json` | `{running, startedAt, lastRun, ok, error}`（毫秒），給日曆家具看 |
| `pending.json` | `[{id, question, item}]`，要你決定的問題；日曆的紅點看這個 |
| `schedule.html` | html 版甘特圖＋進度表 |

## config.json

| 欄位 | 說明 |
|---|---|
| `owner` | 甘特圖 Owner 欄顯示的名字 |
| `gitlab_host` | GitLab 主機（例如 `gitlab.example.com:8443`）；空字串＝不查 MR |
| `skip_sessions` | 跟排程無關、不要收的聊天室名稱 |
| `xlsx` | Excel 輸出路徑；空＝資料目錄裡的 `schedule.xlsx` |
| `model` | 整理和提建議用的模型 |
| `category_colors` | 類別 → 底色（RRGGBB）；沒列的依序用預設色 |
| `display_names` | 類別 → 表格上顯示的名字（可以用 `\n` 換行） |
| `notes` | 給 Claude 的長期交代，一條一句，放在提示詞最後、優先於內建規則 |
| `plan_done_buffer_days` | 大於 0 時：甘特圖項目做完先維持 On going、預計結束日改成完成日＋這麼多天，過了那天沒再改才標 Done（完成日記在該列的 `held_done`；等待期間再說做完不會再延，改說明或日期也不會清掉，改成 Pending 等其他狀態才清掉；過了那天再說做完就直接標 Done）；單天或沒有預定結束日的新項目只放進度表。0＝關閉 |
| `routine` | 例如 `{"id": "schedule-bot", "name": "排程更新", "at": "19:00", "days": "daily"}`：每次跑都寫 `~/.pixel-agents/routines/<id>.json`，辦公室的日曆看到過了時間沒跑、或失敗，就亮紅點 |
| `projects_dir` | Claude 紀錄的位置，預設 `~/.claude/projects` |

## 用法

    ./run.sh                    # 收集「上次～現在」→ 整理 → 印出建議（不改檔）
    ./run.sh --since 2026-03-01 # 自訂起始日
    ./run.sh apply              # 套用全部建議，重畫 xlsx／html
    ./run.sh apply --only 1,3   # 只套用部分（或 --skip 2）
    ./run.sh render             # 手改 schedule.json 後重畫

自動更新（不先問、直接套用；同時只會有一個在跑）：

    ./daily.sh
    # crontab 範例：每天 19:00
    0 19 * * * $HOME/path/to/tools/schedule-bot/daily.sh >> $HOME/.pixel-agents/schedule/logs/cron.log 2>&1

套錯了：從 `history/` 複製回 `schedule.json`，再執行 `./run.sh render`。

測試（用暫存資料夾的假資料，不碰真的排程）：`tools/schedule-bot/.venv/bin/python -m unittest tools/schedule-bot/test_apply.py tools/schedule-bot/test_render.py tools/schedule-bot/test_collect.py`（test_render 需要 openpyxl）

## 隱私

- 對話紀錄只會交給本機的 `claude -p` 處理（加 `--no-session-persistence`，不會留下新的聊天室）。
- repo 裡只有程式和 `examples/` 的假資料。`.gitignore` 擋掉所有資料檔，以防萬一。
- Excel 的檔案屬性（作者、公司）在輸出時會清掉。
