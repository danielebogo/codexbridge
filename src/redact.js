// Removes what a shared diagnostics report must never carry: API keys, bearer tokens, the
// bridge's own access token and the user's home folder, which names the user.
//
// Failure modes: keys in headers, JSON fields or plain text, the token inside request paths,
// and home paths in working directories and errors.

/** Known key shapes, matched whole so nothing of the key survives. */
const KEYS = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bnvapi-[A-Za-z0-9_-]{8,}/g,
  /\bxai-[A-Za-z0-9_-]{8,}/g,
  /\bAIza[A-Za-z0-9_-]{20,}/g,
];

/** Returns a copy of log text that is safe to share. */
export function redactLog(text, { home, token }) {
  let redacted = text;
  if (token) redacted = redacted.split(token).join('[token]');
  redacted = redacted.replace(/\b(Bearer|Basic)\s+[^\s"',]+/gi, '$1 [redacted]');
  redacted = redacted.replace(/("(?:api[_-]?key|key|token|secret|password|authorization)"\s*:\s*")[^"]*"/gi, '$1[redacted]"');
  for (const pattern of KEYS) redacted = redacted.replace(pattern, '[redacted]');
  if (home) redacted = redacted.split(home).join('~');
  return redacted;
}
