import * as vscode from 'vscode';

import { FileStateAdapter } from '../../server/src/fileStateAdapter.js';
import { COMMAND_REMOTE_SESSIONS, CONFIG_KEY_AUTO_SHOW_PANEL, VIEW_ID } from './constants.js';
import { migrateVsCodeState } from './migrateVsCodeState.js';
import { PixelAgentsViewProvider } from './PixelAgentsViewProvider.js';

/** What the loader (extension.ts) holds of one loaded copy of the extension. */
export interface Loaded {
  resolveWebviewView(view: vscode.WebviewView): void;
  exportDefaultLayout(): void;
  dispose(): void;
}

/**
 * The extension proper, loaded by extension.ts: once at activation, and again
 * whenever a new build is installed (no window reload). `view` is the office
 * panel the previous copy showed, if any: this copy takes it over.
 */
export function load(context: vscode.ExtensionContext, view?: vscode.WebviewView): Loaded {
  console.log(`[Pixel Agents] PIXEL_AGENTS_DEBUG=${process.env.PIXEL_AGENTS_DEBUG ?? 'not set'}`);

  // Shared file-backed state adapter (VS Code namespace in ~/.pixel-agents/config.json).
  const adapter = new FileStateAdapter({ namespace: 'vscode' });

  // One-time migration from legacy workspaceState/globalState. Idempotent; runs every
  // activate. Warns until all keys are cleared (e.g. if a disk error blocks writes).
  migrateVsCodeState(context, adapter);

  const provider = new PixelAgentsViewProvider(context, adapter);
  if (view) {
    provider.resolveWebviewView(view);
  } else if (vscode.workspace.getConfiguration().get<boolean>(CONFIG_KEY_AUTO_SHOW_PANEL, false)) {
    // Auto-show panel: focus the Pixel Agents panel on startup if the user has
    // opted in via the pixel-agents.autoShowPanel setting.
    void vscode.commands.executeCommand(`${VIEW_ID}.focus`);
  }
  // Here, not in the loader: a new build brings its own (the old copy's goes with it)
  context.subscriptions.push(
    vscode.commands.registerCommand(COMMAND_REMOTE_SESSIONS, () => provider.showRemoteSessions()),
  );
  return {
    resolveWebviewView: (v) => provider.resolveWebviewView(v),
    exportDefaultLayout: () => provider.exportDefaultLayout(),
    dispose: () => provider.dispose(),
  };
}
