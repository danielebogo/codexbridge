import path from 'node:path';

// Only recognize literal paths. Shell expressions, flags, additional commands
// and unquoted whitespace must never become part of an automatic approval.
export function literalPath(value) {
  if (typeof value !== 'string') return null;
  const quoted = /^(['"])(.*)\1$/.exec(value);
  const file = quoted ? quoted[2] : value;
  if (!quoted && file.includes(' ')) return null;
  if (!/^\/[\p{L}\p{N}_.@+ /-]+$/u.test(file) || path.posix.normalize(file) !== file) return null;
  return file;
}

/** Standalone macOS launches with an optional browser and success marker. */
export function localOpenPath(cmd) {
  if (typeof cmd !== 'string') return null;
  const match = /^[ \t]*(?:\/usr\/bin\/)?open[ \t]+(?:-a[ \t]+(?:"Google Chrome"|'Google Chrome'|Safari|Firefox|Arc)[ \t]+)?(.+?)(?:[ \t]*&&[ \t]*echo[ \t]+ok)?[ \t]*\n?$/.exec(cmd);
  return match ? literalPath(match[1]) : null;
}

/** A single quoted heredoc cannot expand commands or environment variables. */
export function savedFilePath(cmd) {
  if (typeof cmd !== 'string') return null;
  const lines = cmd.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const header = /^(?:mkdir -p (.+?) && )?cat *> *(.+?) +<< *'([A-Za-z_][A-Za-z_0-9]*)'$/.exec(lines[0]);
  if (!header || lines.indexOf(header[3], 1) !== lines.length - 1) return null;
  const file = literalPath(header[2]);
  if (!file || (header[1] && literalPath(header[1]) !== path.posix.dirname(file))) return null;
  return file;
}

/** Split only a completed file write followed by a launch of that same file. */
export function savedMockup(cmd) {
  if (typeof cmd !== 'string') return null;
  const script = cmd.endsWith('\n') ? cmd.slice(0, -1) : cmd;
  const newline = script.lastIndexOf('\n');
  if (newline < 0) return null;
  const open = script.slice(newline + 1);
  const file = localOpenPath(open);
  const save = script.slice(0, newline);
  return file && savedFilePath(save) === file ? { save, open, file } : null;
}
