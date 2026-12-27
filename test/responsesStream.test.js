import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResponsesStream, usageObject } from '../src/responsesStream.js';
import { sanitizeInputForOpenAI } from '../src/codexInput.js';

test('a WebSocket event sink receives the same events as HTTP without SSE framing', () => {
  const frames = [];
  const events = [];
  for (const sink of [{ write: (chunk) => frames.push(chunk) }, { writeEvent: (event) => events.push(JSON.stringify(event)) }]) {
    const stream = new ResponsesStream({ ...sink, writeHead() {}, end() {} }, { model: 'claude-opus-5-5' });
    stream.id = 'resp_ccb_test';
    stream.createdAt = 123;
    stream.begin();
    stream.send('response.output_text.delta', { delta: 'è\ndata: test' });
    stream.complete(usageObject());
  }

  assert.equal(events.length, 4);
  assert.deepEqual(frames, events.map((json) => `event: ${JSON.parse(json).type}\ndata: ${json}\n\n`));
});

test('response failures retry only when the caller requests a retryable error code', () => {
  const failures = [];
  for (const code of [undefined, 'server_error']) {
    const stream = new ResponsesStream({ write: (chunk) => failures.push(JSON.parse(chunk.split('\ndata: ')[1])), end() {} }, { model: 'test' });
    stream.fail('test error', code);
  }

  assert.deepEqual(failures.map((event) => event.response.error.code), ['invalid_prompt', 'server_error']);
});

test('usage preserves an explicitly reported total and otherwise sums known components', () => {
  assert.equal(usageObject({ input: 100, output: 9 }).total_tokens, 109);
  assert.equal(usageObject({ total: 123 }).total_tokens, 123);
  assert.equal(usageObject({ total: 123 }).input_tokens, 0);
  assert.equal(usageObject({ total: 123 }).output_tokens, 0);
  assert.equal(usageObject({ input: 100, output: 9, total: 0 }).total_tokens, 0);
});

test('Claude collaboration calls explicitly declare plaintext arguments to Codex', () => {
  for (const name of ['spawn_agent', 'send_message', 'followup_task']) {
    const events = [];
    const stream = new ResponsesStream({ write: (chunk) => events.push(JSON.parse(chunk.split('\ndata: ')[1])) }, { model: 'claude-opus-5-5' });
    const args = { message: 'Remember apricot.' };
    stream.codexToolCall({ callId: 'call_1', entry: { name, namespace: 'collaboration', custom: false }, args });
    for (const event of events) {
      assert.deepEqual(event.item.encrypted_function_args, [], 'omitting this field makes Codex deliver plain words as ciphertext');
      assert.deepEqual(JSON.parse(event.item.arguments), args);
    }
    const replay = sanitizeInputForOpenAI(stream.output);
    assert.deepEqual(replay.input[0].encrypted_function_args, []);
    assert.equal(replay.input[0].id, undefined);
  }
});

test('other tools do not receive collaboration encryption metadata', () => {
  for (const entry of [{ name: 'spawn_agent', namespace: 'unrelated', custom: false }, { name: 'list_agents', namespace: 'collaboration', custom: false }, { name: 'exec', custom: true }]) {
    const stream = new ResponsesStream({ write() {} }, { model: 'claude-opus-5-5' });
    stream.codexToolCall({ callId: 'call_1', entry, args: { input: 'text(1)' } });
    assert.equal(Object.hasOwn(stream.output[0], 'encrypted_function_args'), false);
  }
});

test('test_responsesStream_endOfAResponse_reportsItsUsageOnce', () => {
  const reports = [];
  const sink = () => ({ write() {}, writeHead() {}, end() {} });
  const onUsage = (outcome, consumed) => reports.push([outcome, consumed]);

  const completed = new ResponsesStream(sink(), { model: 'test', onUsage });
  completed.complete(usageObject({ input: 120, cached: 20, output: 7 }));
  completed.end();
  const handedOver = new ResponsesStream(sink(), { model: 'test', onUsage });
  handedOver.complete(usageObject(), { endTurn: false, usageFollows: true });
  const reported = new ResponsesStream(sink(), { model: 'test', onUsage });
  reported.complete(usageObject({ input: 9 }), { consumed: { input: 5, cacheRead: 1, cacheWrite: 3, output: 2 } });
  const unknown = new ResponsesStream(sink(), { model: 'test', onUsage });
  unknown.complete(usageObject({ input: 3024 }), { consumed: null });
  const explained = new ResponsesStream(sink(), { model: 'test', onUsage });
  explained.complete(usageObject(), { outcome: 'failed' });
  const failed = new ResponsesStream(sink(), { model: 'test', onUsage });
  failed.fail('test error');
  const abandoned = new ResponsesStream(sink(), { model: 'test', onUsage });
  abandoned.end();

  assert.deepEqual(reports, [
    ['completed', { input: 100, cacheRead: 20, cacheWrite: 0, output: 7 }],
    ['completed', { input: 5, cacheRead: 1, cacheWrite: 3, output: 2 }],
    ['completed', null],
    ['failed', null],
    ['failed', null],
    ['incomplete', null],
  ]);
});
