# Pixel Agents：Jerica 改版

這是官方 Pixel Agents 1.6.0（`pablodelucca.pixel-agents`）的改版，在公司的開發機上用。
原始碼：這個資料夾（`jerica` 分支，改動都在這一個 commit 上）
安裝檔：跟這個資料夾同一層的 `pixel-agents-jerica.vsix`（版本號標成 1.6.1）

**給 agent 的提醒：這個資料夾是 jerica 的，只能讀，不要在裡面改檔案或建置。**
要改的話，先複製到自己的資料夾再動。

## 比官方版多了什麼

| 功能 | 怎麼用 | 主要改在 |
|---|---|---|
| 名牌顯示對話標題 | 在聊天室打 `/rename 名字`，3 秒內名牌第一行就會變 | `server/src/agentRuntime.ts`（`refreshAgentTitles`）、`webview-ui/src/office/agentTitles.ts`、`ToolOverlay.tsx`、新訊息 `agentTitle` |
| 超過 5 天沒用的離開 | 載入一分鐘後、之後每小時：本機對話紀錄 5 天沒寫過（且不在一輪工作中）的小人，像按 × 一樣離開辦公室，Claude 聊天分頁（編輯器分頁、標題相同且只有一個）一起關掉；終端機的直接關終端機。別台的看最後一次事件時間（`remote-office.json` 的 `seenAt`，最多每小時寫一次），超過 5 天也離開。之後再有動靜會回來 | `PixelAgentsViewProvider.leaveStaleChats`、`claudeChatTab.closeClaudeChatTab`、`remoteOffice.leaveStale` |
| 離開的不會自己回來 | 程序還在跑的聊天室（VS Code 會把聊天叫起來），被 × 或 5 天清理請走後，記在 `~/.pixel-agents/left-chats.json`（session → 離開時間，留 30 天）。面板重整收「這台正在跑的聊天室」時：對話紀錄 5 天沒寫、或離開後使用者沒再打過字的，都不收。原本 × 只擋 3 分鐘，一切換畫面就回來。反過來，× 之後 3 分鐘內使用者在那個聊天室打字，hook 一到就收回（從對話紀錄尾巴往前找關掉之後的提問，讀到關掉之前的紀錄就停；打字後又輸出好幾 MB 也找得到），不用等冷卻。開兩個 VS Code 視窗也一樣（每次都重讀檔案，不會互相蓋掉）。別台的小人按 × 會連登記一起刪（`remote-office.json`），重開不會回來；它之後有動靜會再登記。登記每次都從檔案重讀：開兩個 VS Code 視窗時，沒在接連線的那個不會拿舊的一份蓋掉剛登記的 | `leftChats.ts`、`fileWatcher.adoptExternalSessionFromHook`、`lastReply.promptedSince` |
| 訪客登記簿（遠端登記） | Misc 的 GUESTBOOK「Guest Book」放桌上：這台記著的別台聊天室，一個一行藍色簽名（左頁三行、右頁三行，最多畫 6 行）。點它（或命令選擇區「Pixel Agents: 遠端登記（別台的聊天室）」）列出每一個：標題、哪台、在不在辦公室、上次動靜多久前、還剩多久會因 5 天沒動自己離開；選一個可以移出辦公室並刪掉登記。下面另列「別台開著、還沒登記」的聊天室（別台的 watcher 每 5 秒在 `GET /agents` 帶 `waiting=`：有名字、不在 `remote-sessions` 白名單的），選一個登記 → 馬上進辦公室，那台的 watcher 下一次就把它加進自己的白名單（回應的 `register`，只回給同一台），之後動靜照常轉過來 | `PixelAgentsViewProvider.showRemoteSessions`、`remoteOffice.registrations/forget/refresh`、`errandSprites.guestbookSprite`、新訊息 `remoteGuests`、`openGuestbook` |
| 牆上的日曆（排程） | Wall 的 CALENDAR「Wall Calendar」（16×32，掛牆）。辦公室跟排程小工具只透過檔案溝通：設定 `~/.pixel-agents/schedule.json`（`command`、`dataDir`（預設 `~/.pixel-agents/schedule`）、`xlsx`；`~` 會展開；不進 repo），小工具在 dataDir 寫 `status.json`（`running/startedAt/lastRun/ok/error`，毫秒；`running` 超過 6 小時當作已經死掉）、`pending.json`（`[{id, question, item}]`）、`reports/YYYY-MM-DD.md`、`schedule.html`。每 5 秒讀一次：有待決問題 → 右上紅點，正在更新 → 左上黃點。點它：看今天的報告（最新一份，後面附待決問題）、看排程（`schedule.html` 開在 VS Code 面板，不跑 script）、現在更新（終端「排程更新」跑 `command`，正在跑就只把終端叫出來）、下載 xlsx（存檔對話框，遠端時按「顯示本機」存到自己電腦）。沒設定時點它顯示設定說明。排程小工具本身在 `tools/schedule-bot/`（Python；用法、設定、資料檔見那裡的 README；不打包進擴充功能；`.venv` 和所有資料檔都不進 repo），`daily.sh` 用 flock，cron 和「現在更新」不會同時跑。**固定工作**：`~/.pixel-agents/routines/<id>.json`（`{name, at:"HH:MM", days:"daily"|"weekdays", startedAt, lastRun, ok, error, report}`，毫秒；誰跑就誰寫，辦公室只讀）。最近一次該跑的時間＝`at` 加 2 小時寬限已經過去的那一次（weekdays 跳過週末）；`lastRun` 早於它＝沒跑，`ok:false`＝失敗，`startedAt` 比 `lastRun` 新且不到 6 小時＝還在跑（不算紅）。沒跑或失敗的件數放在 `scheduleState.late`，網頁端跟待決問題合在一起亮紅點；選單在「固定工作」分隔線下列出每一個（✓／✗／轉圈＋最後結果），點了把報告開在筆記本。schedule-bot 的 config 設 `routine` 就會自己寫一份 | `adapters/vscode/scheduleCalendar.ts`、`adapters/vscode/routines.ts`、`errandSprites.calendarSprite`、`officeState.withCalendar`、新訊息 `scheduleState`、`openCalendar` |
| 頭像旁的名字 | 桌面右邊那排頭像，每張左邊列出名字（太長截斷，滑鼠點得穿過去到辦公室）；改名或 `/rename` 會跟著變。手機底下那排不顯示 | `AgentCardList.tsx`（`CardNameLabel`）、`AgentCardBar.tsx`、`agentTitles.subscribeAgentTitles` |
| 點小人切到聊天室 | 點 Claude 聊天面板開的小人，會在側邊欄（或它已開的分頁）切到那個對話 | `adapters/vscode/claudeChatTab.ts` |
| 右鍵拖曳移動畫面 | 按住右鍵拖；右鍵點一下沒拖，仍是「叫選中的小人走過去」 | `OfficeCanvas.tsx` |
| 方向鍵移動畫面 | 點一下辦公室再按方向鍵，Shift 加速 | `OfficeCanvas.tsx` |
| 抓起小人亂甩 | 左鍵按住小人拖動 | `officeState.ts`（`pickUp` / `moveHeld` / `drop`） |
| 拖離電腦＝中止 | 工作中的小人被放到離座位 2 格以上 → 跳確認 → 送 Esc 給它的終端機（聊天面板的無法中止，只會提示） | 新訊息 `interruptAgent` |
| 放在一起＝傳話 | 把 A 放到 B 旁邊（放下的那格一格內，或放手處一格半內；B 坐在桌後工作時旁邊常沒有空格，放到它身上也算）→ 選「討論」或「只傳一句話」，或在同一個框直接打要說的話按 Enter → B 收到附 A 紀錄路徑的交接訊息（終端機直接送，聊天面板放進輸入框＋剪貼簿） | 新訊息 `pairAgents` |
| 防選錯人 | 拖著小人時，放下會碰到的那隻先亮外框（和放下時同一套判斷）。傳話選單、討論、會議桌的標題寫出每位的用途（卡片備註，沒寫就是專案資料夾；別台的標機器）；選單多「對調方向」「換一個對象」。辦公室送出的交接、討論、會議桌訊息最後附一句：這是使用者點選送來的、可能點錯，明顯不屬於你專案或用途就照 `~/.claude/CLAUDE.md`「接到跟前面不一樣的工作」轉交給負責的聊天室、告訴使用者轉給誰 | `officeState.heldMeetTarget`、`PixelAgentsViewProvider.purposeOf/pickedNote/pickOther` |
| 閒著不坐電腦 | 閒置時起身閒晃，累了去坐沒靠桌子的空位（沙發、長椅）。沙發前面擺茶几也算沙發（茶几在家具分類裡是桌子，以前會讓沙發被當成辦公座位，沒人敢坐） | `characters.ts`、`officeState.loungeSpot`、`workstations.seatsAtDesks` |
| 工作時一定坐電腦前 | 開始工作時座位沒電腦，會換到最近的空電腦座位；電腦座位都被佔了，就跟正在休息的小人換位子（它改去沙發），在工作的不會被趕走 | `officeState.moveToWorkstation` |
| 記憶書架 | 小人讀寫自己的記憶檔（`~/.claude/projects/*/memory/*.md`）時走到書架前站著看，書架亮起來；做完回座位。雙層書架改畫成記憶書架，一個記憶檔一本書（18 本放滿後疊在上面）。點書架打開 `MEMORY.md` | `adapters/vscode/memoryShelf.ts`、`webview-ui/src/office/sprites/memoryShelf.ts`、`officeState.startMemory`、新訊息 `memoryShelf` / `openMemory` |
| 紅色電話（等你回覆） | 小人要你允許權限或問你問題（AskUserQuestion）時，走到電話家具（PHONE，在版面編輯器的裝飾類）後面，面向你拿起話筒，電話會響（抖動）；同時有好幾隻的話，往後排隊。你回覆後回座位 | `officeState.updatePhoneLine`、`sprites/errandSprites.ts`、`public/assets/furniture/PHONE/` |
| 正式機安全帽 | 工具內容碰到正式機（寫在 `~/.pixel-agents/prod-hosts.json`，一組字串陣列，例如 `["10.0.0.200"]`；沒有這個檔就不標），狀態後面加「⚠正式機」，小人戴紅色安全帽到這一輪結束 | `claude.ts` `touchesProduction`、`renderer.ts` |
| 整合時喝咖啡 | 對話開始整合（compact）時，小人去咖啡旁邊的沙發坐或站著喝，整合完回來（新增 hook 事件 PreCompact） | `hookEventHandler.ts`（`compactStart`）、新訊息 `agentCompacting`、`officeState.updateCoffee` |
| 白板交給 Copilot | agent 把操作文本寫成 `~/.pixel-agents/whiteboard/<標題>.md` → 小人走去白板寫，白板多一張便利貼，VSCode 跳通知。點白板或通知 → 看內容 → 按「送出」才用 Copilot agent 模式執行，送出的移到 `whiteboard/sent/` | `adapters/vscode/whiteboard.ts`、新訊息 `whiteboardNotes` / `openWhiteboard` |
| 會議桌 | 把小人拖到「沒放電腦、周圍至少三張椅子」的桌子旁 → 它入座；點會議桌 → 輸入一句話 → 發給桌上每一位（附其他人的對話紀錄路徑）→ 大家回去 | `officeState.meetingTable`、新訊息 `startMeeting` / `meetingEnded` |
| 筆記本 | Tech（electronics）的 NOTEBOOK（可旋轉 R；不配座位、不讓會議桌失效） 放桌上。點它 → 唯讀 Markdown 預覽顯示旁邊（兩格內最近、有人坐的座位）那隻小人上次提問後說的話；放在會議桌上則顯示正在開會的每一位，沒人在就顯示上一場會議成員。遠端機器的小人讀不到紀錄 | `adapters/vscode/notebook.ts`、`server/src/lastReply.ts`、`officeState.notebookAt`、新訊息 `openNotebook` |
| 窗戶與小鳥 | Wall 分頁的 WINDOW。窗台上麻雀會坐、啄、跳、飛走再回來。白板送給 Copilot 的指示末尾自動加一句「做完把最終回報寫進 `~/.pixel-agents/whiteboard/replies/<標題>.md`」（暫存回信箱）；檔案出現 → 白鴿叼信停在窗台。點窗戶看回覆；沒回信時顯示 Copilot 對話紀錄（它只在下一輪開始才寫入上一輪，會落後） | `adapters/vscode/copilotWindow.ts`、`server/src/copilotReply.ts`、`sprites/windowBirds.ts`、新訊息 `copilotMail` / `openCopilotReply` |
| 等回覆的小人去接鴿子 | 寫便利貼的當下就記下作者（sessionId 存 `whiteboard/.authors.json`，重載、更新、別的視窗都不會丟），送出時用它；沒記到才翻各 agent 對話紀錄找檔名（用指令寫、檔名加了引號或跳脫空白的，例如 `cat > ~/.pixel-agents/whiteboard/"X.md"`，也認得出來），以 sessionId 存 `~/.pixel-agents/copilot-waiters.json`。回信到 → 它走到窗下隔一格等；回信檔 10 秒沒再變動、而且 Copilot 已經停下來（機器人不是綠燈；最多等 2 分鐘）就自己交給它（Copilot 常先寫草稿再寫完整版）（見下列「投遞」），不用你點。交信前先把回信改名成 `<標題>.md.taking` 拿出信箱，同一封信只會有一個人拿到（開了兩個視窗、或裝新版時新舊版本同時在跑，都不會重複交）；交失敗就放回信箱下一輪再試，視窗關掉沒交完的，10 分鐘後放回信箱。只有放進輸入框或剪貼簿、要你按送出的才跳通知。你也可以先點窗戶看；「丟掉」或無人等的看完即刪。交信途中或交完之後 Copilot 又寫了回信（補充、改正），那封算新的回信，一樣交給寫便利貼的小人。交信的文字要求它那一輪結束前跟你講結論（Copilot 做了什麼、成功或哪裡不對、接下來誰做什麼；停下來的則說停在哪、要你做什麼），不會讀完就安靜結束 | `copilotWindow.open/discard`、`pigeonReport/pigeonStopped`、`whiteboard.ts` authorOf、`officeState.updateWindowWaiters` |
| 投遞到聊天分頁 | 會議桌、傳話、交信、外送箱共用 `deliver`：終端機直接送（多行用 bracketed paste）；Claude 聊天分頁（已開著的不接受外部文字）→ 訊息寫成 `~/.pixel-agents/inbox/<時間>-<session>.md`，切到該分頁後用 `claude-vscode.addToChat` 把檔案 @ 進輸入框，使用者按 Enter。那隻 agent 處理完（交出時閒著：下一次回合結束；忙著：第二次）擴充就刪檔；沒送出的一天後清掉。注意：Claude Code 的 @ 會送進所有「看得到」的聊天室，所以畫面上還開著別的聊天分頁時不 @，改放剪貼簿並跳警告（側邊欄的聊天偵測不到，要自己留意） | `claudeChatTab.deliverToChatTab`、`PixelAgentsViewProvider.onInboxStatus` |
| 外送箱（agent 主動找人講話） | agent 寫 `~/.pixel-agents/outbox/<主題>.md`，第一行 `給：A、B`（聊天室名稱；沒寫就用檔名當對象），下面是要說的話。不會自己送：VS Code 通知「X 想找 A、B 講話」→ 查看；或點信件盒（Tech 的 OUTBOX「Letter Tray」，放桌上，畫在格子上半部；可旋轉（正面看得到信、背面只露出信的頂端、側面窄長，側面左右鏡像）；站在旁邊的小人是讀信的姿勢，一則一封信封，最多畫 3 封）／沒人的會議桌打開；agent 寫外送箱時狀態為「Writing outbox x.md」，會走到信件盒旁投信。按「集合」→ 寫的人和被提到的都走到會議桌，被提到的每位收到「[會議桌]…同桌還有誰＋對話紀錄路徑」；「丟掉」刪檔，關掉則留著 | `adapters/vscode/outbox.ts`、`fileAuthor.ts`、新訊息 `openOutbox` |
| 筆記本攤開 | 有人在用才攤開：會議桌上的筆記本在有人開會時攤開；其他筆記本在旁邊座位的小人坐著工作時攤開；其餘時間闔上（畫成一半大的封面加書籤） | `officeState.openNotebooks/withNotebooks`、`errandSprites.closedNotebookSprite` |
| 聊天室自己討論（新做法） | 你在一個聊天室說「去跟 X 討論 Y」。規則寫在 `~/.claude/CLAUDE.md`：它用 Claude Code 內建的 `SendMessage` 直接跟 X 來回（閒著的會自己醒來），得出結論寫 `~/.pixel-agents/conclusions/<主題>.md` 就停，然後在背景等你回覆。辦公室：看到 `SendMessage`（狀態 `-> 名字`）就讓雙方去會議桌坐下（忙著也去）；結論檔一出現就散會、跳通知，會議桌的筆記本攤開並貼一張便條。點筆記本看結論（多份時可選，● 未讀），看完可以輸入回覆 → 存成 `<主題>.reply.md` → 發起的聊天室醒來，帶著你的意見再討論、改寫結論。發起的聊天室若重啟過（例如重新載入視窗，背景等待就沒了），辦公室查 `/proc` 沒人在等，就把回覆直接送給寫結論的那個聊天室（終端機直接送出；聊天分頁放進輸入框要按 Enter；別台電腦放信箱）。跨機（另一台電腦）要兩邊聊天室都開 `/remote-control` | `adapters/vscode/conclusions.ts`、`PixelAgentsViewProvider.onSendMessage`、`officeState.setConclusions` |
| 從辦公室發起討論 | 把一隻小人放到另一隻旁邊 → 選「討論到有結論」，打主題，第一隻就照討論規則去找第二隻談（也可選「只傳一句話」＝舊的交接）。會議桌集合後可選「由 X 主持討論」或「對大家說一句話」。送出的話會附上對方在 ListAgents 的名字 | `PixelAgentsViewProvider.startDiscussion`、`pairAgents`、`startMeeting` |
| 看得到在聊什麼 | SendMessage 的狀態帶上訊息第一行（`-> 名字: 內容`，最多 60 字），傳話的小人頭上顯示 12 秒，不用滑過去 | `claude.ts formatToolStatus`、`officeState.say`、`ToolOverlay` |
| 傳話自動送出 | 給聊天分頁的訊息（回覆、交接、Copilot 回信）改由一個短暫的無頭 Claude（haiku，在 `~/.pixel-agents/relay/` 跑）用 SendMessage 送過去，閒著的聊天分頁會自己醒來，不用按 Enter；沒跑完（逾時、當掉）的再試一次，還是失敗才退回放輸入框。每次失敗的原因記在 `~/.pixel-agents/relay.log`（只記對象和原因，不記內容） | `sessionRelay.ts`、`deliver()` |
| 結論：要你處理的事、歸檔 | 結論通知和筆記本清單會列出「需要使用者決定或動手的事」；清單右邊的按鈕把結論收到 `conclusions/archive/` 或直接刪掉；最上面「清掉看過的」一次歸檔所有看過的；看過、沒有回覆在等的放一天自動歸檔（回覆過的從回覆那刻重新算一天，發起的聊天室才有時間改寫；別的視窗不會把它當新結論再通知一次）；已歸檔的（最新 3 份）直接列在清單下面，點了就看內容，可放回桌上、刪掉（含全部刪掉） | `conclusions.ts needsUser`、`archive`、`sweepRead` |
| 跨機自動討論（不靠 /remote-control） | ListAgents 列不到別台的聊天室時，寫 `~/.pixel-agents/send/<主題>.md`（第一行「給：名字」），辦公室自己送到，不用使用者按「集合」；別台寫的經遠端 hook 轉回來（Write 寫的隨那次事件轉；用指令寫的，下一次提到傳話資料夾的工具呼叫、最晚那一輪結束時，會把信一起帶過來；同時有好幾個 hook 也不會重複送）。名單在 `~/.pixel-agents/agents.md`（別台由 watcher 從 `GET /agents` 抄一份）。VS Code 重開時還原、但還沒點開過的聊天分頁背後沒有在跑（ListAgents 列不到、SendMessage 送不到）：名單標「未開啟」，傳話給它時辦公室先把分頁打開、等它啟動（最多 30 秒）再送。別台寫的結論（Write／Edit）也會出現在這台的筆記本，並記下作者（`conclusions/.authors.json`），你的回覆就寄回給它。別台的 `remote-hook.py --watch`（hook 自己會啟動）每 5 秒替閒著的聊天室收信，用無頭 Claude 的 SendMessage 叫醒它。新版腳本：`GET /remote-hook.py`。「給：」只認第一行有字的那行（開頭是標題就看下一行），內文裡的「給：」不算；送不到的信存到 `~/.pixel-agents/send-failed/`，警告裡寫路徑；認不出寄件人時，收件人被告知先問使用者，不會叫它回信給「不知道是誰」 | `mailroom.ts`、`remoteOffice.ts`、`conclusionAuthors.ts`、`scripts/remote-hook.py` |
| Copilot 小機器人 | 家具（Tech 分類，可旋轉，放桌上）：Copilot 對話紀錄裡開始用工具超過 60 秒沒做完 → 紅燈閃（多半在等你同意，另跳一次警告）；這輪安靜超過 90 秒 → 黃燈（做完了或在等你，點過就熄）；還在寫紀錄 → 綠燈；沒事 → 暗。點機器人＝打開 Copilot | `copilotWatch.ts`、`copilotState.ts`、`officeState.withCopilot`、`assets/furniture/COPILOT` |
| Copilot hook | 擴充啟動時寫入 `~/.copilot/hooks/pixel-agents.json`（有設 `$COPILOT_HOME` 就放那裡）和 `~/.pixel-agents/hooks/copilot-hook.py`，內容沒變就不重寫。VS Code 的 Copilot 每次收到你的話、開始／結束工具、停下、要你同意時會叫它，它把事件記到 `~/.pixel-agents/copilot-events.jsonl`（超過 512 KB 就截短）。只記工具名稱、說明、指令前 200 字和待辦標題，不記檔案內容；永遠回 `{}`，不會擋住 Copilot。機器人的燈因此比只看對話紀錄快 | `copilotHooks.ts`、`copilotHookScript.ts`、`copilotWatch.withHookEvents` |
| 滑到機器人看它說什麼 | 滑鼠移到機器人上，它頭上冒一個對話泡泡，只寫一行（最多 40 字）：有待辦清單時「待辦 2/5：正在「…」」，否則「正在：…」它最後在做的事，再不然是它最後說的話的最後一行。泡泡開著時每半秒跟著 Copilot 更新；完整的話點機器人到 Copilot 看 | `copilotState.copilotSaid`、`office/copilotBubble.ts`、`CopilotBubble.tsx` |
| 要密碼時跳紅色驚嘆號 | Copilot 在終端機跑 `ssh`、`scp`、`sftp`、`sudo`、`su`、`passwd`、`rsync`、`ssh-add`、`kinit`、`docker login`、`mysql -p` 這類指令，4 秒後還沒跑完，或 Copilot 跑完它就停下來（把終端機交給你輸入密碼），機器人頭上就出現紅色「!」，並在畫面正中間跳一次對話框，按「到終端機輸入」切到 Copilot 的終端機。這時 Copilot 停下來不算中途停下，鴿子不會把它的話帶給 Claude；停在密碼提示的「!」最多掛 10 分鐘（你可能輸入完沒跟 Copilot 說）。走已經開好的 ssh 共用連線（有 `ControlPath`、沒有 `ControlMaster=yes`）、`BatchMode=yes`、`sudo -n` 的指令不會要密碼，不算。只看 Copilot hook 記下的指令來猜，不讀終端機輸出：用金鑰登入但跑超過 4 秒的也會跳，不在名單上的指令就算在等密碼也偵測不到 | `copilotState.copilotAsksSecret`、`renderer.ts`、`sprites/bubble-secret.json` |
| Copilot 停下來也有鴿子 | Copilot 做到一半停下來（問你問題、要你確認），沒寫回信箱，鴿子照樣把它最後說的話帶給等回覆的小人，小人自己判斷要不要提醒你，然後繼續等正式回報。只送給最新一張便利貼的作者，而且只限便利貼送出後 3 小時內，每次停下只送一次 | `copilotWindow.copilotStopped`、`copilotWatch.onStopped` |
| Copilot 對話太長就開新的 | 白板送出時，Copilot 目前的對話紀錄超過 300 KB（大約二十幾輪），就先開一段新對話再送；沒超過就照舊接在同一段對話裡。確認視窗會寫出這次是哪一種。原因：便利貼一直疊在同一段對話（約 40 輪、700 KB），某一輪畫工具確認框時把 VS Code 視窗記憶體撐爆，之後每次打開 Copilot 都會還原那段對話、再當一次 | `whiteboard.review`、`copilotWatch.copilotChatIsLong`、`COPILOT_CHAT_MAX_BYTES` |
| 右鍵頭像定義小人 | 在右邊那排頭像上按右鍵：「設計它的造型」直接打開角色設計器、選好它現在的角色；「換成別的角色」從角色清單挑；「改名字」換名牌（蓋過 `/rename` 的標題）；「寫角色說明」：滑到頭像時顯示，也會寫進 `~/.pixel-agents/agents.md`，別的聊天室找人討論時看得到。名字和說明存在 `~/.pixel-agents/agent-notes.json`，依 session 記 | `agentNotes.ts`、`PixelAgentsViewProvider.defineAgent`、`AgentCard.tsx`、新訊息 `defineAgent` / `agentNote` / `agentLookChanged` / `editCharacter` |
| 做完的紀錄只留 3 份 | 送出過的便利貼（`whiteboard/sent/`）和歸檔的結論（`conclusions/archive/`）只留最新 3 份，舊的自動刪。回信交出就刪 | `keepNewest.ts` |
| 修：打開辦公室視窗就當掉（OOM） | 曾經為了偵測密碼提示，去讀每個終端機指令的輸出（VS Code 的 shell integration `execution.read()`），VS Code 要把所有終端機輸出都轉給擴充，視窗記憶體被撐爆。已整個拿掉，改用上面的 Copilot hook | — |
| 會議桌只用來談 | 在會議桌的小人一開始用「傳話以外」的工具（讀檔、改檔、跑指令…）就回電腦前；只在想／寫回覆或用 SendMessage、ListAgents 時留在桌邊。正在工作的不會被叫去會議桌 | `officeState.leaveMeetingToWork`、`TALK_TOOLS` |
| 裝新版不用重新載入視窗 | `dist/extension.js` 只是載入器，本體在 `dist/impl.js`；載入器每 2 秒看 impl.js，裝了新版（檔案變了、停 3 秒）就收掉舊的、載入新的並接手原本的面板，只有辦公室面板重整，Claude Code 聊天室不受影響。遠端辦公室的固定 port 會重試到舊的放掉 | `extension.ts`、`main.ts`、`esbuild.js` |
| 桌上小東西微調 | 佈置模式選取桌上的小東西（放得上桌面的那種），方向鍵一次挪 1 像素，最多離開原格 7 像素（存成 `nudge`），連按算一步復原。桌子疊在牆上的那格也能放小東西 | `editorActions.nudgeFurniture`、`canPlaceFurniture`、`useEditorKeyboard` |
| 傳話時去會議桌 | 會議桌＝沒放電腦、周圍椅子最多的桌子，椅子算「件數」（一張雙人沙發算一件，客廳不會贏過會議室）。拖小人傳話或外送箱集合後，伺服器送 `agentsTalk {ids, waitFor}`，大家走到會議桌坐下；waitFor 裡每一位都「開始回覆又結束」才散會，最多 10 分鐘。沒有會議桌就不走 | `officeState.startTalk/updateTalks` |
| 佈置時右鍵拖畫面 | 編輯模式下選家具／放家具／拿著家具時，右鍵拖曳＝平移畫面；右鍵點一下（沒拖）照舊：放下手上的家具／取消放置。畫地板、牆、地毯、區域、橡皮擦時右鍵仍是擦除 | `OfficeCanvas.erasesOnRightClick` |
| 修：閒著坐位子流汗 | hook 模式下，JSONL 輪詢晚於 Stop hook 讀到最後的 tool_use 時不再把小人設回工作中；背景子代理的 toolStart 不讓主角變工作中 | `server/src/transcriptParser.ts`、`useExtensionMessages.ts` |
| 冒汗＋計時 | 名牌顯示這一輪工作多久（滿 1 分鐘起）；3 分鐘沒有任何工具開始或結束就冒汗，時間變色（等你核准、整合不算） | `officeState.updateWorkClocks`、`renderer.ts` |
| 書架上的書 | 滑鼠移到書上顯示記憶名稱，點書打開那個記憶檔 | `memoryShelf.ts` `bookAt` |
| 咖啡可旋轉 | 4 個方向（右上、右下、左上、左下） | `public/assets/furniture/COFFEE/` |
| 右鍵取消放置 | 版面編輯器拿著家具時按右鍵＝放下不放 | `OfficeCanvas.tsx` |
| hook 用完整 node 路徑 | 官方寫 `node "…claude-hook.js"`，PATH 沒有 node 的機器每個事件都失敗（node: not found），辦公室只能猜狀態。改成寫入找到的 node 完整路徑 | `claudeHookEntries.ts` `nodeCommand` |
| 跨機加入（預設關閉） | 見下方「跨機」 | `adapters/vscode/remoteOffice.ts` |

