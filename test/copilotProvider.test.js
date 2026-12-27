// Failure modes of GitHub Copilot, which runs through its CLI's ACP server:
// - A native Copilot tool that runs outside Codex's approvals, or a permission given to a tool Codex did not offer
// - A Codex tool cut off after Copilot's own three minutes, while a command or a question can take hours
// - A turn on another model or effort than the one chosen, or on another GitHub account found in the environment
// - A route that takes the place of Codex's own GPT model with the same name
// - A model the organization turned off, or efforts guessed from another model
// - A token sent to a host it was not saved for, or a classic token Copilot never accepts
// - One permission used for a second action, or for another tool than the one announced
// - A model offered although the CLI stayed on another one
// - The size of the conversation counted as what a turn used, when Copilot reports no usage
// - The tokens of a whole turn mistaken for the size of the conversation, which would compact it too early
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { cancelWaitingCodexTurns } from '../src/codexTools.js';
import { parseMarker } from '../src/codexInput.js';
import { DEFAULTS } from '../src/config.js';
import { connectionsFromConfig } from '../src/connections.js';
import { saveCredential } from '../src/credentials.js';
import { providerRegistry } from '../src/providerRegistry.js';
import { compactNativeSession, nativeRuntime } from '../src/providers.js';
import { createBridge } from '../src/server.js';
import { State } from '../src/state.js';
import { localAuth } from './fixtures/local-auth.js';

const run = promisify(execFile);
const adapter = fileURLToPath(new URL('../src/grokBridgeCli.js', import.meta.url));
const fakeCopilot = fileURLToPath(new URL('./fixtures/fake-copilot.js', import.meta.url));
const token = 'github_pat_test0123456789';
const keyed = { id: 'copilot-token', provider: 'copilot', name: 'Copilot token', configDir: '/accounts/copilot-token', auth: 'apiKey' };
const work = { id: 'copilot-work', provider: 'copilot', name: 'Work', configDir: '/accounts/copilot-work' };
const route = (connection) => ({ slug: `${connection ?? 'copilot'}--gpt-5.4`, displayName: 'GPT-5.4', provider: 'copilot', model: 'gpt-5.4', ...(connection ? { connection } : {}) });
const exclude = () => {};
const envelope = (text) => JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
const codexProxy = {
  command: process.execPath, args: [fileURLToPath(new URL('../src/codexToolsMcpProxy.js', import.meta.url))],
  env: { CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET: '/private/socket' }, timeout: 86_400_000,
};

function temporary(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-copilot-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);

