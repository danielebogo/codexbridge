#!/usr/bin/env node
// Stands in for `copilot --acp`, answering in the shapes observed on Copilot CLI 1.0.129.
// FAKE_COPILOT: `record` file, `signedOut`, `token` it requires, `host` it requires, `stuck` selector, `refused` models,
// `failure` message of every prompt, where $KEY stands for the token, and `noUsage` for a turn that reports none,
// or `usage` for another one.
import fs from 'node:fs';
import { createInterface } from 'node:readline';

const setup = JSON.parse(process.env.FAKE_COPILOT || '{}');
const record = (value) => { if (setup.record) fs.appendFileSync(setup.record, `${JSON.stringify(value)}\n`); };
const send = (frame) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...frame })}\n`);
const argv = process.argv.slice(2);
const environment = Object.fromEntries(Object.entries(process.env).filter(([key]) => /^(COPILOT_|GH_|GITHUB_)/.test(key)));
record({ argv, environment });
if (argv[0] === '--version') { process.stdout.write('GitHub Copilot CLI 1.0.129.\n'); process.exit(0); }
if (argv[0] === 'login') process.exit(0);

const efforts = { auto: [], 'gpt-5.4': ['none', 'low', 'medium', 'high', 'xhigh'], 'claude-opus-5.5': ['low', 'high', 'max'] };
const availableModels = [
  { modelId: 'auto', name: 'Auto', description: 'Let Copilot pick the best model' },
  { modelId: 'gpt-5.4', name: 'GPT-5.4', _meta: { copilotUsage: '1x', copilotEnablement: 'enabled' } },
  { modelId: 'claude-opus-5.5', name: 'Claude Opus 5.5', _meta: { copilotUsage: '3x', copilotEnablement: 'enabled' } },
  { modelId: 'gpt-blocked', name: 'GPT Blocked', _meta: { copilotEnablement: 'disabled' } },
];
let model = 'auto';
let effort = 'medium';
let sessionId;
let promptId;
let decisions = 0;
const cases = () => [
  { id: 'offered', title: 'codex-read_probe', asked: 'read_probe' },
  { id: 'unknown', title: 'codex-other_tool', asked: 'other_tool' },
  { id: 'native', title: 'Run a command', asked: 'bash' },
  { id: 'unannounced', asked: 'read_probe' },
  { id: 'foreign', title: 'codex-read_probe', asked: 'read_probe', target: 'another-session' },
  { id: 'offered', asked: 'read_probe' }, // The first call again, after its one permission.
  { id: 'renamed', title: 'codex-read_probe', asked: 'bash' },
  { id: 'finished', title: 'codex-read_probe', asked: 'read_probe', ended: 'completed' },
  { id: 'broken', title: 'codex-read_probe', asked: 'read_probe', ended: 'failed' },
];
const configOptions = () => [
  { id: 'mode', category: 'mode', currentValue: 'agent', options: [{ value: 'agent' }, { value: 'plan' }] },
  { id: 'model', category: 'model', currentValue: model, options: availableModels.map(({ modelId }) => ({ value: modelId })) },
  ...(efforts[model]?.length ? [{ id: 'reasoning_effort', category: 'thought_level', currentValue: effort, options: efforts[model].map((value) => ({ value })) }] : []),
];
const update = (value, target = sessionId) => send({ method: 'session/update', params: { sessionId: target, update: value } });
const text = (value) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: value } });

for await (const line of createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  record(request);
  const { method, id, params } = request;
  const reply = (result) => send({ id, result });
  const refuse = (code, message) => send({ id, error: { code, message } });
  if (!method && request.result?.outcome) {
    if (++decisions === cases().length) { text('Done'); send({ id: promptId, result: { stopReason: 'end_turn' } }); }
  } else if (method === 'initialize') {
    reply({ protocolVersion: 1, authMethods: [{ id: 'copilot-login' }], agentCapabilities: { loadSession: true, promptCapabilities: { image: true }, sessionCapabilities: { close: {}, list: {} } } });
  } else if (['session/new', 'session/load'].includes(method)) {
    const isRefused = setup.signedOut || (setup.token && process.env.COPILOT_GITHUB_TOKEN !== setup.token) || (setup.host && process.env.COPILOT_GH_HOST !== setup.host);
    if (isRefused) { refuse(-32000, 'Authentication required'); continue; }
    if (params.sessionId === 'gone') { refuse(-32002, 'Resource not found: gone'); continue; }
    sessionId = params.sessionId ?? 'copilot-session';
    if (params.sessionId) text('OLD TEXT');
    reply({ ...(params.sessionId ? {} : { sessionId }), models: { availableModels, currentModelId: model }, configOptions: configOptions() });
    setTimeout(() => update({ sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact' }] }), 15);
  } else if (method === 'session/set_config_option') {
    if (params.configId === 'model' && !Object.hasOwn(efforts, params.value)) { refuse(-32602, 'Invalid modelId'); continue; }
    if (setup.refused?.includes(params.value)) { refuse(-32603, 'model resolution leaf failed: unavailable for this account'); continue; }
    if (setup.stuck !== params.configId) {
      if (params.configId === 'model') model = params.value;
      else effort = params.value;
    }
    reply({ configOptions: configOptions() });
  } else if (method === 'session/prompt') {
    if (setup.failure) { refuse(-32603, setup.failure.replaceAll('$KEY', process.env.COPILOT_GITHUB_TOKEN)); continue; }
    if (params.prompt.at(-1).text === 'permissions') {
      promptId = id;
      for (const [index, { id: toolCallId, title, asked, ended, target = sessionId }] of cases().entries()) {
        if (title) update({ sessionUpdate: 'tool_call', toolCallId, title, kind: 'other', status: 'pending', rawInput: { cmd: 'ls' } }, target);
        if (ended) update({ sessionUpdate: 'tool_call_update', toolCallId, status: ended }, target);
        send({ method: 'session/request_permission', id: 100 + index, params: { sessionId: target, toolCall: { toolCallId, title: asked, kind: 'other', status: 'pending', rawInput: { cmd: 'ls' } },
          options: [{ optionId: 'allow_once', kind: 'allow_once' }, { optionId: 'allow_always', kind: 'allow_always' }, { optionId: 'reject_once', kind: 'reject_once' }] } });
      }
      continue;
    }
    if (params.prompt[0].text === '/compact') { text('Compacted conversation history'); reply({ stopReason: 'end_turn' }); continue; }
    update({ sessionUpdate: 'usage_update', used: 2989, size: 922000 });
    text('Hello ');
    update({ sessionUpdate: 'usage_update', used: 3024, size: 922000 });
    text('world.');
    // The whole turn, over every request it made, with the cached tokens inside the input.
    reply({ stopReason: 'end_turn', ...(setup.noUsage ? {} : { usage: setup.usage ?? { inputTokens: 200, outputTokens: 14, totalTokens: 214, cachedReadTokens: 80, cachedWriteTokens: 20 } }) });
  } else refuse(-32601, 'Unknown method');
}
