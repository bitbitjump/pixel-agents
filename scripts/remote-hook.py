#!/usr/bin/env python3
"""Pixel Agents remote hook: join the office on another machine, and talk to the agents there.

Install on the remote machine as ~/.pixel-agents/remote-hook.py and register it in
~/.claude/settings.json for: SessionStart, Stop, PermissionRequest, Notification,
PreToolUse, PostToolUse, PostToolUseFailure, PreCompact, UserPromptSubmit.

- Only sessions listed in ~/.pixel-agents/remote-sessions (one id per line) take part. The
  watcher tells the office which named ones don't yet; one the user signs in at the office's
  guest book is added to that list here.
- ~/.pixel-agents/remote.json: {"url": "http://<office>:<port>/hook", "token": "...", "name": "<this machine>"}
- Every event is forwarded to the office (without tool results: only what the agent is doing).
- A letter the agent writes to ~/.pixel-agents/outbox/<topic>.md goes to the office's outbox
  with that event; the file here is removed once the office has it. A letter written by a
  command instead (Bash, PowerShell) goes with the event of the next call that names the folder,
  or at the latest with the turn's end.
- So does a message to another chat, ~/.pixel-agents/send/<topic>.md (first line "給：<name>"):
  the office hands it over by itself, on this machine or the office's.
- A conclusion written to ~/.pixel-agents/conclusions/<topic>.md goes to the office's
  meeting-table notebook too (the user's answer comes back as a message).
- Messages the office holds for this session are fetched when the agent ends a turn (it goes
  on with them) or when the user types here (they come with the prompt). A session sitting
  idle gets them from the watcher (`remote-hook.py --watch`, started by this script when it
  isn't running): it relays each one with a short headless Claude Code session (SendMessage),
  which wakes the chat up. It also keeps ~/.pixel-agents/agents.md: who is in the office.
Never blocks Claude otherwise: any failure is silent.

Works on Linux, macOS and Windows. A line "*" in remote-sessions lets every session here take
part. `remote-hook.py --install` registers this script in ~/.claude/settings.json (a backup of
the file first) with the Python running it, and checks the office answers.
"""
import glob, json, os, re, socket, subprocess, sys, time, urllib.parse, urllib.request

D = os.path.join(os.path.expanduser("~"), ".pixel-agents")
OUTBOX = re.compile(r"/\.pixel-agents/(outbox|send)/[^/]+\.md$")
# A tool call that names the letter folders (a shell command writing a letter): the office only
# hears of a Write, so letters written another way go along with that call's event.
LETTER_DIRS = re.compile(r"\.pixel-agents[\\/]+(outbox|send)")
MAX_LETTERS = 10
WATCH_PID = os.path.join(D, "remote-watch.pid")
WATCH_EVERY = 5
WINDOWS = os.name == "nt"
HOOK_EVENTS = ["SessionStart", "Stop", "PermissionRequest", "Notification", "PreToolUse",
               "PostToolUse", "PostToolUseFailure", "PreCompact", "UserPromptSubmit"]


def read_text(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def allow(sid):
    """Add a session to remote-sessions (the user signed it in at the office's guest book)."""
    if allowed(sid):
        return
    path = os.path.join(D, "remote-sessions")
    try:
        text = read_text(path)
    except OSError:
        text = ""
    with open(path, "a", encoding="utf-8") as f:
        f.write(("\n" if text and not text.endswith("\n") else "") + sid + "\n")


def allowed(sid):
    """Whether this session takes part: listed in remote-sessions, or "*" there (every session)."""
    try:
        listed = {l.strip() for l in read_text(os.path.join(D, "remote-sessions")).splitlines() if l.strip()}
    except OSError:
        listed = set()  # none yet: nobody takes part
    return "*" in listed or sid in listed


def load_conf():
    return json.loads(read_text(os.path.join(D, "remote.json")))


def title(path):
    if not path:
        return None
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - 262144))
            chunk = f.read().decode("utf-8", "replace")
    except OSError:
        return None
    custom = ai = None
    for line in chunk.splitlines():
        if '"custom-title"' not in line and '"ai-title"' not in line:
            continue
        try:
            r = json.loads(line)
        except ValueError:
            continue
        if r.get("type") == "custom-title" and r.get("customTitle"):
            custom = r["customTitle"]
        elif r.get("type") == "ai-title" and r.get("aiTitle"):
            ai = r["aiTitle"]
    return custom or ai


