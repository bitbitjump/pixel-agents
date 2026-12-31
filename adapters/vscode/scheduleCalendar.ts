import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import {
  PIXEL_AGENTS_DIR,
  SCHEDULE_CONFIG_FILE,
  SCHEDULE_DEFAULT_DIR,
  SCHEDULE_HTML_FILE,
  SCHEDULE_PENDING_FILE,
  SCHEDULE_POLL_MS,
  SCHEDULE_REPORTS_DIR,
  SCHEDULE_RUN_STALE_MS,
  SCHEDULE_STATUS_FILE,
  SCHEDULE_TERMINAL_NAME,
} from './constants.js';
import type { Notebook } from './notebook.js';
import { lateRoutines, readRoutines, type Routine, routineText } from './routines.js';

/** ~/.pixel-agents/schedule.json: the user's own setup (never in the repo). */
export interface ScheduleConfig {
  /** What "update now" runs (the cron job's own script). */
  command?: string;
  /** Where the schedule tool writes status.json, pending.json, reports/, schedule.html. */
  dataDir?: string;
  /** The spreadsheet it keeps, offered for download. */
  xlsx?: string;
}

export interface PendingQuestion {
  id?: string;
  question: string;
  item?: string;
}

export interface ScheduleState {
  pending: PendingQuestion[];
  running: boolean;
  lastRun?: number;
  ok?: boolean;
  error?: string;
}

/**
 * The wall calendar: the door to the user's schedule tool (tools/schedule-bot).
 * The office and the tool only share files: the tool writes its state into its
 * data folder, the calendar reads it (a red dot while questions wait, an amber
 * one while an update runs) and, on a click, offers the day's report, the
 * chart, an update in a terminal the user can watch, and the spreadsheet.
 */
export class ScheduleCalendar {
  private timer: ReturnType<typeof setInterval> | null = null;
  private sentKey = '';

  constructor(
    private readonly store: AgentStateStore,
    private readonly notebook: Notebook,
  ) {}

  start(): void {
    this.refresh(true);
    this.timer = setInterval(() => this.refresh(), SCHEDULE_POLL_MS);
  }

