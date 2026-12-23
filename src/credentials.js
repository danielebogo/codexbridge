// API keys of HTTP connections, kept apart from config.json in a file only this user can read.
// Failure modes: a key other users can read, a half-written file, a key sent to an endpoint it
// was not saved for, a key in a Time Machine backup, and a key quoted in an error message.
//
// Each key is bound to the origin it was saved for. Pointing a connection at another endpoint
// in config.json therefore needs the key again, rather than sending it somewhere new.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const FILE = 'credentials.json';
const KEY = /^[\x21-\x7e]{1,4096}$/;

/** Keeps the file out of Time Machine. The setting stays with the file when it is renamed. */
function excludeFromBackup(file) {
  if (process.platform === 'darwin') execFileSync('/usr/bin/tmutil', ['addexclusion', file], { stdio: 'ignore', timeout: 10_000 });
}

function origin(connection) {
  if (connection.method === 'cli' || !connection.baseUrl) throw new Error(`${connection.name ?? connection.id} does not use an API key.`);
  return new URL(connection.baseUrl).origin;
}

/** Reads the saved keys, refusing a file that other users could read. Messages never quote the file. */
function readAll(directory) {
  const file = path.join(directory, FILE);
  let stat;
  try { stat = fs.lstatSync(file); } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  if (!stat.isFile() || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) throw new Error(`${file} must be a file owned by this user.`);
  if (stat.mode & 0o077) throw new Error(`${file} can be read by other users. Run chmod 600 ${JSON.stringify(file)}, then replace the keys it holds.`);
  let saved;
  try { saved = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw new Error(`${file} is not valid JSON. Remove it and enter the API keys again.`); }
  if (!saved || !saved.credentials || typeof saved.credentials !== 'object' || Array.isArray(saved.credentials)) throw new Error(`${file} has an unexpected format. Remove it and enter the API keys again.`);
  return saved.credentials;
}

function writeAll(directory, credentials, exclude) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, FILE);
  const temporary = path.join(directory, `.${FILE}-${randomUUID()}`);
  try {
    const descriptor = fs.openSync(temporary, 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, `${JSON.stringify({ version: 1, credentials }, null, 2)}\n`);
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
    try { exclude(temporary); } catch { throw new Error('Could not exclude the API keys from Time Machine. Nothing was saved.'); }
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
}

/** Saves or replaces a connection's key. Call it under the configuration lock. */
export function saveCredential(directory, connection, value, { exclude = excludeFromBackup } = {}) {
  const key = String(value).trim();
  const endpoint = origin(connection);
  if (!KEY.test(key)) throw new Error('Paste the API key alone, without spaces or line breaks.');
  writeAll(directory, { ...readAll(directory), [connection.id]: { key, origin: endpoint } }, exclude);
}

/** Returns the key saved for this connection and its endpoint, or null when there is none. */
export function readCredential(directory, connection) {
  const saved = readAll(directory)[connection.id];
  return saved && saved.origin === origin(connection) && typeof saved.key === 'string' ? saved.key : null;
}

/** Forgets a connection's key. Call it under the configuration lock. */
export function removeCredential(directory, id, { exclude = excludeFromBackup } = {}) {
  const { [id]: removed, ...others } = readAll(directory);
  if (removed) writeAll(directory, others, exclude);
}
