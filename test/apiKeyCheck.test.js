// Failure modes of checking an API key where the model list answers anyone, as NVIDIA NIM and OpenRouter do:
// - A wrong key accepted by Test Connection, so the first chat is the first to fail
// - A refused key reported as an outage, or the key quoted in the message
// - A check that spends more than one tiny request, or asks a model the account does not list
// - An endpoint that is down or answers oddly reported as a refused key
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { verifyApiKey } from '../src/apiModels.js';

const apiKey = 'nvapi-test-0123456789abcdef';
const listed = [{ model: 'vendor/embed' }, { model: 'nvidia/nemotron-3.5-lightning-30b-a3b' }];

/** An endpoint that answers every request with `status`, and the requests it received. */
async function endpoint(t, status) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { requests, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}

const nim = (baseUrl) => ({ id: 'nim-live', provider: 'nim', name: 'NVIDIA Live', baseUrl });
const openRouter = (baseUrl) => ({ id: 'openrouter-live', provider: 'openrouter', name: 'OpenRouter Live', baseUrl });

test('test_verifyApiKey_nimAcceptedKey_sendsOneTokenChatToAListedModel', async (t) => {
  const server = await endpoint(t, 200);

  await verifyApiKey({ connection: nim(server.baseUrl), apiKey, models: listed });

  assert.equal(server.requests.length, 1);
  const [request] = server.requests;
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.headers.authorization, `Bearer ${apiKey}`);
  assert.equal(request.body.model, 'nvidia/nemotron-3.5-lightning-30b-a3b');
  assert.equal(request.body.max_tokens, 1);
  assert.equal(request.body.stream, false);
});

test('test_verifyApiKey_nimRefusedKey_isMarkedSignedOutWithoutTheKey', async (t) => {
  const server = await endpoint(t, 403);

  const error = await verifyApiKey({ connection: nim(server.baseUrl), apiKey, models: listed }).catch((caught) => caught);

  assert.equal(error.signedOut, true);
  assert.equal(error.message, 'NVIDIA Live refused its API key. Replace the key in Codex Bridge.');
});

test('test_verifyApiKey_nimWithoutACheckModel_failsWithoutAsking', async (t) => {
  const server = await endpoint(t, 200);

  const error = await verifyApiKey({ connection: nim(server.baseUrl), apiKey, models: [{ model: 'vendor/embed' }] }).catch((caught) => caught);

  assert.equal(server.requests.length, 0);
  assert.equal(error.signedOut, undefined);
  assert.match(error.message, /^Could not check NVIDIA Live's API key: it lists none of the models used for the check\./);
});

test('test_verifyApiKey_openRouterAcceptedKey_readsTheKeyEndpoint', async (t) => {
  const server = await endpoint(t, 200);

  await verifyApiKey({ connection: openRouter(server.baseUrl), apiKey, models: listed });

  assert.deepEqual(server.requests.map(({ method, url, headers }) => [method, url, headers.authorization]), [['GET', '/v1/key', `Bearer ${apiKey}`]]);
});

test('test_verifyApiKey_openRouterRefusedKey_isMarkedSignedOut', async (t) => {
  const server = await endpoint(t, 401);

  const error = await verifyApiKey({ connection: openRouter(server.baseUrl), apiKey, models: listed }).catch((caught) => caught);

  assert.equal(error.signedOut, true);
  assert.equal(error.message, 'OpenRouter Live refused its API key. Replace the key in Codex Bridge.');
});

test('test_verifyApiKey_customEndpoint_asksNothing', async (t) => {
  const server = await endpoint(t, 200);

  await verifyApiKey({ connection: { id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl: server.baseUrl }, apiKey, models: listed });

  assert.equal(server.requests.length, 0);
});

test('test_verifyApiKey_unexpectedStatus_failsAsTransient', async (t) => {
  const server = await endpoint(t, 503);

  const error = await verifyApiKey({ connection: nim(server.baseUrl), apiKey, models: listed }).catch((caught) => caught);

  assert.equal(error.signedOut, undefined);
  assert.equal(error.message, 'NVIDIA Live could not check its API key (HTTP 503). Try again later.');
});

test('test_verifyApiKey_unreachableEndpoint_failsAsTransient', async () => {
  const error = await verifyApiKey({ connection: openRouter('http://127.0.0.1:9/v1'), apiKey, models: listed }).catch((caught) => caught);

  assert.equal(error.signedOut, undefined);
  assert.equal(error.message, 'Could not reach OpenRouter Live. Check the connection and the address saved for it.');
});
