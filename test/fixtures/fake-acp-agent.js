#!/usr/bin/env node
// Stands in for the CLIs in src/acpAgents.js. FAKE_AGENT holds the provider, where to record what the CLI
// received, and what to do differently. The message shapes come from the real CLIs, run without an account.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const setup = JSON.parse(process.env.FAKE_AGENT);
const { provider, record } = setup;
const argv = process.argv.slice(2);
const save = (entry) => fs.appendFileSync(record, `${JSON.stringify(entry)}\n`);
const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return undefined; } };
const after = (flag) => argv.find((arg) => arg.startsWith(`${flag}=`))?.slice(flag.length + 1) ?? (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);

if (['--version', '--help'].includes(argv[0])) { save({ argv, cwd: process.cwd(), environment: process.env }); console.log('1.2.3'); process.exit(0); }
const files = {
  droid: () => [path.join(process.env.FACTORY_HOME_OVERRIDE, '.factory/mcp.json'), after('--settings')],
  bob: () => ['mcp.json', 'settings.json'].map((name) => path.join(process.env.HOME, '.bob/settings', name)).concat(path.join(process.env.HOME, '.bob/plugins/codex-bridge/custom_modes.yaml')),
  devin: () => [path.join(process.env.XDG_CONFIG_HOME, 'devin/config.json')],
  junie: () => [path.join(after('--mcp-location') ?? '', 'mcp.json'), path.join(after('--agent-location') ?? '', 'codex-bridge.md')],
}[provider]?.().filter(Boolean) ?? [];
save({ argv, cwd: process.cwd(), environment: process.env, files: files.map((file) => [file, read(file)]) });
if (['', 'login', 'auth login'].includes(argv.join(' '))) process.exit(0); // Its own sign-in.

const select = (id, category, currentValue, options) => ({ id, name: id, category, type: 'select', currentValue, options });
const values = (list) => list.map((value) => ({ value, name: value }));
const effortId = { qoder: 'reasoning_effort', droid: 'reasoning_effort', augment: 'thought_level', junie: 'effort', devin: 'thinking' }[provider];
const efforts = provider === 'augment' ? [{ value: 'low', name: 'low' }, { value: 'default', name: 'medium (default)' }, { value: 'high', name: 'high' }] : values(['none', 'low', 'high', 'max']);
const chosen = { model: 'model-a', effort: provider === 'augment' ? 'low' : 'none', brave: 'brave-auto', autonomy: 'spec' };
const models = [{ value: 'model-a', name: 'Model A' }, { value: 'vendor/model-b', name: 'Model B' }];
function configOptions() {
  if (provider === 'bob') return [select('mode', 'mode', 'codex-bridge', values(['agent', 'codex-bridge']))];
  const offered = setup.signedOut ? [] : models;
  return [
    ...(provider === 'junie' ? [select('brave_mode', 'mode', chosen.brave, values(['brave-auto', 'on', 'off']))] : []),
    ...(provider === 'droid' ? [select('autonomy_level', 'mode', chosen.autonomy, values(['normal', 'spec']))] : []),
    select('model', 'model', chosen.model, provider === 'junie' ? [{ group: 'all', name: 'All', options: offered }] : offered),
    ...(chosen.model === 'model-a' ? [] : [select(effortId, 'thought_level', chosen.effort, efforts)]),
  ];
}
function session() {
  return {
    configOptions: configOptions(),
    ...(provider === 'bob' ? { modes: { currentModeId: setup.mode ?? 'codex-bridge', availableModes: [] } } : {}),
    ...(provider === 'droid' ? { models: { currentModelId: 'model-a', availableModels: [
      { modelId: 'model-a', name: 'Model A', _meta: { factory: { supportedReasoningEfforts: ['none'] } } },
      { modelId: 'vendor/model-b', name: 'Model B', _meta: { factory: { supportedReasoningEfforts: ['off', 'low', 'high', 'max'] } } },
    ] } } : {}),
  };
}

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const update = (sessionId, value) => send({ method: 'session/update', params: { sessionId, update: value } });
const once = [{ optionId: 'always', kind: 'allow_always', name: 'Always' }, { optionId: 'once', kind: 'allow_once', name: 'Yes' }, { optionId: 'no', kind: 'reject_once', name: 'No' }];

