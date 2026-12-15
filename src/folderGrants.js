import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

// Each permission is independent. Deleting its file from the menu bar takes
// effect at the next handoff, without restarting the bridge or rewriting a list.
function location(home, provider, folder, threadId) {
  const record = JSON.stringify({ provider, folder, threadId });
  const key = createHash('sha256').update(record).digest('hex');
  const directory = path.join(home, 'folder-grants');
  return { directory, file: path.join(directory, key + '.json'), record };
}

function privateDirectory(directory) {
  const stat = fs.lstatSync(directory);
  return stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077);
}

function matches(home, provider, folder, threadId) {
  const { directory, file, record } = location(home, provider, folder, threadId);
  try {
    if (!privateDirectory(home) || !privateDirectory(directory)) return false;
    const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const stat = fs.fstatSync(fd);
      return stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() &&
        !(stat.mode & 0o077) && stat.size === Buffer.byteLength(record) && fs.readFileSync(fd, 'utf8') === record;
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    // Absent, unreadable or concurrently revoked permissions require a new decision.
    return false;
  }
}

export function hasGrant({ home, provider, threadId }, folder) {
  return Boolean(home && threadId && (matches(home, provider, folder, null) || matches(home, provider, folder, threadId)));
}

export function saveGrant({ home, provider, threadId }, folder, scope) {
  if (!home || !threadId || !path.isAbsolute(folder) || !privateDirectory(home)) throw new Error('Invalid folder permission scope.');
  const { directory, file, record } = location(home, provider, folder, scope === 'chat' ? threadId : null);
  fs.mkdirSync(directory, { mode: 0o700, recursive: true });
  if (!privateDirectory(directory) || Buffer.byteLength(record) > 65536) throw new Error('Invalid folder permission storage.');
  const temporary = path.join(directory, '.' + randomUUID());
  try {
    fs.writeFileSync(temporary, record, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
