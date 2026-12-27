import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handleEvent } from '../src/claudeRunner.js';

// Failure modes: unavailable cached login; malformed/oversized ACP; failed load or
// compact; unapproved native actions; stale loaded messages; cancellation; orphans.
const adapter = fileURLToPath(new URL('../src/grokBridgeCli.js', import.meta.url));
const fakeGrok = fileURLToPath(new URL('./fixtures/fake-grok.js', import.meta.url));
const envelope = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'Hello' }] } });
const commonArgs = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', 'grok-4.7', '--include-partial-messages', '--permission-prompts', 'none'];

function launch(t, { scenario = 'success', args = [], input = envelope, inputChunks, environment = {} } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-grok-cli-'));
  const record = path.join(cwd, 'record.jsonl');
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  const argv = [adapter, ...commonArgs, ...args];
  const chunkHarness = `
    process.argv = ${JSON.stringify([process.execPath, ...argv])};
    const iterate = process.stdin[Symbol.asyncIterator].bind(process.stdin);
    process.stdin[Symbol.asyncIterator] = async function* () {
      try {
        for await (const chunk of iterate()) {
          yield chunk;
          process.send('next');
        }
      } finally { process.disconnect(); }
    };
    await import(${JSON.stringify(new URL('../src/grokBridgeCli.js', import.meta.url).href)});
    process.send('ready');
  `;
  const child = spawn(process.execPath, inputChunks ? ['--input-type=module', '-e', chunkHarness] : argv, { cwd, env: {
    ...process.env, CODEX_BRIDGE_GROK_PATH: fakeGrok, GROK_FIXTURE_MODE: scenario, GROK_FIXTURE_RECORD: record,
    XAI_API_KEY: 'must-not-be-used', ...environment,
  }, stdio: inputChunks ? ['pipe', 'pipe', 'pipe', 'ipc'] : ['pipe', 'pipe', 'pipe'] });
  if (inputChunks) {
    let next = 0;
    child.on('message', () => {
      if (next < inputChunks.length) child.stdin.write(inputChunks[next++]);
      else child.stdin.end();
    });
  } else child.stdin.end(input);
  let output = '';
  let stderr = '';
  child.stdout.setEncoding('utf8').on('data', (data) => { output += data; });
  child.stderr.on('data', (data) => { stderr += data; });
  const done = new Promise((resolve) => child.on('close', (code, signal) => resolve({
    code, signal, stderr, events: output.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)),
    record: fs.existsSync(record) ? fs.readFileSync(record, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line)) : [],
  })));
  t.after(() => { if (child.exitCode === null) child.kill('SIGKILL'); });
  return { child, done, record, cwd };
}

for (const compact of [false, true]) test(`Grok ${compact ? 'compaction input' : 'prompt envelope'} preserves UTF-8 split across stdin chunks`, async (t) => {
  // Arrange
  const text = 'ciao 🦊, già 中文';
  const input = Buffer.from(compact ? `/compact Preserve this tool result: ${text}` : JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }));
  const cuts = ['🦊', 'à', '中'].map((character) => input.indexOf(Buffer.from(character)) + 1);
  const boundaries = [0, ...cuts, input.length];
  const inputChunks = boundaries.slice(1).map((end, index) => input.subarray(boundaries[index], end));

  // Act
  const result = await launch(t, { inputChunks, ...(compact ? { args: ['--resume', 'grok-session', '--output-format', 'json'] } : {}) }).done;

  // Assert
  assert.equal(result.code, 0, result.stderr);
  const prompt = result.record.find((entry) => entry.method === 'session/prompt').params.prompt;
  assert.equal(prompt.at(-1).text, compact ? input.toString('utf8') : text);
});

