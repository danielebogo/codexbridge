// Failure modes of the diagnostics the app reads and exports:
// - A report that carries API keys, account addresses, the access token or the user's name
// - A report that fails when the bridge is stopped, instead of saying so
// - A log so long that the report grows without bound
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const run = promisify(execFile);
const appState = fileURLToPath(new URL('../scripts/app-state.js', import.meta.url));
const apiKey = 'sk-test-0123456789abcdef';

function home() {
  const userHome = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-export-'));
  const directory = path.join(userHome, '.codex-claude-bridge');
  fs.mkdirSync(directory);
  fs.mkdirSync(path.join(userHome, 'Library/Logs'), { recursive: true });
  fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({
    connections: [{ id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl: 'https://private-host.example/v1' }],
    models: [{ slug: 'lab--model', displayName: 'Lab Model', provider: 'custom', connection: 'custom-lab', model: 'vendor/model' }],
  }));
  fs.writeFileSync(path.join(directory, 'credentials.json'), JSON.stringify({ version: 1, credentials: { 'custom-lab': { key: apiKey, origin: 'https://private-host.example' } } }), { mode: 0o600 });
  const lines = Array.from({ length: 900 }, (_, index) => `line ${index} cwd ${userHome}/Projects authorization: Bearer ${apiKey}`);
  fs.writeFileSync(path.join(userHome, 'Library/Logs/codex-claude-bridge.log'), lines.join('\n'));
  return userHome;
}

test('test_appStateExport_stoppedBridge_givesARedactedReport', async () => {
  const userHome = home();

  const { stdout } = await run(process.execPath, [appState, 'export'], { env: { HOME: userHome, PATH: process.env.PATH } });

  const report = JSON.parse(stdout);
  assert.doesNotMatch(stdout, new RegExp(apiKey));
  assert.doesNotMatch(stdout, /private-host/);
  assert.doesNotMatch(stdout, new RegExp(userHome));
  assert.deepEqual(report.connections.map(({ id, method, billing, hasKey }) => ({ id, method, billing, hasKey })), [{ id: 'custom-lab', method: 'api', billing: 'metered', hasKey: true }]);
  assert.deepEqual(report.models, [{ slug: 'lab--model', provider: 'custom', connection: 'custom-lab', visible: true }]);
  assert.equal(report.log.length, 500);
  assert.match(report.log.at(-1), /^line 899 cwd ~\/Projects authorization: Bearer \[redacted\]$/);
  assert.equal(typeof report.diagnostics === 'object', true);
});

test('test_appStateExport_credentialsReadableByOthers_redactsTheHomePathInTheError', async () => {
  const userHome = home();
  fs.chmodSync(path.join(userHome, '.codex-claude-bridge/credentials.json'), 0o644);

  const { stdout } = await run(process.execPath, [appState, 'export'], { env: { HOME: userHome, PATH: process.env.PATH } });

  const report = JSON.parse(stdout);
  assert.doesNotMatch(stdout, new RegExp(userHome));
  assert.match(report.credentialsError, /^~\/\.codex-claude-bridge\/credentials\.json can be read by other users\./);
});

test('test_appStateCredits_withoutOpenRouter_listsNothing', async () => {
  const { stdout } = await run(process.execPath, [appState, 'credits'], { env: { HOME: home(), PATH: process.env.PATH } });

  assert.deepEqual(JSON.parse(stdout), { credits: [] });
});
