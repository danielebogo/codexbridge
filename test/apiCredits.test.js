// Failure modes of reading an account balance:
// - A refused key reported as an empty balance
// - A key OpenRouter does not let read the balance reported as refused, although its requests work
// - An OpenRouter key's spending cap mistaken for the account balance, or lost when the balance cannot be read
// - An OpenRouter key whose cap could not be read reported as a key without a cap
// - An OpenRouter cap that says neither what is left nor what was used reported as untouched
// - An OpenRouter key answer without its limit taken for a key without a cap
// - A spent or invalid OpenRouter cap taken for a key without a cap
// - A balance read from a host whose API is not the one CodexBar documents for it
// - A balance in yuan compared with a threshold in dollars
// - A down or slow endpoint that blocks the app
// - An answer that is not a balance taken as zero
// - The key quoted in an error
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { creditSource, readCredits } from '../src/apiCredits.js';

const apiKey = 'sk-or-v1-0123456789abcdef';

/** A provider that answers each path from `routes`, and 404 otherwise. */
async function provider(t, routes) {
  const requests = [];
  const listener = http.createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization });
    const reply = typeof routes === 'function' ? routes : routes[req.url];
    if (reply) reply(res);
    else json(404, {})(res);
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => { listener.closeAllConnections(); listener.close(); });
  const origin = `http://127.0.0.1:${listener.address().port}`;
  return { requests, origin, connection: { id: 'openrouter-work', provider: 'openrouter', name: 'Work', method: 'openrouter', baseUrl: `${origin}/api/v1` } };
}

const json = (status, body) => (res) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

const custom = (baseUrl) => ({ id: 'custom-lab', provider: 'custom', name: 'Lab', method: 'api', baseUrl });

test('test_readCredits_openRouter_givesTheBalanceAndTheKeysCapApart', async (t) => {
  const { requests, connection } = await provider(t, {
    '/api/v1/credits': json(200, { data: { total_credits: 20, total_usage: 7.6 } }),
    '/api/v1/key': json(200, { data: { limit: 10, limit_remaining: 1.25, usage: 8.75 } }),
  });

  const result = await readCredits({ connection, apiKey });

  assert.deepEqual(result, { account: 'openrouter-work', currency: 'USD', remaining: 12.4, keyLimit: 10, keyRemaining: 1.25 });
  assert.deepEqual(requests.map(({ url }) => url).sort(), ['/api/v1/credits', '/api/v1/key']);
  assert.ok(requests.every(({ authorization }) => authorization === `Bearer ${apiKey}`));
});

test('test_readCredits_openRouterKeyWithoutCap_givesOnlyTheBalance', async (t) => {
  const { connection } = await provider(t, {
    '/api/v1/credits': json(200, { data: { total_credits: 20, total_usage: 7.6 } }),
    '/api/v1/key': json(200, { data: { limit: null, limit_remaining: null, usage: 7.6 } }),
  });

  assert.deepEqual(await readCredits({ connection, apiKey }), { account: 'openrouter-work', currency: 'USD', remaining: 12.4 });
});

test('test_readCredits_openRouterKeyAnswerWithoutItsLimit_givesTheBalanceAndTheKeyProblem', async (t) => {
  for (const answer of [{}, { data: {} }, { data: null }]) {
    const { connection } = await provider(t, {
      '/api/v1/credits': json(200, { data: { total_credits: 20, total_usage: 7.6 } }),
      '/api/v1/key': json(200, answer),
    });

    const result = await readCredits({ connection, apiKey });

    assert.deepEqual(result, { account: 'openrouter-work', currency: 'USD', remaining: 12.4, keyProblem: 'failed' }, JSON.stringify(answer));
  }
});

test('test_readCredits_openRouterSpentOrInvalidCap_isNotAKeyWithoutACap', async (t) => {
  const cases = [
    [{ limit: 0, limit_remaining: 0 }, { keyLimit: 0, keyRemaining: 0 }],
    [{ limit: -1 }, { keyProblem: 'failed' }],
  ];
  for (const [key, expected] of cases) {
    const { connection } = await provider(t, {
      '/api/v1/credits': json(200, { data: { total_credits: 20, total_usage: 7.6 } }),
      '/api/v1/key': json(200, { data: key }),
    });

    const result = await readCredits({ connection, apiKey });

    assert.deepEqual(result, { account: 'openrouter-work', currency: 'USD', remaining: 12.4, ...expected }, JSON.stringify(key));
  }
});

