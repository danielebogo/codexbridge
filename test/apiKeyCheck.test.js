// Failure modes of checking an API key where the model list answers anyone, as NVIDIA NIM and OpenRouter do:
// - A wrong key accepted by Test Connection, so the first chat is the first to fail
// - A refused key reported as an outage, or the key quoted in the message
// - A reply that only looks like success, such as an error object or a login page sent with 200
// - A check that spends more than one tiny request, repeats when models are added, or asks a model
//   the account does not list, or skips one the account lists without tools
// - A paid check sent for an account the monthly budget paused
// - An endpoint that is down or answers oddly reported as a refused key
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
import { verifyApiKey } from '../src/apiModels.js';
import { saveCredential } from '../src/credentials.js';
import { providerRegistry } from '../src/providerRegistry.js';

const run = promisify(execFile);
const apiKey = 'nvapi-test-0123456789abcdef';
const checkModel = 'nvidia/nemotron-3.5-lightning-30b-a3b';
const listed = ['vendor/embed', checkModel];
const chatReply = { choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'length' }] };
const keyReply = { data: { label: 'sk-or-v1-abc...xyz', limit: null, usage: 0 } };

/** An endpoint that answers every request as `reply` says, and the requests it received. */
async function endpoint(t, reply) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    reply(res);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}

const json = (status, body) => (res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
const nim = (baseUrl) => ({ id: 'nim-live', provider: 'nim', name: 'NVIDIA Live', baseUrl });
const openRouter = (baseUrl) => ({ id: 'openrouter-live', provider: 'openrouter', name: 'OpenRouter Live', baseUrl });
const failure = (promise) => promise.then(() => assert.fail('The key check passed.'), (error) => error);

test('test_verifyApiKey_nimAcceptedKey_sendsOneTokenChatToAListedModel', async (t) => {
  const server = await endpoint(t, json(200, chatReply));

  await verifyApiKey({ connection: nim(server.baseUrl), apiKey, listed });

  assert.equal(server.requests.length, 1);
  const [request] = server.requests;
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.headers.authorization, `Bearer ${apiKey}`);
  assert.equal(request.body.model, checkModel);
  assert.equal(request.body.max_tokens, 1);
  assert.equal(request.body.stream, false);
});

test('test_verifyApiKey_nimRefusedKey_isMarkedSignedOutWithoutTheKey', async (t) => {
  const server = await endpoint(t, json(403, { detail: 'Authorization failed' }));

  const error = await failure(verifyApiKey({ connection: nim(server.baseUrl), apiKey, listed }));

  assert.equal(error.signedOut, true);
  assert.equal(error.message, 'NVIDIA Live refused its API key. Replace the key in Codex Bridge.');
});

test('test_verifyApiKey_refusalWithAnUnfinishedBody_isStillMarkedSignedOut', async (t) => {
  const server = await endpoint(t, (res) => { res.writeHead(403, { 'content-type': 'application/json' }); res.write('{"detail":'); });

  const error = await failure(verifyApiKey({ connection: openRouter(server.baseUrl), apiKey, listed, timeoutMs: 500 }));

  assert.equal(error.signedOut, true);
  assert.equal(error.message, 'OpenRouter Live refused its API key. Replace the key in Codex Bridge.');
});