/** Runs one turn of the adapter against the stand-in CLI. */
async function turn(t, { args = [], text = 'Hello', setup = {}, servers = { codex: codexProxy }, model = 'gpt-5.4' } = {}) {
  const cwd = temporary(t);
  const record = path.join(cwd, 'record.jsonl');
  const child = spawn(process.execPath, [
    adapter, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--model', model,
    '--mcp-config', JSON.stringify({ mcpServers: servers }), ...args,
  ], {
    cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: { HOME: cwd, PATH: process.env.PATH, CODEX_BRIDGE_PROVIDER: 'copilot', CODEX_BRIDGE_COPILOT_PATH: fakeCopilot, CODEX_BRIDGE_TOOL_NAMES: '["read_probe"]', FAKE_COPILOT: JSON.stringify({ ...setup, record }) },
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (data) => { output += data; });
  child.stdin.end(args.includes('/compact') ? '' : envelope(text));
  const code = await new Promise((resolve) => child.on('close', resolve));
  const events = output.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { code, events, result: events.at(-1), record: lines(record) };
}

const requests = ({ record }, method) => record.filter((entry) => entry.method === method).map(({ params }) => params);

test('test_turn_copilot_offersOnlyCodexToolsAndLetsThemTakeHours', async (t) => {
  const result = await turn(t, { args: ['--append-system-prompt', 'Bridge instructions'] });

  assert.equal(result.code, 0, result.result?.result);
  const [{ argv }] = result.record;
  assert.deepEqual(argv.slice(0, 2), ['--acp', '--stdio']);
  for (const flag of ['--available-tools=codex', '--disable-builtin-mcps', '--no-custom-instructions', '--no-ask-user', '--no-auto-update', '--secret-env-vars=COPILOT_GITHUB_TOKEN']) assert.ok(argv.includes(flag), flag);
  assert.equal(argv.some((arg) => /allow-all|yolo/.test(arg)), false);
  const { mcpServers } = JSON.parse(argv[argv.indexOf('--additional-mcp-config') + 1]);
  assert.deepEqual(mcpServers, { codex: { type: 'local', command: codexProxy.command, args: codexProxy.args, env: codexProxy.env, tools: ['*'], timeout: 86_400_000 } });
  assert.deepEqual(requests(result, 'session/new')[0].mcpServers, [], 'a second copy would come without the timeout');
  const [{ prompt }] = requests(result, 'session/prompt');
  assert.match(prompt[0].text, /codex-NAME[\s\S]*Bridge instructions/);
  assert.doesNotMatch(prompt[0].text, /Grok/);
  assert.equal(result.result.result, 'Hello world.');
  assert.equal(result.result.session_id, 'copilot-session');
});

test('test_turn_copilotPermission_isGivenOnceOnlyToAnOfferedCodexTool', async (t) => {
  const result = await turn(t, { text: 'permissions', args: ['--dangerously-skip-permissions'] });

  assert.equal(result.code, 0, result.result?.result);
  assert.deepEqual(result.record.filter((entry) => entry.result?.outcome).map((entry) => entry.result.outcome.optionId), ['allow_once', ...Array(8).fill('reject_once')]);
  const calls = result.events.filter((event) => event.type === 'assistant').flatMap((event) => event.message.content).filter((block) => block.type === 'tool_use');
  assert.deepEqual(calls[0], { type: 'tool_use', id: 'offered', name: 'mcp__codex__read_probe', input: { cmd: 'ls' } });
});

test('test_turn_copilotForeignServer_isRefusedBeforeTheCliStarts', async (t) => {
  const result = await turn(t, { servers: { codex: codexProxy, other: { command: '/bin/echo' } } });

  assert.equal(result.code, 1);
  assert.match(result.result.result, /Copilot requires the per-turn Codex MCP proxy/);
  assert.deepEqual(result.record, []);
});

test('test_turn_copilotModelAndEffort_areConfirmedBeforeThePrompt', async (t) => {
  const result = await turn(t, { model: 'claude-opus-5.5', args: ['--effort', 'max'] });

  assert.equal(result.code, 0, result.result?.result);
  assert.deepEqual(requests(result, 'session/set_config_option').map(({ configId, value }) => [configId, value]), [['model', 'claude-opus-5.5'], ['reasoning_effort', 'max']]);
});

for (const [name, options, message] of [
  ['modelNotOffered', { model: 'gpt-gone' }, /does not offer model "gpt-gone"/],
  ['effortNotOffered', { model: 'claude-opus-5.5', args: ['--effort', 'medium'] }, /does not offer reasoning_effort "medium"/],
  ['modelNotConfirmed', { setup: { stuck: 'model' } }, /did not confirm/],
  ['effortNotConfirmed', { setup: { stuck: 'reasoning_effort' }, args: ['--effort', 'high'] }, /did not confirm/],
  ['signedOut', { setup: { signedOut: true } }, /Run copilot login in Terminal, or replace the account's token/],
  ['missingSession', { args: ['--resume', 'gone'] }, /Resource not found/],
  ['fork', { args: ['--resume', 'copilot-session', '--fork-session'] }, /cannot fork/],
]) test(`test_turn_copilot_${name}_neverSendsThePrompt`, async (t) => {
  const result = await turn(t, options);

  assert.equal(result.code, 1);
  assert.match(result.result.result, message);
  assert.deepEqual(requests(result, 'session/prompt'), []);
});

test('test_turn_copilotUsage_separatesTheConversationFromTheWholeTurn', async (t) => {
  const { result } = await turn(t);

  assert.deepEqual(result.usage, { input_tokens: 3024, output_tokens: 14, cache_read_input_tokens: 80 });
  assert.deepEqual(result.turnUsage, { input_tokens: 100, output_tokens: 14, cache_read_input_tokens: 80, cache_creation_input_tokens: 20 });
  assert.equal(result.modelUsage['gpt-5.4'].contextWindow, 922000);
});

test('test_turn_copilotResume_continuesWithoutRepeatingTheHistory', async (t) => {
  const result = await turn(t, { args: ['--resume', 'old-session'] });

  assert.equal(result.code, 0, result.result?.result);
  assert.equal(result.result.session_id, 'old-session');
  assert.doesNotMatch(JSON.stringify(result.events), /OLD TEXT/);
});

test('test_turn_copilotCompact_waitsForTheCommandAndUsesTheSameSession', async (t) => {
  const result = await turn(t, { args: ['--resume', 'old-session', '/compact', '--output-format', 'json'], servers: {} });

  assert.equal(result.code, 0, result.result?.result);
  assert.deepEqual(requests(result, 'session/prompt'), [{ sessionId: 'old-session', prompt: [{ type: 'text', text: '/compact' }] }]);
  assert.equal(result.result.session_id, 'old-session');
});

test('test_connections_copilotToken_isIncludedInThePlanAndBoundToItsHost', () => {
  const [account, enterprise, signedIn] = connectionsFromConfig({ connections: [keyed, { ...keyed, id: 'copilot-ghe', configDir: '/accounts/copilot-ghe', baseUrl: 'Acme.ghe.com' }, work] });

  assert.deepEqual([account.billing, account.baseUrl], ['subscription', 'https://github.com']);
  assert.equal(enterprise.baseUrl, 'https://acme.ghe.com');
  assert.deepEqual([signedIn.auth, signedIn.baseUrl], [undefined, undefined]);
});

for (const [name, entry, message] of [
  ['otherHost', { ...keyed, baseUrl: 'https://github.example.com' }, /GitHub host must be/],
  ['lookAlike', { ...keyed, baseUrl: 'https://evil-ghe.com' }, /GitHub host must be/],
  ['clearText', { ...keyed, baseUrl: 'http://acme.ghe.com' }, /GitHub host must be/],
  ['signInWithHost', { ...work, baseUrl: 'https://acme.ghe.com' }, /baseUrl cannot be changed/],
]) test(`test_connections_copilotHost_${name}_isRefused`, () => {
  assert.throws(() => connectionsFromConfig({ connections: [entry] }), message);
});

test('test_runtime_copilot_usesOnlyTheChosenGitHubAccount', (t) => {
  const directory = temporary(t);
  const connections = connectionsFromConfig({ connections: [{ ...keyed, baseUrl: 'https://acme.ghe.com' }, work] });
  saveCredential(directory, connections[0], token, { exclude });
  const environment = (connection) => nativeRuntime({ connections, copilotPath: '/test/copilot' }, route(connection), undefined, { credentialsDirectory: directory }).config.nativeEnvironment;

  const [own, separate, paid] = [undefined, 'copilot-work', 'copilot-token'].map(environment);

  for (const values of [own, separate, paid]) {
    assert.deepEqual([values.CODEX_BRIDGE_PROVIDER, values.CODEX_BRIDGE_COPILOT_PATH], ['copilot', '/test/copilot']);
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'COPILOT_ALLOW_ALL', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_MODEL']) assert.ok(Object.hasOwn(values, key) && values[key] === undefined, key);
  }
  assert.deepEqual([own.COPILOT_HOME, own.COPILOT_GITHUB_TOKEN, own.COPILOT_GH_HOST], [undefined, undefined, undefined]);
  assert.deepEqual([separate.COPILOT_HOME, separate.COPILOT_GITHUB_TOKEN], [work.configDir, undefined]);
  assert.deepEqual([paid.COPILOT_HOME, paid.COPILOT_GITHUB_TOKEN, paid.COPILOT_GH_HOST], [keyed.configDir, token, 'acme.ghe.com']);
});

test('test_compact_copilotFork_isRefusedWithoutTouchingTheParent', async () => {
  const result = await compactNativeSession({ modelCfg: route(), config: {}, fork: true, nativeSlots: { run: () => assert.fail('must not start') } });

  assert.equal(result.ok, false);
  assert.match(result.error, /GitHub Copilot cannot compact a fork/);
});

/** A bridge home whose only CLI is the stand-in for Copilot. */
function copilotHome(t, { setup = {}, connections = [], models = [] } = {}) {
  const home = temporary(t);
  const bridge = path.join(home, '.codex-claude-bridge');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bridge, { mode: 0o700 });
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(home, 'package.json'), '{"type":"module"}');
  fs.writeFileSync(path.join(bin, 'copilot'), fs.readFileSync(fakeCopilot, 'utf8').replace(/^#!.*/, `#!${process.execPath}`), { mode: 0o755 });
  const configFile = path.join(bridge, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ port: 18787, models, connections }));
  const record = path.join(home, 'record.jsonl');
  const env = {
    HOME: home, PATH: bin, CODEX_CLAUDE_BRIDGE_HOME: bridge, FAKE_COPILOT: JSON.stringify({ ...setup, record }),
    GH_TOKEN: 'ambient', COPILOT_ALLOW_ALL: 'true', COPILOT_HOME: '/ambient', COPILOT_PROVIDER_BASE_URL: 'https://ambient.example',
  };
  const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
  const start = (name, args, input) => {
    const child = run(process.execPath, [script(name), ...args], { env });
    child.child.stdin.end(input ?? '');
    return child;
  };
  return {
    bridge, record: () => lines(record), config: () => JSON.parse(fs.readFileSync(configFile, 'utf8')),
    cli: (args, input) => start('codexbridge.js', args, input),
    state: async (...args) => JSON.parse((await start('app-state.js', args)).stdout),
  };
}

