import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { runClaudeTurn } from '../src/claudeRunner.js';
import { findCodexResults, waitingCodexTurns, cancelWaitingCodexTurns } from '../src/codexTools.js';
import { ResponsesStream } from '../src/responsesStream.js';
import { ResourceBudget } from '../src/resourceBudget.js';

// Failure modes:
// - A delayed terminal event can stop a resumed turn or a new clock wait.
// - A lost tool result can leave the provider and proxy waiting indefinitely.
// - Events after handoff can grow outside the shared budget or leak reservations.
function response() {
  const res = new Writable({ write(chunk, encoding, done) { done(); } });
  res.writeHead = () => {};
  const stream = new ResponsesStream(res, { model: 'fake' });
  stream.begin();
  return stream;
}

async function handoff(t, { name = 'lookup', toolWaitTimeoutMs, resources = new ResourceBudget(), env } = {}) {
  const threadId = randomUUID();
  const turnId = randomUUID();
  const logs = [];
  const watches = [];
  const stream = response();
  const done = runClaudeTurn({
    config: {
      claudePath: fileURLToPath(new URL('./fixtures/fake-claude.js', import.meta.url)),
      nativeEnvironment: { FAKE_CLAUDE_SCENARIO: 'codex-tools', FAKE_CODEX_TOOL: name, ...env },
      permissionModes: {}, defaultPermissionMode: 'default', keepAliveSeconds: 60,
      claudeStopGraceMs: 100, limits: { toolWaitTimeoutMs },
    },
    state: { recordTurn() {}, setContextWindow() {} },
    stream,
    parsed: { threadId, codexTurnId: turnId, cwd: tmpdir(), agentsMd: [] },
    modelCfg: { claudeModel: 'fake' },
    userMessage: { type: 'user' },
    log: { info: line => logs.push(line), error: line => logs.push(line) },
    codexTools: [
      { type: 'function', name },
      { type: 'namespace', name: 'clock', tools: [{ type: 'function', name: 'sleep' }] },
    ],
    resources,
    watchTurnEnd(identity, notify) {
      const watch = { identity, notify, closed: 0 };
      watches.push(watch);
      return () => watch.closed++;
    },
  });
  t.after(async () => {
    await cancelWaitingCodexTurns(threadId);
    await done;
  });
  await Promise.race([finished(stream.res), done]);
  const call = stream.output.find(item => item.type === 'function_call');
  assert.ok(call, logs.join('\n'));
  function resume(output, nextTurnId = turnId) {
    const results = findCodexResults([{ type: 'function_call_output', call_id: call.call_id, output }], threadId);
    const next = response();
    results.turn.resume(next, results, nextTurnId);
    return next;
  }
  return { threadId, turnId, done, watches, logs, resume, call };
}

test('a result takes ownership before stale terminal notifications can stop the provider', async t => {
  const { watches, threadId, turnId, resume, done } = await handoff(t);
  assert.deepEqual(watches[0]?.identity, { threadId, turnId });

  const next = resume('result delivered');
  watches[0].notify();
  await done;

  assert.equal(watches[0].closed, 1);
  assert.match(JSON.stringify(next.output), /Codex said: result delivered/);
  assert.equal(waitingCodexTurns(threadId).length, 0);
});

test('the bridge expires a missing result independently of the provider timeout', async t => {
  const { done, threadId, watches, logs, call } = await handoff(t, { toolWaitTimeoutMs: 50 });

  await Promise.race([done, delay(3000, null, { ref: false })]);

  assert.equal(waitingCodexTurns(threadId).length, 0);
  assert.equal(watches[0].closed, 1);
  assert.match(logs.join('\n'), /lifecycle exit .*reason=tool-wait-expired/);
  assert.equal(findCodexResults([{ type: 'function_call_output', call_id: call.call_id, output: 'late' }], threadId), null);
});

