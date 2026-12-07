import * as vscode from 'vscode';

import type { AgentStateStore } from '../../server/src/agentStateStore.js';
import { lastReply } from '../../server/src/lastReply.js';
import { NOTEBOOK_SCHEME } from './constants.js';

/**
 * The notebooks on the desks: a click shows what the agents beside one last
 * said (their replies since the user's last prompt), read from their
 * transcripts, as a read-only Markdown preview. The one on the meeting table
 * shows the meeting's: the agents at it, or the last meeting's when none is.
 */
export class Notebook implements vscode.TextDocumentContentProvider {
  private pages = new Map<string, string>();
  private lastMeeting: number[] = [];
  private registration: vscode.Disposable;

  constructor(private readonly store: AgentStateStore) {
    this.registration = vscode.workspace.registerTextDocumentContentProvider(NOTEBOOK_SCHEME, this);
  }

  /** The meeting table just sent these agents a message. */
  meetingHeld(ids: number[]): void {
    this.lastMeeting = [...ids];
  }

  provideTextDocumentContent(uri: vscode.Uri): string {
    return this.pages.get(uri.toString()) ?? '';
  }

  async open(ids: number[], meeting: boolean): Promise<void> {
    const who = ids.length === 0 && meeting ? this.lastMeeting : ids;
    if (who.length === 0) {
      void vscode.window.showInformationMessage(
        meeting ? '會議桌還沒開過會。' : '這本筆記本旁邊（兩格內）沒有人坐。',
      );
      return;
    }
    const sections: string[] = [];
    for (const id of who) {
      const agent = this.store.get(id);
      if (!agent) continue;
      const name = agent.title ?? `Agent ${id}`;
      sections.push(`## ${name}\n\n${this.replyOf(agent.jsonlFile, agent.remoteHost)}`);
    }
    if (sections.length === 0) {
      void vscode.window.showInformationMessage('那幾位已經不在辦公室了。');
      return;
    }
    const title = meeting ? '會議桌筆記' : '筆記本';
    await this.show(title, `# ${title}：最近一次的回覆\n\n${sections.join('\n\n---\n\n')}\n`);
  }

  /** Show a read-only Markdown page (the newest one only is kept). */
  async show(title: string, text: string): Promise<void> {
    const uri = vscode.Uri.from({
      scheme: NOTEBOOK_SCHEME,
      path: `/${title}.md`,
      query: `t=${Date.now()}`,
    });
    this.pages.clear();
    this.pages.set(uri.toString(), text);
    try {
      await vscode.commands.executeCommand('markdown.showPreview', uri);
    } catch {
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: true });
    }
  }

  private replyOf(file: string | undefined, host: string | undefined): string {
    if (host) return `_（在 ${host} 上，對話紀錄不在這台，看不到）_`;
    if (!file) return '_（找不到對話紀錄）_';
    try {
      return lastReply(file) || '_（上一次提問之後還沒說話）_';
    } catch {
      return '_（對話紀錄讀不到）_';
    }
  }

  dispose(): void {
    this.registration.dispose();
    this.pages.clear();
  }
}