test('test_verifyApiKey_nimWithoutACheckModel_failsWithoutAsking', async (t) => {
  const server = await endpoint(t, json(200, chatReply));

  const error = await failure(verifyApiKey({ connection: nim(server.baseUrl), apiKey, listed: ['vendor/embed'] }));

  assert.equal(server.requests.length, 0);
  assert.equal(error.signedOut, undefined);
  assert.match(error.message, /^Could not check NVIDIA Live's API key: it lists none of the models used for the check\./);
});

test('test_verifyApiKey_openRouterAcceptedKey_readsTheKeyEndpoint', async (t) => {
  const server = await endpoint(t, json(200, keyReply));

  await verifyApiKey({ connection: openRouter(server.baseUrl), apiKey, listed });

  assert.deepEqual(server.requests.map(({ method, url, headers }) => [method, url, headers.authorization]), [['GET', '/v1/key', `Bearer ${apiKey}`]]);
});

test('test_verifyApiKey_openRouterRefusedKey_isMarkedSignedOut', async (t) => {
  const server = await endpoint(t, json(401, { error: { message: 'No auth credentials found' } }));

  const error = await failure(verifyApiKey({ connection: openRouter(server.baseUrl), apiKey, listed }));

  assert.equal(error.signedOut, true);
  assert.equal(error.message, 'OpenRouter Live refused its API key. Replace the key in Codex Bridge.');
});

test('test_verifyApiKey_successStatusWithoutTheExpectedReply_fails', async (t) => {
  const shared = [
    json(200, { error: { message: 'Request failed' } }),
    (res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>Sign in</html>'); },
    (res) => { res.writeHead(204); res.end(); },
  ];
  const own = {
    nim: [json(200, { ...chatReply, error: { message: 'Invalid key' } }), json(200, { choices: [] }), json(200, { choices: [null] })],
    openRouter: [json(200, { ...keyReply, error: { message: 'Invalid key' } }), json(200, { data: {} }), json(200, { data: { error: 'refused' } })],
  };
  for (const [connection, name, replies] of [[nim, 'NVIDIA Live', own.nim], [openRouter, 'OpenRouter Live', own.openRouter]]) {
    for (const reply of [...shared, ...replies]) {
      const server = await endpoint(t, reply);

      const error = await failure(verifyApiKey({ connection: connection(server.baseUrl), apiKey, listed }));

      assert.equal(error.signedOut, undefined);
      assert.equal(error.message, `${name} sent a reply the bridge could not read while checking its API key. Try again later.`);
    }
  }
});

test('test_verifyApiKey_nimChoiceCutAtOneToken_acceptsAnEmptyMessage', async (t) => {
  const server = await endpoint(t, json(200, { choices: [{ index: 0, message: { role: 'assistant', content: null }, finish_reason: 'length' }] }));

  await verifyApiKey({ connection: nim(server.baseUrl), apiKey, listed });

  assert.equal(server.requests.length, 1);
});

test('test_verifyApiKey_customEndpoint_asksNothing', async (t) => {
  const server = await endpoint(t, json(200, chatReply));

  await verifyApiKey({ connection: { id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl: server.baseUrl }, apiKey, listed });

  assert.equal(server.requests.length, 0);
});

test('test_verifyApiKey_unexpectedStatus_failsAsTransient', async (t) => {
  const server = await endpoint(t, json(503, {}));

  const error = await failure(verifyApiKey({ connection: nim(server.baseUrl), apiKey, listed }));

  assert.equal(error.signedOut, undefined);
  assert.equal(error.message, 'NVIDIA Live could not check its API key (HTTP 503). Try again later.');
});

test('test_verifyApiKey_unreachableEndpoint_failsAsTransient', async () => {
  const error = await failure(verifyApiKey({ connection: openRouter('http://127.0.0.1:9/v1'), apiKey, listed }));

  assert.equal(error.signedOut, undefined);
  assert.equal(error.message, 'Could not reach OpenRouter Live. Check the connection and the address saved for it.');
});

test('test_verifyApiKey_providerWithoutAModelList_asksTheFirstNamedModel', async (t) => {
  const server = await endpoint(t, json(200, chatReply));

  const isProved = await verifyApiKey({ connection: { id: 'nous-live', provider: 'nous', name: 'Nous', baseUrl: server.baseUrl }, apiKey, listed: ['hermes', 'other'] });

  assert.equal(isProved, true);
  assert.deepEqual(server.requests.map(({ url, body }) => [url, body.model, body.max_tokens]), [['/v1/chat/completions', 'hermes', 1]]);
});

test('test_verifyApiKey_providerWithoutAFreeCheck_saysTheKeyIsNotProved', async (t) => {
  const server = await endpoint(t, json(200, chatReply));

  const isProved = await verifyApiKey({ connection: { id: 'groq-live', provider: 'groq', name: 'Groq', baseUrl: server.baseUrl }, apiKey, listed: ['x'] });

  assert.equal(isProved, false);
  assert.equal(server.requests.length, 0);
});

/** A bridge home with one NVIDIA account, whose commands meet the fetch stub instead of NVIDIA. */
function nimHome(t, { catalog, chatStatus = 200, connection = { id: 'nim-live', provider: 'nim', name: 'NVIDIA Live' } } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-key-check-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bridge = path.join(home, '.codex-claude-bridge');
  fs.mkdirSync(bridge, { mode: 0o700 });
  fs.writeFileSync(path.join(bridge, 'config.json'), JSON.stringify({ port: 18787, models: [], connections: [connection] }));
  saveCredential(bridge, { id: connection.id, method: 'api', baseUrl: providerRegistry[connection.provider].baseUrl }, apiKey, { exclude: () => {} });
  const record = path.join(home, 'requests.jsonl');
  const env = {
    HOME: home, PATH: '', CODEX_CLAUDE_BRIDGE_HOME: bridge, FETCH_STUB_RECORD: record,
    FETCH_STUB_CATALOG: JSON.stringify(catalog ?? { data: [{ id: 'vendor/coder', supported_parameters: ['tools'] }, { id: checkModel }] }),
    FETCH_STUB_CHAT_STATUS: String(chatStatus),
  };
  const preload = fileURLToPath(new URL('./fixtures/fetch-stub.js', import.meta.url));
  const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
  return {
    catalogs: async () => JSON.parse((await run(process.execPath, ['--import', preload, script('app-state.js'), 'catalogs', connection.id], { env })).stdout),
    add: (model) => run(process.execPath, ['--import', preload, script('codexbridge.js'), 'add', 'nim-live', model], { env }),
    requests: () => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []),
  };
}

test('test_catalogs_nimAccount_provesTheKeyWithOneChat', async (t) => {
  const f = nimHome(t);

  const result = await f.catalogs();

  assert.deepEqual(result.catalogs.map(({ connection, models }) => [connection, models.map(({ model }) => model)]), [['nim-live', ['vendor/coder', checkModel]]]);
  assert.deepEqual(f.requests().map(({ method, path: route, model }) => [method, route, model]), [['GET', '/v1/models', undefined], ['POST', '/v1/chat/completions', checkModel]]);
  assert.ok(f.requests().every(({ authorization }) => authorization === `Bearer ${apiKey}`));
});

test('test_catalogs_pausedByTheBudget_sendsNoChatAndSaysTheKeyIsUnproved', async (t) => {
  const paused = { disabled: true, paused: true };
  const nim = nimHome(t, { connection: { id: 'nim-live', provider: 'nim', name: 'NVIDIA Live', ...paused } });
  // The stub refuses this provider, so a chat would report a problem instead of the named model.
  const nous = nimHome(t, { connection: { id: 'nous-live', provider: 'nous', name: 'Nous', models: ['hermes'], ...paused } });

  const results = [await nim.catalogs(), await nous.catalogs()];

  assert.deepEqual(results.map(({ problems }) => problems), [[], []]);
  assert.deepEqual(results.map(({ catalogs }) => catalogs[0].keyUnproved), [true, true]);
  assert.equal(nim.requests().some(({ method }) => method === 'POST'), false);
});

test('test_catalogs_nimRefusedKey_reportsTheAccountSignedOut', async (t) => {
  const f = nimHome(t, { chatStatus: 403 });

  const result = await f.catalogs();

  assert.deepEqual(result.catalogs, []);
  assert.deepEqual(result.problems, [{ provider: 'nim', connection: 'nim-live', reason: 'signedOut' }]);
});

test('test_catalogs_nimCheckModelWithoutTools_stillProvesTheKey', async (t) => {
  const f = nimHome(t, { catalog: { data: [{ id: 'vendor/coder', supported_parameters: ['tools'] }, { id: checkModel, supported_parameters: ['temperature'] }] } });

  const result = await f.catalogs();

  assert.deepEqual(result.catalogs[0].models.map(({ model }) => model), ['vendor/coder'], 'a model that cannot call tools cannot work in Codex');
  assert.equal(f.requests().at(-1).model, checkModel);
});

test('test_add_nimModel_readsTheCatalogWithoutAChat', async (t) => {
  const f = nimHome(t);

  await f.add('vendor/coder');

  assert.deepEqual(f.requests().map(({ method, path: route }) => [method, route]), [['GET', '/v1/models']]);
});
