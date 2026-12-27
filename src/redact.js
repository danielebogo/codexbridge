// Removes credentials from what a provider's CLI prints, and what else a shared diagnostics report
// must never carry: the bridge's own access token and the user's home folder, which names the user.
//
// Failure modes: keys in headers, JSON fields or plain text, the token inside request paths,
// and home paths in working directories and errors.

/** Known key shapes, matched whole so nothing of the key survives. */
const KEYS = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bnvapi-[A-Za-z0-9_-]{8,}/g,
  /\bxai-[A-Za-z0-9_-]{8,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{10,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{10,}/g,
];

/** Replaces an exact key wherever it appears. Without a key the text stays as it is. */
export function redactKey(text, key) {
  return key ? text.replaceAll(key, '[redacted]') : text;
}

/** How many characters at the end of a text could be the start of the key, so that more text must decide it. */
export function keyStartLength(text, key) {
  if (!key) return 0;
  for (let length = Math.min(text.length, key.length - 1); length > 0; length--) if (text.endsWith(key.slice(0, length))) return length;
  return 0;
}

/** Removes keys and tokens from a message a provider or its CLI wrote, including `key` in any shape. */
export function redactSecrets(text, key) {
  let redacted = redactKey(text, key);
  redacted = redacted.replace(/\b(Bearer|Basic)\s+[^\s"',]+/gi, '$1 [redacted]');
  redacted = redacted.replace(/("(?:api[_-]?key|key|token|secret|password|authorization)"\s*:\s*")[^"]*"/gi, '$1[redacted]"');
  for (const pattern of KEYS) redacted = redacted.replace(pattern, '[redacted]');
  return redacted;
}

/** Returns a copy of log text that is safe to share. */
export function redactLog(text, { home, token }) {
  let redacted = text;
  if (token) redacted = redacted.split(token).join('[token]');
  redacted = redactSecrets(redacted);
  if (home) redacted = redacted.split(home).join('~');
  return redacted;
}