  dispose(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  refresh(force = false): void {
    const config = readScheduleConfig();
    const state = config ? readScheduleState(dataDirOf(config)) : { pending: [], running: false };
    const late = lateRoutines(readRoutines()).length;
    const key = `${state.pending.length}:${state.running}:${late}`;
    if (key === this.sentKey && !force) return;
    this.sentKey = key;
    this.store.broadcast({
      type: 'scheduleState',
      pending: state.pending.length,
      running: state.running,
      late,
    });
  }

  async open(): Promise<void> {
    const config = readScheduleConfig();
    const routines = readRoutines();
    type Item = vscode.QuickPickItem & { run: () => Promise<void> | void };
    const routineItems: Item[] = routines.length
      ? [
          { label: '固定工作', kind: vscode.QuickPickItemKind.Separator, run: () => {} },
          ...routines.map((r) => ({
            label: `${routineIcon(r)} ${r.name}`,
            description: routineText(r),
            run: () => this.showRoutine(r),
          })),
        ]
      : [];
    if (!config) {
      if (!routineItems.length) {
        await this.notebook.show('排程日曆', setupHelp());
        return;
      }
      const pick = await vscode.window.showQuickPick(routineItems, { title: '排程日曆' });
      await pick?.run();
      this.refresh();
      return;
    }
    const dir = dataDirOf(config);
    const state = readScheduleState(dir);
    const report = newestReport(dir);
    const items: Item[] = [
      {
        label: '看今天的報告',
        description: report
          ? `${path.basename(report, '.md')}${state.pending.length ? `，${state.pending.length} 個問題等你決定` : ''}`
          : '還沒有報告',
        run: () => this.showReport(report, state),
      },
      {
        label: '看排程',
        description: fs.existsSync(path.join(dir, SCHEDULE_HTML_FILE)) ? '甘特圖' : '還沒產生',
        run: () => showChart(dir),
      },
      {
        label: '現在更新',
        description: state.running ? '正在更新中' : lastRunText(state),
        run: () => runNow(config, state),
      },
    ];
    if (config.xlsx)
      items.push({
        label: '下載 xlsx',
        description: path.basename(config.xlsx),
        run: () => downloadXlsx(config.xlsx!),
      });
    items.push(...routineItems);
    const pick = await vscode.window.showQuickPick(items, { title: '排程日曆' });
    await pick?.run();
    this.refresh();
  }

  private async showRoutine(r: Routine): Promise<void> {
    let text = `# ${r.name}\n\n${routineText(r)}\n`;
    if (r.report) {
      try {
        text += `\n---\n\n${fs.readFileSync(r.report, 'utf8').trim()}\n`;
      } catch {
        text += `\n_找不到報告：${r.report}_\n`;
      }
    }
    await this.notebook.show(r.name, text);
  }

  private async showReport(report: string | null, state: ScheduleState): Promise<void> {
    let text = report ? fs.readFileSync(report, 'utf8').trim() : '_還沒有報告。_';
    if (state.pending.length) {
      const lines = state.pending.map((q) => `- ${q.item ? `**${q.item}**：` : ''}${q.question}`);
      text += `\n\n---\n\n## 等你決定的問題（${state.pending.length}）\n\n${lines.join('\n')}`;
    }
    await this.notebook.show('排程報告', text + '\n');
  }
}

export function scheduleConfigPath(): string {
  return path.join(os.homedir(), PIXEL_AGENTS_DIR, SCHEDULE_CONFIG_FILE);
}

export function readScheduleConfig(): ScheduleConfig | null {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(scheduleConfigPath(), 'utf8'));
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const c = raw as Record<string, unknown>;
    const str = (v: unknown) =>
      typeof v === 'string' && v.trim() ? expandHome(v.trim()) : undefined;
    return { command: str(c.command), dataDir: str(c.dataDir), xlsx: str(c.xlsx) };
  } catch {
    return null;
  }
}

export function dataDirOf(config: ScheduleConfig): string {
  return config.dataDir ?? path.join(os.homedir(), PIXEL_AGENTS_DIR, SCHEDULE_DEFAULT_DIR);
}

/** What the schedule tool last wrote: questions waiting, and whether it is running now. */
export function readScheduleState(dir: string, now = Date.now()): ScheduleState {
  const json = (name: string): unknown => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      return undefined;
    }
  };
  const pendingRaw = json(SCHEDULE_PENDING_FILE);
  const pending = Array.isArray(pendingRaw)
    ? pendingRaw.filter(
        (q): q is PendingQuestion =>
          !!q && typeof q === 'object' && typeof (q as PendingQuestion).question === 'string',
      )
    : [];
  const s = json(SCHEDULE_STATUS_FILE) as Record<string, unknown> | undefined;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
  const startedAt = num(s?.startedAt);
  // A run that died never wrote running: false
  const running =
    s?.running === true && (startedAt === undefined || now - startedAt < SCHEDULE_RUN_STALE_MS);
  return {
    pending,
    running,
    lastRun: num(s?.lastRun),
    ok: typeof s?.ok === 'boolean' ? s.ok : undefined,
    error: typeof s?.error === 'string' ? s.error : undefined,
  };
}

/** Today's report, else the newest one. */
export function newestReport(dir: string): string | null {
  try {
    const names = fs
      .readdirSync(path.join(dir, SCHEDULE_REPORTS_DIR))
      .filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n))
      .sort();
    const last = names[names.length - 1];
    return last ? path.join(dir, SCHEDULE_REPORTS_DIR, last) : null;
  } catch {
    return null;
  }
}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

function routineIcon(r: Routine): string {
  return r.state === 'missed' || r.state === 'failed'
    ? '$(error)'
    : r.state === 'running'
      ? '$(sync~spin)'
      : '$(check)';
}