test('Grok ACP turn authenticates cached login, scopes MCP and streams each text once', async (t) => {
  const mcp = { mcpServers: { codex: { command: '/usr/bin/node', args: ['/proxy.js'], env: { SOCKET: '/private/socket' }, timeout: 86400000 } } };
  const { done, cwd } = launch(t, { args: ['--permission-mode', 'acceptEdits', '--effort', 'xhigh', '--mcp-config', JSON.stringify(mcp), '--allowedTools', 'mcp__codex', '--disallowedTools', 'AskUserQuestion', '--append-system-prompt', 'Bridge instructions'] });
  const result = await done;
  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(result.record[0], { argv: ['agent', '--no-leader', '-m', 'grok-4.7', '--reasoning-effort', 'xhigh', 'stdio'], sandbox: 'workspace', updater: '1', hasApiKey: false });
  assert.deepEqual(result.record.find((entry) => entry.method === 'initialize').params.clientCapabilities, {});
  assert.deepEqual(result.record.find((entry) => entry.method === 'authenticate').params, { methodId: 'cached_token', _meta: { headless: true } });
  assert.deepEqual(result.record.find((entry) => entry.method === 'session/new').params, { cwd: fs.realpathSync(cwd), mcpServers: [{ name: 'codex', command: '/usr/bin/node', args: ['/proxy.js'], env: [{ name: 'SOCKET', value: '/private/socket' }] }] });
  const prompt = result.record.find((entry) => entry.method === 'session/prompt').params.prompt;
  assert.match(prompt[0].text, /Bridge instructions/);
  assert.equal(prompt.at(-1).text, 'Hello');
  const shown = [];
  const ctx = { tools: new Map(), streamedMessageIds: new Set(), cwd };
  const stream = { textDelta: (text) => shown.push(text), reasoningDelta() {}, closeThinking() {}, closeOpen() {}, hasOpenMessage: () => false };
  for (const event of result.events) handleEvent(event, ctx, stream);
  assert.equal(shown.join(''), 'Hello world.');
  assert.equal(ctx.tools.get('mcp-1').name, 'mcp__codex__exec');
  assert.equal(result.events.filter((event) => event.type === 'assistant' && event.message.content.some((block) => block.type === 'tool_use')).length, 1);
  assert.equal(result.events.at(-1).session_id, 'grok-session');
  assert.equal(result.events.at(-1).usage, undefined);
});

test('Grok resume waits for session/load and discards replayed old messages', async (t) => {
  const { done } = launch(t, { scenario: 'load-replay', args: ['--resume', 'grok-session'] });
  const result = await done;
  assert.equal(result.code, 0);
  assert.equal(result.record.some((entry) => entry.method === 'session/new'), false);
  assert.equal(result.record.find((entry) => entry.method === 'session/load').params.sessionId, 'grok-session');
  assert.equal(JSON.stringify(result.events).includes('OLD TEXT'), false);
});

test('Grok resumes a session with an ACP replay above 4 MiB without forwarding old text', async (t) => {
  const result = await launch(t, { scenario: 'large-load-replay', args: ['--resume', 'grok-session'] }).done;

  assert.equal(result.code, 0, result.events.at(-1).result);
  assert.equal(result.events.at(-1).session_id, 'grok-session');
  assert.equal(result.events.at(-1).result, 'Hello world.');
  assert.equal(JSON.stringify(result.events).includes('OLD TEXT'), false);
});

test('Grok finishes a turn after a single ACP tool update above 4 MiB', async (t) => {
  const result = await launch(t, { scenario: 'large-tool-output' }).done;

  assert.equal(result.code, 0, result.events.at(-1).result);
  assert.equal(result.events.at(-1).result, 'Hello world.');
  const calls = result.events.filter((event) => event.type === 'assistant').flatMap((event) => event.message.content).filter((block) => block.type === 'tool_use');
  assert.deepEqual(calls, [{ type: 'tool_use', id: 'mcp-1', name: 'mcp__codex__exec', input: { code: 'return 1' } }]);
  assert.equal(JSON.stringify(result.events).includes('RAW OUTPUT'), false);
});

test('Grok can identify a deferred tool after discarding its large raw output', async (t) => {
  const result = await launch(t, {
    scenario: 'large-deferred-output',
    environment: { NODE_OPTIONS: '--max-old-space-size=64 --max-semi-space-size=1' },
  }).done;

  assert.equal(result.code, 0, result.events.at(-1).result);
  const calls = result.events.filter((event) => event.type === 'assistant').flatMap((event) => event.message.content).filter((block) => block.type === 'tool_use');
  assert.deepEqual(calls, [{ type: 'tool_use', id: 'mcp-1', name: 'mcp__codex__exec', input: { code: 'return 1' } }]);
  assert.equal(result.events.at(-1).result, 'Hello world.');
  assert.equal(JSON.stringify(result.events).includes('RAW OUTPUT'), false);
});