def claim_letters():
    """Letters in this machine's outbox/send folders, each renamed aside first so two hooks
    running at once never send the same one: [(claimed path, original path, letter)]."""
    out = []
    for folder in ("outbox", "send"):
        where = os.path.join(D, folder)
        try:
            # Not glob: it skips names starting with a dot (".36 ..." names a machine)
            names = sorted(os.listdir(where))
        except OSError:
            continue
        # A hook that died mid-send (killed at its timeout) left its claim: put it back
        for c in names:
            if not c.endswith(".sending"):
                continue
            try:
                path, pid, _ = os.path.join(where, c).rsplit(".", 2)
                if path.endswith(".md") and not alive(int(pid)):
                    put_back(os.path.join(where, c), path)
            except (OSError, ValueError):
                pass
        for name in names:
            if len(out) >= MAX_LETTERS:
                return out
            if not name.endswith(".md") or name.startswith(".#") or name.startswith(".~"):
                continue
            path = os.path.join(where, name)
            claimed = "%s.%d.sending" % (path, os.getpid())
            try:
                os.rename(path, claimed)  # only one hook wins this
            except OSError:
                continue
            try:
                out.append((claimed, path, {"folder": folder, "name": name, "content": read_text(claimed)}))
            except (OSError, UnicodeDecodeError):
                release([(claimed, path, None)])
    return out


def put_back(claimed, path):
    """A claimed letter back under its name; if the agent has written a new letter by that
    name meanwhile, beside it ("<name>-2.md"), never over it."""
    target, n = path, 2
    while os.path.exists(target):
        target = "%s-%d.md" % (path[:-3], n)
        n += 1
    os.rename(claimed, target)


def release(claimed):
    """Not sent: put the letters back for the next try."""
    for c, path, _ in claimed:
        try:
            put_back(c, path)
        except OSError:
            pass


def forward(conf, ev):
    req = urllib.request.Request(
        conf["url"],
        data=json.dumps(ev).encode("utf-8"),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + conf["token"]},
        method="POST",
    )
    try:
        urllib.request.urlopen(req, timeout=2).read()
        return True
    except Exception:
        return False


def fetch_mail(conf, session):
    try:
        body = get(conf, "/mail?session=" + urllib.parse.quote(session))
        return [m for m in body.get("messages", []) if isinstance(m, str) and m]
    except Exception:
        return []


def base(conf):
    return re.sub(r"/hook/?$", "", conf["url"])


def get(conf, path):
    req = urllib.request.Request(base(conf) + path, headers={"Authorization": "Bearer " + conf["token"]})
    return json.loads(urllib.request.urlopen(req, timeout=5).read().decode("utf-8"))


def alive(pid):
    if not pid or pid <= 0:
        return False
    if WINDOWS:
        # os.kill(pid, 0) on Windows would END the process: ask the system instead
        import ctypes
        k = ctypes.windll.kernel32
        h = k.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not h:
            return False
        try:
            code = ctypes.c_ulong()
            return bool(k.GetExitCodeProcess(h, ctypes.byref(code))) and code.value == 259  # STILL_ACTIVE
        finally:
            k.CloseHandle(h)
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


def background():
    """How to start a child that outlives this hook and shows no window."""
    if WINDOWS:
        return {"creationflags": 0x00000008 | 0x00000200}  # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
    return {"start_new_session": True}


def ensure_watcher():
    try:
        with open(WATCH_PID) as f:
            if alive(int(f.read().strip() or 0)):
                return
    except (OSError, ValueError):
        pass
    try:
        subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "--watch"],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            **background()
        )
    except OSError:
        pass


def claude_binary():
    home = os.path.expanduser("~")
    exe = ".exe" if WINDOWS else ""
    found = []
    for ext_dir in (".vscode-server", ".vscode"):
        found += sorted(glob.glob(home + "/" + ext_dir + "/extensions/anthropic.claude-code-*/resources/native-binary/claude" + exe))[::-1]
    for c in found + [home + "/.local/bin/claude" + exe, "/usr/local/bin/claude"]:
        if os.path.isfile(c) and os.access(c, os.X_OK):
            return c
    return "claude"


def live_ids():
    """Every session running here (named or not)."""
    out = []
    for f in glob.glob(os.path.expanduser("~/.claude/sessions/*.json")):
        try:
            with open(f, encoding="utf-8") as fh:
                s = json.load(fh)
            pid = s.get("pid") or int(os.path.basename(f).split(".")[0])
            if s.get("sessionId") and alive(pid):
                out.append(s["sessionId"])
        except Exception:
            pass
    return out


