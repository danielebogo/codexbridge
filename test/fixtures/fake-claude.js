#!/usr/bin/env node
// Stand-in for the Claude Code CLI: records its argv/stdin and emits stream-json.
import fs from 'node:fs';
import crypto from 'node:crypto';
import readline from 'node:readline';
import { spawn } from 'node:child_process';

const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('--permission-prompts --effort --include-partial-messages --resume');
  process.exit(0);
}

const log = process.env.FAKE_CLAUDE_LOG;
const ignoreStop = process.env.FAKE_CLAUDE_IGNORE_STOP === '1';
if (ignoreStop) {
  // A wedged CLI: only SIGKILL ends it.
  process.on('SIGINT', () => {});
  process.on('SIGTERM', () => {});
}
/** Whether a value the test forbids, such as another route's API key, reached this process under any other name. */
function hasForbiddenValue() {
  const forbidden = process.env.FAKE_CLAUDE_FORBIDDEN;
  if (!forbidden) return null;
  return Object.entries(process.env).some(([name, value]) => name !== 'FAKE_CLAUDE_FORBIDDEN' && value?.includes(forbidden));
}
let stdin = '';
process.stdin.on('data', (d) => (stdin += d));
process.stdin.on('end', () => {
  const resumeIdx = args.indexOf('--resume');
  const sid = resumeIdx >= 0 && !args.includes('--fork-session') ? args[resumeIdx + 1] : crypto.randomUUID();
  let grandchildPid = null;
  if (process.env.FAKE_CLAUDE_GRANDCHILD === '1') {
    // A tool subprocess that also ignores polite signals, like a stuck background shell.
    const grandchild = spawn(process.execPath, ['-e', "process.on('SIGINT',()=>{});process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], { stdio: 'ignore' });
    grandchildPid = grandchild.pid;
  }
  if (log) fs.appendFileSync(log, JSON.stringify({ args, stdin, sid, cwd: process.cwd(), threadId: process.env.CODEX_THREAD_ID ?? null, configDir: process.env.CLAUDE_CONFIG_DIR ?? null, hasApiKey: 'ANTHROPIC_API_KEY' in process.env, hasForbiddenValue: hasForbiddenValue(), pid: process.pid, grandchildPid }) + '\n');
  const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
  // FAKE_CLAUDE_FAILURE ends any run with this message, where $KEY stands for the API key it was given.
  if (process.env.FAKE_CLAUDE_FAILURE) {
    const message = process.env.FAKE_CLAUDE_FAILURE.replaceAll('$KEY', process.env.ANTHROPIC_API_KEY);
    if (process.env.FAKE_CLAUDE_SCENARIO === 'crash') {
      process.stderr.write(`${message}\n`);
      process.exitCode = 1;
      return;
    }
    if (process.env.FAKE_CLAUDE_SCENARIO === 'split') {
      const middle = message.length - 10;
      for (const text of [message.slice(0, middle), message.slice(middle)]) out({ type: 'stream_event', session_id: sid, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
    } else if (!args.includes('/compact')) out({ type: 'assistant', session_id: sid, message: { id: 'failure', content: [{ type: 'text', text: message }] } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: message, session_id: sid });
    return;
  }

  if (args.includes('/compact') || stdin.startsWith('/compact ')) {
    if (process.env.FAKE_CLAUDE_SCENARIO === 'hold-compact') {
      const waiting = setInterval(() => {
        if (!fs.existsSync(process.env.FAKE_CLAUDE_HOLD_FILE)) return;
        clearInterval(waiting);
        out({ type: 'result', is_error: false, session_id: sid });
      }, 20);
      return;
    }
    if (process.env.FAKE_CLAUDE_SCENARIO === 'compact-invalid') {
      out({ type: 'result', is_error: false, session_id: args[resumeIdx + 1] });
      return;
    }
    if (process.env.FAKE_CLAUDE_SCENARIO === 'compact-malformed') {
      process.stdout.write('not JSON\n');
      return;
    }
    if (process.env.FAKE_CLAUDE_SCENARIO === 'compact-error') {
      out({ type: 'result', is_error: true, result: 'Compaction failed in fixture', session_id: sid });
      return;
    }
    out({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: sid });
    return;
  }

  const configuredScenario = process.env.FAKE_CLAUDE_SCENARIO || 'tools';
  const scenario = configuredScenario.startsWith('steer-tools')
    ? (stdin.includes('STEER_REDIRECT') ? 'steer' : 'codex-tools')
    : configuredScenario;
  out({ type: 'system', subtype: 'init', session_id: sid, model: 'fake' });
  if (scenario === 'steer') {
    const held = stdin.includes('STEER_INITIAL') && !stdin.includes('STEER_REDIRECT');
    const text = held ? 'Steer fixture is running.' : 'Steer fixture answered.';
    out({ type: 'assistant', session_id: sid, message: { id: 'steer-fixture', content: [{ type: 'text', text }] } });
    if (held) {
      process.on('SIGINT', () => setTimeout(() => process.exit(0), 100)); // Keep the slot occupied while multiple test steers arrive.
      const waiting = setInterval(() => {
        if (!fs.existsSync(process.env.FAKE_CLAUDE_HOLD_FILE)) return;
        clearInterval(waiting);
        out({ type: 'result', subtype: 'success', is_error: false, session_id: sid });
      }, 20);
      return;
    }
    out({ type: 'result', subtype: 'success', is_error: false, session_id: sid });
    return;
  }
  if (scenario === 'hold-native') {
    const waiting = setInterval(() => {
      if (!fs.existsSync(process.env.FAKE_CLAUDE_HOLD_FILE)) return;
      clearInterval(waiting);
      out({ type: 'result', subtype: 'success', is_error: false, session_id: sid, result: 'Released.' });
    }, 20);
    return;
  }
  const msg1 = 'msg_1';
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'message_start', message: { id: msg1 } } });
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Considering the repo.' } } });
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_stop', index: 0 } });
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_start', index: 1, content_block: { type: 'text' } } });
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: "I'll check " } } });
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'the file.' } } });
  if (scenario === 'tools') {
    out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'tu1', name: 'Edit' } } });
    out({
      type: 'assistant',
      session_id: sid,
      parent_tool_use_id: null,
      message: {
        id: msg1,
        content: [
          { type: 'text', text: "I'll check the file." },
          { type: 'tool_use', id: 'tu1', name: 'Edit', input: { file_path: `${process.cwd()}/src/a.ts`, old_string: 'a', new_string: 'b\nc' } },
          { type: 'tool_use', id: 'tu2', name: 'WebSearch', input: { query: 'node zstd' } },
          { type: 'tool_use', id: 'tu3', name: 'Bash', input: { command: 'printf debug-only-argument', description: 'Run checks' } },
        ],
        usage: { input_tokens: 10, cache_read_input_tokens: 1000, cache_creation_input_tokens: 5, output_tokens: 50 },
      },
    });
    out({ type: 'user', session_id: sid, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'ok' }, { type: 'tool_result', tool_use_id: 'tu2', content: 'results' }] } });
    const read = { type: 'tool_use', id: 'tu4', name: 'Read', input: { file_path: `${process.cwd()}/src/b.ts` } };
    const search = { type: 'tool_use', id: 'tu5', name: 'Grep', input: { pattern: 'fixture pattern', path: `${process.cwd()}/src` } };
    for (const tool of [read, search]) {
      const id = `msg_${tool.id}`;
      out({ type: 'stream_event', session_id: sid, event: { type: 'message_start', message: { id } } });
      out({ type: 'stream_event', session_id: sid, event: { type: 'content_block_start', index: 0, content_block: tool } });
      out({ type: 'assistant', session_id: sid, message: { id, content: [tool] } });
      if (tool === read) {
        out({ type: 'user', session_id: sid, message: { content: [{ type: 'tool_result', tool_use_id: read.id, is_error: true, content: 'File moved.' }] } });
        out({ type: 'stream_event', session_id: sid, event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking' } } });
        out({ type: 'stream_event', session_id: sid, event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'Find the new location.' } } });
        out({ type: 'stream_event', session_id: sid, event: { type: 'content_block_stop', index: 0 } });
      }
    }
    out({ type: 'assistant', session_id: sid, message: { id: 'msg_update', content: [{ type: 'text', text: 'Checks passed.' }] } });
    out({ type: 'system', subtype: 'compact_boundary', session_id: sid });
    const msg2 = 'msg_2';
    out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'message_start', message: { id: msg2 } } });
    out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } } });
    out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, message: { id: msg2, content: [{ type: 'text', text: 'Done.' }], usage: { input_tokens: 20, cache_read_input_tokens: 1100, cache_creation_input_tokens: 0, output_tokens: 5 } } });
  }
  if (scenario === 'plan') {
    out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, message: { id: msg1, content: [{ type: 'tool_use', id: 'tu9', name: 'ExitPlanMode', input: { plan: '1. Do X\n2. Do Y' } }] } });
    out({ type: 'user', session_id: sid, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu9', is_error: true, content: 'denied' }] } });
  }
  if (scenario === 'codex-tools') {
    callCodexTool(sid, msg1, out).catch((error) => {
      console.error(error);
      process.exit(1);
    });
    return;
  }
  if (scenario === 'error') {
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'Usage limit reached', session_id: sid });
    return;
  }
  out({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: 'Done.',
    session_id: sid,
    ...(process.env.FAKE_CLAUDE_SCENARIO === 'no-usage' ? {} : { usage: { output_tokens: 55 } }),
    modelUsage: { 'claude-opus-5-5': { contextWindow: 1000000 } },
    ...(process.env.FAKE_CLAUDE_TOTAL_COST ? { total_cost_usd: Number(process.env.FAKE_CLAUDE_TOTAL_COST) } : {}),
  });
});

