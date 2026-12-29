import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { RemoteOffice } from '../../adapters/vscode/remoteOffice.js';
import type { StateAdapter } from '../../core/src/adapter.js';
import { AgentRuntime } from '../src/agentRuntime.js';
import { AgentStateStore } from '../src/agentStateStore.js';
import { claudeProvider } from '../src/providers/hook/claude/claude.js';

const PORT = 19641;
const TOKEN = 'test-token-0123456789';
const SID = '5a7cee24-209c-440d-b53b-cfc4ea9acf65';

function adapter(): StateAdapter {
  return {
    loadAgents: () => [],
    saveAgents: () => {},
    loadSeats: () => ({}),
    saveSeats: () => {},
    loadCardOrder: () => [],
    saveCardOrder: () => {},
    getSetting: <T>(_key: string, defaultValue: T): T => defaultValue,
    setSetting: vi.fn<(key: string, value: unknown) => void>(),
  };
}

async function post(body: object, token = TOKEN): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${PORT}/hook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return res.status;
}

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
};

/** Agents from another machine join over the LAN as hooks-only agents,
 *  labelled with the machine and the title its script read there. */
describe('RemoteOffice', () => {
  let office: RemoteOffice | undefined;
  let runtime: AgentRuntime | undefined;

  afterEach(() => {
    office?.dispose();
    runtime?.dispose();
  });

  it('adopts a forwarded session, labels it, keeps it past SessionEnd, and drops it once its machine stops listing it', async () => {
    const dir = path.join(os.homedir(), '.pixel-agents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'remote-office.json'),
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: PORT, token: TOKEN }),
    );
    const store = new AgentStateStore();
    store.setAdapter(adapter());
    runtime = new AgentRuntime(store, claudeProvider);
    office = new RemoteOffice(runtime, store);
    office.start();
    await new Promise((r) => setTimeout(r, 100));

    const titles: unknown[] = [];
    store.on('broadcast', (m: Record<string, unknown>) => {
      if (m.type === 'agentTitle') titles.push(m.title);
    });

    expect(await post({ hook_event_name: 'Stop', session_id: SID }, 'wrong')).toBe(401);

    expect(
      await post({
        hook_event_name: 'PreToolUse',
        session_id: SID,
        cwd: '/mnt/m2ssd',
        transcript_path: '/home/edge/.claude/projects/-srv-app/x.jsonl',
        tool_name: 'Bash',
        tool_input: { command: 'ls' },
        pixel_host: 'edge36',
        pixel_title: '邊緣推論服務',
      }),
    ).toBe(204);
    await until(() => [...store.values()].some((a) => a.sessionId === SID));
    const agent = [...store.values()].find((a) => a.sessionId === SID);
    expect(agent?.hooksOnly).toBe(true);
    expect(agent?.remoteHost).toBe('edge36');
    expect(agent?.directoryName).toBe('edge36');
    expect(agent?.title).toBe('邊緣推論服務');
    expect(titles).toContain('邊緣推論服務');

    await post({
      hook_event_name: 'SessionEnd',
      session_id: SID,
      reason: 'exit',
      pixel_host: 'edge36',
    });
    await new Promise((r) => setTimeout(r, 100));
    expect([...store.values()].some((a) => a.sessionId === SID)).toBe(true);

    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'remote-office.json'), 'utf8'));
    expect(saved.sessions[SID]).toMatchObject({ host: 'edge36', title: '邊緣推論服務' });
    expect(typeof saved.sessions[SID].seenAt).toBe('number');

    // The machine's watcher lists what still runs there: another machine's list,
    // or one naming it, leaves it; a list without it takes it out of the office
    const agents = (q: string) =>
      fetch(`http://127.0.0.1:${PORT}/agents?${q}`, {
        headers: { Authorization: `Bearer ${TOKEN}` },
      });
    await agents('host=other&alive=');
    await agents(`host=edge36&alive=${SID},abc`);
    expect([...store.values()].some((a) => a.sessionId === SID)).toBe(true);
    await agents('host=edge36&alive=abc');
    expect([...store.values()].some((a) => a.sessionId === SID)).toBe(false);
    const pruned = JSON.parse(fs.readFileSync(path.join(dir, 'remote-office.json'), 'utf8'));
    expect(pruned.sessions[SID]).toBeUndefined();
  });

  it('a session with no event for days leaves the office; a recent one stays', async () => {
    const dir = path.join(os.homedir(), '.pixel-agents');
    fs.mkdirSync(dir, { recursive: true });
    const OLD = '11111111-2222-4333-8444-555555555555';
    const DAY = 24 * 60 * 60 * 1000;
    fs.writeFileSync(
      path.join(dir, 'remote-office.json'),
      JSON.stringify({
        enabled: true,
        host: '127.0.0.1',
        port: PORT,
        token: TOKEN,
        sessions: { [OLD]: { host: 'edge36', title: '舊的', seenAt: Date.now() - 6 * DAY } },
      }),
    );
    const store = new AgentStateStore();
    store.setAdapter(adapter());
    runtime = new AgentRuntime(store, claudeProvider);
    office = new RemoteOffice(runtime, store);
    office.start();
    await new Promise((r) => setTimeout(r, 100));
    const has = (sid: string) => [...store.values()].some((a) => a.sessionId === sid);
    await post({ hook_event_name: 'Stop', session_id: OLD, pixel_host: 'edge36' });
    await post({ hook_event_name: 'Stop', session_id: SID, pixel_host: 'edge36' });
    await until(() => has(OLD) && has(SID));
    // The event just now refreshed OLD too: age it again
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'remote-office.json'), 'utf8'));
    expect(cfg.sessions[OLD].seenAt).toBeGreaterThan(Date.now() - DAY);
    cfg.sessions[OLD].seenAt = Date.now() - 6 * DAY;
    fs.writeFileSync(path.join(dir, 'remote-office.json'), JSON.stringify(cfg));

    office.leaveStale(5 * DAY);
    expect(has(OLD)).toBe(false);
    expect(has(SID)).toBe(true);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'remote-office.json'), 'utf8'));
    expect(saved.sessions[OLD]).toBeUndefined();
    expect(saved.sessions[SID]).toBeDefined();
  });

  it('a second window (not listening) never writes back its old copy of the registrations', async () => {
    const dir = path.join(os.homedir(), '.pixel-agents');
    fs.mkdirSync(dir, { recursive: true });
    const OLD = '11111111-2222-4333-8444-555555555555';
    const file = path.join(dir, 'remote-office.json');
    fs.writeFileSync(
      file,
      JSON.stringify({
        enabled: true,
        host: '127.0.0.1',
        port: PORT,
        token: TOKEN,
        sessions: { [OLD]: { host: 'edge36', title: '舊的', seenAt: Date.now() } },
      }),
    );
    const store = new AgentStateStore();
    store.setAdapter(adapter());
    runtime = new AgentRuntime(store, claudeProvider);
    office = new RemoteOffice(runtime, store);
    office.start();
    // The other window: read the same file, but the port is taken
    const otherStore = new AgentStateStore();
    otherStore.setAdapter(adapter());
    const otherRuntime = new AgentRuntime(otherStore, claudeProvider);
    const other = new RemoteOffice(otherRuntime, otherStore);
    other.start();
    try {
      await new Promise((r) => setTimeout(r, 300));
      await post({ hook_event_name: 'Stop', session_id: SID, pixel_host: 'edge36' });
      const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).sessions;
      await until(() => !!saved()[SID]);
      // × on OLD in the other window, and its hourly sweep: SID stays signed in
      other.forget(OLD);
      other.leaveStale(0);
      expect(saved()[SID]).toBeDefined();
      expect(saved()[OLD]).toBeUndefined();
      expect(other.registrations().map((r) => r.sessionId)).toEqual([SID]);
    } finally {
      other.dispose();
      otherRuntime.dispose();
    }
  });

  it('the guest book: a machine reports chats not taking part, the user signs one in, the machine is told to allow it; × forgets it', async () => {
    const dir = path.join(os.homedir(), '.pixel-agents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'remote-office.json'),
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: PORT, token: TOKEN }),
    );
    const store = new AgentStateStore();
    store.setAdapter(adapter());
    runtime = new AgentRuntime(store, claudeProvider);
    office = new RemoteOffice(runtime, store);
    office.start();
    await new Promise((r) => setTimeout(r, 100));

    const OTHER = '61b4b77d-7fce-4376-a4b2-7839ee6c7818';
    const agents = async (q: string) =>
      (await (
        await fetch(`http://127.0.0.1:${PORT}/agents?${q}`, {
          headers: { Authorization: `Bearer ${TOKEN}` },
        })
      ).json()) as { register: string[] };
    const waiting = encodeURIComponent(
      JSON.stringify([
        [SID, '網頁擴充'],
        [OTHER, '另一個'],
        ['not an id', 'x'],
      ]),
    );
    expect((await agents(`host=desk52&alive=${SID},${OTHER}&waiting=${waiting}`)).register).toEqual(
      [],
    );
    expect(office.candidates()).toEqual([
      { sessionId: SID, name: '網頁擴充', host: 'desk52' },
      { sessionId: OTHER, name: '另一個', host: 'desk52' },
    ]);

    // Signed in: in the office at once, offered no more, and its machine is told to allow it
    office.register(SID, 'desk52', '網頁擴充');
    const here = () => [...store.values()].find((a) => a.sessionId === SID);
    await until(() => here() !== undefined);
    expect(here()?.remoteHost).toBe('desk52');
    expect(here()?.title).toBe('網頁擴充');
    expect(office.candidates().map((c) => c.sessionId)).toEqual([OTHER]);
    expect((await agents(`host=desk52&alive=${SID},${OTHER}&waiting=${waiting}`)).register).toEqual(
      [SID],
    );
    // Another machine reporting the same id is not told to allow it
    expect((await agents(`host=elsewhere&alive=${SID}&waiting=${waiting}`)).register).toEqual([]);
    expect(office.registrations().map((r) => r.sessionId)).toEqual([SID]);

    office.forget(SID);
    expect(here()).toBeUndefined();
    expect(office.registrations()).toEqual([]);
  });

  it('comes back on its next event after it was taken out of the office', async () => {
    const dir = path.join(os.homedir(), '.pixel-agents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'remote-office.json'),
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: PORT, token: TOKEN }),
    );
    const store = new AgentStateStore();
    store.setAdapter(adapter());
    runtime = new AgentRuntime(store, claudeProvider);
    office = new RemoteOffice(runtime, store);
    office.start();
    await new Promise((r) => setTimeout(r, 100));

    const here = () => [...store.entries()].find(([, a]) => a.sessionId === SID)?.[0];
    await post({ hook_event_name: 'Stop', session_id: SID, pixel_host: 'edge36' });
    await until(() => here() !== undefined);
    runtime.removeAgent(here()!);
    expect(here()).toBeUndefined();

    await post({ hook_event_name: 'Stop', session_id: SID, pixel_host: 'edge36' });
    await until(() => here() !== undefined);
    expect(here()).toBeDefined();
  });

  it('takes a remote letter into the outbox and hands a remote session its mail once', async () => {
    const dir = path.join(os.homedir(), '.pixel-agents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'remote-office.json'),
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: PORT, token: TOKEN }),
    );
    const store = new AgentStateStore();
    store.setAdapter(adapter());
    runtime = new AgentRuntime(store, claudeProvider);
    office = new RemoteOffice(runtime, store);
    office.start();
    await new Promise((r) => setTimeout(r, 100));

    expect(office.mail(SID, 'too early')).toBe(false); // not one of its sessions yet
    await post({
      hook_event_name: 'PostToolUse',
      session_id: SID,
      pixel_host: 'edge36',
      tool_name: 'Write',
      tool_input: {
        file_path: '/home/edge/.pixel-agents/outbox/對一下.md',
        content: '給：本機\n你好',
      },
    });
    const letter = path.join(dir, 'outbox', '對一下.md');
    await until(() => fs.existsSync(letter));
    expect(fs.readFileSync(letter, 'utf8')).toBe(`從：${SID}\n給：本機\n你好`);

    expect(office.mail(SID, '收到請回')).toBe(true);
    const mail = async (token = TOKEN) =>
      fetch(`http://127.0.0.1:${PORT}/mail?session=${SID}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    expect((await mail('wrong')).status).toBe(401);
    expect(await (await mail()).json()).toEqual({ messages: ['收到請回'] });
    expect(await (await mail()).json()).toEqual({ messages: [] }); // fetched = gone
  });

  it('takes send letters and conclusions, remembers who wrote them, lists the office and serves the script', async () => {
    const dir = path.join(os.homedir(), '.pixel-agents');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'remote-office.json'),
      JSON.stringify({ enabled: true, host: '127.0.0.1', port: PORT, token: TOKEN }),
    );
    const store = new AgentStateStore();
    store.setAdapter(adapter());
    runtime = new AgentRuntime(store, claudeProvider);
    office = new RemoteOffice(runtime, store);
    office.agentList = () => [{ name: '本機', status: '閒' }];
    office.start();
    await new Promise((r) => setTimeout(r, 100));
    const base = { hook_event_name: 'PostToolUse', session_id: SID, pixel_host: 'edge36' };

    await post({
      ...base,
      tool_name: 'Write',
      tool_input: { file_path: '/home/edge/.pixel-agents/send/問.md', content: '給：本機\n欄位？' },
    });
    const sent = path.join(dir, 'send', '問.md');
    await until(() => fs.existsSync(sent));
    expect(fs.readFileSync(sent, 'utf8')).toBe(`從：${SID}\n給：本機\n欄位？`);

    const file = '/home/edge/.pixel-agents/conclusions/欄位.md';
    await post({
      ...base,
      tool_name: 'Write',
      tool_input: { file_path: file, content: '# 欄位\n- 一樣\n' },
    });
    const here = path.join(dir, 'conclusions', '欄位.md');
    await until(() => fs.existsSync(here));
    await post({
      ...base,
      tool_name: 'Edit',
      tool_input: { file_path: file, old_string: '一樣', new_string: '不一樣' },
    });
    await until(() => fs.readFileSync(here, 'utf8').includes('不一樣'));
    expect(fs.readFileSync(here, 'utf8')).toBe('# 欄位\n- 不一樣\n');
    expect(
      JSON.parse(fs.readFileSync(path.join(dir, 'conclusions', '.authors.json'), 'utf8')),
    ).toEqual({ '欄位.md': SID });

    const get = (p: string) =>
      fetch(`http://127.0.0.1:${PORT}${p}`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(await (await get('/agents')).json()).toEqual({
      register: [],
      agents: [{ name: '本機', status: '閒' }],
    });
    expect(await (await get('/remote-hook.py')).text()).toContain('def watch()');
  });
});
