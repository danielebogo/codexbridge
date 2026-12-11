// Serializes commands that read, change and publish config.json.
//
// Failure modes: two commands publishing from the same read, a command killed while it
// holds the lock, two commands taking over the same dead lock, and a lock that never ends.
//
// The lock is a directory holding one file named after its owner. Renaming a prepared
// directory onto it succeeds only while it is missing or empty, and a dead owner is
// removed by its unique name, so a takeover can never remove the next owner. It needs no
// platform tool, and stays separate from the macOS service lock install.sh holds meanwhile.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const RETRY_MS = 20;

function isAbandoned(owner) {
  const pid = Number.parseInt(owner, 10);
  // An update never yields, so this process cannot be waiting for a lock it still holds.
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; }
}

/** Empties a lock left by a dead owner, and removes an empty one. */
function clearAbandoned(lock) {
  try {
    for (const owner of fs.readdirSync(lock)) if (isAbandoned(owner)) fs.rmSync(path.join(lock, owner), { force: true });
    fs.rmdirSync(lock);
  } catch (error) { if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error; }
}

function acquire(claim, lock) {
  try { fs.renameSync(claim, lock); return true; }
  // Windows reports EPERM when the destination exists.
  catch (error) { if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(error.code)) throw error; }
  return false;
}

/**
 * Runs an update while no other command can change the configuration.
 *
 * The update must read the configuration itself and return synchronously. Providers are
 * never contacted under the lock, so each owner holds it only for a moment.
 */
export async function withConfigLock(configFile, update, timeoutMs = 10000) {
  const lock = `${configFile}.lock`;
  const owner = `${process.pid}-${randomUUID()}`;
  const claim = `${lock}.${owner}`;
  fs.mkdirSync(path.dirname(configFile), { recursive: true, mode: 0o700 });
  try {
    fs.mkdirSync(claim, { mode: 0o700 });
    fs.writeFileSync(path.join(claim, owner), '');
    const deadline = Date.now() + timeoutMs;
    while (!acquire(claim, lock)) {
      if (Date.now() >= deadline) throw new Error(`Another command is changing the bridge models. Try again. If no command is running, delete ${lock}.`);
      clearAbandoned(lock);
      await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    }
  } finally { fs.rmSync(claim, { recursive: true, force: true }); }
  try { return update(); }
  finally {
    fs.rmSync(path.join(lock, owner), { force: true });
    clearAbandoned(lock);
  }
}
