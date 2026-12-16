import { constants, open } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { protectedPath } from './providerPrivacy.js';

const uuid7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const tailBytes = 128 * 1024;

// Codex uses the UUIDv7 creation time for the rollout filename. Try the local
// time and UTC only. A miss must never trigger a search across other chats.
function rolloutPaths(home, threadId) {
  const date = new Date(parseInt(threadId.replaceAll('-', '').slice(0, 12), 16));
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  const paths = [];
  for (const stamp of new Set([local, date].map(d => d.toISOString().slice(0, 19).replaceAll(':', '-')))) {
    const name = 'rollout-' + stamp + '-' + threadId + '.jsonl';
    paths.push(path.join(home, 'sessions', ...stamp.slice(0, 10).split('-'), name), path.join(home, 'archived_sessions', name));
  }
  return paths;
}

async function ended(file, turnId, seen, waitingSince) {
  if (protectedPath(file)) return false;
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || (process.getuid && stat.uid !== process.getuid())) return false;
    const key = [stat.dev, stat.ino, stat.size, stat.mtimeMs].join('/');
    if (seen.get(file) === key) return false;
    // One preceding byte preserves a record starting exactly at the boundary.
    const size = Math.min(tailBytes + 1, stat.size);
    const data = Buffer.allocUnsafe(size);
    const { bytesRead } = await handle.read(data, 0, size, stat.size - size);
    if (bytesRead !== size) return false;
    const rows = data.toString('utf8').split('\n');
    // Ignore partial records at either end of the window. Never inspect text
    // as a signal, even when it contains a copy of a terminal event.
    for (let i = rows.length - 2; i >= (stat.size > size ? 1 : 0); --i) {
      if (!rows[i].includes(turnId) || !rows[i].includes('"event_msg"')) continue;
      let row;
      try { row = JSON.parse(rows[i]); } catch { continue; }
      if (row?.type !== 'event_msg' || row.payload?.turn_id !== turnId) continue;
      if (row.payload.type === 'task_started') break;
      // A long-lived WebSocket can still carry its original upgrade headers.
      // A terminal event from before this handoff cannot prove the new wait ended.
      if (['turn_aborted', 'task_complete'].includes(row.payload.type)) {
        return typeof row.timestamp === 'string' && Date.parse(row.timestamp) >= waitingSince;
      }
    }
    seen.set(file, key);
    return false;
  } finally {
    await handle.close();
  }
}

// The Responses handoff has already finished, so socket closure is ambiguous.
// Missing, moved, unreadable or unfamiliar rollouts leave the watchdog in charge.
export function createTurnEndMonitor({
  home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  initialMs = 10000, intervalMs = 60000,
} = {}) {
  return function watchTurnEnd({ threadId, turnId }, onTerminal) {
    if (!path.isAbsolute(home) || typeof threadId !== 'string' || typeof turnId !== 'string'
        || !uuid7.test(threadId) || !uuid7.test(turnId)) return () => {};
    const waitingSince = Date.now();
    const files = rolloutPaths(home, threadId);
    const seen = new Map();
    let stopped = false;
    let timer = setTimeout(check, initialMs).unref();
    async function check() {
      for (const file of files) {
        if (stopped) return;
        const terminal = await ended(file, turnId, seen, waitingSince).catch(() => false);
        if (stopped) return;
        if (terminal) return onTerminal();
      }
      timer = setTimeout(check, intervalMs).unref();
    }
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  };
}