def sessions():
    out = {}
    for f in glob.glob(os.path.expanduser("~/.claude/sessions/*.json")):
        try:
            with open(f, encoding="utf-8") as fh:
                s = json.load(fh)
            pid = s.get("pid") or int(os.path.basename(f).split(".")[0])
            if s.get("sessionId") and s.get("name") and alive(pid):
                out[s["sessionId"]] = s
        except Exception:
            pass
    return out


def relay(name, text):
    """Message a session here the way sessions message each other: it wakes up."""
    # A tag the message can't contain: a "</message>" in it would end it early
    tag = "message"
    while "</%s>" % tag in text or "</%s>" % tag in name:
        tag = "message-" + os.urandom(4).hex()
    prompt = (
        "You are a relay. Call the SendMessage tool exactly once, with `to` set to the name between <to> and </to> "
        "and `message` set to the text between <%s> and </%s>, copied exactly, character for character. "
        "Do nothing else. Then answer with the single word ok, or with the error if the tool failed.\n"
        "<to>%s</to>\n<%s>%s</%s>" % (tag, tag, name, tag, text, tag)
    )
    cwd = os.path.join(D, "relay")
    os.makedirs(cwd, exist_ok=True)
    try:
        r = subprocess.run(
            [claude_binary(), "-p", prompt, "--model", "haiku",
             # plumbing, not an agent: no transcript, no hooks (or the office adopts it)
             "--no-session-persistence", "--settings", '{"disableAllHooks":true}',
             "--allowedTools", "SendMessage"],
            cwd=cwd, capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=90,
            creationflags=0x08000000 if WINDOWS else 0,  # CREATE_NO_WINDOW
        )
        return r.returncode == 0 and r.stdout.strip().lower().startswith("ok")
    except Exception:
        return False


def watch():
    """Idle sessions here get the office's messages; agents.md lists who is in the office."""
    try:
        with open(WATCH_PID) as f:
            other = int(f.read().strip() or 0)
        if other != os.getpid() and alive(other):
            return  # one watcher is enough
    except (OSError, ValueError):
        pass
    with open(WATCH_PID, "w") as f:
        f.write(str(os.getpid()))
    while True:
        try:
            conf = load_conf()
            live = sessions()
            try:
                # Tells the office which sessions still run here (it drops the ones that ended)
                # and which named ones don't take part yet (its guest book offers them)
                host = conf.get("name") or socket.gethostname()
                waiting = []
                for sid, s in live.items():
                    if allowed(sid) or s.get("kind") not in (None, "interactive"):
                        continue
                    more = waiting + [[sid, (s.get("name") or "")[:80]]]
                    # On the request line, which the office caps: a long list loses its tail
                    if len(more) > 20 or len(urllib.parse.quote(json.dumps(more, ensure_ascii=False))) > 4000:
                        break
                    waiting = more
                answer = get(conf, "/agents?host=%s&alive=%s&waiting=%s" % (
                    urllib.parse.quote(host), urllib.parse.quote(",".join(live_ids())),
                    urllib.parse.quote(json.dumps(waiting, ensure_ascii=False))))
                for sid in answer.get("register") or []:
                    if sid in live:
                        allow(sid)  # the user signed it in at the office
                agents = answer.get("agents", [])
                lines = ["# 辦公室裡的聊天室", "", "傳話：寫 ~/.pixel-agents/send/<主題>.md，第一行「給：名字」，辦公室會自己送到。", ""]
                for a in agents:
                    shown = "（辦公室裡叫「%s」，兩個名字都可以）" % a["shownAs"] if a.get("shownAs") else ""
                    note = "：%s" % a["note"] if a.get("note") else ""
                    lines.append("- %s%s（%s，%s）%s" % (a.get("name"), shown, a.get("host") or "辦公室那台", a.get("status"), note))
                with open(os.path.join(D, "agents.md"), "w", encoding="utf-8") as f:
                    f.write("\n".join(lines) + "\n")
            except Exception:
                pass
            for sid, s in live.items():
                if not allowed(sid) or s.get("status") not in ("idle", None):
                    continue  # busy: its turn's end (the Stop hook) takes the mail
                mail = fetch_mail(conf, sid)
                if not mail:
                    continue
                text = "辦公室有給你的訊息（使用者已同意轉交）：\n\n" + "\n\n---\n\n".join(mail)
                if not relay(s["name"], text):
                    with open(os.path.join(D, "undelivered.md"), "a", encoding="utf-8") as f:
                        f.write("\n\n# 給 %s（%s）\n\n%s\n" % (s["name"], time.ctime(), text))
        except Exception:
            pass
        time.sleep(WATCH_EVERY)


