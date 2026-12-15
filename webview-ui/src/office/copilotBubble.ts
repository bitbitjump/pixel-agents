import { COPILOT_BUBBLE_MAX_CHARS } from '../constants.js';

/**
 * The one line the Copilot bot's speech bubble says, from the hover text the
 * extension sends (copilotState.copilotSaid: its last words, what it went on
 * doing, its todo progress): progress first, then what it is doing, else the
 * end of what it last said. The full text stays in Copilot itself.
 */
export function copilotBubbleText(said: string): string {
  const lines = said.split('\n').map((l) => l.trim());
  const progress = lines.find((l) => l.startsWith('待辦 '));
  if (progress) return clip(progress);
  const doing = lines.find((l) => l.startsWith('之後在做'));
  if (doing) return clip(`正在：${doing.replace(/^之後在做（[^）]*）：/, '')}`);
  const words = lines.filter((l, i) => l && !(i === 0 && l.startsWith('Copilot 最後說')));
  const last = words[words.length - 1];
  return last ? clip(last) : '';
}

function clip(text: string): string {
  return text.length > COPILOT_BUBBLE_MAX_CHARS
    ? `${text.slice(0, COPILOT_BUBBLE_MAX_CHARS - 1)}…`
    : text;
}
