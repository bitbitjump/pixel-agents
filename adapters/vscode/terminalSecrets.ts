import * as vscode from 'vscode';

import { SECRET_PROMPT_TAIL_CHARS } from './constants.js';
import { ANSI, asksForSecret } from './secretPrompt.js';

/**
 * Watches every command run in a terminal that isn't an agent's (Copilot's
 * run_in_terminal, the user's own) for a password prompt: the office raises a
 * red "!" over the Copilot bot, and VS Code says which terminal waits, with a
 * button that shows it. It clears once the command prints on or ends.
 * Reads output through shell integration (commands run where it is off are
 * not seen). The typed secret itself is never echoed, so never read.
 */
export class TerminalSecrets {
  private readonly asking = new Map<vscode.TerminalShellExecution, vscode.Terminal>();
  private readonly subs: vscode.Disposable[] = [];

  constructor(
    /** Terminals that belong to an agent (their output is a TUI, not a prompt). */
    private readonly isAgentTerminal: (terminal: vscode.Terminal) => boolean,
    private readonly onChange: () => void,
  ) {
    this.subs.push(
      vscode.window.onDidStartTerminalShellExecution((e) => {
        if (!this.isAgentTerminal(e.terminal)) void this.watch(e.terminal, e.execution);
      }),
      vscode.window.onDidEndTerminalShellExecution((e) => this.clear(e.execution)),
      vscode.window.onDidCloseTerminal((t) => {
        for (const [ex, term] of this.asking) if (term === t) this.clear(ex);
      }),
    );
  }

  /** Whether any terminal waits for a secret now. */
  get waiting(): boolean {
    return this.asking.size > 0;
  }

  dispose(): void {
    for (const s of this.subs) s.dispose();
    this.asking.clear();
  }

  private async watch(
    terminal: vscode.Terminal,
    execution: vscode.TerminalShellExecution,
  ): Promise<void> {
    let tail = '';
    try {
      for await (const data of execution.read()) {
        tail = (tail + data).slice(-SECRET_PROMPT_TAIL_CHARS);
        if (asksForSecret(tail)) {
          if (!this.asking.has(execution)) this.ask(terminal, execution);
        } else if (data.replace(ANSI, '').trim()) {
          this.clear(execution);
        }
      }
    } catch {
      // the terminal went away
    }
    this.clear(execution);
  }

  private ask(terminal: vscode.Terminal, execution: vscode.TerminalShellExecution): void {
    this.asking.set(execution, terminal);
    this.onChange();
    const SHOW = '到終端機輸入';
    void vscode.window
      .showWarningMessage(`終端機「${terminal.name}」在等你輸入密碼。`, SHOW)
      .then((pick) => {
        if (pick === SHOW) terminal.show(false);
      });
  }

  private clear(execution: vscode.TerminalShellExecution): void {
    if (this.asking.delete(execution)) this.onChange();
  }
}
