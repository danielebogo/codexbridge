// Failure modes of a Claude account that pays per token with an API key:
// - A turn that uses the plan of another login, or bills another key found in the environment
// - A key that reaches the commands Claude runs, another account, or an address other than Anthropic's
// - A turn that starts without a key and falls back to a login
// - A refused key reported as valid, because Claude Code lists its models without asking Anthropic
// - The spending of a whole session counted again at each turn, or guessed when it is unknown
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { verifyAnthropicKey } from '../src/apiModels.js';
import { connectionsFromConfig, routeIdentity, usesApiKey } from '../src/connections.js';
import { saveCredential } from '../src/credentials.js';
import { providerRegistry } from '../src/providerRegistry.js';
import { connectionState, nativeRuntime } from '../src/providers.js';
import { State } from '../src/state.js';

const run = promisify(execFile);
const apiKey = 'sk-ant-test-0123456789abcdef';
const keyed = { id: 'claude-api', provider: 'claude', name: 'Claude API', configDir: '/accounts/claude-api', auth: 'apiKey' };
const plan = { id: 'claude-work', provider: 'claude', name: 'Work', configDir: '/accounts/claude-work' };
const opus = (connection) => ({ slug: `${connection}--opus`, displayName: 'Opus', provider: 'claude', connection, model: 'claude-opus-5-5' });
const exclude = () => {};

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-claude-key-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

test('test_connections_claudeApiKey_isMeteredAndBoundToAnthropic', () => {
  const [account, subscription] = connectionsFromConfig({ connections: [keyed, plan] });

  assert.deepEqual([account.method, account.auth, account.billing, account.baseUrl, account.configDir], ['cli', 'apiKey', 'metered', 'https://api.anthropic.com', keyed.configDir]);
  assert.deepEqual([usesApiKey(account), usesApiKey(subscription)], [true, false]);
  assert.deepEqual([subscription.auth, subscription.billing, subscription.baseUrl], [undefined, 'subscription', undefined]);
  assert.notEqual(routeIdentity({ connections: [account] }, opus('claude-api')), routeIdentity({ connections: connectionsFromConfig({ connections: [{ ...keyed, auth: undefined }] }) }, opus('claude-api')));
});

for (const [name, entry, message] of [
  ['unknownValue', { ...keyed, auth: 'token' }, /auth must be apiKey/],
  ['toolWithoutKeys', { id: 'grok-api', provider: 'grok', name: 'Grok API', configDir: '/accounts/grok-api', auth: 'apiKey' }, /auth cannot be set for Grok/],
  ['apiProvider', { id: 'router', provider: 'openrouter', name: 'Router', auth: 'apiKey' }, /auth cannot be set for OpenRouter/],
  ['otherAddress', { ...keyed, baseUrl: 'https://proxy.example.com' }, /baseUrl cannot be changed/],
]) test(`test_connections_auth_${name}_isRefused`, () => {
  assert.throws(() => connectionsFromConfig({ connections: [entry] }), message);
});

test('test_runtime_claudeApiKey_usesOnlyItsOwnKeyAndHidesItFromCommands', (t) => {
  const directory = temporary(t);
  const connections = connectionsFromConfig({ connections: [keyed, plan] });
  saveCredential(directory, connections[0], apiKey, { exclude });
  const environment = (connection) => nativeRuntime({ connections }, opus(connection), undefined, { credentialsDirectory: directory }).config.nativeEnvironment;

  const paid = environment('claude-api');
  const subscription = environment('claude-work');

  assert.equal(paid.ANTHROPIC_API_KEY, apiKey);
  assert.equal(paid.CLAUDE_CODE_SUBPROCESS_ENV_SCRUB, '1');
  assert.equal(paid.CLAUDE_CONFIG_DIR, keyed.configDir);
  for (const key of providerRegistry.claude.accountOverrides.filter((name) => name !== 'ANTHROPIC_API_KEY')) assert.ok(Object.hasOwn(paid, key) && paid[key] === undefined, key);
  assert.equal(JSON.stringify(subscription).includes(apiKey), false);
  assert.equal(subscription.ANTHROPIC_API_KEY, undefined);
});

