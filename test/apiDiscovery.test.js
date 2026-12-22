// Failure modes of listing an API account's models:
// - Hundreds of models flooding the picker, or a catalog read for an account nobody asked about
// - A missing or refused key reported as an outage, or the key appearing in the output
// - An endpoint that is down reported as a sign-in problem
// - A catalog without names or context sizes that cannot be added
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { routeSlug } from '../src/connections.js';
import { saveCredential } from '../src/credentials.js';

const run = promisify(execFile);
const appState = fileURLToPath(new URL('../scripts/app-state.js', import.meta.url));
const command = fileURLToPath(new URL('../scripts/codexbridge.js', import.meta.url));
const apiKey = 'sk-test-0123456789abcdef';
const catalog = { data: [{ id: 'vendor/a', name: 'Vendor A', context_length: 131072 }, { id: 'vendor/b' }, { id: 'vendor/thinker', supported_parameters: ['tools', 'reasoning'] }] };

/** A bridge home with one API account, and an endpoint that answers as `reply` says. */
async function fixture(t, reply, { saveKey = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-api-discovery-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    reply(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
  const bridge = path.join(home, '.codex-claude-bridge');
  fs.mkdirSync(bridge, { mode: 0o700 });
  const configFile = path.join(bridge, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ port: 18787, models: [], connections: [{ id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl }] }));
  if (saveKey) saveCredential(bridge, { id: 'custom-lab', method: 'api', baseUrl }, apiKey, { exclude: () => {} });
  const env = { HOME: home, PATH: '', CODEX_CLAUDE_BRIDGE_HOME: bridge };
  return {
    requests, configFile,
    catalogs: async (...args) => JSON.parse((await run(process.execPath, [appState, 'catalogs', ...args], { env })).stdout),
    cli: (...args) => run(process.execPath, [command, ...args], { env }),
  };
}

const json = (status, body) => (res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

test('test_catalogs_apiAccount_isReadOnlyWhenNamed', async (t) => {
  const f = await fixture(t, json(200, catalog));

  const everyone = await f.catalogs();
  const named = await f.catalogs('custom-lab');

  assert.equal(everyone.catalogs.some((entry) => entry.connection === 'custom-lab'), false);
  assert.deepEqual(named.catalogs, [{ provider: 'custom', connection: 'custom-lab', models: [{ model: 'vendor/a', name: 'Vendor A' }, { model: 'vendor/b', name: 'vendor/b' }, { model: 'vendor/thinker', name: 'vendor/thinker' }] }]);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, '/v1/models');
  assert.equal(f.requests[0].headers.authorization, `Bearer ${apiKey}`);
});

test('test_add_apiAccountModel_addsOnlyThatModelWithItsContext', async (t) => {
  const f = await fixture(t, json(200, catalog));

  await f.cli('add', 'custom-lab', 'vendor/a');

  const config = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  assert.deepEqual(config.models, [{ slug: routeSlug('custom-lab', 'vendor/a'), displayName: 'Vendor A (Lab)', provider: 'custom', model: 'vendor/a', discovered: true, reasoningEfforts: [], contextWindow: 131072, connection: 'custom-lab' }]);
  assert.equal(Object.keys(config).some((key) => key.startsWith('undefined')), false);
});

test('test_add_apiReasoningModel_offersEffortLevels', async (t) => {
  const f = await fixture(t, json(200, catalog));

  await f.cli('add', 'custom-lab', 'vendor/thinker');

  const [model] = JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models;
  assert.deepEqual(model.reasoningEfforts, ['low', 'medium', 'high']);
});

for (const [name, reply, saveKey, reason] of [
  ['keyRefused', json(401, { error: { message: `bad key ${apiKey}` } }), true, 'signedOut'],
  ['noKey', json(200, catalog), false, 'signedOut'],
  ['endpointDown', json(503, { error: { message: 'maintenance' } }), true, 'failed'],
  ['notACatalog', json(200, { models: 'none' }), true, 'failed'],
]) test(`test_catalogs_apiAccount_${name}_reports${reason}WithoutTheKey`, async (t) => {
  const f = await fixture(t, reply, { saveKey });

  const result = await f.catalogs('custom-lab');

  assert.deepEqual(result, { catalogs: [], problems: [{ provider: 'custom', connection: 'custom-lab', reason }] });
  assert.equal(f.requests.length, saveKey ? 1 : 0);
});

test('test_add_apiAccountRefusingItsKey_explainsWithoutTheKey', async (t) => {
  const f = await fixture(t, json(401, { error: { message: `bad key ${apiKey}` } }));

  const error = await f.cli('add', 'custom-lab', 'vendor/a').then(() => null, (failure) => failure);

  assert.match(error.stderr, /Lab refused its API key\. Replace the key in Codex Bridge\./);
  assert.doesNotMatch(error.stderr, new RegExp(apiKey));
});
