// Failure modes:
// - A completed HTTP response or closed WebSocket releases a process still waiting on MCP.
// - A full pool blocks tool results, replacement requests or compaction of the waiting turn.
// - A rejected fork steals its parent's place, or a failed runner leaks a place.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import { localAuth, securePath } from './fixtures/local-auth.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-native-slots-'));
const previousEnv = process.env;
process.env = { ...previousEnv };
process.env.CODEX_CLAUDE_BRIDGE_HOME = home;
after(() => {
  process.env = previousEnv;
  fs.rmSync(home, { recursive: true, force: true });
});
const { createBridge } = await import('../src/server.js');
const { DEFAULTS } = await import('../src/config.js');
const { State } = await import('../src/state.js');
const { cancelWaitingCodexTurns } = await import('../src/codexTools.js');

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(home, 'bridge-'));
  const log = path.join(directory, 'calls');
  process.env.FAKE_CLAUDE_LOG = log;
  process.env.FAKE_CLAUDE_SCENARIO = 'codex-tools';
  const { server, state } = createBridge({
    ...DEFAULTS, localAuth, logLevel: 'error', codexComputerUseMcpConfig: null,
    upstream: 'http://127.0.0.1:1/backend-api/codex',
    claudePath: new URL('./fixtures/fake-claude.js', import.meta.url).pathname,
    limits: { maxConcurrentRequests: 1, maxNativeProcesses: 1 },
  }, new State(path.join(directory, 'state.json')));
  const owner = crypto.randomUUID();
  const other = crypto.randomUUID();
  const sockets = new Set();
  t.after(async () => {
    await Promise.all([owner, other].map((id) => cancelWaitingCodexTurns(id)));
    for (const socket of sockets) socket.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    clearTimeout(state.timer);
    clearTimeout(state.catalogTimer);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `127.0.0.1:${server.address().port}${securePath('/backend-api/codex/responses')}`;
  const message = (text) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const input = [message(`<environment_context><cwd>${directory}</cwd></environment_context>`), message('List tasks.')];
  const body = (thread, extra) => ({
    model: 'claude-opus-5-5', client_metadata: { thread_id: thread }, input: [...input, ...extra],
    tools: [{ type: 'namespace', name: 'codex_app', tools: [{ type: 'function', name: 'list_threads', description: 'List tasks.', parameters: { type: 'object', properties: { limit: { type: 'number' } } } }] }],
  });
  async function post(thread, extra = []) {
    const response = await fetch(`http://${url}`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'thread-id': thread },
      body: JSON.stringify(body(thread, extra)), signal: AbortSignal.timeout(8000),
    });
    assert.equal(response.status, 200);
    const events = (await response.text()).split('\n').filter((line) => line.startsWith('data: ') && !line.includes('[DONE]')).map((line) => JSON.parse(line.slice(6)));
    const terminal = events.filter((event) => ['response.completed', 'response.failed'].includes(event.type));
    assert.equal(terminal.length, 1);
    return terminal[0].response;
  }
  async function ws(thread, extra = []) {
    const socket = new WebSocket(`ws://${url}`, { headers: { 'thread-id': thread } });
    sockets.add(socket);
    await once(socket, 'open');
    const result = new Promise((resolve, reject) => {
      socket.on('error', reject);
      socket.once('close', () => reject(new Error('Socket closed before terminal event.')));
      socket.on('message', (data) => {
        const event = JSON.parse(data);
        if (['response.completed', 'response.failed'].includes(event.type)) resolve(event.response);
      });
    });
    socket.send(JSON.stringify(body(thread, extra)));
    const response = await result;
    socket.close();
    await once(socket, 'close');
    return response;
  }
  return { owner, other, post, ws, calls: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) };
}

test('an HTTP tool handoff holds the last native slot across transports but accepts its result', { timeout: 15000 }, async (t) => {
  const { owner, other, post, ws, calls } = await fixture(t);
  const first = await post(owner);
  const call = first.output.find((item) => item.type === 'function_call');
  assert.ok(call);

  const rejected = await ws(other);
  assert.equal(rejected.status, 'failed');
  assert.match(rejected.error.message, /native.*capacity/i);
  assert.equal(rejected.error.code, 'server_error');
  const resumed = await ws(owner, [...first.output, { type: 'function_call_output', call_id: call.call_id, output: 'returned task' }]);

  assert.equal(resumed.end_turn, true);
  assert.match(JSON.stringify(resumed.output), /returned task/);
  assert.equal(calls().length, 1);
  assert.equal((await post(other)).end_turn, false);
});

test('a disconnected WebSocket retains its native slot until a replacement or compaction stops the same thread', { timeout: 15000 }, async (t) => {
  const { owner, other, post, ws, calls } = await fixture(t);
  const first = await ws(owner);
  assert.equal(first.end_turn, false);
  const trigger = { type: 'compaction_trigger' };

  const fork = await post(other, [...first.output, trigger]);
  assert.equal(fork.status, 'failed');
  assert.match(fork.error.message, /native.*capacity/i);
  assert.equal(calls().length, 1);
  const replacement = await ws(owner);
  assert.equal(replacement.end_turn, false);
  const compacted = await post(owner, [...replacement.output, trigger]);

  assert.equal(compacted.status, 'completed');
  assert.equal(calls().length, 3);
  assert.equal((await post(other)).end_turn, false);
});

test('a waiting replacement gets the slot after cleanup without an intervening admission', async () => {
  const { NativeSlots } = await import('../src/nativeSlots.js');
  const slots = new NativeSlots(1);
  let cleanup, replacement;
  const original = slots.run((nativeDone) => {
    replacement = nativeDone.then(() => slots.run(() => 'replacement', assert.fail));
    return new Promise((resolve) => { cleanup = resolve; });
  }, assert.fail);

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(await slots.run(assert.fail, () => 'busy'), 'busy');
  cleanup();
  await original;

  assert.equal(await replacement, 'replacement');
});

test('all native providers and compactions share the same slot', async () => {
  const { NativeSlots } = await import('../src/nativeSlots.js');
  const { runNativeTurn, compactNativeSession } = await import('../src/providers.js');
  const nativeSlots = new NativeSlots(1);
  let finish;
  const original = nativeSlots.run(() => new Promise((resolve) => { finish = resolve; }), assert.fail);

  for (const provider of ['claude', 'grok', 'antigravity']) {
    const modelCfg = { model: 'fixture', provider };
    const failures = [];
    const args = { nativeSlots, config: {}, state: {}, modelCfg, stream: { fail: (...args) => failures.push(args) } };
    await runNativeTurn(args);
    assert.equal(failures.length, 1);
    assert.equal(failures[0][1], 'server_error');
    const compact = await compactNativeSession(args);
    assert.equal(compact.ok, false);
    assert.equal(compact.error, failures[0][0]);
    assert.equal(compact.code, 'server_error');
  }
  finish();
  await original;
});

test('a startup exception or rejected runner returns its slot to the next operation', async () => {
  const { NativeSlots } = await import('../src/nativeSlots.js');
  const slots = new NativeSlots(1);

  await assert.rejects(slots.run(() => { throw new Error('startup error'); }, assert.fail), /startup error/);
  await assert.rejects(slots.run(async () => { throw new Error('runner error'); }, assert.fail), /runner error/);

  assert.equal(await slots.run(() => 'ok', assert.fail), 'ok');
});
