// Failure modes when 0.3.0 starts on a 0.2.2 installation the app update left untouched:
// - Routes or picker visibility that differ from what 0.2.2 showed
// - The app failing to read a configuration without accounts, credentials or a usage record
// - A provider login the configuration never named missing from the app
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
// The app's service check probes the configured port: a listener the test owns keeps it off the installed bridge.
const serviceListener = http.createServer((req, res) => { res.statusCode = 404; res.end(); });
await new Promise((resolve) => serviceListener.listen(0, '127.0.0.1', resolve));
const userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-migration-022-'));
const directory = path.join(userHome, '.codex-claude-bridge');
fs.mkdirSync(directory, { mode: 0o700 });
fs.writeFileSync(
  path.join(directory, 'config.json'),
  fs.readFileSync(new URL('./fixtures/config-0.2.2.json', import.meta.url), 'utf8').replaceAll('BIN', path.join(userHome, 'bin'))
    .replace('"port": 18787', `"port": ${serviceListener.address().port}`),
  { mode: 0o600 },
);
const token = 'c'.repeat(64);
fs.writeFileSync(path.join(directory, 'local-auth.json'), JSON.stringify({ token, installationId: 'd'.repeat(32) }), { mode: 0o600 });
process.env.CODEX_CLAUDE_BRIDGE_HOME = directory;
const { createBridge } = await import('../src/server.js');
const { loadConfig } = await import('../src/config.js');
const { State } = await import('../src/state.js');
const appState = fileURLToPath(new URL('../scripts/app-state.js', import.meta.url));
// The picker 0.2.2 showed after one Claude model was hidden and Gemini removed.
const pickerOf022 = [
  ['claude-opus-5-5', false], ['claude-fable-5-2', false], ['claude-fable-5-1', false], ['grok-4.7', true], ['gemini-4-hydrogen', false],
];

test.after(async () => {
  await new Promise((resolve) => serviceListener.close(resolve));
  fs.rmSync(userHome, { recursive: true, force: true });
});

test('test_appState_022Installation_describesTheSamePickerAndProviderLogins', async () => {
  const { stdout } = await run(process.execPath, [appState], { env: { HOME: userHome, PATH: process.env.PATH } });

  const snapshot = JSON.parse(stdout);
  assert.equal(snapshot.modelsError, undefined);
  assert.equal(snapshot.credentialsError, undefined);
  assert.deepEqual(snapshot.models.map(({ id, visible }) => [id, visible]), pickerOf022);
  assert.deepEqual(snapshot.connections.map(({ id, method, enabled }) => [id, method, enabled]), [
    ['claude', 'cli', true], ['grok', 'cli', true], ['antigravity', 'cli', true],
  ]);
  assert.deepEqual(snapshot.removedLogins, []);
});

test('test_appStateUsage_022Installation_startsEmpty', async () => {
  const { stdout } = await run(process.execPath, [appState, 'usage'], { env: { HOME: userHome, PATH: process.env.PATH } });

  assert.deepEqual(JSON.parse(stdout), { version: 1, days: {} });
});

test('test_bridgeCatalog_022Installation_listsTheModels022Showed', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ models: [{ slug: 'gpt-test', display_name: 'GPT Test', visibility: 'list', priority: 1 }] }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const state = new State(path.join(directory, 'state.json'));
  const bridge = createBridge({ ...loadConfig(), upstream: `http://127.0.0.1:${upstream.address().port}`, logLevel: 'error' }, state);
  t.after(async () => {
    clearTimeout(state.timer);
    for (const server of [upstream, bridge.server]) {
      server.closeAllConnections();
      if (server.listening) await new Promise((resolve) => server.close(resolve));
    }
  });
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));

  const response = await fetch(`http://127.0.0.1:${bridge.server.address().port}/${token}/backend-api/codex/models?client_version=0.158.0`, {
    headers: { authorization: 'Bearer test', 'chatgpt-account-id': 'account-a' },
  });

  assert.equal(response.status, 200);
  // Hidden models stay in the catalog so existing chats keep their route; only listed ones reach the picker.
  const models = (await response.json()).models.filter(({ slug }) => slug !== 'gpt-test');
  assert.deepEqual(models.map(({ slug, visibility }) => [slug, visibility === 'list']), pickerOf022);
});
