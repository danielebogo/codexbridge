import fs from 'node:fs';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

// Use the login account, never a request's cwd or a provider's environment,
// to decide which paths need protection. Do not probe those folders at startup.
const accountHome = process.platform === 'darwin' ? os.userInfo().homedir : null;
const personal = [
  'Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Movies',
  'Library/Mobile Documents', 'Library/CloudStorage', 'Library/Photos',
];

function personalFolders(home) {
  return ['/Volumes', '/Network', ...personal.map(folder => path.join(home, folder))];
}

function protectedRoots(home) {
  return personalFolders(home).flatMap(root => [root, '/System/Volumes/Data' + root]);
}

const blocked = new Set(accountHome ? protectedRoots(accountHome).map(root => root.toLowerCase()) : []);
const folderBoundary = /^($|[/\s"'\x60;,|&()<>\\])/;

// Literal paths in tool arguments are hints. Codex still enforces the actual
// filesystem permissions, including for paths computed inside scripts.
export function mentionedFolders(text, covered) {
  if (!accountHome) return [];
  let expanded = text.replace(/\\+ /g, ' ').replace(/(?:~|\$HOME|\$\{HOME\})(?=\/)/g, accountHome)
    .replaceAll('/System/Volumes/Data/', '/').toLowerCase();
  // Normalize literal absolute paths without probing them, even for a command
  // such as "cat ~/Developer/../Desktop/notes.txt" from a regular project.
  if (expanded.includes('/.')) {
    expanded = expanded.replace(/\/[^\s"'\x60;,|&()<>\\]+/g, token => path.posix.normalize(token));
  }
  for (const folder of covered) {
    expanded = expanded.replaceAll(folder.toLowerCase(), (match, index) =>
      folderBoundary.test(expanded.slice(index + match.length)) ? '' : match);
  }
  return personalFolders(accountHome).filter(root =>
    expanded.split(root.toLowerCase()).slice(1).some(suffix => folderBoundary.test(suffix)));
}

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

// Native sessions are scoped by cwd. Keep the same empty directory across
// resumes and compaction without resolving or opening the protected project.
// `isolate` does the same for a CLI that would load a project's hooks and servers.
export function providerWorkspace(project, { isolate = false } = {}) {
  const protectedProject = protectedPath(project);
  if (!protectedProject && !isolate) {
    return { cwd: project && fs.existsSync(project) ? project : os.homedir(), isolated: false, protectedProject };
  }
  const key = createHash('sha256').update(project ?? '').digest('hex');
  const cwd = path.join(os.tmpdir(), 'ccb-chat-' + key);
  try {
    if (protectedPath(cwd)) throw new Error('Protected temporary directory');
    fs.mkdirSync(cwd, { recursive: true, mode: 0o500 });
    const info = fs.lstatSync(cwd);
    if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o500 || fs.readdirSync(cwd).length) {
      throw new Error('Unsafe temporary directory');
    }
    return { cwd, isolated: true, protectedProject };
  } catch {
    return { error: 'Codex Bridge could not prepare an empty directory for this chat. Check your macOS temporary folder permissions and retry.' };
  }
}

// sandbox-exec installs the profile before replacing itself with the CLI.
// Its descendants inherit the same limits. Never retry without the profile.
export function providerCommand(executable, args, home = accountHome) {
  if (process.platform !== 'darwin') return [executable, args];
  const roots = protectedRoots(home);
  // Provider processes run as the user, but only the bridge may save approvals.
  const bridgeHome = process.env.CODEX_CLAUDE_BRIDGE_HOME || path.join(home, '.codex-claude-bridge');
  const grants = path.resolve(bridgeHome, 'folder-grants');
  roots.push(grants, '/System/Volumes/Data' + grants);
  const params = roots.flatMap((root, i) => ['-D', `ROOT${i}=${root}`]);
  const filters = roots.map((_, i) => `(subpath (param "ROOT${i}"))`).join('\n');
  const profile = `(version 1)(allow default)(deny file-read* file-write* ${filters})`;
  return ['/usr/bin/sandbox-exec', [...params, '-p', profile, '--', executable, ...args]];
}
