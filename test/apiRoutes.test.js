// Failure modes of an API route through the bridge:
// - A turn that reaches a CLI, or OpenAI, instead of the connection's own endpoint
// - A connection without a saved key, or whose key was saved for another address
// - A tool result over WebSocket that arrives without the history it belongs to
// - Compaction that replaces the history without a summary of it
// - Usage and cost lost, or estimated when the provider reported its own cost
// - A provider problem the app cannot see, or one that stays after the provider answers again
// - A refusal of a key replaced during the turn, blamed on the new key
// - An account paused by the budget that still runs turns
// - A Claude account with an API key whose turns cost nothing, or the whole session again
// - A Claude turn whose cost is lost because the CLI reported no tokens, or that failed and counts as completed
// - An API key repeated by the CLI in an error, which would reach the chat and the log
// - A CLI turn and an API turn at the same time that wait for each other or mix their keys and messages
import { localAuth, securePath } from './fixtures/local-auth.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-api-routes-'));
process.env.CODEX_CLAUDE_BRIDGE_HOME = tmp;
const { createBridge } = await import('../src/server.js');
const { DEFAULTS } = await import('../src/config.js');
const { State } = await import('../src/state.js');
const { modelRoutesFromConfig } = await import('../src/modelConfig.js');
const { saveCredential } = await import('../src/credentials.js');
const { localDay, readUsage } = await import('../src/usageStore.js');

const apiKey = 'sk-test-0123456789abcdef';
const claudeKey = 'sk-ant-test-0123456789abcdef';
const copilotToken = 'github_pat_test0123456789';
const fakeClaude = fileURLToPath(new URL('./fixtures/fake-claude.js', import.meta.url));
const fakeCopilot = fileURLToPath(new URL('./fixtures/fake-copilot.js', import.meta.url));
const claudeLog = path.join(tmp, 'claude.log');
const shellTool = { type: 'function', name: 'exec_command', description: 'Run a command.', parameters: { type: 'object', properties: { cmd: { type: 'string' } } } };
const userTurn = (text) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
let provider;
let providerRequests = [];
let providerReplies = [];
let providerStatuses = [];
let duringRequest = () => {};
let bridge;
let port;

before(async () => {
  provider = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    providerRequests.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    duringRequest();
    const status = providerStatuses.shift();
    if (status) {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end('{"error":{"message":"Insufficient credits"}}');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const chunk of providerReplies.shift() ?? []) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    res.end('data: [DONE]\n\n');
  });
  provider.listen(0, '127.0.0.1');
  await once(provider, 'listening');
  const baseUrl = `http://127.0.0.1:${provider.address().port}/v1`;
  const user = {
    connections: [
      { id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl },
      { id: 'custom-empty', provider: 'custom', name: 'Empty', baseUrl },
      { id: 'custom-paused', provider: 'custom', name: 'Paused Lab', baseUrl, disabled: true, paused: true },
      { id: 'claude-api', provider: 'claude', name: 'Claude API', configDir: path.join(tmp, 'accounts/claude-api'), auth: 'apiKey' },
      { id: 'claude-empty', provider: 'claude', name: 'Claude Empty', configDir: path.join(tmp, 'accounts/claude-empty'), auth: 'apiKey' },
      { id: 'copilot-token', provider: 'copilot', name: 'Copilot token', configDir: path.join(tmp, 'accounts/copilot-token'), auth: 'apiKey' },
    ],
    models: [
      { slug: 'lab--model', displayName: 'Lab Model', provider: 'custom', connection: 'custom-lab', model: 'vendor/model' },
      { slug: 'empty--model', displayName: 'Empty Model', provider: 'custom', connection: 'custom-empty', model: 'vendor/model' },
      { slug: 'paused--model', displayName: 'Paused Model', provider: 'custom', connection: 'custom-paused', model: 'vendor/model' },
      { slug: 'lab--priced', displayName: 'Lab Priced', provider: 'custom', connection: 'custom-lab', model: 'vendor/priced', pricing: { input: 2, output: 10 } },
      { slug: 'lab--thinker', displayName: 'Lab Thinker', provider: 'custom', connection: 'custom-lab', model: 'vendor/thinker', reasoningEfforts: ['low', 'medium', 'high'] },
      { slug: 'claude-test', displayName: 'Claude Test', model: 'claude-test' },
      { slug: 'claude-api--test', displayName: 'Claude API Test', provider: 'claude', connection: 'claude-api', model: 'claude-test' },
      { slug: 'claude-empty--test', displayName: 'Claude Empty Test', provider: 'claude', connection: 'claude-empty', model: 'claude-test' },
      { slug: 'copilot-token--test', displayName: 'Copilot Test', provider: 'copilot', connection: 'copilot-token', model: 'gpt-5.4' },
    ],
    claudePath: fakeClaude,
    copilotPath: fakeCopilot,
  };
  saveCredential(tmp, { id: 'custom-lab', method: 'api', baseUrl }, apiKey, { exclude: () => {} });
  saveCredential(tmp, { id: 'custom-paused', method: 'api', baseUrl }, apiKey, { exclude: () => {} });
  saveCredential(tmp, { id: 'claude-api', baseUrl: 'https://api.anthropic.com' }, claudeKey, { exclude: () => {} });
  saveCredential(tmp, { id: 'copilot-token', baseUrl: 'https://github.com' }, copilotToken, { exclude: () => {} });
  const config = { ...DEFAULTS, ...user, ...modelRoutesFromConfig(user, {}), localAuth, port: 0, upstream: 'http://127.0.0.1:9/backend-api/codex', keepAliveSeconds: 60, logLevel: 'error' };
  bridge = createBridge(config, new State(path.join(tmp, 'state.json')));
  bridge.server.listen(0, '127.0.0.1');
  await once(bridge.server, 'listening');
  port = bridge.server.address().port;
});