test('Grok accepts a deeply nested pending tool update until the agent replaces its input', async (t) => {
  const result = await launch(t, { scenario: 'deep-deferred-input' }).done;

  assert.equal(result.code, 0, result.events.at(-1).result);
  const calls = result.events.filter((event) => event.type === 'assistant').flatMap((event) => event.message.content).filter((block) => block.type === 'tool_use');
  assert.deepEqual(calls, [{ type: 'tool_use', id: 'mcp-1', name: 'mcp__codex__exec', input: {} }]);
});

test('Grok rejects an unterminated ACP frame when it exhausts its buffering capacity', async (t) => {
  const result = await launch(t, {
    scenario: 'oversized',
    environment: { NODE_OPTIONS: '--max-old-space-size=24 --max-semi-space-size=1' },
  }).done;

  assert.equal(result.code, 1);
  assert.equal(result.events.at(-1).is_error, true);
  assert.match(result.events.at(-1).result, /Grok ACP message exceeds this process's buffering capacity/);
});

test('Grok rejects a dense ACP update before parsing can exhaust the heap', async (t) => {
  const result = await launch(t, {
    scenario: 'dense-tool-output',
    environment: { NODE_OPTIONS: '--max-old-space-size=64 --max-semi-space-size=1' },
  }).done;

  assert.equal(result.code, 1);
  assert.equal(result.events.at(-1).is_error, true);
  assert.match(result.events.at(-1).result, /Grok ACP message structure exceeds this process's buffering capacity/);
});

test('Grok accounts for retained text before accepting another large ACP update', async (t) => {
  const result = await launch(t, {
    scenario: 'consecutive-large-output',
    environment: { NODE_OPTIONS: '--max-old-space-size=64 --max-semi-space-size=1' },
  }).done;

  const deltas = result.events.filter((event) => event.event?.type === 'content_block_delta');
  assert.deepEqual(deltas.map((event) => Buffer.byteLength(event.event.delta.text)), [5 * 1024 * 1024 + 4]);
  assert.equal(result.code, 1);
  assert.equal(result.events.at(-1).is_error, true);
  assert.match(result.events.at(-1).result, /Grok ACP message .*exceeds this process's buffering capacity/);
});

test('Grok delivers its buffered completion when the native agent exits before stdout drains', async (t) => {
  const running = launch(t, {
    scenario: 'slow-output-consumer',
    environment: { NODE_OPTIONS: '--max-old-space-size=64 --max-semi-space-size=1' },
  });
  running.child.stdout.pause();
  const deadline = Date.now() + 5000;
  let outputFlushed = false;
  try {
    while (!outputFlushed && Date.now() < deadline) {
      outputFlushed = fs.existsSync(running.record) && fs.readFileSync(running.record, 'utf8').includes('"outputFlushed":true');
      if (!outputFlushed) await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.ok(outputFlushed, 'fake Grok flushed the completion before exiting');
    await new Promise((resolve) => setTimeout(resolve, 1350));
  } finally {
    running.child.stdout.resume();
  }

  const result = await running.done;
  assert.equal(result.code, 0, result.events.at(-1)?.result);
  assert.equal(Buffer.byteLength(result.events.at(-1).result), 5 * 1024 * 1024 + 4);
});

test('Grok bounds the exit grace even when a descendant keeps writing to stdout', async (t) => {
  const result = await launch(t, { scenario: 'inherited-output-pipe' }).done;

  assert.equal(result.code, 1);
  assert.equal(result.events.at(-1).result, 'Grok ACP exited before completing the request.');
});

test('Grok unwraps deferred Codex MCP tool names after their arguments arrive', async (t) => {
  const result = await launch(t, { scenario: 'mcp-wrapper' }).done;
  const calls = result.events.filter((event) => event.type === 'assistant').flatMap((event) => event.message.content).filter((block) => block.type === 'tool_use');
  assert.deepEqual(calls, [{ type: 'tool_use', id: 'mcp-1', name: 'mcp__codex__exec', input: { code: 'return 1' } }]);
});

test('Grok preserves hyphenated Codex tools and delegates approval in read-only mode', async (t) => {
  const result = await launch(t, { scenario: 'hyphenated-codex', args: ['--permission-mode', 'dontAsk'] }).done;
  const calls = result.events.filter((event) => event.type === 'assistant').flatMap((event) => event.message.content).filter((block) => block.type === 'tool_use');
  assert.deepEqual(calls, [{ type: 'tool_use', id: 'hyphenated', name: 'mcp__codex__foo-bar', input: {} }]);
  assert.equal(result.record.find((entry) => entry.id === 'permission-0').result.outcome.optionId, 'once');
  assert.equal(result.record[0].sandbox, 'read-only');
});

for (const [mode, expected, sandbox] of [
  ['default', ['once', 'deny', 'deny', 'once', 'deny'], 'read-only'],
  ['acceptEdits', ['once', 'once', 'deny', 'once', 'deny'], 'workspace'],
  ['plan', ['once', 'deny', 'deny', 'once', 'deny'], 'read-only'],
  ['bypassPermissions', ['once', 'once', 'once', 'once', 'once'], 'off'],
]) {
  test(`Grok ${mode} permissions deny actions outside explicit policy`, async (t) => {
    const result = await launch(t, { scenario: 'permissions', args: ['--permission-mode', mode] }).done;
    assert.equal(result.code, 0);
    assert.deepEqual(result.record.filter((entry) => String(entry.id).startsWith('permission-')).map((entry) => entry.result.outcome.optionId), expected);
    assert.equal(result.record[0].sandbox, sandbox);
  });
}

for (const scenario of ['missing-auth', 'auth-error', 'malformed', 'early-exit', 'session-error', 'prompt-error', 'cancelled']) {
  test(`Grok fails promptly and explicitly on ${scenario}`, async (t) => {
    const started = Date.now();
    const result = await launch(t, { scenario }).done;
    assert.notEqual(result.code, 0);
    assert.equal(result.events.at(-1).is_error, true);
    assert.ok(Date.now() - started < 8000);
    assert.equal(JSON.stringify(result.events).includes('secret authentication metadata'), false);
    if (['missing-auth', 'auth-error'].includes(scenario)) assert.equal(result.record.some((entry) => entry.method === 'session/new'), false);
  });
}

test('Grok emits only usage reported by ACP', async (t) => {
  const result = await launch(t, { scenario: 'usage' }).done;
  assert.deepEqual(result.events.at(-1).usage, { input_tokens: 100, output_tokens: 9, cache_read_input_tokens: 20 });
});

test('Grok preserves observed total tokens without inventing an input/output split', async (t) => {
  const result = await launch(t, { scenario: 'usage-meta' }).done;
  assert.deepEqual(result.events.at(-1).usage, { total_tokens: 123 });
  assert.equal(JSON.stringify(result.events).includes('not forwarded'), false);
});

test('Grok compact sends native /compact through the loaded session and returns one JSON result', async (t) => {
  const result = await launch(t, { args: ['--resume', 'grok-session', '--output-format', 'json', '/compact'], input: '' }).done;
  assert.equal(result.code, 0);
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].session_id, 'grok-session');
  assert.deepEqual(result.record.find((entry) => entry.method === 'session/prompt').params.prompt, [{ type: 'text', text: '/compact' }]);
});

test('Grok compact cannot report success for a native command error', async (t) => {
  const result = await launch(t, { scenario: 'compact-error', args: ['--resume', 'grok-session', '--output-format', 'json', '/compact'], input: '' }).done;
  assert.notEqual(result.code, 0);
  assert.equal(result.events[0].is_error, true);
  assert.match(result.events[0].result, /Unsupported slash command/);
});

test('Grok compact refuses a native version that does not advertise the command', async (t) => {
  const result = await launch(t, { scenario: 'no-compact', args: ['--resume', 'grok-session', '--output-format', 'json', '/compact'], input: '' }).done;
  assert.notEqual(result.code, 0);
  assert.match(result.events[0].result, /did not advertise/);
  assert.equal(result.record.some((entry) => entry.method === 'session/prompt'), false);
});

test('Grok image input converts inline image blocks but rejects remote image links', async (t) => {
  const input = (source) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'image', source }] } });
  const inline = await launch(t, { input: input({ type: 'base64', media_type: 'image/png', data: 'YWJj' }) }).done;
  assert.deepEqual(inline.record.find((entry) => entry.method === 'session/prompt').params.prompt, [{ type: 'image', mimeType: 'image/png', data: 'YWJj' }]);
  const remote = await launch(t, { input: input({ type: 'url', url: 'https://example.com/image.png' }) }).done;
  assert.notEqual(remote.code, 0);
  assert.match(remote.events.at(-1).result, /URL image/);
  assert.equal(remote.record.some((entry) => entry.method === 'session/prompt'), false);
});