/** How each CLI names a tool: of the Codex server, or its own. */
const call = {
  qoder: (tool, own) => ({ title: own ? tool : `${tool} (codex)`, kind: 'other', _meta: { qoder: { toolName: own ? tool : `mcp__codex__${tool}` } } }),
  augment: (tool, own) => ({ title: own ? tool : `${tool}_codex`, kind: 'other' }),
  droid: (tool, own) => ({ title: own ? tool : `codex: ${tool}`, kind: 'other', name: own ? tool : `codex__${tool}`, ...(own ? {} : { _meta: { factory: { server: 'codex', tool } } }) }),
  devin: (tool, own) => ({ title: own ? tool : 'Calling a tool', kind: 'other', _meta: { 'cognition.ai/inferenceToolName': own ? tool : `mcp__codex__${tool}` } }),
  junie: (tool, own) => ({ title: tool, kind: own ? 'edit' : 'execute', ...(own ? {} : { _meta: { is_mcp_tool_call: true } }) }),
  bob: (tool, own) => ({ title: own ? tool : `Running ${tool} (codex)`, kind: 'other', name: own ? tool : `mcp__codex__${tool}` }),
}[provider];
const announce = (sessionId, toolCallId, tool, { own = false, status = 'pending' } = {}) => update(sessionId, { sessionUpdate: 'tool_call', toolCallId, status, rawInput: { cmd: 'ls' }, ...call(tool, own) });

let nextRequest = 100;
const replies = new Map();
const permission = (sessionId, toolCall) => new Promise((resolve) => {
  const id = nextRequest++;
  replies.set(id, resolve);
  send({ id, method: 'session/request_permission', params: { sessionId, options: once, toolCall } });
});

const scenarios = {
  async tool(sessionId) {
    if (provider !== 'qoder') announce(sessionId, 'c1', 'read_probe'); // Qoder asks first.
    const { name, ...request } = call('read_probe');
    await permission(sessionId, { toolCallId: 'c1', rawInput: { cmd: 'ls' }, ...request, ...(provider === 'droid' ? { name } : {}) });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'in_progress' });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput: { text: 'x' } });
  },
  async refusals(sessionId) {
    announce(sessionId, 'c1', 'read_probe');
    const { name, ...request } = call('read_probe');
    const asked = { toolCallId: 'c1', ...request, ...(provider === 'droid' ? { name } : {}) };
    await permission(sessionId, asked);
    await permission(sessionId, asked); // The same call again.
    await permission('another-session', asked);
    await permission(sessionId, { toolCallId: 'c2', ...call('not_offered') });
    await permission(sessionId, { toolCallId: 'c3', ...call('Execute', true) });
    announce(sessionId, 'c4', 'read_probe');
    await permission(sessionId, { toolCallId: 'c4', ...call('Execute', true) }); // Another tool than the one announced.
    await permission(sessionId, {});
  },
  async native(sessionId) {
    announce(sessionId, 'n1', 'Execute', { own: true });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'n1', status: 'completed' });
    await new Promise((resolve) => setTimeout(resolve, 5000));
  },
  async nativeRefused(sessionId) {
    announce(sessionId, 'n1', 'Execute', { own: true });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'n1', status: 'failed' });
  },
  /** A codex tool is announced and then turns out to be another one. */
  async renamed(sessionId) {
    announce(sessionId, 'c1', 'read_probe');
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', ...call('Execute', true) });
    await new Promise((resolve) => setTimeout(resolve, 5000));
  },
  /** Permissions that belong to no open call. */
  async lateRequests(sessionId) {
    const { name, ...request } = call('read_probe');
    const ask = (toolCallId, own) => permission(sessionId, { toolCallId, ...(own ? call('Execute', true) : request), ...(provider === 'droid' && !own ? { name } : {}) });
    announce(sessionId, 'ended', 'read_probe');
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'ended', status: 'failed' });
    await ask('ended');
    announce(sessionId, 'refused', 'read_probe');
    await ask('refused', true);
    await ask('refused');
    if (provider !== 'qoder') await ask('unannounced');
  },
  /** The announced title with the name of another tool, then no title at all. */
  async sameTitle(sessionId) {
    announce(sessionId, 'c1', 'read_probe');
    await permission(sessionId, { ...call('read_probe'), toolCallId: 'c1', name: 'Execute' });
    update(sessionId, { sessionUpdate: 'tool_call', toolCallId: 'c2', status: 'pending', name: 'mcp__codex__read_probe' });
    await permission(sessionId, { toolCallId: 'c2' });
  },
  async leavesMode(sessionId) {
    update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: 'agent' });
    await new Promise((resolve) => setTimeout(resolve, 5000));
  },
  async leavesModeByOption(sessionId) {
    update(sessionId, { sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', currentValue: 'agent' }] });
    await new Promise((resolve) => setTimeout(resolve, 5000));
  },
  async nativeWithoutId(sessionId) {
    update(sessionId, { sessionUpdate: 'tool_call', status: 'completed', ...call('Execute', true) });
    await new Promise((resolve) => setTimeout(resolve, 5000));
  },
  async failsAfterUsage(sessionId) {
    update(sessionId, { sessionUpdate: 'usage_update', used: 3000, size: 200000 });
    throw { code: -32603, message: 'The provider is down' };
  },
  async internal(sessionId) {
    announce(sessionId, 'n1', { droid: 'ToolSearch', devin: 'mcp_list_tools' }[provider], { own: true });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'n1', status: 'completed' });
  },
};