test('test_readCredits_openRouterKeyUnreadable_givesTheBalanceAndTheKeyProblem', async (t) => {
  for (const [status, keyProblem] of [[500, 'failed'], [403, 'notPermitted']]) {
    const { connection } = await provider(t, {
      '/api/v1/credits': json(200, { data: { total_credits: 20, total_usage: 7.6 } }),
      '/api/v1/key': json(status, { error: { message: 'Unavailable' } }),
    });

    assert.deepEqual(await readCredits({ connection, apiKey }), { account: 'openrouter-work', currency: 'USD', remaining: 12.4, keyProblem }, String(status));
  }
});

test('test_readCredits_openRouterCapWithoutRemaining_subtractsTheKeysUsage', async (t) => {
  const { connection } = await provider(t, {
    '/api/v1/credits': json(200, { data: { total_credits: 20, total_usage: 7.6 } }),
    '/api/v1/key': json(200, { data: { limit: 10, usage: 12 } }),
  });

  const result = await readCredits({ connection, apiKey });

  assert.equal(result.keyRemaining, 0);
});

test('test_readCredits_openRouterCapWithoutRemainingOrUsage_givesTheCapAndAProblem', async (t) => {
  const { connection } = await provider(t, {
    '/api/v1/credits': json(200, { data: { total_credits: 20, total_usage: 7.6 } }),
    '/api/v1/key': json(200, { data: { limit: 10 } }),
  });

  const result = await readCredits({ connection, apiKey });

  assert.deepEqual(result, { account: 'openrouter-work', currency: 'USD', remaining: 12.4, keyLimit: 10, keyProblem: 'failed' });
});

test('test_readCredits_balanceNotPermitted_keepsTheKeysCap', async (t) => {
  const { connection } = await provider(t, {
    '/api/v1/credits': json(403, { error: { message: 'Only management keys can perform this operation' } }),
    '/api/v1/key': json(200, { data: { limit: 10, limit_remaining: 4 } }),
  });

  const result = await readCredits({ connection, apiKey });

  assert.deepEqual(result, { account: 'openrouter-work', currency: 'USD', problem: 'notPermitted', keyLimit: 10, keyRemaining: 4 });
});

test('test_readCredits_refusedKey_isSignedOut', async (t) => {
  const { connection } = await provider(t, json(401, { error: { message: `bad ${apiKey}` } }));

  const result = await readCredits({ connection, apiKey });

  assert.deepEqual(result, { account: 'openrouter-work', currency: 'USD', problem: 'signedOut', keyProblem: 'signedOut' });
  assert.doesNotMatch(JSON.stringify(result), new RegExp(apiKey));
});

test('test_readCredits_notABalance_failsInsteadOfZero', async (t) => {
  const { connection } = await provider(t, json(200, { data: { total_credits: 'lots' } }));

  // The same answer reaches /key, where it has no limit either.
  assert.deepEqual(await readCredits({ connection, apiKey }), { account: 'openrouter-work', currency: 'USD', problem: 'failed', keyProblem: 'failed' });
});

test('test_readCredits_silentEndpoint_givesUp', async (t) => {
  const { connection } = await provider(t, () => {});

  const result = await readCredits({ connection, apiKey, timeoutMs: 100 });

  assert.deepEqual(result, { account: 'openrouter-work', currency: 'USD', problem: 'failed', keyProblem: 'failed' });
});

test('test_readCredits_deepSeek_prefersTheDollarBalance', async (t) => {
  const { origin } = await provider(t, {
    '/user/balance': json(200, { is_available: true, balance_infos: [
      { currency: 'CNY', total_balance: '80.00' },
      { currency: 'USD', total_balance: '11.50' },
    ] }),
  });

  const result = await readCredits({ connection: custom('https://api.deepseek.com'), apiKey, source: { kind: 'deepseek', origin } });

  assert.deepEqual(result, { account: 'custom-lab', currency: 'USD', remaining: 11.5 });
});