test('Grok rejects unsupported fork and malformed input before starting native agent', async (t) => {
  for (const options of [{ args: ['--fork-session'] }, { input: '{bad}' }, { input: `${envelope}\n${envelope}` }]) {
    const result = await launch(t, options).done;
    assert.notEqual(result.code, 0);
    assert.equal(result.events.at(-1).is_error, true);
    assert.equal(result.record.length, 0);
  }
});

test('Grok rejects malformed session MCP configuration before starting native agent', async (t) => {
  for (const mcp of ['{bad}', '{"mcpServers":[]}', '{"mcpServers":{"codex":{"command":"node","env":{"TOKEN":123}}}}']) {
    const result = await launch(t, { args: ['--mcp-config', mcp] }).done;
    assert.notEqual(result.code, 0);
    assert.equal(result.events.at(-1).is_error, true);
    assert.equal(result.record.length, 0);
  }
});

test('Grok shutdown forwards interruption and reaps native descendants', async (t) => {
  const running = launch(t, { scenario: 'hang' });
  let processes;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !processes) {
    if (fs.existsSync(running.record)) processes = fs.readFileSync(running.record, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((entry) => entry.descendant);
    if (!processes) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(processes, 'native child started');
  running.child.kill('SIGTERM');
  const result = await running.done;
  assert.equal(result.code, 143);
  assert.ok(result.record.some((entry) => entry.signal === 'SIGINT'));
  for (const pid of [processes.native, processes.descendant]) assert.throws(() => process.kill(pid, 0), /ESRCH/);
});

// Failure modes: agy may inherit provider keys, silently keep a stale model or
// effort, replay history, or ask to run a native action outside Codex approvals.
const fakeAgy = fileURLToPath(new URL('./fixtures/fake-agy.js', import.meta.url));
const agyModel = 'gemini-4-hydrogen';
const codexProxy = { command: process.execPath, args: [fileURLToPath(new URL('../src/codexToolsMcpProxy.js', import.meta.url))],
  env: { CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET: '/private/socket' } };

function launchAgy(t, { args = [], input, tools = ['read_probe'], servers = { codex: codexProxy } } = {}) {
  return launch(t, {
    args: ['--model', agyModel, '--mcp-config', JSON.stringify({ mcpServers: servers }), ...args], input,
    environment: {
      CODEX_BRIDGE_PROVIDER: 'antigravity', CODEX_BRIDGE_AGY_PATH: fakeAgy, CODEX_BRIDGE_TOOL_NAMES: JSON.stringify(tools),
      GOOGLE_API_KEY: 'must-not-be-used', GEMINI_API_KEY: 'must-not-be-used', GOOGLE_APPLICATION_CREDENTIALS: '/private/credentials',
      ANTIGRAVITY_API_KEY: 'must-not-be-used', GOOGLE_GEMINI_BASE_URL: 'https://invalid.example',
    },
  }).done;
}

test('Antigravity starts with the cached account, scopes tools and verifies the model and thought level before prompting', async t => {
  const result = await launchAgy(t, { args: ['--effort', 'xhigh', '--append-system-prompt', 'Bridge instructions'] });

  assert.equal(result.code, 0, result.events.at(-1)?.result);
  assert.deepEqual(result.record[0], { argv: ['acp', '--disable-telemetry', '--include-default-customizations=false'], leaks: [] });
  assert.deepEqual(result.record.filter(e => e.method).map(e => e.method),
    ['initialize', 'session/new', 'session/set_config_option', 'session/set_config_option', 'session/prompt']);
  assert.deepEqual(result.record.filter(e => e.method === 'session/set_config_option').map(e => [e.params.configId, e.params.value]),
    [['model', agyModel], ['thought_level', 'xhigh']]);
  assert.equal(result.record.find(e => e.method === 'session/new').params.mcpServers[0].name, 'codex');
  const prompt = result.record.find(e => e.method === 'session/prompt').params.prompt;
  assert.match(prompt[0].text, /Bridge instructions/);
  assert.doesNotMatch(prompt[0].text, /Grok/);
  assert.equal(prompt.at(-1).text, 'Hello');
  assert.equal(result.events.at(-1).result, 'Hello world.');
  assert.equal(result.events.at(-1).session_id, 'agy-session');
});

test('Antigravity only approves the current session’s offered Codex MCP tool once, even under bypassPermissions', async t => {
  const result = await launchAgy(t, { input: envelope.replace('Hello', 'permissions'), args: ['--dangerously-skip-permissions'] });

  assert.equal(result.code, 0, result.events.at(-1).result);
  const choices = result.record.filter(e => e.result?.outcome).map(e => e.result.outcome.optionId);
  assert.deepEqual(choices, ['yes', ...Array(9).fill('no')]);
  const call = result.events.find(e => e.type === 'assistant' && e.message.content[0].type === 'tool_use');
  assert.equal(call.message.content[0].name, 'mcp__codex__read_probe');
});

test('Antigravity rejects a foreign MCP server before launching agy', async t => {
  const result = await launchAgy(t, { servers: { codex: codexProxy, other: { command: '/bin/echo' } } });

  assert.equal(result.code, 1);
  assert.match(result.events.at(-1).result, /Codex MCP proxy/);
  assert.deepEqual(result.record, []);
});

for (const [sid, error] of [['wrong-model', /did not confirm/], ['wrong-effort', /did not confirm/], ['wrong-load', /different session ID/], ['login', /Sign in with agy/]]) {
  test(`Antigravity stops before prompting after ${sid}`, async t => {
    const result = await launchAgy(t, { args: ['--resume', sid, '--effort', 'low'] });

    assert.equal(result.code, 1);
    assert.match(result.events.at(-1).result, error);
    assert.equal(result.events.at(-1).session_id, null);
    assert.equal(result.record.some(e => e.method === 'session/prompt'), false);
    assert.doesNotMatch(JSON.stringify(result.events), /sensitive/);
  });
}

test('Antigravity refuses to prompt on a fork that reuses the parent ID', async t => {
  const result = await launchAgy(t, { args: ['--resume', 'agy-fork', '--fork-session'] });

  assert.equal(result.code, 1);
  assert.match(result.events.at(-1).result, /separate fork/);
  assert.equal(result.events.at(-1).session_id, null);
  assert.equal(result.record.some(e => e.method === 'session/prompt'), false);
});

test('Antigravity resumes without replaying old messages, applies plan mode and accepts inline images', async t => {
  const input = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAA=' } }] } });
  const result = await launchAgy(t, { args: ['--resume', 'old-session', '--permission-mode', 'plan'], input });

  assert.equal(result.code, 0, result.events.at(-1).result);
  assert.equal(result.events.at(-1).session_id, 'old-session');
  assert.doesNotMatch(JSON.stringify(result.events), /OLD TEXT/);
  assert.equal(result.record.find(e => e.method === 'session/set_config_option' && e.params.configId === 'mode').params.value, 'plan');
  assert.deepEqual(result.record.find(e => e.method === 'session/prompt').params.prompt, [{ type: 'image', data: 'AAA=', mimeType: 'image/png' }]);
});

test('Antigravity waits for a fork’s delayed command list and compacts that fork only', async t => {
  const result = await launchAgy(t, { args: ['--resume', 'parent', '--fork-session', '/compact', '--output-format', 'json'], input: '' });

  assert.equal(result.code, 0, result.events.at(-1).result);
  assert.equal(result.record.find(e => e.method === 'session/fork').params.sessionId, 'parent');
  assert.equal(result.record.find(e => e.method === 'session/prompt').params.sessionId, 'agy-fork');
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].result, 'Compacted');
});

test('Antigravity cannot acknowledge a truncated compaction', async t => {
  const result = await launchAgy(t, { args: ['--resume', 'truncated', '/compact', '--output-format', 'json'], input: '' });

  assert.equal(result.code, 1);
  assert.match(result.events.at(-1).result, /max_tokens/);
});