test('test_add_copilot_keepsItsRoutesApartFromCodexOwnModels', async (t) => {
  const f = copilotHome(t);

  await f.cli(['add']);

  const { models, copilotPath } = f.config();
  assert.ok(copilotPath.endsWith('/bin/copilot'));
  assert.deepEqual(models.map(({ slug, displayName, provider, connection, model, reasoningEfforts }) => [slug, displayName, provider, connection, model, reasoningEfforts]), [
    ['copilot--auto', 'Auto (GitHub Copilot)', 'copilot', 'copilot', 'auto', []],
    ['copilot--gpt-5.4', 'GPT-5.4 (GitHub Copilot)', 'copilot', 'copilot', 'gpt-5.4', ['low', 'medium', 'high', 'xhigh']],
    ['copilot--claude-opus-5.5', 'Claude Opus 5.5 (GitHub Copilot)', 'copilot', 'copilot', 'claude-opus-5.5', ['low', 'high', 'max']],
  ]);
  assert.equal(f.record().some(({ method }) => method === 'session/prompt'), false);
  const [{ environment }] = f.record();
  assert.deepEqual(Object.keys(environment).filter((key) => key !== 'COPILOT_AUTO_UPDATE'), []);
});

test('test_add_copilotAgain_addsNoDuplicates', async (t) => {
  const f = copilotHome(t);
  await f.cli(['add']);

  await f.cli(['add', 'copilot', 'gpt-5.4']);

  assert.deepEqual(f.config().models.map(({ slug }) => slug), ['copilot--auto', 'copilot--gpt-5.4', 'copilot--claude-opus-5.5']);
});

