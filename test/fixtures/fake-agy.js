#!/usr/bin/env node
import fs from 'node:fs';
import { createInterface } from 'node:readline';

const record = value => fs.appendFileSync('record.jsonl', JSON.stringify(value) + '\n');
const send = frame => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
record({ argv: process.argv.slice(2), leaks: Object.keys(process.env).filter(key => /^(GOOGLE_|GEMINI_|ANTIGRAVITY_|XAI_|CODEX_|GROK_)/.test(key)) });
let sessionId;
let promptId;
let decisions = 0;
const configOptions = [
  { id: 'model', currentValue: 'other', options: [{ value: 'other' }, { value: 'gemini-4-hydrogen' }] },
  { id: 'thought_level', currentValue: 'high', options: ['low', 'medium', 'high', 'xhigh'].map(value => ({ value })) },
  { id: 'mode', currentValue: 'default', options: [{ value: 'default' }, { value: 'plan' }] },
];
const update = update => send({ method: 'session/update', params: { sessionId, update } });
const text = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  record(request);
  const { method, id, params } = request;
  const reply = result => send({ id, result });
  if (!method && request.result?.outcome) {
    if (++decisions === 10) {
      text('Done');
      send({ id: promptId, result: { stopReason: 'end_turn' } });
    }
  } else if (method === 'initialize') {
    reply({ protocolVersion: 1, agentCapabilities: { loadSession: true, sessionCapabilities: { fork: {} }, promptCapabilities: { image: true } } });
  } else if (['session/new', 'session/load', 'session/fork'].includes(method)) {
    sessionId = method === 'session/fork' ? 'agy-fork' : params.sessionId || 'agy-session';
    if (sessionId === 'login') {
      send({ id, error: { code: -32000, message: 'Missing auth: sensitive details' } });
      continue;
    }
    if (sessionId === 'wrong-load') sessionId = 'another-session';
    if (params.sessionId) text('OLD TEXT');
    reply({ sessionId, configOptions });
    if (params.sessionId) setTimeout(() => update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }] }), 15);
  } else if (method === 'session/set_config_option') {
    if (!(sessionId === 'wrong-model' || (sessionId === 'wrong-effort' && params.configId === 'thought_level'))) {
      configOptions.find(o => o.id === params.configId).currentValue = params.value;
    }
    reply({ configOptions });
  } else if (method === 'session/prompt') {
    if (params.prompt[0].text === 'permissions') {
      promptId = id;
      const cases = [
        ['MCP Tool read_probe', 'execute'], ['MCP Tool unknown', 'other'], ['Read file', 'read'],
        ['Run command', 'execute'], ['Edit file', 'edit'], ['MCP Tool read_probe', 'execute', 'foreign'],
        ['MCP Tool read_probe', 'execute', sessionId, 'run_command'], ['MCP Tool read_probe', 'edit'],
        ['MCP Tool read_probe', 'execute', sessionId, 'call_mcp_tool', 'other'],
        ['MCP Tool read_probe', 'execute', sessionId, 'call_mcp_tool', 'codex', 'different'],
      ];
      for (const [index, [title, kind, target = sessionId, name = 'call_mcp_tool', ServerName = 'codex', ToolName = 'read_probe']] of cases.entries()) {
        const args = { ServerName, ToolName, Arguments: {} };
        const toolCall = { toolCallId: String(index), title, kind, name, args, rawInput: args };
        if (index === 0) update({ sessionUpdate: 'tool_call', ...toolCall });
        send({ method: 'session/request_permission', id: 100 + index, params: { sessionId: target, toolCall,
          options: [{ kind: 'allow_always', optionId: 'always' }, { kind: 'allow_once', optionId: 'yes' }, { kind: 'reject_once', optionId: 'no' }] } });
      }
      continue;
    }
    if (params.prompt[0].text === '/compact') text('Compacted');
    else { text('Hello '); text('world.'); }
    reply({ stopReason: sessionId === 'truncated' ? 'max_tokens' : 'end_turn' });
  } else send({ id, error: { code: -32601, message: 'Unknown method' } });
}