def main():
    try:
        ev = json.loads(sys.stdin.buffer.read().decode("utf-8"))  # not the console's code page
        if not allowed(ev.get("session_id")):
            return
        conf = load_conf()
    except Exception:
        return
    name = ev.get("hook_event_name")
    ev.pop("tool_response", None)  # only what it is doing, not the results
    ev["pixel_host"] = conf.get("name") or socket.gethostname()
    t = title(ev.get("transcript_path"))
    if t:
        ev["pixel_title"] = t
    # Letters written by a command, not a Write: the office gets them with this event
    tool_input = ev.get("tool_input") or {}
    letter = tool_input.get("file_path") if isinstance(tool_input, dict) else None
    carried = []
    # A call that names the folders, or the turn's end (a letter written some other way)
    if (name == "PostToolUse" and ev.get("tool_name") != "Write"
            and LETTER_DIRS.search(json.dumps(tool_input, ensure_ascii=False))) or name == "Stop":
        carried = claim_letters()
        if carried:
            ev["pixel_letters"] = [l for _, _, l in carried]
    sent = forward(conf, ev)
    ensure_watcher()
    for c, path, _ in carried:
        try:
            os.remove(c) if sent else os.rename(c, path)
        except OSError:
            pass

    # A letter for the office: it has it now, so it doesn't stay here
    if sent and name == "PostToolUse" and ev.get("tool_name") == "Write" and isinstance(letter, str):
        if OUTBOX.search(letter.replace("\\", "/")):
            try:
                os.remove(letter)
            except OSError:
                pass

    # Messages waiting for this session in the office
    if name not in ("Stop", "UserPromptSubmit"):
        return
    mail = fetch_mail(conf, ev["session_id"])
    if not mail:
        return
    text = "\n\n---\n\n".join(mail)
    if name == "Stop":
        # The agent goes on with them instead of stopping
        print(json.dumps({"decision": "block", "reason": "辦公室有給你的訊息（使用者已同意轉交）：\n\n" + text}))
    else:
        print(json.dumps({
            "hookSpecificOutput": {
                "hookEventName": "UserPromptSubmit",
                "additionalContext": "辦公室有給你的訊息（使用者已同意轉交）：\n\n" + text,
            }
        }))


def install():
    """Register this script in ~/.claude/settings.json (backup first), then check the office answers."""
    me = os.path.abspath(__file__).replace("\\", "/")
    py = sys.executable.replace("\\", "/")
    command = '"%s" "%s"' % (py, me)
    settings_file = os.path.join(os.path.expanduser("~"), ".claude", "settings.json")
    try:
        raw = read_text(settings_file)
    except OSError:
        raw = "{}"
    try:
        settings = json.loads(raw or "{}")
    except ValueError:
        print("~/.claude/settings.json 不是有效的 JSON，沒有改它。修好再裝一次。")
        return 1
    if not isinstance(settings, dict) or not isinstance(settings.setdefault("hooks", {}), dict):
        print("~/.claude/settings.json 的 hooks 格式不認得，沒有改它。")
        return 1
    hooks = settings["hooks"]
    added = 0
    for event in HOOK_EVENTS:
        entries = hooks.setdefault(event, [])
        if not isinstance(entries, list):
            print("hooks.%s 不是清單，跳過。" % event)
            continue
        mine = [h for e in entries if isinstance(e, dict) for h in e.get("hooks", [])
                if isinstance(h, dict) and "remote-hook.py" in str(h.get("command", ""))]
        if mine:
            for h in mine:
                h["command"] = command  # this Python, this path
            continue
        entries.append({"matcher": "", "hooks": [{"type": "command", "command": command, "timeout": 15}]})
        added += 1
    os.makedirs(os.path.dirname(settings_file), exist_ok=True)
    backup = settings_file + ".pixel-agents-remote.bak"
    if os.path.exists(settings_file) and not os.path.exists(backup):
        with open(backup, "w", encoding="utf-8") as f:
            f.write(raw)
    tmp = settings_file + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(settings, f, ensure_ascii=False, indent=2)
        f.write("\n")
    os.replace(tmp, settings_file)
    print("hook 已掛上（新增 %d 個事件）：%s" % (added, command))
    try:
        get(load_conf(), "/agents")
        print("辦公室連得到。")
    except Exception as e:
        print("辦公室連不到：%s" % e)
        return 1
    return 0


if "--watch" in sys.argv:
    watch()
elif "--install" in sys.argv:
    sys.exit(install())
else:
    main()