for (const [name, refused, expected, reason] of [
  ['oneRefusedModel', ['auto'], ['gpt-5.4', 'claude-opus-5.5'], undefined],
  ['everyModelRefused', ['auto', 'gpt-5.4', 'claude-opus-5.5'], undefined, 'failed'],
]) test(`test_catalogs_copilot_${name}_listsOnlyWhatTheAccountCanUse`, async (t) => {
  const f = copilotHome(t, { setup: { refused } });

  const { catalogs, problems } = await f.state('catalogs', 'copilot');

  assert.deepEqual(catalogs[0]?.models.map(({ model }) => model), expected);
  assert.equal(problems[0]?.reason, reason);
});

test('test_catalogs_copilotModelNotSelected_isLeftOut', async (t) => {
  const f = copilotHome(t, { setup: { stuck: 'model' } });

  const { catalogs } = await f.state('catalogs', 'copilot');

  assert.deepEqual(catalogs[0].models.map(({ model }) => model), ['auto']);
});

test('test_catalogs_copilotSignedOut_asksForASignIn', async (t) => {
  const f = copilotHome(t, { setup: { signedOut: true } });

  const result = await f.state('catalogs', 'copilot');

  assert.deepEqual(result.catalogs, []);
  assert.deepEqual(result.problems, [{ provider: 'copilot', reason: 'signedOut' }]);
});