function lastRunText(state: ScheduleState): string {
  if (state.lastRun === undefined) return '在終端機跑一次';
  const when = new Date(state.lastRun).toLocaleString('zh-TW', { hour12: false });
  return `上次 ${when}${state.ok === false ? `，失敗：${state.error ?? '看終端機'}` : ''}`;
}

function showChart(dir: string): void {
  const file = path.join(dir, SCHEDULE_HTML_FILE);
  let html: string;
  try {
    html = fs.readFileSync(file, 'utf8');
  } catch {
    void vscode.window.showInformationMessage('還沒有排程圖：先「現在更新」跑一次。');
    return;
  }
  const panel = vscode.window.createWebviewPanel(
    'pixelAgents.schedule',
    '排程',
    vscode.ViewColumn.Active,
    {
      enableScripts: false,
    },
  );
  panel.webview.html = html;
}

async function runNow(config: ScheduleConfig, state: ScheduleState): Promise<void> {
  if (!config.command) {
    void vscode.window.showWarningMessage(
      `${scheduleConfigPath()} 沒有寫 "command"（要跑的指令）。`,
    );
    return;
  }
  const existing = vscode.window.terminals.find((t) => t.name === SCHEDULE_TERMINAL_NAME);
  if (state.running) {
    existing?.show();
    void vscode.window.showInformationMessage('排程正在更新中，跑完日曆上的黃點會消失。');
    return;
  }
  const terminal = existing ?? vscode.window.createTerminal({ name: SCHEDULE_TERMINAL_NAME });
  terminal.show();
  terminal.sendText(shellQuote(config.command));
}

async function downloadXlsx(xlsx: string): Promise<void> {
  if (!fs.existsSync(xlsx)) {
    void vscode.window.showWarningMessage(`找不到 ${xlsx}：先「現在更新」跑一次。`);
    return;
  }
  // Over Remote, the dialog's "Show Local" saves it on the user's own computer
  const target = await vscode.window.showSaveDialog({
    title: '把排程表存到…（遠端時按「顯示本機」存到自己的電腦）',
    defaultUri: vscode.Uri.file(path.join(os.homedir(), path.basename(xlsx))),
    filters: { Excel: ['xlsx'] },
  });
  if (!target) return;
  await vscode.workspace.fs.copy(vscode.Uri.file(xlsx), target, { overwrite: true });
  void vscode.window.showInformationMessage(`已存到 ${target.fsPath}`);
}

/** A command line from the setup: a path with spaces still runs as one. */
export function shellQuote(command: string): string {
  return fs.existsSync(command) ? `'${command.replace(/'/g, `'\\''`)}'` : command;
}

function setupHelp(): string {
  return `# 排程日曆

這個日曆接的是排程小工具（repo 裡的 \`tools/schedule-bot/\`）。還沒設定：建立 \`${scheduleConfigPath()}\`：

\`\`\`json
{
  "command": "~/schedule-bot/daily.sh",
  "dataDir": "~/.pixel-agents/schedule",
  "xlsx": "~/schedule-bot/Schedule.xlsx"
}
\`\`\`

- \`command\`：「現在更新」要跑的指令（跟每天的 cron 同一支）。
- \`dataDir\`：小工具寫 \`status.json\`、\`pending.json\`、\`reports/\`、\`schedule.html\` 的地方，沒寫就是 \`~/.pixel-agents/schedule\`。
- \`xlsx\`：要下載的排程表（可省略）。

設好之後，日曆上紅點＝有問題等你決定（或固定工作沒跑、失敗），黃點＝正在更新。

固定工作：任何定時跑的東西都可以寫 \`~/.pixel-agents/routines/<名字>.json\`（\`{"name","at":"HH:MM","days":"daily|weekdays","startedAt","lastRun","ok","error","report"}\`，時間用毫秒），過了時間兩小時還沒跑完、或失敗，日曆就亮紅點。
`;
}
