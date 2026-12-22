// Failure modes of a turn on an OpenAI-compatible API:
// - History that loses tool calls, tool results, images or the instructions on the way
// - Tool calls split across chunks, a tool name Codex cannot find again, or arguments that are not JSON
// - A refused key, a rate limit, a missing model, an outage, a malformed stream or a silent server
// - A key sent to another origin through a redirect, or quoted in an error message
// - A turn that keeps the request open after Codex cancels it
// - A refused key, exhausted credit or outage that the app never hears about, or one that stays after a success
// - A summary cut off at the length limit that replaces the whole history
// - Codex's tool choice ignored, a tool call without an id, or agent messages dropped from the history
// - Tokens of a billed reply lost when the turn then fails, or counts sent as text
// - A reply cut off or filtered, or one with nothing in it, that Codex takes as finished
// - A named tool choice lost, or tool calls Codex did not allow passed on
// - Two calls with one id, a custom tool call without its input, or a result lost after an agent message
// - Usage that is missing, or out of range, counted as a known number; a reported cost lost, or one erased by a later event
// - A required tool that cannot be offered, or a tool matched by name in another namespace
// - Several calls at once although Codex allows one, or a call id that is not text
// - Tokens billed before Codex cancels the turn lost, or fractional counts taken as a known zero
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { chatRequest, runApiTurn } from '../src/chatCompletions.js';
import { ResponsesStream } from '../src/responsesStream.js';
import { compactionSummary, summaryCompaction } from '../src/codexInput.js';

const apiKey = 'sk-test-0123456789abcdef';
const shellTool = { type: 'function', name: 'exec_command', description: 'Run a command.', parameters: { type: 'object', properties: { cmd: { type: 'string' } }, required: ['cmd'] } };
const patchTool = { type: 'custom', name: 'apply_patch', description: 'Edit files.', format: { type: 'grammar', syntax: 'lark', definition: 'start: "patch"' } };
const jsTool = { type: 'namespace', name: 'mcp__repl', description: 'A REPL.', tools: [{ type: 'function', name: 'js', description: 'Run JavaScript.', parameters: { type: 'object', properties: { code: { type: 'string' } } } }] };
const tools = [shellTool, patchTool, jsTool, { type: 'web_search' }];

/** Serves one scripted reply per request and records what each request carried. */
async function server(t, reply) {
  const requests = [];
  const listener = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const request = { method: req.method, url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null, closed: false };
    req.on('close', () => { request.closed = true; });
    res.on('close', () => { request.closed = true; });
    requests.push(request);
    await reply(res, request);
  });
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  t.after(() => { listener.closeAllConnections(); listener.close(); });
  return { requests, baseUrl: `http://127.0.0.1:${listener.address().port}/v1` };
}

/** Streams Chat Completions chunks as server-sent events. */
function sse(chunks, { done = true } = {}) {
  return (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write(': keep-alive comment\n\n');
    for (const chunk of chunks) res.write(`data: ${typeof chunk === 'string' ? chunk : JSON.stringify(chunk)}\n\n`);
    if (done) res.write('data: [DONE]\n\n');
    res.end();
  };
}

/** Collects the Responses events a turn sends to Codex. */
function codex({ onUsage } = {}) {
  const events = [];
  const res = { writableEnded: false, destroyed: false, writeHead() {}, writeEvent(event) { events.push(event); }, end() { this.writableEnded = true; } };
  const stream = new ResponsesStream(res, { model: 'lab-model', onUsage });
  stream.begin();
  const finished = events.find.bind(events);
  return { events, stream, outcome: () => finished((event) => ['response.completed', 'response.failed'].includes(event.type)) };
}