test('test_accountAdd_copilotToken_usesItsHostAndToken', async (t) => {
  const f = copilotHome(t, { setup: { token, host: 'acme.ghe.com' } });

  const { stdout } = await f.cli(['account', 'add', 'copilot', 'Company', 'acme.ghe.com', '--api-key'], token);
  const result = await f.state('catalogs', 'copilot-company');

  assert.match(stdout, /Account ID: copilot-company/);
  const [entry] = f.config().connections;
  assert.deepEqual([entry.auth, entry.baseUrl], ['apiKey', 'https://acme.ghe.com']);
  assert.deepEqual(result.problems, []);
  assert.deepEqual(result.catalogs[0].models.map(({ model }) => model), ['auto', 'gpt-5.4', 'claude-opus-5.5']);
  assert.equal(JSON.stringify(f.config()).includes(token), false);
  assert.ok(f.record().every((call) => !JSON.stringify(call.argv ?? []).includes(token)));
});

for (const [name, args, message] of [
  ['classicToken', ['Classic', '--api-key'], /classic token, which Copilot does not accept/],
  ['otherHost', ['Other', 'github.example.com', '--api-key'], /GitHub host must be/],
  ['hostWithoutToken', ['Other', 'acme.ghe.com'], /does not take an address/],
]) test(`test_accountAdd_copilot_${name}_savesNothing`, async (t) => {
  const f = copilotHome(t);

  await assert.rejects(f.cli(['account', 'add', 'copilot', ...args], name === 'classicToken' ? 'ghp_0123456789' : token), (error) => {
    assert.match(error.stderr, message);
    assert.doesNotMatch(error.stderr, /ghp_0123456789|github_pat_/);
    return true;
  });

  assert.deepEqual(f.config().connections, []);
  assert.equal(fs.existsSync(path.join(f.bridge, 'credentials.json')), false);
});

test('test_accountKey_copilotClassicToken_keepsTheOldOne', async (t) => {
  const f = copilotHome(t);
  await f.cli(['account', 'add', 'copilot', 'Company', '--api-key'], token);

  await assert.rejects(f.cli(['account', 'key', 'copilot-company'], 'ghp_0123456789'), /classic token/);

  assert.match(fs.readFileSync(path.join(f.bridge, 'credentials.json'), 'utf8'), new RegExp(token));
});

test('test_signIn_copilotHost_opensThatGitHubWithoutAmbientAccounts', async (t) => {
  const f = copilotHome(t);

  await f.cli(['sign-in', 'copilot', 'acme.ghe.com']);

  assert.deepEqual(f.record().map(({ argv }) => argv), [['login', '--host', 'https://acme.ghe.com']]);
  assert.ok(f.record().every(({ environment }) => Object.keys(environment).length === 0));
  await assert.rejects(f.cli(['sign-in', 'copilot', 'github.example.com']), /GitHub host must be/);
});