test('test_readCredits_moonshotChina_isInYuan', async (t) => {
  const { origin } = await provider(t, {
    '/v1/users/me/balance': json(200, { code: 0, status: true, data: { available_balance: 42.5, cash_balance: 40, voucher_balance: 2.5 } }),
  });

  const result = await readCredits({ connection: custom('https://api.moonshot.cn/v1'), apiKey, source: { kind: 'moonshot', origin, currency: 'CNY' } });

  assert.deepEqual(result, { account: 'custom-lab', currency: 'CNY', remaining: 42.5 });
});

test('test_readCredits_moonshotError_fails', async (t) => {
  const { origin } = await provider(t, { '/v1/users/me/balance': json(200, { code: 1, status: false }) });

  const result = await readCredits({ connection: custom('https://api.moonshot.ai/v1'), apiKey, source: { kind: 'moonshot', origin, currency: 'USD' } });

  assert.deepEqual(result, { account: 'custom-lab', currency: 'USD', problem: 'failed' });
});

test('test_readCredits_siliconFlow_readsTheTotalBalance', async (t) => {
  const { origin } = await provider(t, {
    '/v1/user/info': json(200, { code: 20000, status: true, data: { totalBalance: '7.25', chargeBalance: '5', balance: '2.25' } }),
  });

  const result = await readCredits({ connection: custom('https://api.siliconflow.com/v1'), apiKey, source: { kind: 'siliconflow', origin, currency: 'USD' } });

  assert.deepEqual(result, { account: 'custom-lab', currency: 'USD', remaining: 7.25 });
});

test('test_readCredits_creditTotals_subtractsTheUsage', async (t) => {
  const { origin } = await provider(t, { '/v1/credits': json(200, { data: { total_credits: 10, total_usage: 2.5 } }) });

  const result = await readCredits({ connection: custom('https://api.abliteration.ai/v1'), apiKey, source: { kind: 'abliteration', origin } });

  assert.deepEqual(result, { account: 'custom-lab', currency: 'USD', remaining: 7.5 });
});

test('test_readCredits_atlasCloud_readsTheDollarBalance', async (t) => {
  const { origin } = await provider(t, {
    '/public/v1/balance': json(200, { object: 'balance', scope: 'account', available: { currency: 'usd', value: '3.40' } }),
  });

  const result = await readCredits({ connection: custom('https://api.atlascloud.ai/v1'), apiKey, source: { kind: 'atlascloud', origin } });

  assert.deepEqual(result, { account: 'custom-lab', currency: 'USD', remaining: 3.4 });
});

test('test_readCredits_vercel_readsTheBalance', async (t) => {
  const { origin } = await provider(t, { '/v1/credits': json(200, { balance: '19.99', total_used: '0.01' }) });

  const result = await readCredits({ connection: custom('https://ai-gateway.vercel.sh/v1'), apiKey, source: { kind: 'vercel', origin } });

  assert.deepEqual(result, { account: 'custom-lab', currency: 'USD', remaining: 19.99 });
});

test('test_creditSource_knownHosts_areRecognisedOverHttpsOnly', () => {
  assert.deepEqual(creditSource(custom('https://api.deepseek.com/v1')), { kind: 'deepseek', origin: 'https://api.deepseek.com' });
  assert.deepEqual(creditSource(custom('https://api.moonshot.cn/v1')), { kind: 'moonshot', origin: 'https://api.moonshot.cn', currency: 'CNY' });
  assert.deepEqual(creditSource(custom('https://api.siliconflow.com/v1')), { kind: 'siliconflow', origin: 'https://api.siliconflow.com', currency: 'USD' });
  assert.deepEqual(creditSource({ id: 'openrouter-work', provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1' }), { kind: 'openrouter', origin: 'https://openrouter.ai/api/v1' });
  assert.equal(creditSource(custom('https://api.deepseek.com.example.net/v1')), null);
  assert.equal(creditSource(custom('http://localhost:8080/v1')), null);
  assert.equal(creditSource({ id: 'nim', provider: 'nim', baseUrl: 'https://integrate.api.nvidia.com/v1' }), null);
});