// Acts as Claude Code's MCP client: lists the bridge's Codex tools, calls one and waits for Codex's result.
async function callCodexTool(sid, messageId, out) {
  const server = JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers.codex;
  const mcp = spawn(server.command, server.args, { env: { ...process.env, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = new Map();
  readline.createInterface({ input: mcp.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    replies.get(message.id)?.(message);
  });
  let nextId = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const id = ++nextId;
    replies.set(id, resolve);
    mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '1' } });
  mcp.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const { result } = await rpc('tools/list', {});
  if (log) fs.appendFileSync(`${log}.codex-tools`, `${JSON.stringify({ tools: result.tools, descriptionLimit: process.env.CLAUDE_CODE_MAX_MCP_DESCRIPTION_LENGTH, toolTimeout: process.env.MCP_TOOL_TIMEOUT })}\n`);
  const name = process.env.FAKE_CODEX_TOOL || 'codex_app__list_threads';
  const input = process.env.FAKE_CODEX_TOOL_ARGS
    ? JSON.parse(process.env.FAKE_CODEX_TOOL_ARGS)
    : name === 'exec' ? { input: 'text(1)' } : { limit: 5 };
  out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, message: { id: messageId, content: [{ type: 'text', text: "I'll check the file." }, { type: 'tool_use', id: 'tu_codex', name: `mcp__codex__${name}`, input }] } });
  const emitFile = process.env.FAKE_CLAUDE_EVENTS_FILE;
  if (emitFile) {
    const timer = setInterval(() => {
      if (!fs.existsSync(emitFile)) return;
      clearInterval(timer);
      for (const text of JSON.parse(fs.readFileSync(emitFile, 'utf8'))) {
        out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
      }
      if (process.env.FAKE_CLAUDE_EXIT_AFTER_EVENTS === '1') {
        mcp.kill();
        process.exitCode = 1;
      }
    }, 20);
    timer.unref();
  }
  const called = await rpc('tools/call', { name, arguments: input, _meta: { 'claudecode/toolUseId': 'tu_codex' } });
  const awaitSteerFixtureRelease = () => new Promise((resolve) => {
    const waiting = setInterval(() => {
      if (!fs.existsSync(process.env.FAKE_CLAUDE_HOLD_FILE)) return;
      clearInterval(waiting);
      resolve();
    }, 20);
  });
  if (process.env.FAKE_CLAUDE_SCENARIO === 'steer-tools-early') await awaitSteerFixtureRelease();
  out({ type: 'user', session_id: sid, parent_tool_use_id: null, message: { content: [{ type: 'tool_result', tool_use_id: 'tu_codex', content: called.result.content }] } });
  if (process.env.FAKE_CLAUDE_SCENARIO === 'steer-tools-ack') {
    out({ type: 'system', subtype: 'compact_boundary', session_id: sid }); // A visible event after the native tool result, before the assistant starts.
    await awaitSteerFixtureRelease();
  }
  const text = `Codex said: ${called.result.content.map((part) => part.text ?? `[${part.type} ${part.mimeType}]`).join(' | ')}`;
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'message_start', message: { id: 'msg_codex_2' } } });
  out({ type: 'stream_event', session_id: sid, parent_tool_use_id: null, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  out({ type: 'assistant', session_id: sid, parent_tool_use_id: null, message: { id: 'msg_codex_2', content: [{ type: 'text', text }] } });
  if (process.env.FAKE_CLAUDE_SCENARIO === 'steer-tools') await awaitSteerFixtureRelease();
  out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: sid, usage: { output_tokens: 7 } });
  mcp.kill();
}
