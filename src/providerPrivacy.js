import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Use the login account, never a request's cwd or a provider's environment,
// to decide which paths need protection. Do not probe those folders at startup.
const accountHome = process.platform === 'darwin' ? os.userInfo().homedir : null;
const personal = [
  'Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies',
  'Library/Mobile Documents', 'Library/CloudStorage', 'Library/Photos',
];

function protectedRoots(home) {
  const roots = ['/Volumes', '/Network', ...personal.map(folder => path.join(home, folder))];
  return roots.flatMap(root => [root, '/System/Volumes/Data' + root]);
}

const blocked = new Set(accountHome ? protectedRoots(accountHome).map(root => root.toLowerCase()) : []);

// Preflight runs outside the child sandbox. Check each component before
// following it, including relative link targets and paths through /var.
export function protectedPath(candidate) {
  if (!accountHome || !candidate) return false;
  const pending = (path.isAbsolute(candidate) ? candidate : process.cwd() + '/' + candidate).split('/');
  let current = '/';
  let links = 0;
  try {
    while (pending.length) {
      const component = pending.shift();
      if (!component || component === '.') continue;
      const next = path.resolve(current, component);
      if (blocked.has(next.toLowerCase())) return true;
      if (fs.lstatSync(next, { throwIfNoEntry: false })?.isSymbolicLink()) {
        if (++links > 40) return true;
        const target = fs.readlinkSync(next);
        if (path.isAbsolute(target)) current = '/';
        pending.unshift(...target.split('/'));
      } else current = next;
    }
    return false;
  } catch {
    return true;
  }
}

export const protectedProjectMessage = 'This project is in a protected macOS folder. Open a copy in a development folder such as ~/Developer, or attach the specific files in a chat outside the protected folder.';

// sandbox-exec installs the profile before replacing itself with the CLI.
// Its descendants inherit the same limits. Never retry without the profile.
export function providerCommand(executable, args, home = accountHome) {
  if (process.platform !== 'darwin') return [executable, args];
  const roots = protectedRoots(home);
  const params = roots.flatMap((root, i) => ['-D', `ROOT${i}=${root}`]);
  const filters = roots.map((_, i) => `(subpath (param "ROOT${i}"))`).join('\n');
  const profile = `(version 1)(allow default)(deny file-read* file-write* ${filters})`;
  return ['/usr/bin/sandbox-exec', [...params, '-p', profile, '--', executable, ...args]];
}