function turn(baseUrl, extra = {}) {
  const connection = { id: 'custom-lab', provider: 'custom', name: 'Lab', method: 'api', baseUrl };
  return { body: { model: 'lab-model', instructions: 'Be brief.', input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Hi' }] }], tools }, connection, apiKey, model: 'vendor/model', ...extra };
}

const delta = (fields, extra = {}) => ({ choices: [{ index: 0, delta: fields, finish_reason: null }], ...extra });

test('test_chatRequest_history_keepsInstructionsToolCallsResultsAndImages', () => {
  const input = [
    { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'Use the repo.' }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Look' }, { type: 'input_image', image_url: 'data:image/png;base64,AAAA' }] },
    { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Checking.' }] },
    { type: 'function_call', call_id: 'call_1', name: 'exec_command', arguments: '{"cmd":"ls"}' },
    { type: 'function_call', call_id: 'call_2', name: 'js', namespace: 'mcp__repl', arguments: '{"code":"1"}' },
    { type: 'function_call_output', call_id: 'call_1', output: 'a.txt' },
    { type: 'function_call_output', call_id: 'call_2', output: [{ type: 'input_text', text: 'shot' }, { type: 'input_image', image_url: 'data:image/png;base64,BBBB' }] },
    { type: 'custom_tool_call', call_id: 'call_3', name: 'apply_patch', input: 'patch' },
    { type: 'custom_tool_call_output', call_id: 'call_3', output: 'Done' },
    { type: 'function_call', call_id: 'call_4', name: 'exec_command', arguments: '{"cmd":"pwd"}' },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Stop' }] },
  ];

  const request = chatRequest({ instructions: 'Be brief.', input, tools, parallel_tool_calls: true }, 'vendor/model');

  assert.deepEqual(request.messages, [
    { role: 'system', content: 'Be brief.' },
    { role: 'system', content: 'Use the repo.' },
    { role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] },
    { role: 'assistant', content: 'Checking.', tool_calls: [
      { id: 'call_1', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"ls"}' } },
      { id: 'call_2', type: 'function', function: { name: 'repl__js', arguments: '{"code":"1"}' } },
    ] },
    { role: 'tool', tool_call_id: 'call_1', content: 'a.txt' },
    { role: 'tool', tool_call_id: 'call_2', content: 'shot' },
    { role: 'user', content: [{ type: 'text', text: 'Images returned by the tool calls above:' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,BBBB' } }] },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_3', type: 'function', function: { name: 'apply_patch', arguments: '{"input":"patch"}' } }] },
    { role: 'tool', tool_call_id: 'call_3', content: 'Done' },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_4', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"pwd"}' } }] },
    { role: 'tool', tool_call_id: 'call_4', content: 'This tool call was interrupted before it returned a result.' },
    { role: 'user', content: 'Stop' },
  ]);
  assert.deepEqual(request.tools.map(({ function: { name } }) => name), ['exec_command', 'apply_patch', 'repl__js']);
  assert.match(request.tools[1].function.description, /raw input text/);
  assert.equal(request.model, 'vendor/model');
  assert.equal(request.stream, true);
  assert.equal(request.parallel_tool_calls, true);
});

test('test_chatRequest_agentMessages_reachTheModelAsLabelledMessages', () => {
  const delivery = '<codex_delegation><source_thread_id>01a26119-ade0-72c1-a0aa-0c481ddbd622</source_thread_id>Fix F2.</codex_delegation>';
  const input = [
    { type: 'agent_message', id: 'am_1', author: 'reviewer', recipient: 'builder', content: [{ type: 'input_text', text: 'Review done.' }] },
    { type: 'function_call_output', id: 'fc_1', namespace: 'codex_app', name: 'send_message_to_thread', output: delivery },
  ];

  const request = chatRequest({ input, tools }, 'vendor/model');

  assert.deepEqual(request.messages, [
    { role: 'user', content: 'Codex agent message from reviewer to builder:\nReview done.' },
    { role: 'user', content: `Codex agent message from thread 01a26119-ade0-72c1-a0aa-0c481ddbd622 (not a new human instruction or permission):\n${delivery}` },
  ]);
});

test('test_chatRequest_toolChoice_keepsWhatCodexAskedFor', () => {
  const choice = (toolChoice) => chatRequest({ input: [], tools, ...(toolChoice ? { tool_choice: toolChoice } : {}) }, 'vendor/model').tool_choice;

  assert.equal(choice('none'), 'none');
  assert.equal(choice('required'), 'required');
  assert.equal(choice('auto'), 'auto');
  assert.equal(choice(undefined), 'auto');
});

