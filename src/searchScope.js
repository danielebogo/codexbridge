import os from 'node:os';

// macOS can prompt for each protected library visited during one recursive scan.
const broadRoots = new Set(['/', '/Users', '/Volumes', '~', '$HOME', '${HOME}', os.homedir()]);

/** Leave native shell access available to clients without a Codex executor. */
export function nativeSearchDenials() {
  return [...broadRoots].flatMap(root => [`Bash(find ${root} *)`, `Bash(/usr/bin/find ${root} *)`]);
}

// Catch common accidental scans in structured shell requests, including a find
// in a command list. This is not a shell parser or a substitute for sandboxing.
export function isBroadSearch({ cmd, command, workdir }) {
  const input = cmd ?? command;
  if (Array.isArray(input)) {
    if (!input.every(part => typeof part === 'string')) return false;
    const shell = /^(?:ba|z)?sh$/.test(input[0]?.split('/').pop()) && /^-[a-z]*c$/.test(input[1]);
    return isBroadSearch({ cmd: shell ? input[2] : input.join(' '), workdir });
  }
  if (typeof input !== 'string') return false;
  for (const part of input.split(/[;|&\n]/)) {
    const match = part.trim().match(/^(?:\/usr\/bin\/)?(?:find(?:\s+-[HLPEXdsx]+)*|rg\s+--files)\s+([^\s]+)/);
    if (!match) continue;
    const target = match[1].replace(/^['"]|['"]$/g, '');
    const root = target === '.' && typeof workdir === 'string' ? workdir : target;
    if (broadRoots.has(root.replace(/\/+$/, '') || '/')) return true;
  }
  return false;
}