test('test_signIn_copilotAgain_returnsToTheHostOfTheFirstOne', async (t) => {
  const f = copilotHome(t);
  await f.cli(['account', 'add', 'copilot', 'Work']);

  await f.cli(['sign-in', 'copilot-work', 'https://Acme.ghe.com/']);
  await f.cli(['sign-in', 'copilot-work']);
  await f.cli(['sign-in', 'copilot-work', 'acme.ghe.com']);
  await assert.rejects(f.cli(['sign-in', 'copilot-work', 'other.ghe.com']), /Work signs in to acme\.ghe\.com\. Add another account for other\.ghe\.com/);
  await f.cli(['sign-in', 'copilot']);
  await assert.rejects(f.cli(['sign-in', 'copilot', 'acme.ghe.com']), /GitHub Copilot signs in to github\.com/);

  const acme = ['login', '--host', 'https://acme.ghe.com'];
  assert.deepEqual(f.record().map(({ argv }) => argv), [acme, acme, acme, ['login']]);
  const folder = path.join(f.bridge, 'sign-in-hosts');
  assert.deepEqual(fs.readdirSync(folder).map((name) => [name, fs.readFileSync(path.join(folder, name), 'utf8')]), [['copilot', 'github.com'], ['copilot-work', 'acme.ghe.com']], 'the app reads these files');
});

test('test_signIn_accountRemovedMeanwhile_neverLendsItsFolderToTheNextOne', async (t) => {
  const f = copilotHome(t);
  await f.cli(['account', 'add', 'copilot', 'Work']);
  await f.cli(['account', 'remove', 'copilot-work']);

  await f.cli(['account', 'add', 'copilot', 'Work']);

  const [first, second] = f.config().connections;
  assert.deepEqual([first.id, first.removed, second.id], ['copilot-work', true, 'copilot-work-2']);
  assert.notEqual(first.configDir, second.configDir);
  // Terminal can run the first account's command only now.
  await assert.rejects(f.cli(['sign-in', 'copilot-work', 'acme.ghe.com']), /No account named/);
  assert.equal(f.record().some(({ argv }) => argv?.[0] === 'login'), false);
});

test('test_signIn_hostForAnotherProvider_isRefused', async (t) => {
  await assert.rejects(copilotHome(t).cli(['sign-in', 'grok', 'acme.ghe.com']), /Grok does not take a host/);
});

test('test_providers_copilot_describesItsTwoWaysToConnect', async (t) => {
  const { providers } = await copilotHome(t).state('providers');

  const { name, method, billing, company, host, apiKey } = providers.find(({ id }) => id === 'copilot');
  assert.deepEqual([name, method, billing, company], ['GitHub Copilot', 'cli', 'subscription', 'GitHub']);
  assert.deepEqual([host.label, host.example], ['GitHub host', 'github.com']);
  assert.deepEqual([apiKey.billing, apiKey.label, apiKey.refusedPrefix], ['subscription', 'Token', 'ghp_']);
  assert.equal(new URL(apiKey.keyUrl).hostname, 'github.com');
  assert.equal(Object.hasOwn(host, 'variable'), false);
  for (const [address, isAccepted] of [['github.com', true], ['https://Acme.ghe.com/', true], ['acme.example.com', false], ['evil-ghe.com', false]]) assert.equal(new RegExp(host.pattern, 'i').test(address), isAccepted, address);
  assert.equal(providerRegistry.copilot.nativeFork, false);
});