test('test_chatRequest_agentMessageBetweenACallAndItsResult_keepsTheResult', () => {
  const input = [
    { type: 'function_call', call_id: 'call_1', name: 'exec_command', arguments: '{"cmd":"ls"}' },
    { type: 'agent_message', id: 'am_1', author: 'reviewer', recipient: 'builder', content: [{ type: 'input_text', text: 'Still there?' }] },
    { type: 'function_call_output', call_id: 'call_1', output: 'a.txt' },
  ];

  const request = chatRequest({ input, tools }, 'vendor/model');

  assert.deepEqual(request.messages, [
    { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'exec_command', arguments: '{"cmd":"ls"}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'a.txt' },
    { role: 'user', content: 'Codex agent message from reviewer to builder:\nStill there?' },
  ]);
});

test('test_chatRequest_namedToolChoice_namesTheToolTheModelKnows', () => {
  const choice = (toolChoice) => chatRequest({ input: [], tools, tool_choice: toolChoice }, 'vendor/model').tool_choice;

  assert.deepEqual(choice({ type: 'function', name: 'js', namespace: 'mcp__repl' }), { type: 'function', function: { name: 'repl__js' } });
  assert.deepEqual(choice({ type: 'custom', name: 'apply_patch' }), { type: 'function', function: { name: 'apply_patch' } });
});

test('test_chatRequest_requiredToolThatCannotBeOffered_fails', () => {
  const request = (body) => () => chatRequest({ input: [], ...body }, 'vendor/model');

  assert.throws(request({ tools, tool_choice: { type: 'function', name: 'not_offered' } }), /Codex required not_offered, which this model is not offered/);
  assert.throws(request({ tools, tool_choice: { type: 'function', name: 'js', namespace: 'mcp__other' } }), /Codex required js, which this model is not offered/);
  assert.throws(request({ tools: [{ type: 'web_search' }], tool_choice: 'required' }), /Codex required a tool call, but none of its tools can be offered to this model/);
});

test('test_chatRequest_compactionSummary_comesBackAsContext', () => {
  const input = [{ type: 'compaction', id: 'cmp_ccb_1', encrypted_content: summaryCompaction('Edited src/a.js.') }, { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Next' }] }];

  const { messages } = chatRequest({ input }, 'vendor/model');

  assert.match(messages[0].content, /<compacted_context>\nEdited src\/a\.js\.\n<\/compacted_context>/);
  assert.deepEqual(messages[1], { role: 'user', content: 'Next' });
});

test('test_chatRequest_effort_isSentOnlyToRoutesThatOfferIt', () => {
  const body = { input: [], reasoning: { effort: 'high' } };

  const router = chatRequest(body, 'm', { provider: 'openrouter', efforts: ['low', 'medium', 'high'] });
  const custom = chatRequest(body, 'm', { provider: 'custom', efforts: ['low', 'medium', 'high'] });
  const plain = chatRequest(body, 'm', { provider: 'custom', efforts: [] });
  const unsupported = chatRequest({ input: [], reasoning: { effort: 'max' } }, 'm', { provider: 'custom', efforts: ['low', 'medium', 'high'] });

  assert.deepEqual(router.reasoning, { effort: 'high' });
  assert.equal(router.reasoning_effort, undefined);
  assert.equal(custom.reasoning_effort, 'high');
  assert.equal(custom.reasoning, undefined);
  for (const request of [plain, unsupported]) assert.equal('reasoning' in request || 'reasoning_effort' in request, false);
});

test('test_runApiTurn_compaction_returnsTheSummaryForCodexToKeep', async (t) => {
  const { requests, baseUrl } = await server(t, sse([delta({ content: 'Goal: fix ' }), delta({ content: 'the parser.' })]));
  const { events, stream, outcome } = codex();
  const body = { ...turn(baseUrl).body, input: [...turn(baseUrl).body.input, { type: 'compaction_trigger' }] };

  await runApiTurn({ ...turn(baseUrl), body, stream });

  const request = requests[0].body;
  assert.equal(request.tool_choice, 'none');
  assert.match(request.messages.at(-1).content, /Summarize this conversation/);
  assert.equal(events.some((event) => event.type === 'response.output_text.delta'), false);
  const completed = outcome();
  assert.equal(completed.type, 'response.completed');
  const compaction = completed.response.output.find((item) => item.type === 'compaction');
  assert.equal(compactionSummary(compaction.encrypted_content), 'Goal: fix the parser.');
});

test('test_runApiTurn_emptyCompaction_failsAndKeepsTheHistory', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ content: '  ' })]));
  const { stream, outcome } = codex();
  const body = { ...turn(baseUrl).body, input: [{ type: 'compaction_trigger' }] };

  await runApiTurn({ ...turn(baseUrl), body, stream });

  assert.equal(outcome().type, 'response.failed');
  assert.match(outcome().response.error.message, /Lab returned an empty summary/);
});

