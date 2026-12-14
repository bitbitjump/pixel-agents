/**
 * The Copilot hook (~/.pixel-agents/hooks/copilot-hook.py), written out by
 * CopilotHooks. It turns each hook event into a record shaped like Copilot's
 * own transcript records, appended to ~/.pixel-agents/copilot-events.jsonl,
 * so the bot reads both the same way. It keeps only what the bot shows (tool
 * name, its explanation, a cut command, the todo titles), never file contents,
 * and always answers "{}" and exits 0: a crashed preToolUse hook would deny
 * the tool.
 */
export const COPILOT_HOOK_SCRIPT = String.raw`#!/usr/bin/env python3
import json, os, sys, time, uuid
from datetime import datetime, timezone

OUT = os.path.expanduser("~/.pixel-agents/copilot-events.jsonl")
KEEP_BYTES = 512 * 1024
TYPES = {
    "userPromptSubmitted": "assistant.turn_start",
    "preToolUse": "tool.execution_start",
    "postToolUse": "tool.execution_complete",
    "postToolUseFailure": "tool.execution_complete",
    "agentStop": "agent.stop",
    "Stop": "agent.stop",
    "sessionEnd": "session.end",
    "notification": "permission.request",
}


def pick(p, *keys):
    # VS Code's Copilot sends Claude-style snake_case fields; the Copilot CLI camelCase
    for k in keys:
        if p.get(k) is not None:
            return p.get(k)
    return None


def cut(v, n):
    return v[:n] if isinstance(v, str) else None


def main():
    event = sys.argv[1] if len(sys.argv) > 1 else ""
    try:
        p = json.loads(sys.stdin.read() or "{}")
    except Exception:
        p = {}
    kind = TYPES.get(event)
    if not kind:
        return
    if event == "notification" and pick(p, "notification_type", "notificationType") not in ("permission_prompt", "elicitation_dialog"):
        return
    ts = p.get("timestamp")
    if isinstance(ts, (int, float)):
        when = datetime.fromtimestamp(ts / 1000.0, timezone.utc)
    else:
        try:
            when = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
        except ValueError:
            when = datetime.fromtimestamp(time.time(), timezone.utc)
    data = {"sessionId": pick(p, "session_id", "sessionId")}
    if event in ("preToolUse", "postToolUse", "postToolUseFailure"):
        tool = pick(p, "tool_name", "toolName")
        if not tool:
            return
        data["toolName"] = tool
        args = pick(p, "tool_input", "toolArgs")
        if isinstance(args, str):
            try:
                args = json.loads(args)
            except Exception:
                args = {}
        if event == "preToolUse" and isinstance(args, dict):
            kept = {"explanation": cut(args.get("explanation"), 200), "command": cut(args.get("command"), 200)}
            todos = args.get("todoList")
            if isinstance(todos, list):
                kept["todoList"] = [
                    {"status": t.get("status"), "title": cut(t.get("title"), 80)} for t in todos if isinstance(t, dict)
                ]
            data["arguments"] = {k: v for k, v in kept.items() if v is not None}
    if event == "notification":
        data["message"] = cut(p.get("message"), 200)
    rec = {
        "type": kind,
        "id": "hook-" + uuid.uuid4().hex[:12],
        "timestamp": when.isoformat().replace("+00:00", "Z"),
        "data": data,
    }
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    try:
        if os.path.getsize(OUT) > KEEP_BYTES:
            with open(OUT, "rb") as f:
                f.seek(-KEEP_BYTES // 2, 2)
                rest = f.read().split(b"\n", 1)[-1]
            with open(OUT, "wb") as f:
                f.write(rest)
    except OSError:
        pass
    with open(OUT, "a", encoding="utf-8") as f:
        f.write(json.dumps(rec, ensure_ascii=False) + "\n")


try:
    main()
except Exception:
    pass
print("{}")
sys.exit(0)
`;
