// Failure modes: a key other users can read, a half-written file, a key sent to an endpoint
// it was not saved for, a key in a Time Machine backup, and a key in an error message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readCredential, removeCredential, saveCredential } from '../src/credentials.js';

const key = 'sk-test-0123456789abcdef';
const openRouter = { id: 'openrouter-work', provider: 'openrouter', method: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' };
const local = { id: 'custom-lab', provider: 'custom', method: 'api', baseUrl: 'http://127.0.0.1:8080/v1' };

function directory(t) {
  const created = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-credentials-'));
  t.after(() => fs.rmSync(created, { recursive: true, force: true }));
  return created;
}

/** Records the files that would be excluded from Time Machine. */
function excluded() {
  const files = [];
  const exclude = (file) => files.push(fs.readFileSync(file, 'utf8'));
  return { files, exclude };
}

test('test_saveCredential_newKey_isPrivateAndReadableOnlyForItsEndpoint', (t) => {
  const bridge = directory(t);
  const backup = excluded();

  saveCredential(bridge, openRouter, `  ${key}\n`, { exclude: backup.exclude });

  const file = path.join(bridge, 'credentials.json');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(readCredential(bridge, openRouter), key);
  assert.equal(readCredential(bridge, { ...openRouter, baseUrl: 'https://openrouter.ai/api/v2' }), key, 'the same origin');
  assert.equal(readCredential(bridge, { ...openRouter, baseUrl: 'https://evil.example/api/v1' }), null);
  assert.equal(readCredential(bridge, { ...openRouter, id: 'openrouter-home' }), null);
  // The exclusion is set before the file takes its final name, so it moves with it.
  assert.equal(backup.files.length, 1);
  assert.match(backup.files[0], /sk-test/);
  assert.deepEqual(fs.readdirSync(bridge), ['credentials.json']);
});

test('test_saveCredential_replacementAndRemoval_keepOtherConnections', (t) => {
  const bridge = directory(t);
  const { exclude } = excluded();
  saveCredential(bridge, openRouter, key, { exclude });
  saveCredential(bridge, local, 'local-key', { exclude });

  saveCredential(bridge, openRouter, 'sk-replaced', { exclude });
  assert.equal(readCredential(bridge, openRouter), 'sk-replaced');
  removeCredential(bridge, openRouter.id);
  removeCredential(bridge, 'never-saved');

  assert.equal(readCredential(bridge, openRouter), null);
  assert.equal(readCredential(bridge, local), 'local-key');
});

test('test_saveCredential_invalidKeyOrCliConnection_isRefusedWithoutTheKey', (t) => {
  const bridge = directory(t);
  const { exclude } = excluded();

  for (const value of ['', '   ', 'two words', 'line\nbreak', 'x'.repeat(4097)]) {
    assert.throws(() => saveCredential(bridge, openRouter, value, { exclude }), (error) => !error.message.includes(value.trim() || '\u0000'));
  }
  assert.throws(() => saveCredential(bridge, { id: 'claude', provider: 'claude', method: 'cli' }, key, { exclude }), /does not use an API key/);
  assert.equal(fs.existsSync(path.join(bridge, 'credentials.json')), false);
});

test('test_saveCredential_exclusionFails_leavesThePreviousFile', (t) => {
  const bridge = directory(t);
  saveCredential(bridge, openRouter, key, excluded());

  assert.throws(
    () => saveCredential(bridge, openRouter, 'sk-new', { exclude: () => { throw new Error('tmutil failed'); } }),
    /Time Machine/,
  );

  assert.equal(readCredential(bridge, openRouter), key);
  assert.deepEqual(fs.readdirSync(bridge), ['credentials.json']);
});

test('test_readCredential_fileOthersCanRead_failsLoudly', (t) => {
  const bridge = directory(t);
  assert.equal(readCredential(bridge, openRouter), null);
  saveCredential(bridge, openRouter, key, excluded());
  fs.chmodSync(path.join(bridge, 'credentials.json'), 0o644);

  assert.throws(() => readCredential(bridge, openRouter), /chmod 600/);
});

test('test_readCredential_malformedFile_failsWithoutItsContents', (t) => {
  const bridge = directory(t);
  fs.writeFileSync(path.join(bridge, 'credentials.json'), `{"credentials": "${key}"`, { mode: 0o600 });

  assert.throws(() => readCredential(bridge, openRouter), (error) => /credentials\.json/.test(error.message) && !error.message.includes(key));
});

test('test_readCredential_nullCredentials_failsAsAnUnexpectedFormat', (t) => {
  const bridge = directory(t);
  fs.writeFileSync(path.join(bridge, 'credentials.json'), JSON.stringify({ version: 1, credentials: null }), { mode: 0o600 });

  assert.throws(() => readCredential(bridge, openRouter), /unexpected format/);
});

test('test_saveCredential_onThisMac_isExcludedFromTimeMachine', { skip: process.platform !== 'darwin' }, (t) => {
  const bridge = directory(t);

  saveCredential(bridge, openRouter, key);

  const output = execFileSync('/usr/bin/tmutil', ['isexcluded', path.join(bridge, 'credentials.json')], { encoding: 'utf8' });
  assert.match(output, /\[Excluded\]/);
});