test('test_runtime_claudeApiKeyMissing_refusesTheTurn', (t) => {
  const connections = connectionsFromConfig({ connections: [keyed] });

  assert.throws(() => nativeRuntime({ connections }, opus('claude-api'), undefined, { credentialsDirectory: temporary(t) }), /Claude API has no API key\. Add it in Codex Bridge/);
});

/** An endpoint that answers every request with one status and body. */
async function endpoint(t, status, body) {
  const requests = [];
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, headers: req.headers });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { baseUrl: `http://127.0.0.1:${server.address().port}`, requests };
}

test('test_verifyAnthropicKey_validKey_readsTheModelListWithoutAChat', async (t) => {
  const server = await endpoint(t, 200, { data: [{ id: 'claude-opus-5-5' }] });

  await verifyAnthropicKey({ connection: { name: 'Claude API', baseUrl: server.baseUrl }, apiKey });

  assert.deepEqual(server.requests.map(({ url, headers }) => [url, headers['x-api-key'], headers['anthropic-version'], headers.authorization]), [['/v1/models', apiKey, '2023-06-01', undefined]]);
});

for (const [name, status, body, isSignedOut, message] of [
  ['refusedKey', 401, { error: { type: 'authentication_error', message: `invalid ${apiKey}` } }, true, /Claude API refused its API key/],
  ['outage', 529, {}, undefined, /could not check its API key \(HTTP 529\)/],
  ['otherReply', 200, { ok: true }, undefined, /could not read/],
  ['errorSentAsSuccess', 200, { error: { message: `refused ${apiKey}` }, data: [{ id: 'claude-opus-5-5' }] }, undefined, /could not read/],
  ['emptyList', 200, { data: [] }, undefined, /could not read/],
  ['listWithoutModels', 200, { data: [null] }, undefined, /could not read/],
]) test(`test_verifyAnthropicKey_${name}_failsWithoutQuotingTheKey`, async (t) => {
  const server = await endpoint(t, status, body);

  await assert.rejects(verifyAnthropicKey({ connection: { name: 'Claude API', baseUrl: server.baseUrl }, apiKey }), (error) => {
    assert.match(error.message, message);
    assert.equal(error.signedOut, isSignedOut);
    assert.equal(error.message.includes(apiKey), false);
    return true;
  });
});