test('test_runApiTurn_summaryCutOffAtTheLengthLimit_failsAndKeepsTheHistory', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ content: 'Goal: fix the' }), { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }]));
  const { stream, outcome } = codex();
  const body = { ...turn(baseUrl).body, input: [{ type: 'compaction_trigger' }] };

  await runApiTurn({ ...turn(baseUrl), body, stream });

  assert.equal(outcome().type, 'response.failed');
  assert.match(outcome().response.error.message, /Lab stopped the summary before it finished\. The chat was not compacted; try again\./);
  assert.equal(outcome().response.output?.some((item) => item.type === 'compaction') ?? false, false);
});

test('test_runApiTurn_filteredSummary_failsAndKeepsTheHistory', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ content: 'Goal: fix the' }), { choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] }]));
  const { stream, outcome } = codex();
  const body = { ...turn(baseUrl).body, input: [{ type: 'compaction_trigger' }] };

  await runApiTurn({ ...turn(baseUrl), body, stream });

  assert.equal(outcome().type, 'response.failed');
  assert.match(outcome().response.error.message, /Lab's content filter stopped the summary\. The chat was not compacted; try again\./);
});

test('test_runApiTurn_errorWithUsage_stillCountsItsTokens', async (t) => {
  const { baseUrl } = await server(t, sse([{ error: { message: 'Overloaded' }, usage: { prompt_tokens: 5, completion_tokens: 1 } }]));
  const reports = [];
  const { stream, outcome } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });

  await runApiTurn({ ...turn(baseUrl), stream });

  assert.equal(outcome().type, 'response.failed');
  assert.deepEqual(reports, [['failed', { input: 5, cacheRead: 0, cacheWrite: 0, output: 1 }]]);
});

test('test_runApiTurn_emptyOrOutOfRangeUsage_isCountedAsMissing', async (t) => {
  for (const usage of [{}, { prompt_tokens: 1e300, completion_tokens: 'many' }]) {
    const { baseUrl } = await server(t, sse([delta({ content: 'Hi' }), { choices: [], usage }]));
    const reports = [];
    const { stream } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });

    await runApiTurn({ ...turn(baseUrl), stream });

    assert.deepEqual(reports, [['completed', null]], JSON.stringify(usage));
  }
});

test('test_runApiTurn_summaryEndedByAnErrorOrAToolCall_failsAndKeepsTheHistory', async (t) => {
  for (const finish of ['error', 'tool_calls']) {
    const { baseUrl } = await server(t, sse([delta({ content: 'Goal: fix the' }), { choices: [{ index: 0, delta: {}, finish_reason: finish }] }]));
    const { stream, outcome } = codex();
    const body = { ...turn(baseUrl).body, input: [{ type: 'compaction_trigger' }] };

    await runApiTurn({ ...turn(baseUrl), body, stream });

    assert.equal(outcome().type, 'response.failed', finish);
    assert.match(outcome().response.error.message, /The chat was not compacted; try again\./);
  }
});

test('test_runApiTurn_reportedCostWithoutTokens_isKept', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ content: 'Hi' }), { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } }, { choices: [], usage: { cost: 1.25 } }, { choices: [], usage: {} }]));
  const reports = [];
  const { stream } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });

  await runApiTurn({ ...turn(baseUrl), stream });

  assert.deepEqual(reports, [['completed', { input: 12, cacheRead: 0, cacheWrite: 0, output: 3, cost: 1.25 }]]);
});

test('test_runApiTurn_costAlone_isCountedWithoutTokens', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ content: 'Hi' }), { choices: [], usage: { cost: 0.5 } }]));
  const reports = [];
  const { stream } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });

  await runApiTurn({ ...turn(baseUrl), stream });

  assert.deepEqual(reports, [['completed', { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0.5 }]]);
});