test('a terminal notification immediately detaches only its waiting turn', async t => {
  const { done, threadId, watches, logs } = await handoff(t);
  const other = await handoff(t);

  watches[0].notify();
  watches[0].notify();

  assert.equal(waitingCodexTurns(threadId).length, 0);
  assert.equal(waitingCodexTurns(other.threadId).length, 1);
  assert.equal(watches[0].closed, 1);
  await done;
  assert.match(logs.join('\n'), /lifecycle exit .*reason=codex-turn-ended/);
});

test('a continuation without a turn ID does not reuse the previous terminal watch', async t => {
  const { threadId, watches, resume } = await handoff(t, { name: 'request_user_input_async' });

  resume('{"accepted":true}', null);
  watches[0].notify();

  assert.equal(watches.length, 1);
  assert.equal(watches[0].closed, 1);
  assert.equal(waitingCodexTurns(threadId).length, 1);
});

test('the async clock handoff owns its own watch and 135 second deadline', async t => {
  const { done, threadId, watches, resume, logs } = await handoff(t, { name: 'request_user_input_async' });
  const nextTurnId = randomUUID();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    const next = resume('{"accepted":true}', nextTurnId);
    assert.equal(next.output.at(-1).name, 'sleep');
    assert.equal(watches[0].closed, 1);
    assert.deepEqual(watches[1].identity, { threadId, turnId: nextTurnId });

    watches[0].notify();
    t.mock.timers.tick(134999);
    assert.equal(waitingCodexTurns(threadId).length, 1);
    t.mock.timers.tick(1);

    assert.equal(waitingCodexTurns(threadId).length, 0);
    assert.equal(watches[1].closed, 1);
  } finally {
    t.mock.timers.reset();
  }
  await done;
  assert.match(logs.join('\n'), /lifecycle exit .*reason=question-wait-expired/);
});

async function bufferedWait(t, capacity, env) {
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'ccb-events-'));
  const file = path.join(dir, 'emit.json');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let received = 0;
  const resources = new ResourceBudget(capacity, { onGrow: bytes => { if (bytes) received++; } });
  const turn = await handoff(t, { resources, env: { FAKE_CLAUDE_EVENTS_FILE: file, ...env } });
  const texts = ['first-', 'second-' + 'x'.repeat(2048)];
  fs.writeFileSync(file + '.tmp', JSON.stringify(texts));
  fs.renameSync(file + '.tmp', file);
  const deadline = Date.now() + 3000;
  while (received < texts.length && waitingCodexTurns(turn.threadId).length && Date.now() < deadline) await delay(10);
  return { ...turn, resources, received };
}

test('held events are charged until they replay in order on the next stream', async t => {
  const { resources, done, resume } = await bufferedWait(t, 8192);
  assert.ok(resources.used >= 2048);

  const next = resume('done');
  assert.equal(resources.used, 0);
  await done;

  assert.match(JSON.stringify(next.output), /first-second-x{2048}.*Codex said: done/);
});

test('budget exhaustion cancels the wait and releases earlier events', async t => {
  const { resources, done, threadId, watches, logs } = await bufferedWait(t, 1024);

  assert.equal(waitingCodexTurns(threadId).length, 0);
  assert.equal(resources.used, 0);
  assert.equal(watches[0].closed, 1);
  await done;
  assert.match(logs.join('\n'), /lifecycle exit .*reason=held-events-overflow/);
});

test('a terminal event discards buffered data synchronously before the provider exits', async t => {
  const { resources, watches } = await bufferedWait(t, 8192);
  assert.ok(resources.used >= 2048);

  watches[0].notify();

  assert.equal(resources.used, 0);
});

test('provider failure during handoff drops every event, call and watch', async t => {
  const { resources, watches, received, threadId, done, logs } = await bufferedWait(t, 8192, { FAKE_CLAUDE_EXIT_AFTER_EVENTS: '1' });

  await Promise.race([done, delay(3000, null, { ref: false })]);

  assert.equal(received, 2);
  assert.equal(resources.used, 0);
  assert.equal(waitingCodexTurns(threadId).length, 0);
  assert.equal(watches[0].closed, 1);
  assert.match(logs.join('\n'), /lifecycle exit .*reason=failed/);
});