/** A bridge home with a keyed Claude account, a stand-in for Claude Code and one for Anthropic. */
function claudeHome(t, { status = 200, hasKey = true } = {}) {
  const home = temporary(t);
  const bridge = path.join(home, '.codex-claude-bridge');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bridge, { mode: 0o700 });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(home, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${fs.readFileSync(new URL('./fixtures/discovery-cli.js', import.meta.url), 'utf8')}`, { mode: 0o755 });
  const entry = { ...keyed, configDir: path.join(bridge, 'accounts', 'claude-api') };
  fs.writeFileSync(path.join(bridge, 'config.json'), JSON.stringify({ port: 18787, models: [], connections: [entry] }));
  if (hasKey) saveCredential(bridge, connectionsFromConfig({ connections: [entry] })[0], apiKey, { exclude });
  const requests = path.join(home, 'requests.jsonl');
  const calls = path.join(home, 'calls.jsonl');
  const env = {
    HOME: home, PATH: bin, CODEX_CLAUDE_BRIDGE_HOME: bridge, ANTHROPIC_API_KEY: 'ambient-key',
    FETCH_STUB_RECORD: requests, FETCH_STUB_ANTHROPIC_STATUS: String(status),
    // The default login is signed out: only the account's own key can answer.
    DISCOVERY_FIXTURE: JSON.stringify({ record: calls, claude: { loggedIn: false }, [entry.configDir]: { needsApiKey: apiKey } }),
  };
  const preload = fileURLToPath(new URL('./fixtures/fetch-stub.js', import.meta.url));
  const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
  const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
  return {
    state: async (...args) => JSON.parse((await run(process.execPath, ['--import', preload, script('app-state.js'), ...args], { env })).stdout),
    add: (model) => run(process.execPath, ['--import', preload, script('codexbridge.js'), 'add', 'claude-api', model], { env }),
    requests: () => lines(requests),
    calls: () => lines(calls),
  };
}

test('test_catalogs_claudeApiKey_listsItsModelsAndProvesTheKey', async (t) => {
  const f = claudeHome(t);

  const result = await f.state('catalogs', 'claude-api');

  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.catalogs.map(({ connection, models, keyUnproved }) => [connection, models.map(({ model }) => model), keyUnproved]), [['claude-api', ['claude-opus-5-5'], undefined]]);
  assert.deepEqual(f.requests().map(({ method, path: route, apiKey: sent }) => [method, route, sent]), [['GET', '/v1/models', apiKey]]);
  assert.ok(f.calls().every(({ args }) => !args.join(' ').includes(apiKey)));
});

test('test_catalogs_claudeRefusedKey_reportsTheAccountSignedOut', async (t) => {
  const f = claudeHome(t, { status: 401 });

  const result = await f.state('catalogs', 'claude-api');

  assert.deepEqual(result.catalogs, []);
  assert.deepEqual(result.problems, [{ provider: 'claude', connection: 'claude-api', reason: 'signedOut' }]);
});

test('test_catalogs_everyAccount_checksTheClaudeKeyToo', async (t) => {
  const f = claudeHome(t, { status: 401 });

  const { catalogs, problems } = await f.state('catalogs');

  assert.deepEqual(catalogs, [], "Claude Code's own list would call the refused key valid again");
  assert.deepEqual(problems.find(({ connection }) => connection), { provider: 'claude', connection: 'claude-api', reason: 'signedOut' });
});

test('test_catalogs_claudeWithoutItsKey_neverStartsClaudeCode', async (t) => {
  const f = claudeHome(t, { hasKey: false });

  const result = await f.state('catalogs', 'claude-api');

  assert.deepEqual(result.problems, [{ provider: 'claude', connection: 'claude-api', reason: 'signedOut' }]);
  assert.deepEqual([f.requests(), f.calls()], [[], []]);
});

test('test_add_claudeApiKeyModel_needsNoRequestToAnthropic', async (t) => {
  const f = claudeHome(t);

  await f.add('claude-opus-5-5');
  const { connections, models } = await f.state();

  assert.deepEqual(f.requests(), []);
  assert.deepEqual(models.map(({ connection, model }) => [connection, model]), [['claude-api', 'claude-opus-5-5']]);
  assert.deepEqual(connections.map(({ id, method, auth, billing, hasKey }) => [id, method, auth, billing, hasKey]), [['claude-api', 'cli', 'apiKey', 'metered', true]]);
});

test('test_providers_claude_offersAnApiKeyBesideItsSubscription', async (t) => {
  const { providers } = await claudeHome(t).state('providers');

  const { method, billing, apiKey: offer } = providers.find(({ id }) => id === 'claude');
  assert.deepEqual([method, billing, offer.accountName, offer.billing], ['cli', 'subscription', 'Claude API', 'metered']);
  assert.equal(new URL(offer.keyUrl).hostname, 'platform.claude.com');
  assert.deepEqual(providers.filter((provider) => provider.apiKey).map(({ id }) => id), ['claude', 'copilot']);
});

test('test_sessionSpend_recordedTotals_areKeptApartAndSurviveANewTurn', (t) => {
  const state = new State(path.join(temporary(t), 'state.json'));
  t.after(() => { clearTimeout(state.timer); clearTimeout(state.catalogTimer); });
  const paid = connectionState(state, 'claude-api');
  paid.recordTurn('session', 'turn-1', 'thread');

  paid.recordSessionSpend('session', 0.5);
  paid.recordTurn('session', 'turn-2', 'thread');

  assert.equal(paid.sessionSpend('session'), 0.5);
  assert.equal(state.sessionSpend('session'), null, 'another account can have a session with the same ID');
  assert.equal(paid.sessionSpend('unknown'), null);
});

test('test_credentials_claudeSubscription_takesNoKey', (t) => {
  const [subscription] = connectionsFromConfig({ connections: [plan] });

  assert.throws(() => saveCredential(temporary(t), subscription, apiKey, { exclude }), /Work does not use an API key/);
});