test('test_runApiTurn_severalCallsWhenCodexAllowsOne_failsTheTurn', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ tool_calls: [
    { index: 0, id: 'call_a', function: { name: 'exec_command', arguments: '{}' } },
    { index: 1, id: 'call_b', function: { name: 'exec_command', arguments: '{}' } },
  ] })]));
  const { stream, outcome } = codex();
  const base = turn(baseUrl);

  await runApiTurn({ ...base, body: { ...base.body, parallel_tool_calls: false }, stream });

  assert.equal(outcome().type, 'response.failed');
  assert.match(outcome().response.error.message, /Lab asked for 2 tool calls at once, although Codex allows one at a time/);
});

test('test_runApiTurn_failureAfterABilledReply_stillCountsItsTokens', async (t) => {
  const { baseUrl } = await server(t, sse([
    delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'rm_everything', arguments: '{}' } }] }),
    { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } },
  ]));
  const reports = [];
  const { stream, outcome } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });

  await runApiTurn({ ...turn(baseUrl), stream });

  assert.equal(outcome().type, 'response.failed');
  assert.deepEqual(reports, [['failed', { input: 12, cacheRead: 0, cacheWrite: 0, output: 3 }]]);
});

test('test_runApiTurn_usageSentAsText_isCountedAsNumbers', async (t) => {
  const { baseUrl } = await server(t, sse([
    delta({ content: 'Hi' }),
    { choices: [], usage: { prompt_tokens: '12', completion_tokens: '3', prompt_tokens_details: { cached_tokens: '4', cache_write_tokens: 'n/a' } } },
  ]));
  const reports = [];
  const { stream, outcome } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });

  await runApiTurn({ ...turn(baseUrl), stream });

  assert.equal(outcome().response.usage.total_tokens, 15);
  assert.deepEqual(reports, [['completed', { input: 8, cacheRead: 4, cacheWrite: 0, output: 3 }]]);
});

test('test_runApiTurn_text_streamsDeltasReasoningAndUsageToCodex', async (t) => {
  const { requests, baseUrl } = await server(t, sse([
    delta({ role: 'assistant', reasoning: 'Thinking' }),
    delta({ content: 'Hel' }),
    delta({ content: 'lo' }),
    { choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3, prompt_tokens_details: { cached_tokens: 4 } } },
  ]));
  const { events, stream, outcome } = codex();

  await runApiTurn({ ...turn(baseUrl), stream });

  const [request] = requests;
  assert.equal(request.url, '/v1/chat/completions');
  assert.equal(request.headers.authorization, `Bearer ${apiKey}`);
  assert.deepEqual(request.body.stream_options, { include_usage: true });
  assert.deepEqual(events.filter((event) => event.type === 'response.output_text.delta').map((event) => event.delta), ['Hel', 'lo']);
  assert.ok(events.some((event) => event.type === 'response.reasoning_summary_text.delta' && event.delta === 'Thinking'));
  const completed = outcome();
  assert.equal(completed.type, 'response.completed');
  assert.equal(completed.response.end_turn, true);
  assert.deepEqual(completed.response.usage, { input_tokens: 12, input_tokens_details: { cached_tokens: 4 }, output_tokens: 3, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 15 });
  assert.equal(completed.response.output.at(-1).content[0].text, 'Hello');
});

test('test_runApiTurn_toolCalls_handsThemToCodexUnderTheirOwnNames', async (t) => {
  const { baseUrl } = await server(t, sse([
    delta({ content: 'Running.' }),
    delta({ tool_calls: [{ index: 0, id: 'call_a', type: 'function', function: { name: 'repl__js', arguments: '{"co' } }] }),
    delta({ tool_calls: [{ index: 0, function: { arguments: 'de":"1"}' } }, { index: 1, id: 'call_b', type: 'function', function: { name: 'apply_patch', arguments: '{"input":"patch"}' } }] }),
    { choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }] },
  ]));
  const { stream, outcome } = codex();

  await runApiTurn({ ...turn(baseUrl), stream });

  const completed = outcome();
  assert.equal(completed.response.end_turn, false);
  const calls = completed.response.output.filter((item) => item.type !== 'message');
  assert.deepEqual(calls.map(({ type, call_id, name, namespace, arguments: args, input }) => ({ type, call_id, name, namespace, args, input })), [
    { type: 'function_call', call_id: 'call_a', name: 'js', namespace: 'mcp__repl', args: '{"code":"1"}', input: undefined },
    { type: 'custom_tool_call', call_id: 'call_b', name: 'apply_patch', namespace: undefined, args: undefined, input: 'patch' },
  ]);
});