測試：伺服器端 1096、畫面端 473 全過（`npm run test:server`、`npm run test:webview`）。

## 安裝

1. VSCode `Ctrl+Shift+P` → **擴充功能: 從 VSIX 安裝...** → 選 `pixel-agents-jerica.vsix`（在這個資料夾的上一層）
2. `Ctrl+Shift+P` → **Developer: Reload Window**
3. 擴充功能清單找到 Pixel Agents → 齒輪 → 取消「自動更新」，不然官方版會蓋掉改版
4. 辦公室的 Settings 打開 **Instant Detection (Hooks)** 和 **Watch All Sessions**

每個人裝在自己的帳號底下，辦公室、設定、對話紀錄都各自獨立，互相看不到。

## 自己重新建置

```bash
cp -r <這個資料夾> ~/pixel-agents && cd ~/pixel-agents
# 需要 Node 22，裝在自己帳號底下（讀不到 jerica 家目錄裡的那份）
npm ci --ignore-scripts
npm run package
npx @vscode/vsce@3 package --no-dependencies --skip-license -o pixel-agents.vsix
```

## 跨機（選用，預設關閉）

讓自己其他電腦上的 Claude 聊天室出現在開發機的辦公室。只有 `~/.pixel-agents/remote-office.json` 存在且 `enabled: true` 才會啟用：

