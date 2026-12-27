// Failure modes of listing an API account's models:
// - Hundreds of models flooding the picker, or a catalog read for an account nobody asked about
// - A missing or refused key reported as an outage, or the key appearing in the output
// - An endpoint that is down reported as a sign-in problem
// - A key called proved although the endpoint lists its models to anyone
// - A key called proved because the request without it met an outage or a rate limit
// - An account paused by the budget that still pays for the check of its key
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
import { claudeEntries } from '../src/catalog.js';
import { modelRoutesFromConfig } from '../src/modelConfig.js';

const run = promisify(execFile);
const appState = fileURLToPath(new URL('../scripts/app-state.js', import.meta.url));
const command = fileURLToPath(new URL('../scripts/codexbridge.js', import.meta.url));
const apiKey = 'sk-test-0123456789abcdef';
const catalog = { data: [
  { id: 'vendor/a', name: 'Vendor A', context_length: 131072 },
  { id: 'vendor/b' },
  { id: 'vendor/thinker', supported_parameters: ['tools', 'reasoning'] },
  { id: 'vendor/vision', name: 'Vision', supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'] }, pricing: { prompt: '0.0000004', completion: '0.0000016' } },
  { id: 'vendor/chat-only', supported_parameters: ['temperature'] },
  { id: 'vendor/free:free', supported_parameters: ['tools'], pricing: { prompt: '0', completion: '0' } },
] };

/** A bridge home with one API account, and an endpoint that answers as `reply` says. */
async function fixture(t, reply, { saveKey = true } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-api-discovery-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    reply(res, req);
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
    providers: async () => JSON.parse((await run(process.execPath, [appState, 'providers'], { env })).stdout),
    cli: (...args) => run(process.execPath, [command, ...args], { env }),
  };
}

const json = (status, body) => (res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

const withKey = (res, req) => json(req.headers.authorization ? 200 : 401, catalog)(res);

test('test_catalogs_apiAccount_isReadOnlyWhenNamed', async (t) => {
  const f = await fixture(t, withKey);

  const everyone = await f.catalogs();
  const named = await f.catalogs('custom-lab');

  assert.equal(everyone.catalogs.some((entry) => entry.connection === 'custom-lab'), false);
  assert.deepEqual(named.catalogs, [{ provider: 'custom', connection: 'custom-lab', models: [
    { model: 'vendor/a', name: 'Vendor A', contextWindow: 131072 },
    { model: 'vendor/b', name: 'vendor/b' },
    { model: 'vendor/thinker', name: 'vendor/thinker' },
    { model: 'vendor/vision', name: 'Vision', images: true, pricing: { input: 0.4, output: 1.6 } },
    { model: 'vendor/free:free', name: 'vendor/free:free', pricing: { input: 0, output: 0 } },
  ] }], 'a model that cannot call tools cannot work in Codex');
  // The second one goes without the key, to learn whether the list proves it.
  assert.deepEqual(f.requests.map(({ url, headers }) => [url, headers.authorization]), [['/v1/models', `Bearer ${apiKey}`], ['/v1/models', undefined]]);
});

test('test_add_apiAccountModel_addsOnlyThatModelWithItsContext', async (t) => {
  const f = await fixture(t, json(200, catalog));

  await f.cli('add', 'custom-lab', 'vendor/a');

  const config = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  assert.deepEqual(config.models, [{ slug: routeSlug('custom-lab', 'vendor/a'), displayName: 'Vendor A (Lab)', provider: 'custom', model: 'vendor/a', discovered: true, reasoningEfforts: [], contextWindow: 131072, connection: 'custom-lab' }]);
  assert.equal(Object.keys(config).some((key) => key.startsWith('undefined')), false);
});

test('test_add_apiVisionModel_acceptsImagesAndKeepsItsPrice', async (t) => {
  const f = await fixture(t, json(200, catalog));

  await f.cli('add', 'custom-lab', 'vendor/vision');

  const user = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  const [model] = user.models;
  assert.deepEqual(model.inputModalities, ['text', 'image']);
  assert.deepEqual(model.pricing, { input: 0.4, output: 1.6 });
  const [entry] = claudeEntries(modelRoutesFromConfig(user, {}), { contextWindow: () => 0 });
  assert.deepEqual(entry.input_modalities, ['text', 'image']);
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

test('test_models_invalidCapabilities_areRejected', () => {
  const connections = [{ id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl: 'https://models.example.test/v1' }];
  for (const bad of [{ inputModalities: ['audio'] }, { inputModalities: 'image' }, { pricing: { input: -1, output: 0 } }, { pricing: { input: '1', output: 1 } }]) {
    const models = [{ slug: 'm', displayName: 'M', provider: 'custom', connection: 'custom-lab', model: 'm', ...bad }];
    assert.throws(() => modelRoutesFromConfig({ connections, models }, {}), /inputModalities|pricing/);
  }
});

test('test_catalogs_listOpenToAnyone_reportsTheKeyAsUnproved', async (t) => {
  const f = await fixture(t, json(200, catalog));

  const result = await f.catalogs('custom-lab');

  assert.equal(result.catalogs[0].keyUnproved, true);
  assert.deepEqual(f.requests.map(({ headers }) => headers.authorization), [`Bearer ${apiKey}`, undefined]);
});

for (const status of [429, 503]) test(`test_catalogs_checkWithoutTheKeyAnswering${status}_reportsTheKeyAsUnproved`, async (t) => {
  const f = await fixture(t, (res, req) => json(req.headers.authorization ? 200 : status, catalog)(res));

  const result = await f.catalogs('custom-lab');

  assert.equal(result.catalogs[0].keyUnproved, true);
});

test('test_catalogs_checkWithoutTheKeyCutOff_reportsTheKeyAsUnproved', async (t) => {
  const f = await fixture(t, (res, req) => (req.headers.authorization ? json(200, catalog)(res) : res.destroy()));

  const result = await f.catalogs('custom-lab');

  assert.equal(result.catalogs[0].keyUnproved, true);
});

test('test_catalogs_listThatNeedsTheKey_isItsProof', async (t) => {
  const f = await fixture(t, withKey);

  const result = await f.catalogs('custom-lab');

  assert.equal(result.catalogs[0].keyUnproved, undefined);
});

test('test_providers_describesEachFormWithoutReadingTheConfiguration', async (t) => {
  const f = await fixture(t, json(200, catalog));
  fs.writeFileSync(f.configFile, 'not json');

  const { providers } = await f.providers();
  const byId = Object.fromEntries(providers.map((provider) => [provider.id, provider]));

  assert.equal(byId.claude.method, 'cli');
  assert.deepEqual([byId.deepseek.name, byId.deepseek.company, byId.deepseek.keyUrl], ['DeepSeek', 'DeepSeek', 'https://platform.deepseek.com/api_keys']);
  assert.deepEqual([byId.azure.address.label, byId.azure.modelNames.label, byId.azure.company], ['Endpoint', 'Deployments', 'Microsoft Azure']);
  assert.deepEqual(byId.moonshot.endpoints.map(({ name }) => name), ['Global', 'China']);
  assert.equal(byId.litellm.company, undefined);
  assert.equal(f.requests.length, 0);
});