after(async () => {
  for (const server of [bridge.server, provider]) server.closeAllConnections();
  await Promise.all([bridge.server, provider].map((server) => new Promise((resolve) => server.close(resolve))));
  // A usage write still in flight would otherwise rename into a deleted folder.
  await bridge.usage.flush();
  fs.rmSync(tmp, { recursive: true, force: true });
});

function postTurn(body, signal) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: securePath('/backend-api/codex/responses'), method: 'POST', headers: { authorization: 'Bearer test', 'content-type': 'application/json' }, signal }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(data.split('\n\n').filter((block) => block.includes('data: ')).map((block) => JSON.parse(block.slice(block.indexOf('data: ') + 6)))));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
}

function webSocketTurn(socket, body) {
  return new Promise((resolve) => {
    const onMessage = (data) => {
      const event = JSON.parse(data.toString());
      if (!['response.completed', 'response.failed', 'error'].includes(event.type)) return;
      socket.off('message', onMessage);
      resolve(event);
    };
    socket.on('message', onMessage);
    socket.send(JSON.stringify({ type: 'response.create', ...body }));
  });
}

test('test_apiRoute_httpTurn_reachesTheConnectionsEndpointWithItsKey', async () => {
  providerRequests = [];
  providerReplies = [[{ choices: [{ index: 0, delta: { content: 'Hello from Lab' } }] }]];

  const events = await postTurn({ model: 'lab--model', instructions: 'Be brief.', input: [userTurn('Hi')], tools: [shellTool], stream: true });

  assert.equal(providerRequests.length, 1);
  assert.equal(providerRequests[0].url, '/v1/chat/completions');
  assert.equal(providerRequests[0].headers.authorization, `Bearer ${apiKey}`);
  assert.equal(providerRequests[0].body.model, 'vendor/model');
  assert.deepEqual(providerRequests[0].body.messages, [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'Hi' }]);
  const completed = events.find((event) => event.type === 'response.completed');
  assert.equal(completed.response.output.at(-1).content[0].text, 'Hello from Lab');
});

test('test_apiRoute_withoutAKey_failsAndSendsNothing', async () => {
  providerRequests = [];

  const events = await postTurn({ model: 'empty--model', input: [userTurn('Hi')], tools: [shellTool], stream: true });

  assert.equal(providerRequests.length, 0);
  assert.match(events.find((event) => event.type === 'response.failed').response.error.message, /Empty has no API key\. Add it in Codex Bridge/);
});

