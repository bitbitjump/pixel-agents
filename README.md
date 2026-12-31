> [!NOTE]
> **這是個人改良版，不是原專案。** Pixel Agents 由 [pablodelucca](https://github.com/pablodelucca) 與 [pixel-agents-hq](https://github.com/pixel-agents-hq/pixel-agents) 開發，以 MIT 授權釋出；原作者的著作權與授權都保留不變。我只是 fork 下來自己用，加了一些功能，改了哪些都寫在 [JERICA-FORK.md](JERICA-FORK.md)（在 `jerica` 分支）。這個 fork 跟原作者沒有關係，也不是官方版本：要裝正式版請到[原專案](https://github.com/pixel-agents-hq/pixel-agents)，有問題也請不要拿這裡的改動去打擾原作者。
>
> **This is a personal fork, not the original project.** Pixel Agents is made by [pablodelucca](https://github.com/pablodelucca) / [pixel-agents-hq](https://github.com/pixel-agents-hq/pixel-agents) under the MIT license; all credit and copyright belong to them. I only added features for my own use (listed in [JERICA-FORK.md](JERICA-FORK.md), `jerica` branch). It is not affiliated with or endorsed by the original authors. For the official version, use the [original repository](https://github.com/pixel-agents-hq/pixel-agents).

## 這個 fork 新增的功能

> English summary: agents now behave more like office workers (they walk to bookshelves, phones, coffee and meeting tables depending on what they are doing), new interactive furniture connects Claude Code chats with each other and with GitHub Copilot (a Copilot bot shows its state, last words and password prompts through Copilot hooks; replies are handed over automatically), right-clicking an agent card renames or restyles it, and a few layout-editor and bug fixes. Details in [JERICA-FORK.md](JERICA-FORK.md).

**小人更像在上班**
- **工作才坐電腦**：閒著會起身閒晃、去沙發休息；開始工作就回到有電腦的位子，電腦都被佔了就跟正在休息的換位子。
- **冒汗與計時**：名牌顯示這一輪做了多久；卡住太久沒動靜就冒汗。
- **記憶書架**：小人讀寫自己的記憶檔時走到書架前翻書。滑鼠移到書上看記憶名稱，點書打開那個檔。
- **紅色電話**：要你核准權限或回答問題時，小人走去接電話，電話會響。
- **正式機安全帽**：指令碰到你設定的正式機位址時，小人戴紅色安全帽。
- **喝咖啡**：對話在整理（compact）時，小人去咖啡旁休息。
- **超過 5 天沒用的聊天室自動離開**：辦公室每小時檢查一次，5 天沒動靜的小人離開辦公室，它的 Claude 聊天分頁也會關掉（對話還在，之後可以接著聊；再有動靜會回來）。別台電腦的一樣，但分頁關不到。按卡片 × 關掉的也一樣：切換畫面、重開都不會自己跑回來，你在那個聊天室再打字它就馬上回來（不用等）。想看別台有哪些聊天室登記在這台、多久沒動，點桌上的訪客登記簿（Misc 的「Guest Book」，一個登記一行簽名），或用命令「Pixel Agents: 遠端登記」；從那裡可以移掉，也可以登記別台開著、還沒加入的聊天室（不用去那台改白名單）；別台的按 × 會連登記一起刪。
- **牆上的日曆＝排程**：Wall 分類的「Wall Calendar」掛在牆上，接排程小工具（`tools/schedule-bot/`）。點它可以看今天的報告（含等你決定的問題）、看排程甘特圖（在 VS Code 面板裡）、「現在更新」（開一個看得到進度的終端跑）、下載 xlsx。紅點＝有問題等你決定，或有固定工作沒跑、失敗了；黃點＝正在更新。任何定時跑的工作（cron、聊天室的排程）都可以寫一個 `~/.pixel-agents/routines/<名字>.json` 報到，日曆的選單會列出每個固定工作的最後結果，點了看報告；過了時間兩小時還沒跑完、或失敗，日曆就亮紅點（還在跑的不算）。設定放自己的 `~/.pixel-agents/schedule.json`（不進 repo），還沒設定時點它會告訴你怎麼寫。
- **名牌顯示對話標題**：在聊天室打 `/rename` 就會改名牌。右邊那排頭像左邊也列出每隻的名字。

**小人之間、跟 Copilot 傳話**
- **放在一起＝傳話**：把一隻小人拖到另一隻旁邊（正在工作、坐在桌後的，直接放到它身上也算），輸入要說的話（跳出來的選單裡直接打字按 Enter 也行），對方會收到；兩隻一起走到會議桌。拖著的時候，放下會碰到的那隻會先亮外框；選單標題寫出雙方的用途（卡片右鍵寫的備註，沒寫就是專案），拖反了選「對調方向」，拖錯人選「換一個對象」。收到的聊天室若覺得這件事不是它負責的，會轉交給負責的聊天室並告訴你（規則寫在 `~/.claude/CLAUDE.md`）。
- **會議桌**：把小人拖到會議桌入座；點會議桌輸入一句話，同桌的每一位都會收到。
- **外送箱（信件盒）**：小人想找別人討論時寫一封信，你點「查看」確認後按「集合」，被點名的小人走到會議桌開會。
- **白板 → Copilot**：小人把要交給 GitHub Copilot 的操作寫在白板上，你按送出才會執行。
- **窗戶與鴿子**：Copilot 做完後，白鴿帶著回信停在窗台，等回覆的小人走去接，自己把信拿走，不用你轉交。Copilot 做到一半停下來沒寫回信，鴿子也會把它最後說的話帶過去。接到鴿子的聊天室一定會跟你講結論，不會讀完就安靜結束。用指令寫的便利貼（檔名加引號也一樣）也認得出是誰寫的，鴿子會送到它手上，不會留在窗台等你點。
- **Copilot 小機器人**：燈號顯示 Copilot 在做事、做完或卡住等你同意；滑過去它頭上冒對話泡泡，即時寫它正在做什麼、待辦做到第幾項；跑 ssh、scp、sudo 這類要密碼的指令時頭上冒紅色驚嘆號。靠 Copilot 的 hook（`~/.copilot/hooks/`）即時知道它在做什麼，不讀終端機輸出。
- **Copilot 對話太長自動換新的**：白板送出時，目前的 Copilot 對話已經很長就先開新對話，避免對話一直變長、最後撐爆 VS Code 視窗。
- **筆記本**：放在桌上，點它看旁邊小人最後的回覆；放在會議桌上就看這場會議的紀錄。

**操作**
- **點小人切到它的聊天室**。
- **右鍵頭像定義小人**：在右邊那排頭像按右鍵，可以直接進角色設計、換角色、改名字、寫角色說明。
- **抓起小人亂甩**：工作中的小人被拖離電腦，可以選擇中止它。
- **移動畫面**：右鍵拖曳（佈置模式也可以）、方向鍵移動。
- **可旋轉的家具**：咖啡、筆記本、信件盒都能旋轉。
- VS Code 重開後還沒點開的聊天室：辦公室名單標「未開啟」，傳話給它時會先幫它打開再送。
- **跨機（預設關閉）**：其他電腦上的 Claude 聊天室也能出現在同一個辦公室。Linux、macOS、Windows 都可以；遠端只需要 python3，`remote-hook.py --install` 會自己掛好 hook。別台寫進傳話資料夾的信，用寫檔工具或指令寫都會送到。

**修正**
- hook 改用完整的 node 路徑：PATH 裡沒有 node 的機器，原本每個事件都會失敗。
- 修正小人明明閒著卻坐在位子上流汗。
- 修正沙發前有茶几時，沙發被當成辦公座位、閒著的小人都不坐。
- 做完的紀錄（送出的便利貼、歸檔的結論）只留最新 3 份。
- 會議桌筆記本：看過、沒有回覆在等的結論放一天自動歸檔（你回覆過的，從回覆那刻重新算一天，讓它們有時間重新討論）；清單最上面「清掉看過的」一次收走，每份右邊可歸檔或刪掉，已歸檔的 3 份直接列在下面，點了就能看內容、放回桌上，也能刪（含全部刪掉）。

<h1 align="center">
  <a href="https://github.com/pixel-agents-hq/pixel-agents/discussions">
    <img src="webview-ui/public/banner.png" alt="Pixel Agents" width="728">
  </a>
</h1>
<div align="center">

[![version](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fpablodelucca%2F3cd28398fa4a2c0a636e1d51d41aee39%2Fraw%2Fversion.json)](https://github.com/pixel-agents-hq/pixel-agents/releases)
[![marketplaces](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fpablodelucca%2F3cd28398fa4a2c0a636e1d51d41aee39%2Fraw%2Finstalls.json)](https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents)
[![npm downloads](https://img.shields.io/endpoint?url=https%3A%2F%2Fgist.githubusercontent.com%2Fpablodelucca%2F3cd28398fa4a2c0a636e1d51d41aee39%2Fraw%2Fnpm-downloads.json)](https://www.npmjs.com/package/pixel-agents)
[![stars](https://img.shields.io/github/stars/pixel-agents-hq/pixel-agents?logo=github&color=0183ff&style=flat)](https://github.com/pixel-agents-hq/pixel-agents/stargazers)
[![license](https://img.shields.io/github/license/pixel-agents-hq/pixel-agents?color=0183ff&style=flat)](https://github.com/pixel-agents-hq/pixel-agents/blob/main/LICENSE)
[![discord](https://img.shields.io/badge/Discord-Join-5865F2?logo=discord&logoColor=white&style=flat)](https://discord.gg/Yk7jXebv9H)

</div>

<div align="center">
<a href="https://pixel-agents.com">🌐 Website</a> • <a href="https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents">🛒 VS Code</a> • <a href="https://open-vsx.org/extension/pablodelucca/pixel-agents">🛒 Open VSX</a> • <a href="https://www.npmjs.com/package/pixel-agents">📦 npm</a> • <a href="https://discord.gg/Yk7jXebv9H">👾 Discord</a> • <a href="CONTRIBUTING.md">🤝 Contributing</a> • <a href="CHANGELOG.md">📋 Changelog</a>
</div>

<br/>

Pixel Agents turns the AI coding agents running in your terminals into animated pixel-art characters working in a tiny office. They walk to their desks, sit down, type when they're editing files, read when they're searching, and flag you visually when they're stuck waiting for input. The office is also where you run them: launch an agent into a project, pick its character, and see how much context it has left.

It ships in two forms from the same codebase:

- **Standalone CLI** — `npx pixel-agents` starts a local server and serves the same office as a browser app, useful for tmux, remote, and non-VS Code workflows.
- **VS Code extension** — [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents) and [Open VSX](https://open-vsx.org/extension/pablodelucca/pixel-agents). Agents launch into VS Code terminals; characters render in the panel area.

Claude Code is supported today; Codex, Gemini, Cursor, and others are on the roadmap. Want to add support for your favourite CLI? Join our [Discord](https://discord.gg/Yk7jXebv9H) and let us know!

![Pixel Agents screenshot](webview-ui/public/office.png)

## Features

- **One agent, one character** — every agent terminal gets its own animated character
- **Live activity tracking** — characters animate based on what the agent is actually doing (writing, reading, running commands). Sub-agents and teammates show up as their own characters
- **Notifications** — speech bubbles, plus optional chimes, when an agent needs input or permission or finishes its turn
- **Office layout editor** — design your office with floors, walls, furniture, and named Areas; layouts are saved across windows, export as JSON, and take external asset packs
- **Your own team** — design your agents: a wardrobe of bodies, hair, clothes and accessories, colour pickers, a pixel editor, and custom items. The pixel art is based on the amazing work of [JIK-A-4, Metro City](https://jik-a-4.itch.io/metrocity-free-topdown-character-pack).
- **In the browser and on your phone** — the standalone office launches agents into an embedded terminal. On a phone, via Tailscale, it can become an app with the office and the terminal a swipe apart
- **Recent conversations** — past sessions listed per Directory, resumed with one click as the character they had
- **Usage and context bars** — health bars for your plan limits, and one on every agent for the context it has left
- **Office radio** — procedural 8-bit background music with moods and shareable song codes

<p align="center">
  <img src="webview-ui/public/characters.png" alt="Pixel Agents characters" width="600" style="image-rendering: pixelated;">
</p>

## Requirements

- [Claude Code CLI](https://docs.anthropic.com/en/docs/claude-code) installed and configured
- **VS Code extension:** VS Code 1.105.0 or later
- **Standalone CLI:** Node.js 20 or later
- Windows, Linux, or macOS

## Getting Started

The VS Code extension and the standalone CLI can run side by side: both share the office layout but keep separate agents and settings.

### VS Code extension

1. Install Pixel Agents from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=pablodelucca.pixel-agents) or [Open VSX](https://open-vsx.org/extension/pablodelucca/pixel-agents).
2. Open the **Pixel Agents** panel beside the terminal.
3. Click **+** (bottom left) to open its drawer of **Directories**, then click one to launch Claude Code in it. The drawer is empty at first: turn on **Settings → Show Workspace Folders**, or add a folder with **+ Directory** (see [Directories](#directories) below).

To use Claude with `--dangerously-skip-permissions`, turn on **Settings → Skip Permissions**. It stays on for every agent launched from that host until you turn it off. Only use this when you accept the security implications.

Pixel Agents also detects Claude sessions started outside the extension. Turn on **Settings → Watch All Sessions** to include sessions from other workspaces.

### Standalone CLI

Run Pixel Agents from anywhere:

```bash
npx pixel-agents
```

The CLI prints a local URL. Click **+** to open the drawer of Directories: add one with **+ Directory**, or turn on **Settings → Show Start Directory** to list the folder you started in. Pick a Directory to launch Claude Code in the browser's embedded terminal (on a phone, tap the **+** card). Sessions started in your own terminal show up too. To install globally:

```bash
npm install --global pixel-agents
pixel-agents
```

Use a fixed address or port when needed:

```bash
pixel-agents --port 3100
pixel-agents --host 127.0.0.1 --port 3100
pixel-agents --no-terminal
pixel-agents --help
```

The printed URL carries a `?token=`. Without it you can watch the office in a sort of read-only mode: no agents can be launched, terminals are not shown, and layout and settings cannot be edited. The token is kept in `~/.pixel-agents/standalone-token`, so a bookmark keeps working if you also fix `--port`. Treat the URL as a secret: whoever holds it can do all of the above.

### On your phone, via Tailscale

1. Install [Tailscale](https://tailscale.com/download) on the computer running Pixel Agents and on your phone, both signed in to the same tailnet.
2. Start the server on a fixed port, allowing the computer's tailnet name:

   ```bash
   pixel-agents --port 3100 --allowed-host my-computer.my-tailnet.ts.net
   ```

3. Serve it to your tailnet over HTTPS:

   ```bash
   tailscale serve --bg 3100
   ```

4. On your phone, open `https://my-computer.my-tailnet.ts.net/?token=…` (the `?token=` from the URL the CLI printed) and add it to the home screen. The fixed port keeps that shortcut working across restarts.

Only devices on your tailnet can reach it.

## Customizing the Office

### Layout

Click **Layout** to edit the office: paint floors, walls and carpets, place and recolour furniture, add pets you can click on, and paint named **Areas** that a Directory's agents prefer to sit in. Layouts can be exported and imported as JSON.

### Office assets

Use **Settings → Add Asset Directory** to load external characters, pets, and furniture. See [docs/external-assets.md](docs/external-assets.md) for furniture directory structure and manifest details. The visual asset manager at `scripts/asset-manager.html` helps create furniture manifests.

### Directories

A Directory is a folder you launch agents into. Click **+** to open the drawer, then **+ Directory** to add one: a name, a path (suggested from your past Claude Code sessions), and optionally the Areas its agents should sit in and the characters they wear by default. The pencil on a row you added edits or deletes it; on a phone, long-press the row.

Your workspace folders (VS Code) or the directory the CLI started in (standalone) are listed too once you turn on **Settings → Show Workspace Folders** or **Show Start Directory**.

### Characters

Open the roster from the arrow beside **+** and press a character's pencil (or **+ New**) to open the **Characters** view. Dress a character from the wardrobe tabs, recolour any piece, and touch up pixels in the editor; a piece you redraw can be saved as a custom item for the rest of the cast. Nothing changes in the office until you press **Save**. Characters export as a PNG or a config file, and the whole roster as a zip.

Picking a character in the roster and then a Directory launches an agent as that character. In a Directory's settings you can also list its default characters, so its agents are recognisable at a glance.

## Where This Is Going

The vision is to play a game and build a product. Two goals follow from it: to build a familiar, intuitive interface for running and orchestrating a lot of agents; and to make the hours you spend doing it feel less like administration and more like play.

Three things get there, and they are happening in parallel, not in sequence:

- **Actually a game.** Scores for whatever you care about. Furniture that _does_ things. Offices you open like save files, one per project.
- **Expand the orchestration frontier.** Embedded orchestration. Form a team by dragging a box around them. Hand work between agents. Point them at a board and let them pick up tasks themselves.
- **Everywhere, with everything.** Today it's Claude Code in VS Code or the browser. It should be whatever agent you run, wherever you work. A new CLI is a subdirectory, not a rewrite — this is where help is most useful right now.

Most of this is still ahead. See [Issues](https://github.com/pixel-agents-hq/pixel-agents/issues) and [Discussions](https://github.com/pixel-agents-hq/pixel-agents/discussions) for what's open, and [CONTRIBUTING.md](CONTRIBUTING.md) to jump in.

## How It Works

Pixel Agents uses two Claude Code detection paths:

- **Hooks mode** (default) — a hook script receives Claude events such as `SessionStart`, `PreToolUse`, `PermissionRequest`, and `Stop`. It discovers active Pixel Agents servers and sends authenticated events to each one.
- **Heuristic mode** (fallback) — when hooks are unavailable, the runtime infers agent status by scanning Claude's JSONL session transcripts under `~/.claude/projects/`. Transcripts are also read in hooks mode for details not present in an event.

Pixel Agents does not modify Claude Code. Its hook configuration and persistent data live under `~/.claude/` and `~/.pixel-agents/` respectively. The usage bars are opt-in (**Settings → Usage Bars**): Claude Code reports plan limits only to its status line, so turning them on wraps your `statusLine` command in `~/.claude/settings.json` (yours keeps running unchanged), and turning them off restores it.

## Development

To build from source, run the tests, or add support for another agent CLI, see [CONTRIBUTING.md](CONTRIBUTING.md). It covers setup, the project structure, how an event reaches the office, the asset format, and the hosted test reports. The end-to-end suite is described in [e2e/README.md](e2e/README.md).

## Troubleshooting

- **Standalone will not start:** verify Node.js 20+, omit `--port` to choose a free port, or select another fixed port.
- **An agent is missing:** confirm **Settings → Instant Detection (Hooks)** is on and that the session belongs to the current workspace. Enable **Watch All Sessions** if needed.
- **The UI looks disconnected:** open **Settings → Debug View** to inspect the server connection, transcript path, and latest agent data.
- **Extension and standalone are both running:** this is supported. Current versions create separate files under `~/.pixel-agents/servers/`; stopping one does not remove the other.

Still stuck? Ask in [Discord](https://discord.gg/Yk7jXebv9H) or open an [issue](https://github.com/pixel-agents-hq/pixel-agents/issues).

## Community & Contributing

Join the [Discord](https://discord.gg/Yk7jXebv9H) to chat with other users and follow development. Use [Issues](https://github.com/pixel-agents-hq/pixel-agents/issues) to report bugs or request features, and [Discussions](https://github.com/pixel-agents-hq/pixel-agents/discussions) for questions and ideas.

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request and read our [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

## Supporting the Project

<a href="https://github.com/sponsors/pablodelucca">
  <img src="https://img.shields.io/badge/Sponsor-GitHub-ea4aaa?logo=github" alt="GitHub Sponsors">
</a>
<a href="https://ko-fi.com/pablodelucca">
  <img src="https://img.shields.io/badge/Support-Ko--fi-ff5e5b?logo=ko-fi" alt="Ko-fi">
</a>

## Star History

<a href="https://www.star-history.com/?repos=pixel-agents-hq%2Fpixel-agents&type=date&legend=bottom-right">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=pixel-agents-hq/pixel-agents&type=date&theme=dark&legend=bottom-right&sealed_token=Vn3YGMuZ_HFZAf56zIUQGCBJDYtDq38sOReKlcxWklxR_ilwVLynb7CPraf5uPhnAU7fwHXXoO88tzLkq9tpEYIExl4N8tcXOmu0ehAXPu5DdXNwjixYsxb00LSfeJ25f_jLkcZcTpRKLKYOb9p4_dR1jjAyrWDs7aicdbqejaDtLcVyj-oSoKkBfrS5" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=pixel-agents-hq/pixel-agents&type=date&legend=bottom-right&sealed_token=Vn3YGMuZ_HFZAf56zIUQGCBJDYtDq38sOReKlcxWklxR_ilwVLynb7CPraf5uPhnAU7fwHXXoO88tzLkq9tpEYIExl4N8tcXOmu0ehAXPu5DdXNwjixYsxb00LSfeJ25f_jLkcZcTpRKLKYOb9p4_dR1jjAyrWDs7aicdbqejaDtLcVyj-oSoKkBfrS5" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=pixel-agents-hq/pixel-agents&type=date&legend=bottom-right&sealed_token=Vn3YGMuZ_HFZAf56zIUQGCBJDYtDq38sOReKlcxWklxR_ilwVLynb7CPraf5uPhnAU7fwHXXoO88tzLkq9tpEYIExl4N8tcXOmu0ehAXPu5DdXNwjixYsxb00LSfeJ25f_jLkcZcTpRKLKYOb9p4_dR1jjAyrWDs7aicdbqejaDtLcVyj-oSoKkBfrS5" />
 </picture>
</a>

## License

Pixel Agents is available under the [MIT License](LICENSE).