async function prompt(params) {
  const { sessionId } = params;
  const text = params.prompt.at(-1).text;
  await listed;
  await scenarios[text]?.(sessionId);
  update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done' } });
  if (['augment', 'droid', 'bob'].includes(provider)) update(sessionId, { sessionUpdate: 'usage_update', used: 3000, size: 200000 });
  const usage = { inputTokens: 100, outputTokens: 10, totalTokens: 110, cachedReadTokens: 60, cachedWriteTokens: 20 };
  return { stopReason: 'end_turn', ...(['qoder', 'junie'].includes(provider) ? { usage } : {}) };
}

let listed;
function commands(sessionId) {
  const name = setup.withoutCompact ? undefined : { bob: 'compact', devin: 'compact', junie: 'compress' }[provider];
  listed = new Promise((resolve) => setTimeout(() => {
    update(sessionId, { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'help' }, ...(name ? [{ name }] : [])] });
    resolve();
  }, 20));
}

async function answer({ method, params }) {
  if (method === 'initialize') return { protocolVersion: 1, agentCapabilities: { loadSession: true, promptCapabilities: { image: true } } };
  if (method === 'session/new' || method === 'session/load') {
    if (setup.signedOut && provider !== 'devin') throw { code: -32000, message: 'Authentication required' };
    const sessionId = params.sessionId ?? 'agent-session';
    commands(sessionId);
    if (setup.earlierOption) update(sessionId, { sessionUpdate: 'config_option_update', configOptions: [{ id: 'mode', currentValue: setup.earlierOption }] });
    if (setup.earlierMode) update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: setup.earlierMode });
    if (setup.laterMode) setTimeout(() => update(sessionId, { sessionUpdate: 'current_mode_update', currentModeId: setup.laterMode }), 0);
    if (setup.stalled) await new Promise(() => {});
    return { ...(method === 'session/new' ? { sessionId } : {}), ...session() };
  }
  if (method === 'session/set_config_option') {
    if (setup.refused === params.value) throw { code: -32602, message: 'Requires explicit organization opt-in' };
    if (setup.stuck !== params.configId) {
      const field = { model: 'model', brave_mode: 'brave', autonomy_level: 'autonomy' }[params.configId] ?? 'effort';
      chosen[field] = params.value;
    }
    return { configOptions: configOptions() };
  }
  if (method === 'session/prompt') return prompt(params);
  throw { code: -32601, message: 'Unknown method' };
}

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  const message = JSON.parse(line);
  save(message);
  if (!message.method) { replies.get(message.id)?.(message.result); return; }
  try { send({ id: message.id, result: await answer(message) }); } catch (error) { send({ id: message.id, error }); }
});
