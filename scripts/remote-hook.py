#!/usr/bin/env python3
"""Pixel Agents remote hook: join the office on another machine, and talk to the agents there.

Install on the remote machine as ~/.pixel-agents/remote-hook.py and register it in
~/.claude/settings.json for: SessionStart, Stop, PermissionRequest, Notification,
PreToolUse, PostToolUse, PostToolUseFailure, PreCompact, UserPromptSubmit.

- Only sessions listed in ~/.pixel-agents/remote-sessions (one id per line) take part.
- ~/.pixel-agents/remote.json: {"url": "http://<office>:<port>/hook", "token": "...", "name": "<this machine>"}
- Every event is forwarded to the office (without tool results: only what the agent is doing).
- A letter the agent writes to ~/.pixel-agents/outbox/<topic>.md goes to the office's outbox
  with that event; the file here is removed once the office has it.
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
"""
import glob, json, os, re, socket, subprocess, sys, time, urllib.parse, urllib.request

D = os.path.join(os.path.expanduser("~"), ".pixel-agents")
OUTBOX = re.compile(r"/\.pixel-agents/(outbox|send)/[^/]+\.md$")
WATCH_PID = os.path.join(D, "remote-watch.pid")
WATCH_EVERY = 5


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
    try:
        os.kill(pid, 0)
        return True
    except PermissionError:
        return True
    except OSError:
        return False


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
            start_new_session=True,
        )
    except OSError:
        pass


def claude_binary():
    home = os.path.expanduser("~")
    found = sorted(glob.glob(home + "/.vscode-server/extensions/anthropic.claude-code-*/resources/native-binary/claude"))
    for c in found[::-1] + [home + "/.local/bin/claude", "/usr/local/bin/claude"]:
        if os.access(c, os.X_OK):
            return c
    return "claude"


def live_ids():
    """Every session running here (named or not)."""
    out = []
    for f in glob.glob(os.path.expanduser("~/.claude/sessions/*.json")):
        try:
            with open(f) as fh:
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
            with open(f) as fh:
                s = json.load(fh)
            pid = s.get("pid") or int(os.path.basename(f).split(".")[0])
            if s.get("sessionId") and s.get("name") and alive(pid):
                out[s["sessionId"]] = s
        except Exception:
            pass
    return out


def relay(name, text):
    """Message a session here the way sessions message each other: it wakes up."""
    prompt = (
        "You are a relay. Call the SendMessage tool exactly once, with `to` set to the name between <to> and </to> "
        "and `message` set to the text between <message> and </message>, copied exactly, character for character. "
        "Do nothing else. Then answer with the single word ok, or with the error if the tool failed.\n"
        "<to>" + name + "</to>\n<message>" + text + "</message>"
    )
    cwd = os.path.join(D, "relay")
    os.makedirs(cwd, exist_ok=True)
    try:
        r = subprocess.run(
            [claude_binary(), "-p", prompt, "--model", "haiku",
             # plumbing, not an agent: no transcript, no hooks (or the office adopts it)
             "--no-session-persistence", "--settings", '{"disableAllHooks":true}',
             "--allowedTools", "SendMessage"],
            cwd=cwd, capture_output=True, text=True, timeout=90,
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
            with open(os.path.join(D, "remote.json")) as f:
                conf = json.load(f)
            with open(os.path.join(D, "remote-sessions")) as f:
                allow = {l.strip() for l in f if l.strip()}
            try:
                # Tells the office which sessions still run here: it drops the ones that ended
                host = conf.get("name") or socket.gethostname()
                agents = get(conf, "/agents?host=%s&alive=%s" % (
                    urllib.parse.quote(host), urllib.parse.quote(",".join(live_ids())))).get("agents", [])
                lines = ["# 辦公室裡的聊天室", "", "傳話：寫 ~/.pixel-agents/send/<主題>.md，第一行「給：名字」，辦公室會自己送到。", ""]
                for a in agents:
                    lines.append("- %s（%s，%s）" % (a.get("name"), a.get("host") or "辦公室那台", a.get("status")))
                with open(os.path.join(D, "agents.md"), "w") as f:
                    f.write("\n".join(lines) + "\n")
            except Exception:
                pass
            live = sessions()
            for sid in allow:
                s = live.get(sid)
                if not s or s.get("status") not in ("idle", None):
                    continue  # busy: its turn's end (the Stop hook) takes the mail
                mail = fetch_mail(conf, sid)
                if not mail:
                    continue
                text = "辦公室有給你的訊息（使用者已同意轉交）：\n\n" + "\n\n---\n\n".join(mail)
                if not relay(s["name"], text):
                    with open(os.path.join(D, "undelivered.md"), "a") as f:
                        f.write("\n\n# 給 %s（%s）\n\n%s\n" % (s["name"], time.ctime(), text))
        except Exception:
            pass
        time.sleep(WATCH_EVERY)


def main():
    try:
        ev = json.load(sys.stdin)
        with open(os.path.join(D, "remote-sessions")) as f:
            allow = {l.strip() for l in f if l.strip()}
        if ev.get("session_id") not in allow:
            return
        with open(os.path.join(D, "remote.json")) as f:
            conf = json.load(f)
    except Exception:
        return
    name = ev.get("hook_event_name")
    ev.pop("tool_response", None)  # only what it is doing, not the results
    ev["pixel_host"] = conf.get("name") or socket.gethostname()
    t = title(ev.get("transcript_path"))
    if t:
        ev["pixel_title"] = t
    sent = forward(conf, ev)
    ensure_watcher()

    # A letter for the office: it has it now, so it doesn't stay here
    tool_input = ev.get("tool_input") or {}
    letter = tool_input.get("file_path") if isinstance(tool_input, dict) else None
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


if "--watch" in sys.argv:
    watch()
else:
    main()