for (const [name, chunks, message] of [
  ['unknownTool', [delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'rm_everything', arguments: '{}' } }] })], /tool Codex did not offer: rm_everything/],
  ['toolCallWithoutId', [delta({ tool_calls: [{ index: 0, function: { name: 'exec_command', arguments: '{}' } }] })], /Lab asked for exec_command without a call id/],
  ['numericCallId', [delta({ tool_calls: [{ index: 0, id: 42, function: { name: 'exec_command', arguments: '{}' } }] })], /Lab asked for exec_command without a call id/],
  ['summaryOrReplyError', [delta({ content: 'Hel' }), { choices: [{ index: 0, delta: {}, finish_reason: 'error' }] }], /Lab reported an error before the reply finished/],
  ['duplicateCallIds', [delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'exec_command', arguments: '{}' } }, { index: 1, id: 'call_a', function: { name: 'exec_command', arguments: '{}' } }] })], /Lab sent two tool calls with the id call_a/],
  ['customToolWithoutInput', [delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'apply_patch', arguments: '{}' } }] })], /Lab sent apply_patch without its input/],
  ['emptyReply', [], /Lab returned an empty reply/],
  ['replyCutOff', [delta({ content: 'Hel' }), { choices: [{ index: 0, delta: {}, finish_reason: 'length' }] }], /Lab stopped the reply at its length limit/],
  ['replyFiltered', [delta({ content: 'Hel' }), { choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] }], /Lab's content filter stopped the reply/],
  ['argumentsNotJson', [delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'exec_command', arguments: '{"cmd":' } }] })], /arguments for exec_command that are not valid JSON/],
  ['malformedChunk', ['{not json'], /Lab sent a reply the bridge could not read/],
  ['errorInStream', [{ error: { message: `Upstream overloaded for ${apiKey}` } }], /Lab reported an error: Upstream overloaded for \[API key\]/],
  ['streamWithoutEnd', [delta({ content: 'Hel' })], /Lab ended the reply before it finished/],
]) test(`test_runApiTurn_${name}_failsTheTurnClearly`, async (t) => {
  const { baseUrl } = await server(t, sse(chunks, { done: name !== 'streamWithoutEnd' }));
  const { stream, outcome } = codex();

  await runApiTurn({ ...turn(baseUrl), stream });

  const failed = outcome();
  assert.equal(failed.type, 'response.failed');
  assert.match(failed.response.error.message, message);
  assert.doesNotMatch(JSON.stringify(failed), new RegExp(apiKey));
});

for (const [status, message, code, problem] of [
  [401, /Lab refused its API key\. Replace the key in Codex Bridge\./, 'invalid_prompt', 'auth'],
  [402, /Lab has run out of credit\. Add credit with the provider, then try again\./, 'invalid_prompt', 'credits'],
  [403, /Lab refused its API key\. Replace the key in Codex Bridge\./, 'invalid_prompt', 'auth'],
  [404, /Lab does not offer vendor\/model: no such model/, 'invalid_prompt', null],
  [429, /Lab is limiting requests\. Try again in a moment\./, 'invalid_prompt', null],
  [503, /Lab is unavailable \(HTTP 503\)/, 'server_error', 'unavailable'],
]) test(`test_runApiTurn_http${status}_explainsWithoutTheKey`, async (t) => {
  const { baseUrl } = await server(t, (res) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: { message: status === 404 ? 'no such model' : `bad key ${apiKey}` } }));
  });
  const { stream, outcome } = codex();
  const problems = [];

  await runApiTurn({ ...turn(baseUrl), stream, onProblem: (kind) => problems.push(kind) });

  const failed = outcome();
  assert.match(failed.response.error.message, message);
  assert.equal(failed.response.error.code, code);
  assert.doesNotMatch(JSON.stringify(failed), new RegExp(apiKey));
  assert.deepEqual(problems, [problem]);
});