```json
{ "enabled": true, "host": "<開發機 IP>", "port": 9641, "token": "<自己產生的隨機字串>", "sessions": {} }
```

- 權限設 600。token 自己產生（例如 `python3 -c "import secrets;print(secrets.token_hex(24))"`），**不要用別人的**。
- port 9641 jerica 已經在用了，同事請換一個沒人用的 port。
- 遠端電腦要裝一支 python3 小程式 `scripts/remote-hook.py`（放到遠端的 `~/.pixel-agents/remote-hook.py`），只轉送白名單 `~/.pixel-agents/remote-sessions` 裡的聊天室。遠端的 `~/.claude/settings.json` 要把它掛在 SessionStart、Stop、PermissionRequest、Notification、PreToolUse、PostToolUse、PostToolUseFailure、PreCompact、**UserPromptSubmit**。
- `python remote-hook.py --install`：用跑它的那個 Python 把 hook 掛進 `~/.claude/settings.json`（先備份成 `settings.json.pixel-agents-remote.bak`，重跑不會重複），再試連辦公室。
- Windows 也能用（本機跑的 VS Code Claude）：要先裝 Python。白名單寫一行 `*`＝這台所有聊天室都加入。
- 收到的狀態會包含檔名和指令內容，只連自己的電腦。

### 跨機討論

