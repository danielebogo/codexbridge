// Failure modes of reading an OpenRouter balance:
// - A refused key reported as an empty balance
// - A key OpenRouter does not let read the balance reported as refused, although its requests work
// - A down or slow endpoint that blocks the app
// - An answer that is not a balance taken as zero
// - The key quoted in an error
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { readCredits } from '../src/apiCredits.js';

const apiKey = 'sk-or-v1-0123456789abcdef';

async function provider(t, reply) {
  const requests = [];
  const listener = http.createServer((req, res) => { requests.push({ url: req.url, authorization: req.headers.authorization }); reply(res); });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => { listener.closeAllConnections(); listener.close(); });
  return { requests, connection: { id: 'openrouter-work', provider: 'openrouter', name: 'Work', method: 'openrouter', baseUrl: `http://127.0.0.1:${listener.address().port}/api/v1` } };
}

const json = (status, body) => (res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

test('test_readCredits_balance_isWhatIsLeft', async (t) => {
  const { requests, connection } = await provider(t, json(200, { data: { total_credits: 20, total_usage: 7.6 } }));

  const result = await readCredits({ connection, apiKey });

  assert.deepEqual(result, { account: 'openrouter-work', remaining: 12.4 });
  assert.equal(requests[0].url, '/api/v1/credits');
  assert.equal(requests[0].authorization, `Bearer ${apiKey}`);
});

test('test_readCredits_refusedKey_isSignedOut', async (t) => {
  const { connection } = await provider(t, json(401, { error: { message: `bad ${apiKey}` } }));

  assert.deepEqual(await readCredits({ connection, apiKey }), { account: 'openrouter-work', problem: 'signedOut' });
});

test('test_readCredits_balanceNotPermitted_isUnavailableNotSignedOut', async (t) => {
  const { connection } = await provider(t, json(403, { error: { message: 'Only management keys can perform this operation' } }));

  const result = await readCredits({ connection, apiKey });

  assert.deepEqual(result, { account: 'openrouter-work', problem: 'notPermitted' });
});

test('test_readCredits_notABalance_failsWithoutTheKey', async (t) => {
  const { connection } = await provider(t, json(200, { data: { total_credits: 'lots' } }));

  const result = await readCredits({ connection, apiKey });

  assert.deepEqual(result, { account: 'openrouter-work', problem: 'failed' });
});

test('test_readCredits_silentEndpoint_givesUp', async (t) => {
  const { connection } = await provider(t, () => {});

  const result = await readCredits({ connection, apiKey, timeoutMs: 100 });

  assert.deepEqual(result, { account: 'openrouter-work', problem: 'failed' });
});
