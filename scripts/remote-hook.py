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
- Messages the office holds for this session (gathered at the meeting table, handed over)
  are fetched when the agent ends a turn (it goes on with them) or when the user types here
  (they come with the prompt). Fetched messages are gone from the office.
Never blocks Claude otherwise: any failure is silent.
"""
import json, os, re, socket, sys, urllib.parse, urllib.request

D = os.path.join(os.path.expanduser("~"), ".pixel-agents")
OUTBOX = re.compile(r"/\.pixel-agents/outbox/[^/]+\.md$")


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
    base = re.sub(r"/hook/?$", "", conf["url"])
    url = base + "/mail?session=" + urllib.parse.quote(session)
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + conf["token"]})
    try:
        body = json.loads(urllib.request.urlopen(req, timeout=2).read().decode("utf-8"))
        return [m for m in body.get("messages", []) if isinstance(m, str) and m]
    except Exception:
        return []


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


main()