- **遠端 → 這台**：遠端小人照樣寫自己的 `~/.pixel-agents/outbox/<主題>.md`（第一行 `給：名字`）。這次 Write 隨 PostToolUse 轉過來（用 Bash 之類的指令寫的，隨下一次提到 outbox/send 資料夾的工具呼叫、最晚隨那一輪結束（Stop）帶過來，放在事件的 `pixel_letters`），放進這台的外送箱，第一行加上 `從：<session>` 標明是誰寫的；遠端那份轉送成功就刪掉。
- **這台 → 遠端**：給遠端小人的訊息（集合、傳話、會議桌、交鴿子信）存在這台的 `~/.pixel-agents/remote-mail.json`，每個 session 最多 20 則。遠端程式在兩個時機用 `GET /mail?session=…` 拿信，拿完就從信箱刪掉：
  - 它做完一輪時（Stop）：用 `decision: block` 讓它接著讀信、接著做。
  - 你在那台送出任何一句話時（UserPromptSubmit）：信附在那句話上。
  閒著的遠端小人要你去那台說一句話（例如「看信」）才會收到。
- **回話**：雙方看不到對方機器上的對話紀錄，所以會議桌的訊息會教它們寫外送箱回話，重點要寫進信裡。每一輪都要你按「集合」才轉交，不會自己聊不停。

## 已知限制

- Claude 聊天面板開的對話：點小人可以切過去，但不能從辦公室直接送出訊息或中止，只能放進輸入框。
- 名牌標題只讀對話紀錄最後 256 KB；很久以前 `/rename` 過、之後聊很多的話，會顯示 Claude 自動產生的標題。
- 記憶書架只在 agent「明確」讀寫記憶檔時觸發；每次開聊天室時自動載入的 MEMORY.md 不算。
- 喝咖啡要靠 PreCompact hook：裝新版後重新載入視窗，擴充會自動把它加進 `~/.claude/settings.json`；遠端電腦要自己在設定裡加。
- Copilot 的事件紀錄（`copilot-events.jsonl`）所有 Copilot 對話共用一份：同時開兩個 VS Code 視窗、兩邊都在用 Copilot 時，機器人的燈號可能混到另一個對話的狀態。
- 用了 Copilot hook 之後，VS Code 的 Copilot 每個事件都會跑一次 `python3`；沒有 python3 的機器 hook 會失敗，機器人退回只看對話紀錄。
- 官方之後的更新不會自動帶進來，要手動把改動套到新版上。