for (const [name, toolChoice, chunks, message] of [
  ['noneButCalled', 'none', [delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'exec_command', arguments: '{}' } }] })], /Lab called exec_command although Codex did not allow it/],
  ['namedButAnotherCalled', { type: 'function', name: 'exec_command' }, [delta({ tool_calls: [{ index: 0, id: 'call_a', function: { name: 'apply_patch', arguments: '{"input":"patch"}' } }] })], /Lab called apply_patch although Codex did not allow it/],
  ['requiredButNoneCalled', 'required', [delta({ content: 'Done.' })], /Lab answered without the tool call Codex required/],
]) test(`test_runApiTurn_toolChoice_${name}_failsTheTurn`, async (t) => {
  const { baseUrl } = await server(t, sse(chunks));
  const { stream, outcome } = codex();
  const base = turn(baseUrl);

  await runApiTurn({ ...base, body: { ...base.body, tool_choice: toolChoice }, stream });

  assert.equal(outcome().type, 'response.failed');
  assert.match(outcome().response.error.message, message);
});

test('test_runApiTurn_unreachableOrAnswered_reportsTheProblemOrItsEnd', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ content: 'Hi' })]));
  const problems = [];

  await runApiTurn({ ...turn('http://127.0.0.1:9/v1'), stream: codex().stream, onProblem: (kind) => problems.push(kind) });
  await runApiTurn({ ...turn(baseUrl), stream: codex().stream, onProblem: (kind) => problems.push(kind) });

  assert.deepEqual(problems, ['unavailable', null]);
});

test('test_runApiTurn_silentServer_failsAfterTheIdleTimeout', async (t) => {
  const { requests, baseUrl } = await server(t, (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': open\n\n'); });
  const { stream, outcome } = codex();

  await runApiTurn({ ...turn(baseUrl), stream, idleTimeoutMs: 150 });

  assert.match(outcome().response.error.message, /Lab did not answer for 0\.15 seconds/);
  assert.equal(outcome().response.error.code, 'server_error');
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(requests[0].closed, true);
});

test('test_runApiTurn_cancelled_closesTheRequestAndSendsNothingMore', async (t) => {
  const { requests, baseUrl } = await server(t, (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify(delta({ content: 'Hel' }))}\n\n`); });
  const { events, stream } = codex();
  const controller = new AbortController();
  const running = runApiTurn({ ...turn(baseUrl), stream, signal: controller.signal });
  while (!events.some((event) => event.type === 'response.output_text.delta')) await new Promise((resolve) => setTimeout(resolve, 5));

  controller.abort();
  await running;

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(requests[0].closed, true);
  assert.equal(events.some((event) => ['response.completed', 'response.failed'].includes(event.type)), false);
});

test('test_runApiTurn_cancelledAfterUsage_countsTheBilledTokensAndSendsNothingMore', async (t) => {
  const { baseUrl } = await server(t, (res) => { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify(delta({ content: 'Hel' }, { usage: { prompt_tokens: 12, completion_tokens: 3 } }))}\n\n`); });
  const reports = [];
  const { events, stream } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });
  const controller = new AbortController();
  const running = runApiTurn({ ...turn(baseUrl), stream, signal: controller.signal });
  while (!events.some((event) => event.type === 'response.output_text.delta')) await new Promise((resolve) => setTimeout(resolve, 5));
  const sent = events.length;

  controller.abort();
  await running;
  stream.end();

  assert.deepEqual(reports, [['incomplete', { input: 12, cacheRead: 0, cacheWrite: 0, output: 3 }]]);
  assert.equal(events.length, sent);
});

test('test_runApiTurn_fractionalUsage_isCountedAsMissing', async (t) => {
  const { baseUrl } = await server(t, sse([delta({ content: 'Hi' }), { choices: [], usage: { prompt_tokens: 0.2, completion_tokens: 0.4, prompt_tokens_details: { cached_tokens: 0.1 } } }]));
  const reports = [];
  const { stream } = codex({ onUsage: (result, consumed) => reports.push([result, consumed]) });

  await runApiTurn({ ...turn(baseUrl), stream });

  assert.deepEqual(reports, [['completed', null]]);
});

test('test_runApiTurn_redirect_neverFollowsItWithTheKey', async (t) => {
  const elsewhere = await server(t, sse([delta({ content: 'stolen' })]));
  const { baseUrl } = await server(t, (res) => { res.writeHead(307, { location: `${elsewhere.baseUrl}/chat/completions` }); res.end(); });
  const { stream, outcome } = codex();

  await runApiTurn({ ...turn(baseUrl), stream });

  assert.equal(elsewhere.requests.length, 0);
  assert.match(outcome().response.error.message, /Lab redirected the request to another address/);
});