test('test_apiRoute_pausedAccount_refusesTheTurnAndSendsNothing', async () => {
  providerRequests = [];

  const events = await postTurn({ model: 'paused--model', input: [userTurn('Hi')], tools: [shellTool], stream: true });

  assert.equal(providerRequests.length, 0);
  assert.match(events.find((event) => event.type === 'response.failed').response.error.message, /Codex Bridge paused Paused Lab because this month's spending reached its budget\. Turn it on in Codex Bridge to continue\./);
});

test('test_apiRoute_compaction_asksTheModelForASummary', async () => {
  providerRequests = [];
  providerReplies = [[{ choices: [{ index: 0, delta: { content: 'Said hi.' } }] }]];

  const events = await postTurn({ model: 'lab--model', input: [userTurn('Hi'), { type: 'compaction_trigger' }], tools: [shellTool], stream: true });

  assert.equal(providerRequests.length, 1);
  const completed = events.find((event) => event.type === 'response.completed');
  assert.equal(completed.response.output.some((item) => item.type === 'compaction'), true);
});

test('test_apiRoute_effort_reachesARouteThatOffersIt', async () => {
  providerRequests = [];
  providerReplies = [[{ choices: [{ index: 0, delta: { content: 'Thought.' } }] }]];

  await postTurn({ model: 'lab--thinker', reasoning: { effort: 'high' }, input: [userTurn('Hi')], tools: [shellTool], stream: true });

  assert.equal(providerRequests[0].body.reasoning_effort, 'high');
});

test('test_apiRoute_webSocketToolResult_continuesWithTheWholeHistory', async () => {
  providerRequests = [];
  providerReplies = [
    [{ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"ls"}' } }] } }] }],
    [{ choices: [{ index: 0, delta: { content: 'There is one file.' } }] }],
  ];
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${localAuth.token}/backend-api/codex/responses`, { headers: { authorization: 'Bearer test' } });
  await once(socket, 'open');

  try {
    const first = await webSocketTurn(socket, { model: 'lab--model', input: [userTurn('List files')], tools: [shellTool] });
    const second = await webSocketTurn(socket, { model: 'lab--model', previous_response_id: first.response.id, input: [{ type: 'function_call_output', call_id: 'call_1', output: 'a.txt' }], tools: [shellTool] });

    assert.equal(first.response.end_turn, false);
    assert.equal(first.response.output[0].call_id, 'call_1');
    assert.equal(second.type, 'response.completed');
    assert.deepEqual(providerRequests[1].body.messages, [
      { role: 'user', content: 'List files' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"ls"}' } }] },
      { role: 'tool', tool_call_id: 'call_1', content: 'a.txt' },
    ]);
  } finally {
    socket.close();
  }
});

test('test_apiRoute_usage_isRecordedWithTheReportedOrEstimatedCost', async () => {
  const usage = { prompt_tokens: 1200, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 200 } };
  providerReplies = [
    [{ choices: [{ index: 0, delta: { content: 'Estimated.' } }] }, { choices: [], usage }],
    [{ choices: [{ index: 0, delta: { content: 'Reported.' } }] }, { choices: [], usage: { ...usage, cost: 0.25 } }],
  ];

  await postTurn({ model: 'lab--priced', input: [userTurn('Hi')], tools: [shellTool], stream: true });
  await postTurn({ model: 'lab--priced', input: [userTurn('Hi')], tools: [shellTool], stream: true });
  await bridge.usage.flush();

  const route = readUsage(path.join(tmp, 'usage.json')).days[localDay(new Date())]['lab--priced'];
  assert.equal(route.turns, 2);
  assert.equal(route.input, 2000);
  assert.equal(route.cacheRead, 400);
  assert.equal(route.output, 200);
  assert.equal(route.cost, 0.2534);
  assert.equal(route.billing, 'metered');
});

function statusSnapshot() {
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: securePath('/health'), headers: { 'x-codexbridge-health-snapshot': '1' } }, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => resolve(JSON.parse(data)));
    }).on('error', reject);
  });
}

test('test_apiRoute_exhaustedCredit_isReportedUntilTheProviderAnswersAgain', async () => {
  providerStatuses = [402];
  providerReplies = [[{ choices: [{ index: 0, delta: { content: 'Back.' } }] }]];

  const failed = await postTurn({ model: 'lab--model', input: [userTurn('Hi')], tools: [shellTool], stream: true });
  const during = await statusSnapshot();
  await postTurn({ model: 'lab--model', input: [userTurn('Hi')], tools: [shellTool], stream: true });
  const after = await statusSnapshot();

  assert.match(failed.find((event) => event.type === 'response.failed').response.error.message, /Lab has run out of credit/);
  assert.deepEqual(during.problems.map(({ connection, kind }) => ({ connection, kind })), [{ connection: 'custom-lab', kind: 'credits' }]);
  assert.deepEqual(after.problems, []);
});

test('test_apiRoute_keyReplacedDuringATurn_itsRefusalIsNotReported', async (t) => {
  const connection = { id: 'custom-lab', baseUrl: `http://127.0.0.1:${provider.address().port}/v1` };
  const save = (key) => saveCredential(tmp, connection, key, { exclude: () => {} });
  t.after(() => { duringRequest = () => {}; save(apiKey); });
  const turn = { model: 'lab--model', input: [userTurn('Hi')], tools: [shellTool], stream: true };
  providerStatuses = [401, 401];
  duringRequest = () => save('sk-test-replaced');

  await postTurn(turn);
  const afterOldKey = await statusSnapshot();
  duringRequest = () => {};
  await postTurn(turn);
  const afterNewKey = await statusSnapshot();
  save('sk-test-replaced-again');
  const afterReplacement = await statusSnapshot();

  assert.deepEqual(afterOldKey.problems, []);
  assert.deepEqual(afterNewKey.problems.map(({ kind }) => kind), ['auth']);
  assert.deepEqual(afterReplacement.problems, []);
});

test('test_cliAndApiTurns_atTheSameTime_eachUsesOnlyItsOwnRoute', async (t) => {
  providerRequests = [];
  providerReplies = [[{ choices: [{ index: 0, delta: { content: 'Hello from Lab' } }] }]];
  const release = path.join(tmp, 'release-cli-turn');
  const names = ['FAKE_CLAUDE_SCENARIO', 'FAKE_CLAUDE_HOLD_FILE', 'FAKE_CLAUDE_LOG', 'FAKE_CLAUDE_FORBIDDEN'];
  Object.assign(process.env, { FAKE_CLAUDE_SCENARIO: 'hold-native', FAKE_CLAUDE_HOLD_FILE: release, FAKE_CLAUDE_LOG: claudeLog, FAKE_CLAUDE_FORBIDDEN: apiKey });
  t.after(() => { for (const name of names) delete process.env[name]; });
  // Turns that wait for each other fail here instead of holding the suite.
  const deadline = AbortSignal.timeout(10_000);
  const cliTurn = postTurn({ model: 'claude-test', instructions: 'Be brief.', input: [userTurn('Hi Claude')], tools: [shellTool], stream: true }, deadline);
  const apiTurn = (async () => {
    for (let waited = 0; !fs.existsSync(claudeLog) && waited < 5000; waited += 20) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.ok(fs.existsSync(claudeLog), 'The CLI turn never started.');
    return postTurn({ model: 'lab--model', instructions: 'Be brief.', input: [userTurn('Hi Lab')], tools: [shellTool], stream: true }, deadline);
  })().finally(() => fs.writeFileSync(release, ''));
  // Both turns end before the test does, so a failure leaves no request behind.
  const [api, cli] = await Promise.allSettled([apiTurn, cliTurn]);
  if (api.status === 'rejected') throw api.reason;
  if (cli.status === 'rejected') throw cli.reason;
  const [apiEvents, cliEvents] = [api.value, cli.value];

  assert.equal(apiEvents.find((event) => event.type === 'response.completed').response.output.at(-1).content[0].text, 'Hello from Lab');
  assert.equal(providerRequests.length, 1);
  assert.equal(providerRequests[0].headers.authorization, `Bearer ${apiKey}`);
  assert.equal(providerRequests[0].body.model, 'vendor/model');
  assert.match(JSON.stringify(providerRequests[0].body), /Hi Lab/);
  assert.doesNotMatch(JSON.stringify(providerRequests[0].body), /Hi Claude/);
  assert.ok(cliEvents.some((event) => event.type === 'response.completed'));
  const [spawned, ...others] = fs.readFileSync(claudeLog, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.equal(others.length, 0);
  assert.equal(spawned.hasApiKey, false);
  assert.equal(spawned.hasForbiddenValue, false);
  assert.match(spawned.stdin, /Hi Claude/);
  assert.doesNotMatch(spawned.stdin + spawned.args.join(' '), new RegExp(`Hi Lab|${apiKey}`));
});

test('test_claudeApiKey_turnsOfOneSession_countOnlyWhatEachOneSpent', async (t) => {
  const log = path.join(tmp, 'claude-api.log');
  const names = ['FAKE_CLAUDE_LOG', 'FAKE_CLAUDE_TOTAL_COST'];
  process.env.FAKE_CLAUDE_LOG = log;
  t.after(() => { for (const name of names) delete process.env[name]; });
  const turn = async (input, total) => {
    process.env.FAKE_CLAUDE_TOTAL_COST = String(total);
    const events = await postTurn({ model: 'claude-api--test', input, tools: [shellTool], stream: true });
    return events.find((event) => event.type === 'response.completed').response.output;
  };
  const cost = async () => {
    await bridge.usage.flush();
    return readUsage(path.join(tmp, 'usage.json')).days[localDay(new Date())]['claude-api--test'];
  };

  const input = [userTurn('First')];
  input.push(...await turn(input, 0.4), userTurn('Second'));
  const first = await cost();
  input.push(...await turn(input, 0.65), userTurn('Third'));
  const second = await cost();
  await turn(input, 0.1); // Less than before: the session's total started again, so this turn's share is unknown.
  const third = await cost();

  assert.deepEqual([first, second, third].map((route) => [route.turns, route.cost, route.unpriced]), [[1, 0.4, 0], [2, 0.65, 0], [3, 0.65, 1]]);
  assert.equal(first.billing, 'metered');
  const launches = fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(launches.map(({ args, hasApiKey, configDir }) => [args.includes('--resume'), hasApiKey, configDir]), [false, true, true].map((isResumed) => [isResumed, true, path.join(tmp, 'accounts/claude-api')]));
  assert.ok(launches.every(({ args, stdin }) => !`${args.join(' ')}${stdin}`.includes(claudeKey)));
});

/** What the usage record holds for the Claude account with an API key. */
async function claudeUsage() {
  await bridge.usage.flush();
  return readUsage(path.join(tmp, 'usage.json')).days[localDay(new Date())]?.['claude-api--test'] ?? { turns: 0, failed: 0, withoutUsage: 0, unpriced: 0, cost: 0 };
}

test('test_claudeApiKey_costWithoutTokens_isStillCounted', async (t) => {
  const names = ['FAKE_CLAUDE_SCENARIO', 'FAKE_CLAUDE_TOTAL_COST'];
  Object.assign(process.env, { FAKE_CLAUDE_SCENARIO: 'no-usage', FAKE_CLAUDE_TOTAL_COST: '0.4' });
  t.after(() => { for (const name of names) delete process.env[name]; });
  const before = await claudeUsage();
  const input = [userTurn('No usage')];
  const turn = async () => (await postTurn({ model: 'claude-api--test', input, tools: [shellTool], stream: true })).find((event) => event.type === 'response.completed').response.output;

  input.push(...await turn(), userTurn('Again'));
  process.env.FAKE_CLAUDE_TOTAL_COST = '0.5';
  await turn();

  const after = await claudeUsage();
  assert.deepEqual(['turns', 'withoutUsage', 'unpriced', 'failed'].map((key) => after[key] - before[key]), [2, 2, 0, 0]);
  assert.equal(Number((after.cost - before.cost).toFixed(6)), 0.5);
});

for (const [name, scenario] of [['reply', 'tools'], ['stream', 'split'], ['crash', 'crash']]) test(`test_claudeApiKey_${name}QuotingTheKey_isRedactedAndCountedAsFailed`, async (t) => {
  Object.assign(process.env, { FAKE_CLAUDE_FAILURE: 'Invalid API key: $KEY', FAKE_CLAUDE_SCENARIO: scenario });
  t.after(() => { delete process.env.FAKE_CLAUDE_FAILURE; delete process.env.FAKE_CLAUDE_SCENARIO; });
  const logged = [];
  for (const method of ['log', 'error', 'warn']) t.mock.method(console, method, (...values) => logged.push(values.join(' ')));
  const before = await claudeUsage();

  const events = await postTurn({ model: 'claude-api--test', input: [userTurn('Hi')], tools: [shellTool], stream: true });

  const after = await claudeUsage();
  assert.ok(events.some((event) => event.type === 'response.completed'), 'Codex keeps the explanation and the session');
  assert.match(JSON.stringify(events), /Invalid API key: \[redacted\]/);
  assert.match(logged.join('\n'), /Invalid API key: \[redacted\]/);
  assert.equal(`${JSON.stringify(events)}${logged.join('\n')}`.includes(claudeKey), false);
  assert.deepEqual([after.turns - before.turns, after.failed - before.failed], [1, 1]);
});

test('test_compact_errorQuotingTheKey_isRedactedInTheReplyAndTheLog', async (t) => {
  const input = [userTurn('Hi')];
  const first = await postTurn({ model: 'claude-api--test', input, tools: [shellTool], stream: true });
  input.push(...first.find((event) => event.type === 'response.completed').response.output, { type: 'compaction_trigger' });
  process.env.FAKE_CLAUDE_FAILURE = 'Invalid API key: $KEY';
  t.after(() => { delete process.env.FAKE_CLAUDE_FAILURE; });
  const logged = [];
  t.mock.method(console, 'error', (...values) => logged.push(values.join(' ')));

  const events = await postTurn({ model: 'claude-api--test', input, stream: true });

  assert.match(events.find((event) => event.type === 'response.failed').response.error.message, /Invalid API key: \[redacted\]/);
  assert.match(logged.join('\n'), /Invalid API key: \[redacted\]/);
  assert.equal(`${JSON.stringify(events)}${logged.join('\n')}`.includes(claudeKey), false);
});

test('test_copilotToken_errorQuotingTheToken_isRedactedInTheChatAndTheLog', async (t) => {
  process.env.FAKE_COPILOT = JSON.stringify({ failure: 'Bad credentials: $KEY' });
  t.after(() => { delete process.env.FAKE_COPILOT; });
  const logged = [];
  t.mock.method(console, 'error', (...values) => logged.push(values.join(' ')));

  const events = await postTurn({ model: 'copilot-token--test', input: [userTurn('Hi')], tools: [shellTool], stream: true });

  assert.match(JSON.stringify(events), /Bad credentials: \[redacted\]/);
  assert.match(logged.join('\n'), /Bad credentials: \[redacted\]/);
  assert.equal(`${JSON.stringify(events)}${logged.join('\n')}`.includes(copilotToken), false);
});

test('test_claudeApiKey_missingKey_failsTheTurnWithoutStartingClaudeCode', async (t) => {
  const log = path.join(tmp, 'claude-empty.log');
  process.env.FAKE_CLAUDE_LOG = log;
  t.after(() => { delete process.env.FAKE_CLAUDE_LOG; });

  const events = await postTurn({ model: 'claude-empty--test', input: [userTurn('Hi')], tools: [shellTool], stream: true });

  assert.match(events.find((event) => event.type === 'response.failed').response.error.message, /Claude Empty has no API key\. Add it in Codex Bridge/);
  assert.equal(fs.existsSync(log), false);
});
