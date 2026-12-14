/** Spotting a terminal that waits for the user to type a secret (pure: tested). */

/** Terminal colours and cursor moves, which would hide a prompt's text. */
 
export const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

/** A prompt for something secret, at the very end of the output (the cursor waits after it). */
const SECRET_PROMPT =
  /(\b(password|passphrase|passcode|verification code|one-time code|otp)\b|密碼|驗證碼)[^\n]{0,80}[:：]\s*$/i;

/** Whether a terminal's latest output ends asking the user for a secret. */
export function asksForSecret(output: string): boolean {
  const text = output.replace(ANSI, '').replace(/\r(?!\n)/g, '\n');
  const lastLine =
    text
      .split('\n')
      .filter((l) => l.trim())
      .pop() ?? '';
  return SECRET_PROMPT.test(lastLine) && /[:：]\s*$/.test(text);
}