/** A bridge whose only route runs the stand-in for Copilot. */
async function copilotBridge(t, setup = {}) {
  const directory = temporary(t);
  const record = path.join(directory, 'record.jsonl');
  const previous = process.env.FAKE_COPILOT;
  process.env.FAKE_COPILOT = JSON.stringify({ ...setup, record });
  const upstream = http.createServer((req, res) => { req.resume(); res.end(JSON.stringify({ models: [] })); });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const state = new State(path.join(directory, 'state.json'));
  const model = { ...route(), reasoningEfforts: ['low', 'high'] };
  const bridge = createBridge({ ...DEFAULTS, localAuth, logLevel: 'error', codexComputerUseMcpConfig: '/must/not/be/used.json', models: [model], copilotPath: fakeCopilot, upstream: `http://127.0.0.1:${upstream.address().port}` }, state);
  await new Promise((resolve) => bridge.server.listen(0, '127.0.0.1', resolve));
  const [thread, side] = [crypto.randomUUID(), crypto.randomUUID()];
  t.after(async () => {
    if (previous === undefined) delete process.env.FAKE_COPILOT; else process.env.FAKE_COPILOT = previous;
    for (const id of [thread, side]) await cancelWaitingCodexTurns(id);
    bridge.server.closeAllConnections(); upstream.closeAllConnections();
    await Promise.all([new Promise((resolve) => bridge.server.close(resolve)), new Promise((resolve) => upstream.close(resolve))]);
    clearTimeout(state.timer); clearTimeout(state.catalogTimer);
    await bridge.usage.flush();
  });
  const message = (text) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const send = async (input, owner = thread) => {
    const response = await fetch(`http://127.0.0.1:${bridge.server.address().port}/${localAuth.token}/backend-api/codex/responses`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'thread-id': owner },
      body: JSON.stringify({ model: model.slug, input: [message(`<environment_context>\n<cwd>${directory}</cwd>\n</environment_context>`), ...input], reasoning: { effort: 'high' }, tools: [{ type: 'function', name: 'shell', parameters: { type: 'object', properties: {} } }] }),
    });
    const text = await response.text();
    const done = text.split('\n').filter((line) => line.startsWith('data: {')).map((line) => JSON.parse(line.slice(6))).find((event) => event.type === 'response.completed');
    assert.ok(done, text);
    return done.response;
  };
  const usage = async () => {
    await bridge.usage.flush();
    return Object.values(Object.values(JSON.parse(fs.readFileSync(path.join(directory, 'usage.json'), 'utf8')).days)[0])[0];
  };
  return { send, message, side, state, model, usage, record };
}

for (const [name, setup] of [['WithoutUsage', { noUsage: true }], ['TotalOnly', { usage: { totalTokens: 214 } }]]) test(`test_bridge_copilot${name}_countsTheTokensAsMissing`, async (t) => {
  const { send, message, usage } = await copilotBridge(t, setup);

  const first = await send([message('start')]);
  await send([...first.output, message('continue')]);

  const { turns, withoutUsage, input } = await usage();
  assert.deepEqual([turns, withoutUsage, input], [2, 2, 0]);
  assert.equal(first.usage.input_tokens, 3024, 'Codex still compacts by the size of the conversation');
});

test('test_bridge_copilotRoute_resumesReportsUsageAndReplaysASideChat', async (t) => {
  const { send, message, side, state, model, usage, record } = await copilotBridge(t);
  const marker = (response) => parseMarker(response.output.find((item) => item.encrypted_content)?.encrypted_content);

  const first = await send([message('start')]);
  await send([...first.output, message('continue')]);
  await send([...first.output, message('side chat')], side);

  assert.deepEqual([marker(first).provider, marker(first).sid], ['copilot', 'copilot-session']);
  assert.equal(state.ownerThread('copilot:copilot-session') !== null, true);
  assert.deepEqual([first.usage.input_tokens, first.usage.total_tokens], [3024, 3038]);
  assert.equal(state.contextWindow(model.slug), 922000);
  const calls = lines(record);
  assert.deepEqual(calls.filter(({ method }) => ['session/new', 'session/load'].includes(method)).map(({ method }) => method), ['session/new', 'session/load', 'session/new'], 'a side chat must not change the session of its parent');
  const { mcpServers } = JSON.parse(calls[0].argv[calls[0].argv.indexOf('--additional-mcp-config') + 1]);
  assert.deepEqual(Object.keys(mcpServers), ['codex']);
  assert.doesNotMatch(calls.find(({ method }) => method === 'session/prompt').params.prompt[0].text, /Claude|Grok|Gemini/);
  assert.equal((await usage()).cacheRead, 240);
});
