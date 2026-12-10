import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

import {
  COMMAND_EXPORT_DEFAULT_LAYOUT,
  COMMAND_SHOW_PANEL,
  SELF_UPDATE_SETTLE_MS,
  VIEW_ID,
} from './constants.js';
import type { Loaded } from './main.js';

/**
 * The loader. VS Code loads an extension's code once per window, so a new
 * build would need a window reload — which also restarts every Claude Code
 * chat in it. Instead this small part stays, and the extension proper
 * (dist/impl.js, main.ts) is loaded from disk: when a new build lands there
 * (an install over this one), the old copy is disposed and the new one takes
 * over the office panel. Only the panel refreshes.
 */

const IMPL = path.join(__dirname, 'impl.js');

let loaded: Loaded | undefined;
/** Disposables the loaded copy registered (its context.subscriptions). */
let owned: vscode.Disposable[] = [];
let view: vscode.WebviewView | undefined;
let lastBuild = 0;
let settle: ReturnType<typeof setTimeout> | undefined;

function buildTime(): number {
  try {
    return fs.statSync(IMPL).mtimeMs;
  } catch {
    return 0;
  }
}

/** The context the loaded copy sees: the real one, with its own subscriptions.
 *  (VS Code's context is frozen, so a Proxy over it may not change what any
 *  property reads: the Proxy stands over an empty object and reads through.) */
function contextFor(context: vscode.ExtensionContext): vscode.ExtensionContext {
  owned = [];
  return new Proxy({} as vscode.ExtensionContext, {
    get(_target, prop) {
      if (prop === 'subscriptions') return owned;
      const value = Reflect.get(context, prop, context) as unknown;
      return typeof value === 'function'
        ? (value as (...a: unknown[]) => unknown).bind(context)
        : value;
    },
    has: (_target, prop) => prop in context,
  });
}

function loadImpl(context: vscode.ExtensionContext): void {
  delete require.cache[IMPL];

  const impl = require(IMPL) as {
    load: (c: vscode.ExtensionContext, v?: vscode.WebviewView) => Loaded;
  };
  lastBuild = buildTime();
  loaded = impl.load(contextFor(context), view);
}

function unloadImpl(): void {
  try {
    loaded?.dispose();
  } catch (e) {
    console.warn('[Pixel Agents] Disposing the old copy:', e);
  }
  for (const d of owned) {
    try {
      d.dispose();
    } catch {
      // already gone
    }
  }
  owned = [];
  loaded = undefined;
}

/** A new build was installed: swap it in, keeping the panel. */
function reload(context: vscode.ExtensionContext): void {
  // An install replaces the files in place: only a finished, new build counts
  if (buildTime() === lastBuild || buildTime() === 0) return;
  unloadImpl();
  try {
    loadImpl(context);
    void vscode.window.setStatusBarMessage(
      '$(check) Pixel Agents 已更新（不用重新載入視窗）',
      5000,
    );
  } catch (e) {
    void vscode.window.showErrorMessage(`Pixel Agents 新版載入失敗，請重新載入視窗：${String(e)}`);
  }
}

export function activate(context: vscode.ExtensionContext) {
  // Watch first: if this build fails to load, the next one still gets in
  fs.watchFile(IMPL, { interval: 2000 }, () => {
    if (settle) clearTimeout(settle);
    settle = setTimeout(() => reload(context), SELF_UPDATE_SETTLE_MS);
  });
  try {
    loadImpl(context);
  } catch (e) {
    console.error('[Pixel Agents] Loading failed:', e);
    void vscode.window.showErrorMessage(`Pixel Agents 載入失敗：${String(e)}`);
  }

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(VIEW_ID, {
      resolveWebviewView(v) {
        view = v;
        v.onDidDispose(() => {
          if (view === v) view = undefined;
        });
        loaded?.resolveWebviewView(v);
      },
    }),
    vscode.commands.registerCommand(COMMAND_SHOW_PANEL, () => {
      void vscode.commands.executeCommand(`${VIEW_ID}.focus`);
    }),
    vscode.commands.registerCommand(COMMAND_EXPORT_DEFAULT_LAYOUT, () =>
      loaded?.exportDefaultLayout(),
    ),
  );
}

export function deactivate() {
  fs.unwatchFile(IMPL);
  if (settle) clearTimeout(settle);
  unloadImpl();
}
