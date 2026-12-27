import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { connectionsFromConfig } from '../src/connections.js';
import { readCredential } from '../src/credentials.js';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ccb command's test "));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const scripts = path.join(directory, 'scripts');
  const source = path.join(directory, 'src');
  const bin = path.join(directory, 'bin');
  const bridgeHome = path.join(directory, 'bridge');
  for (const folder of [scripts, source, bin]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(directory, 'package.json'), '{"type":"module"}');
  for (const name of ['codexbridge.js', 'node-runtime.js', 'discover-models.js', 'config-lock.js', 'accounts.js']) fs.copyFileSync(new URL(`../scripts/${name}`, import.meta.url), path.join(scripts, name));
  for (const name of ['acpAgents.js', 'acpSession.js', 'apiAddress.js', 'apiModels.js', 'apiProviders.js', 'connections.js', 'credentials.js', 'modelConfig.js', 'models.json', 'providerPrivacy.js', 'providerRegistry.js', 'providerStatus.js']) fs.copyFileSync(new URL(`../src/${name}`, import.meta.url), path.join(source, name));
  for (const name of ['install.sh', 'restart.sh', 'uninstall.sh']) fs.writeFileSync(path.join(scripts, name), 'printf "%s\\n" "$0" > "$CLI_SCRIPT_RECORD"\nexit "${CLI_SCRIPT_STATUS:-0}"\n');
  fs.writeFileSync(path.join(bin, 'grok'), `#!${process.execPath}\n${fs.readFileSync(new URL('./fixtures/discovery-cli.js', import.meta.url), 'utf8')}`, { mode: 0o755 });
  const configFile = path.join(bridgeHome, 'config.json');
  const record = path.join(directory, 'scripts.jsonl');
  const env = {
    ...process.env, HOME: directory, CODEX_CLAUDE_BRIDGE_HOME: bridgeHome,
    CODEX_CLAUDE_BRIDGE_CLAUDE: path.join(directory, 'missing'),
    CODEX_CLAUDE_BRIDGE_GROK: path.join(bin, 'grok'),
    CODEX_CLAUDE_BRIDGE_AGY: path.join(directory, 'missing'),
    CLI_SCRIPT_RECORD: record, DISCOVERY_FIXTURE: '{}',
  };
  const run = (args, extra = {}, executable = process.execPath, input = '') => new Promise((resolve, reject) => {
    const child = spawn(executable, executable === process.execPath ? [path.join(scripts, 'codexbridge.js'), ...args] : args, { env: { ...env, ...extra }, cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdin.end(input);
    let stdout = '', stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    const timer = setTimeout(() => child.kill('SIGKILL'), 10000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  const configure = (data) => { fs.mkdirSync(bridgeHome, { recursive: true }); fs.writeFileSync(configFile, JSON.stringify(data)); };
  return { directory, bin, scripts, bridgeHome, configFile, record, run, configure };
}

for (const command of ['install', 'restart', 'uninstall']) test(`test_command_${command}_delegatesFromAnyDirectoryAndPreservesExitStatus`, async (t) => {
  const f = fixture(t);

  const result = await f.run([command], { CLI_SCRIPT_STATUS: '7' });

  assert.equal(result.status, 7);
  assert.equal(fs.readFileSync(f.record, 'utf8').trim(), fs.realpathSync(path.join(f.scripts, `${command}.sh`)));
});

test('test_command_add_discoversModelsPreservingPortAndPrivateServiceStateWithoutReinstall', async (t) => {
  const f = fixture(t);
  const manual = { slug: 'manual-claude', displayName: 'Manual', claudeModel: 'claude-opus-5-5' };
  f.configure({ port: 18888, models: [manual], extraSystemPrompt: 'keep' });
  const auth = path.join(f.bridgeHome, 'local-auth.json');
  fs.writeFileSync(auth, 'private-service-identity');

  const result = await f.run(['add']);

  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  assert.equal(config.port, 18888);
  assert.equal(config.extraSystemPrompt, 'keep');
  assert.deepEqual(config.models.find((model) => model.slug === manual.slug), manual);
  assert.ok(config.models.some((model) => model.provider === 'grok'));
  assert.equal(fs.readFileSync(auth, 'utf8'), 'private-service-identity');
  assert.equal(fs.existsSync(f.record), false);
});

test('test_command_addBeforeInstall_providesInstallInstructionWithoutCreatingConfig', async (t) => {
  const f = fixture(t);

  const result = await f.run(['add']);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /codexbridge install/);
  assert.equal(fs.existsSync(f.configFile), false);
});

test('test_command_failedDiscovery_leavesExistingConfigUntouched', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  const original = fs.readFileSync(f.configFile, 'utf8');

  const result = await f.run(['add'], { DISCOVERY_FIXTURE: JSON.stringify({ grok: { loggedIn: false } }) });

  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
  assert.doesNotMatch(result.stderr, /private-token-do-not-print/);
});

test('test_command_setup_registersAnIdempotentLauncherWithQuotedPaths', async (t) => {
  const f = fixture(t);
  const destination = path.join(f.directory, "user's local bin");

  const first = await f.run(['setup', destination]);
  const second = await f.run(['setup', destination]);
  const help = await f.run(['--help'], {}, path.join(destination, 'codexbridge'));

  assert.equal(first.status, 0, first.stderr);
  assert.equal(second.status, 0, second.stderr);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /codexbridge install/);
  assert.match(help.stdout, /codexbridge add/);
});

for (const symlink of [false, true]) test('test_command_setup_preservesUnrelatedExistingCommands', async (t) => {
  const f = fixture(t);
  const target = path.join(f.directory, 'unrelated');
  const command = path.join(f.bin, 'codexbridge');
  fs.writeFileSync(target, 'unrelated command');
  if (symlink) fs.symlinkSync(target, command);
  else fs.writeFileSync(command, 'unrelated command');

  const result = await f.run(['setup', f.bin]);

  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(command, 'utf8'), 'unrelated command');
  assert.equal(fs.lstatSync(command).isSymbolicLink(), symlink);
});

for (const args of [['unknown'], ['add', 'unexpected']]) test('test_command_invalidArguments_failWithoutRunningInstallers', async (t) => {
  const f = fixture(t);

  const result = await f.run(args);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Usage|usage|Unknown/);
  assert.equal(fs.existsSync(f.record), false);
});

// Failure modes of adding one model and renaming a route:
// - Another new model, or one the user hid, appears in the picker as well
// - A model the account does not offer, or an account that is not configured
// - A provider that is not asked about gets launched
// - Two visible routes with the same name, which the picker cannot tell apart
const twoGrokModels = JSON.stringify({ grok: { models: [
  { modelId: 'grok-4.7', name: 'Grok 4.7' }, { modelId: 'grok-5-mini', name: 'Grok 5 Mini' }, { modelId: 'grok-5', name: 'Grok 5' },
] } });
const readModels = (f) => JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models;

test('test_command_addOneModel_leavesOtherNewAndHiddenModelsOut', async (t) => {
  const f = fixture(t);
  const hidden = { slug: 'grok-4.7', displayName: 'Grok 4.7', provider: 'grok', model: 'grok-4.7', discovered: true, discoveryHidden: true };
  f.configure({ port: 18888, models: [hidden] });

  const result = await f.run(['add', 'grok', 'grok-5-mini'], { DISCOVERY_FIXTURE: twoGrokModels });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readModels(f)[0], hidden);
  assert.deepEqual(readModels(f).slice(1).map(({ slug, displayName }) => [slug, displayName]), [['grok-5-mini', 'Grok 5 Mini']]);
});

test('test_command_addOneModel_showsAConfiguredRouteAgain', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [{ slug: 'my-grok', displayName: 'Mine', alias: 'Quick', provider: 'grok', model: 'grok-4.7', hidden: true, discoveryHidden: true }] });

  const result = await f.run(['add', 'grok', 'grok-4.7'], { DISCOVERY_FIXTURE: twoGrokModels });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readModels(f), [{ slug: 'my-grok', displayName: 'Mine', alias: 'Quick', provider: 'grok', model: 'grok-4.7' }]);
});

test('test_command_addOneModel_usesOnlyTheNamedAccount', async (t) => {
  const f = fixture(t);
  const work = path.join(f.directory, 'work-grok');
  const record = path.join(f.directory, 'discovery.jsonl');
  f.configure({ port: 18888, models: [], connections: [{ id: 'grok-work', provider: 'grok', name: 'Work', configDir: work }] });

  const result = await f.run(['add', 'grok-work', 'grok-5'], { DISCOVERY_FIXTURE: JSON.stringify({ ...JSON.parse(twoGrokModels), record }) });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readModels(f).map(({ slug, connection }) => [slug, connection]), [['grok-work--grok-5', 'grok-work']]);
  assert.deepEqual(fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line).account), [work]);
});

for (const [name, args, message] of [
  ['unknownModel', ['grok', 'grok-9'], /Grok does not offer grok-9/],
  ['unknownAccount', ['grok-work', 'grok-5'], /grok-work is not configured/],
  ['unavailableProvider', ['claude', 'claude-opus-5-5'], /Claude Code CLI not found/],
]) test(`test_command_addOneModel_${name}_explainsAndChangesNothing`, async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  const before = fs.readFileSync(f.configFile, 'utf8');

  const result = await f.run(['add', ...args], { DISCOVERY_FIXTURE: twoGrokModels });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), before);
});

test('test_command_rename_changesOnlyThePickerNameAndCanBeUndone', async (t) => {
  const f = fixture(t);
  const model = { slug: 'grok-5', displayName: 'Grok 5', provider: 'grok', model: 'grok-5' };
  f.configure({ port: 18888, models: [model] });

  const renamed = await f.run(['rename', 'grok-5', '  Grok 5 · CLI ']);
  assert.equal(renamed.status, 0, renamed.stderr);
  assert.deepEqual(readModels(f), [{ ...model, alias: 'Grok 5 · CLI' }]);

  const restored = await f.run(['rename', 'grok-5', '']);
  assert.equal(restored.status, 0, restored.stderr);
  assert.deepEqual(readModels(f), [model]);
});

test('test_command_rename_rejectsANameAnotherVisibleModelUses', async (t) => {
  const f = fixture(t);
  const route = (slug, extra) => ({ slug, displayName: slug, provider: 'grok', model: slug, ...extra });
  f.configure({ port: 18888, models: [route('a', { alias: 'Fast' }), route('b'), route('c', { alias: 'Old', hidden: true })] });

  const taken = await f.run(['rename', 'b', 'fast']);
  assert.notEqual(taken.status, 0);
  assert.match(taken.stderr, /already uses the name/);
  assert.equal(readModels(f)[1].alias, undefined);

  const free = await f.run(['rename', 'b', 'Old']);
  assert.equal(free.status, 0, free.stderr);
});

// Failure modes of managing accounts:
// - A new account that reuses a login directory, an ID or a name already in use
// - Turning an account off loses which models were shown, or breaks its chats
// - A removed account comes back during discovery, or takes its routes away from old chats
// - A removed login that returns with every model it had, instead of the chosen one
// - Sign-in that writes to another account's login
const readConfig = (f) => JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
const grokModel = (slug, extra) => ({ slug, displayName: slug, provider: 'grok', model: slug, discovered: true, ...extra });

test('test_command_accountAdd_createsAPrivateSeparateLogin', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const first = await f.run(['account', 'add', 'grok', ' Caffè & Work ']);
  assert.equal(first.status, 0, first.stderr);
  const [account] = readConfig(f).connections;

  assert.deepEqual(account, { id: 'grok-caffe-work', provider: 'grok', name: 'Caffè & Work', configDir: path.join(f.bridgeHome, 'accounts', 'grok-caffe-work') });
  assert.equal(fs.statSync(account.configDir).mode & 0o777, 0o700);
  assert.match(first.stdout, /codexbridge sign-in grok-caffe-work/);
});

test('test_command_accountAdd_neverReusesAnOldLoginDirectory', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  fs.mkdirSync(path.join(f.bridgeHome, 'accounts', 'grok-work'), { recursive: true });
  fs.writeFileSync(path.join(f.bridgeHome, 'accounts', 'grok-work', 'auth.json'), 'old login');

  const result = await f.run(['account', 'add', 'grok', 'Work']);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(readConfig(f).connections[0].id, 'grok-work-2');
});

for (const [name, args, message] of [
  ['usedName', ['grok', 'work'], /already uses the name/],
  ['providerName', ['grok', 'Grok'], /already uses the name/],
  ['emptyName', ['grok', ' '], /name/],
  ['singleAccountProvider', ['antigravity', 'Second'], /does not support more than one account/],
  ['apiAccountWithoutKey', ['openrouter', 'Router'], /standard input/],
  ['unknownProvider', ['acme', 'Work'], /codexbridge providers/],
]) test(`test_command_accountAdd_${name}_explainsAndChangesNothing`, async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [], connections: [{ id: 'grok-work', provider: 'grok', name: 'Work', configDir: '/accounts/work' }] });
  const before = fs.readFileSync(f.configFile, 'utf8');

  const result = await f.run(['account', 'add', ...args]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), before);
});

test('test_command_accountDisable_keepsEachModelsChoiceForLater', async (t) => {
  const f = fixture(t);
  const models = [grokModel('grok-4.7'), grokModel('grok-5', { discoveryHidden: true })];
  f.configure({ port: 18888, models });

  const off = await f.run(['account', 'disable', 'grok']);
  assert.equal(off.status, 0, off.stderr);
  assert.match((await f.run(['list'])).stdout, /grok-4\.7\tgrok\thidden/);
  const shown = await f.run(['show', 'grok-4.7']);
  assert.match(shown.stderr, /turned off/);
  const added = await f.run(['add', 'grok', 'grok-5'], { DISCOVERY_FIXTURE: twoGrokModels });
  assert.match(added.stderr, /turned off/);
  // Reinstalling must work even when the only provider was turned off on purpose.
  const discovered = await f.run(['add'], { DISCOVERY_FIXTURE: twoGrokModels });
  assert.equal(discovered.status, 0, discovered.stderr);
  assert.deepEqual(readConfig(f).models, models);

  const on = await f.run(['account', 'enable', 'grok']);
  assert.equal(on.status, 0, on.stderr);
  assert.deepEqual(readConfig(f).models, models);
  assert.deepEqual(readConfig(f).connections, []);
});

test('test_command_accountRemove_providerLogin_returnsOnlyWithTheChosenModel', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [grokModel('grok-4.7'), grokModel('grok-5-mini')] });

  const removed = await f.run(['account', 'remove', 'grok']);
  assert.equal(removed.status, 0, removed.stderr);
  const discovered = await f.run(['add'], { DISCOVERY_FIXTURE: twoGrokModels });
  assert.equal(discovered.status, 0, discovered.stderr);
  assert.doesNotMatch((await f.run(['list'])).stdout, /visible/);

  const added = await f.run(['add', 'grok', 'grok-5-mini', 'grok-5'], { DISCOVERY_FIXTURE: twoGrokModels });

  assert.equal(added.status, 0, added.stderr);
  assert.deepEqual((await f.run(['list'])).stdout.trim().split('\n').slice(1), ['grok-4.7\tgrok\thidden', 'grok-5-mini\tgrok\tvisible', 'grok-5\tgrok\tvisible']);
});

test('test_command_accountRemove_usedAccount_keepsARefusalForItsChats', async (t) => {
  const f = fixture(t);
  const account = { id: 'grok-work', provider: 'grok', name: 'Work', configDir: path.join(f.bridgeHome, 'accounts', 'grok-work') };
  f.configure({ port: 18888, models: [grokModel('work', { connection: 'grok-work' })], connections: [{ ...account, disabled: true }] });

  const result = await f.run(['account', 'remove', 'grok-work']);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readConfig(f).connections, [{ ...account, removed: true }]);
  assert.equal(readConfig(f).models.length, 1);
  for (const command of ['enable', 'disable', 'remove']) assert.match((await f.run(['account', command, 'grok-work'])).stderr, /No account/);
});

test('test_command_accountRemove_unusedAccount_keepsItsIdAndItsLogin', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'grok', 'Empty']);
  await f.run(['account', 'add', 'grok', 'Signed in']);
  const [empty, signedIn] = readConfig(f).connections;
  fs.writeFileSync(path.join(signedIn.configDir, 'auth.json'), 'login');

  for (const { id } of [empty, signedIn]) {
    const result = await f.run(['account', 'remove', id]);
    assert.equal(result.status, 0, result.stderr);
  }

  assert.deepEqual(readConfig(f).connections.map(({ id, removed }) => [id, removed]), [[empty.id, true], [signedIn.id, true]], 'a sign-in still open in Terminal knows them by their id');
  assert.equal(fs.existsSync(empty.configDir), false);
  assert.equal(fs.existsSync(path.join(signedIn.configDir, 'auth.json')), true, 'a login is never deleted for the user');
});

// Failure modes of API accounts:
// - A key in config.json, in the output, or in an error message
// - An account saved without its key, or a key left behind after its account is removed
// - An endpoint that is not https, or an address given where the provider has its own
// - A removed account's id given to a new account, whose chats and usage would then mix
// - An account removed without its key being deleted, or a key deleted while the account stays
// - A budget pause that only hides an account instead of stopping its turns
const apiKey = 'sk-test-0123456789abcdef';
const savedKey = (f, id) => readCredential(f.bridgeHome, connectionsFromConfig(readConfig(f)).find((connection) => connection.id === id));

test('test_command_accountAdd_apiAccount_keepsTheKeyOutOfConfigAndOutput', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const custom = await f.run(['account', 'add', 'custom', 'Lab', 'http://127.0.0.1:8080/v1/'], {}, undefined, `${apiKey}\n`);
  const router = await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);

  for (const result of [custom, router]) {
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, new RegExp(apiKey));
  }
  assert.deepEqual(readConfig(f).connections, [
    { id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl: 'http://127.0.0.1:8080/v1' },
    { id: 'openrouter-router', provider: 'openrouter', name: 'Router' },
  ]);
  assert.doesNotMatch(fs.readFileSync(f.configFile, 'utf8'), new RegExp(apiKey));
  assert.equal(savedKey(f, 'custom-lab'), apiKey);
  assert.equal(savedKey(f, 'openrouter-router'), apiKey);
});

for (const [name, args, input, message] of [
  ['emptyKey', ['custom', 'Lab', 'https://api.example.com/v1'], ' \n', /standard input/],
  ['keyWithSpaces', ['custom', 'Lab', 'https://api.example.com/v1'], `${apiKey} extra`, /without spaces/],
  ['insecureEndpoint', ['custom', 'Lab', 'http://api.example.com/v1'], apiKey, /https/],
  ['missingEndpoint', ['custom', 'Lab'], apiKey, /Give the Base URL/],
  ['endpointForOpenRouter', ['openrouter', 'Router', 'https://api.example.com/v1'], apiKey, /OpenRouter uses its own address/],
  ['endpointForNim', ['nim', 'Work', 'https://api.example.com/v1'], apiKey, /NVIDIA NIM uses its own address/],
  ['endpointForCli', ['grok', 'Work', 'https://api.example.com/v1'], apiKey, /Grok signs in with its CLI/],
]) test(`test_command_accountAdd_${name}_explainsAndSavesNothing`, async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  const before = fs.readFileSync(f.configFile, 'utf8');

  const result = await f.run(['account', 'add', ...args], {}, undefined, input);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
  assert.doesNotMatch(result.stdout + result.stderr, new RegExp(apiKey));
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(f.bridgeHome, 'credentials.json')), false);
});

test('test_command_accountAdd_nim_savesTheKeyForNvidiasAddress', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const result = await f.run(['account', 'add', 'nim', 'NVIDIA NIM'], {}, undefined, apiKey);

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readConfig(f).connections, [{ id: 'nim-nvidia-nim', provider: 'nim', name: 'NVIDIA NIM' }]);
  assert.equal(savedKey(f, 'nim-nvidia-nim'), apiKey);
});

test('test_command_accountAdd_apiAccountNamedLikeItsProvider_isAllowedOnce', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const first = await f.run(['account', 'add', 'openrouter', 'OpenRouter'], {}, undefined, apiKey);
  const second = await f.run(['account', 'add', 'openrouter', 'openrouter'], {}, undefined, apiKey);

  assert.equal(first.status, 0, first.stderr);
  assert.match(second.stderr, /already uses the name/);
  assert.deepEqual(readConfig(f).connections, [{ id: 'openrouter-openrouter', provider: 'openrouter', name: 'OpenRouter' }]);
});

test('test_command_accountKey_replacesOnlyAnApiAccountsKey', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);

  const replaced = await f.run(['account', 'key', 'openrouter-router'], {}, undefined, 'sk-test-replacement');
  const cli = await f.run(['account', 'key', 'grok'], {}, undefined, apiKey);
  const unknown = await f.run(['account', 'key', 'openrouter-other'], {}, undefined, apiKey);

  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(savedKey(f, 'openrouter-router'), 'sk-test-replacement');
  assert.match(cli.stderr, /does not use an API key/);
  assert.match(unknown.stderr, /No account/);
});

test('test_command_accountRemove_apiAccount_deletesItsKeyEvenWhenChatsKeepIt', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'custom', 'Lab', 'https://api.example.com/v1'], {}, undefined, apiKey);
  await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);
  const config = readConfig(f);
  fs.writeFileSync(f.configFile, JSON.stringify({ ...config, models: [{ slug: 'routed', displayName: 'Routed', provider: 'openrouter', connection: 'openrouter-router', model: 'vendor/model' }] }));

  for (const id of ['custom-lab', 'openrouter-router']) {
    const result = await f.run(['account', 'remove', id]);
    assert.equal(result.status, 0, result.stderr);
  }

  assert.deepEqual(readConfig(f).connections, [
    { id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl: 'https://api.example.com/v1', removed: true },
    { id: 'openrouter-router', provider: 'openrouter', name: 'Router', removed: true },
  ]);
  assert.doesNotMatch(fs.readFileSync(path.join(f.bridgeHome, 'credentials.json'), 'utf8'), new RegExp(apiKey));
});

test('test_command_accountAdd_afterRemovingAnApiAccount_neverReusesItsId', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'custom', 'Lab', 'https://api.example.com/v1'], {}, undefined, apiKey);
  await f.run(['account', 'remove', 'custom-lab']);

  const again = await f.run(['account', 'add', 'custom', 'Lab', 'https://api.other.example/v1'], {}, undefined, apiKey);

  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /^Account ID: custom-lab-2$/m);
  assert.deepEqual(readConfig(f).connections.map(({ id, removed }) => ({ id, removed })), [
    { id: 'custom-lab', removed: true },
    { id: 'custom-lab-2', removed: undefined },
  ]);
  assert.equal(savedKey(f, 'custom-lab-2'), apiKey);
});

test('test_command_accountRemove_keyThatCannotBeDeleted_removesTheAccountAndSaysSo', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);
  const credentials = path.join(f.bridgeHome, 'credentials.json');
  fs.chmodSync(credentials, 0o000); // The fixture's folder is removed with it.

  const result = await f.run(['account', 'remove', 'openrouter-router']);
  fs.chmodSync(credentials, 0o600);
  const retried = await f.run(['account', 'remove', 'openrouter-router']);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Removed Router, but its API key could not be deleted from credentials\.json/);
  assert.deepEqual(readConfig(f).connections, [{ id: 'openrouter-router', provider: 'openrouter', name: 'Router', removed: true }]);
  assert.equal(retried.status, 0, retried.stderr);
  assert.doesNotMatch(fs.readFileSync(credentials, 'utf8'), new RegExp(apiKey));
});

test('test_command_accountDisable_afterAPause_keepsItPaused', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);
  await f.run(['account', 'pause', 'openrouter-router']);

  const disabled = await f.run(['account', 'disable', 'openrouter-router']);

  assert.equal(disabled.status, 0, disabled.stderr);
  assert.deepEqual(readConfig(f).connections, [{ id: 'openrouter-router', provider: 'openrouter', name: 'Router', disabled: true, paused: true }]);
});

test('test_command_accountPausePaid_pausesEveryPaidAccountAtOnce', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);
  await f.run(['account', 'add', 'custom', 'Lab', 'https://api.example.com/v1'], {}, undefined, apiKey);
  await f.run(['account', 'add', 'nim', 'NVIDIA NIM'], {}, undefined, apiKey);
  await f.run(['account', 'disable', 'custom-lab']);

  const paused = await f.run(['account', 'pause-paid']);
  const again = await f.run(['account', 'pause-paid']);

  assert.equal(paused.status, 0, paused.stderr);
  assert.equal(again.status, 0, again.stderr);
  assert.deepEqual(Object.fromEntries(readConfig(f).connections.map(({ id, disabled, paused: isPaused }) => [id, { disabled, paused: isPaused }])), {
    'openrouter-router': { disabled: true, paused: true },
    'custom-lab': { disabled: true, paused: true },
    'nim-nvidia-nim': { disabled: undefined, paused: undefined },
  });
});

test('test_command_accountPause_stopsAnAccountUntilItIsTurnedOnAgain', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);

  const paused = await f.run(['account', 'pause', 'openrouter-router']);
  const pausedEntry = readConfig(f).connections[0];
  const resumed = await f.run(['account', 'enable', 'openrouter-router']);

  assert.equal(paused.status, 0, paused.stderr);
  assert.match(paused.stdout, /Paused Router/);
  assert.deepEqual(pausedEntry, { id: 'openrouter-router', provider: 'openrouter', name: 'Router', disabled: true, paused: true });
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.deepEqual(readConfig(f).connections, [{ id: 'openrouter-router', provider: 'openrouter', name: 'Router' }]);
});

test('test_command_signIn_usesOnlyTheChosenLogin', async (t) => {
  const f = fixture(t);
  const record = path.join(f.directory, 'sign-in.jsonl');
  const work = path.join(f.directory, 'work-grok');
  f.configure({ port: 18888, models: [], connections: [{ id: 'grok-work', provider: 'grok', name: 'Work', configDir: work }] });
  const env = { DISCOVERY_FIXTURE: JSON.stringify({ record }), GROK_HOME: '', XAI_API_KEY: 'private' };

  for (const account of ['grok-work', 'grok']) assert.equal((await f.run(['sign-in', account], env)).status, 0);
  const missing = await f.run(['sign-in', 'claude'], env);
  const unknown = await f.run(['sign-in', 'grok-other'], env);

  const launches = fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(launches.map(({ args, account, apiKey }) => [args, account, apiKey]), [[['login'], work, false], [['login'], undefined, false]]);
  assert.match(missing.stderr, /not found/);
  assert.match(unknown.stderr, /No account/);
});

test('test_command_signIn_removedProviderLogin_signsInAgainButNotARemovedAccount', async (t) => {
  const f = fixture(t);
  const record = path.join(f.directory, 'sign-in.jsonl');
  const work = path.join(f.bridgeHome, 'accounts', 'grok-work');
  f.configure({ port: 18888, models: [grokModel('grok-4.7'), grokModel('work', { connection: 'grok-work' })], connections: [{ id: 'grok-work', provider: 'grok', name: 'Work', configDir: work }] });
  for (const account of ['grok', 'grok-work']) assert.equal((await f.run(['account', 'remove', account])).status, 0);
  const env = { DISCOVERY_FIXTURE: JSON.stringify({ record }), GROK_HOME: '', XAI_API_KEY: 'private' };

  const login = await f.run(['sign-in', 'grok'], env);
  const account = await f.run(['sign-in', 'grok-work'], env);

  assert.equal(login.status, 0, login.stderr);
  const launches = fs.readFileSync(record, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(launches.map(({ args, account: directory }) => [args, directory]), [[['login'], undefined]]);
  assert.match(account.stderr, /No account/);
  assert.deepEqual(readConfig(f).connections.map(({ id, removed }) => [id, removed]), [['grok', true], ['grok-work', true]]);
  assert.match((await f.run(['list'])).stdout, /grok-4\.7\tgrok\thidden/);
});

test('test_command_signIn_apiAccount_pointsToItsKey', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'openrouter', 'Router'], {}, undefined, apiKey);

  const result = await f.run(['sign-in', 'openrouter-router']);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Router uses an API key, not a sign-in\. Replace its key in Codex Bridge, or with codexbridge account key openrouter-router\./);
  assert.doesNotMatch(result.stderr, /toUpperCase/);
});

test('test_command_locate_savesOnlyASupportedExecutable', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  const before = fs.readFileSync(f.configFile, 'utf8');
  const other = path.join(f.bin, 'other');
  const plain = path.join(f.directory, 'claude');
  fs.writeFileSync(other, '', { mode: 0o755 });
  fs.writeFileSync(plain, '', { mode: 0o644 });

  for (const [file, message] of [[other, /named claude, grok, agy, copilot, .*droid.*, or devin/], [plain, /cannot be run/], ['grok', /complete path/]]) {
    const refused = await f.run(['locate', file]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, message);
  }
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), before);

  const saved = await f.run(['locate', path.join(f.bin, 'grok')]);
  assert.equal(saved.status, 0, saved.stderr);
  assert.equal(readConfig(f).grokPath, path.join(f.bin, 'grok'));
});

test('test_command_accountAdd_azure_savesItsAddressAndDeployments', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const added = await f.run(['account', 'add', 'azure', 'Work', 'lab.openai.azure.com', '--models', 'gpt-main, gpt-small,gpt-main'], {}, undefined, 'azure-test-key');
  assert.equal(added.status, 0, added.stderr);
  assert.deepEqual(readConfig(f).connections, [{ id: 'azure-work', provider: 'azure', name: 'Work', models: ['gpt-main', 'gpt-small'], baseUrl: 'https://lab.openai.azure.com/openai/v1' }]);

  // Named models are added without a request: nothing answers at that address here.
  const model = await f.run(['add', 'azure-work', 'gpt-main']);
  assert.equal(model.status, 0, model.stderr);
  assert.deepEqual(readConfig(f).models.map(({ slug, model }) => [slug, model]), [['azure-work--gpt-main', 'gpt-main']]);

  const changed = await f.run(['account', 'models', 'azure-work', 'gpt-next']);
  assert.equal(changed.status, 0, changed.stderr);
  assert.deepEqual(readConfig(f).connections[0].models, ['gpt-next']);
  assert.equal(readConfig(f).models.length, 1, 'existing chats keep their route');
});

test('test_command_accountAdd_providerWithSeveralAddresses_takesOnlyItsOwn', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const china = await f.run(['account', 'add', 'moonshot', 'Kimi', 'https://api.moonshot.cn/v1'], {}, undefined, 'sk-test-key');
  const other = await f.run(['account', 'add', 'moonshot', 'Other', 'https://api.example.com/v1'], {}, undefined, 'sk-test-key');

  assert.equal(china.status, 0, china.stderr);
  assert.match(other.stderr, /one of its own addresses/);
  assert.deepEqual(readConfig(f).connections.map(({ id, baseUrl }) => [id, baseUrl]), [['moonshot-kimi', 'https://api.moonshot.cn/v1']]);
});

for (const [name, args, message] of [
  ['azureWithoutDeployments', ['azure', 'Work', 'lab.openai.azure.com'], /Name the Deployments/],
  ['modelsWithoutNames', ['azure', 'Work', 'lab.openai.azure.com', '--models'], /--models name,name/],
  ['bedrockWithoutRegion', ['bedrock', 'Work', '--models', 'x'], /Give the Region/],
  ['modelsForAListedProvider', ['deepseek', 'Work', '--models', 'x'], /does not take --models/],
  ['addressOfAFixedProvider', ['deepseek', 'Work', 'https://example.com/v1'], /uses its own address/],
]) test(`test_command_accountAdd_${name}_explainsAndSavesNothing`, async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const result = await f.run(['account', 'add', ...args], {}, undefined, 'sk-test-key');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
  assert.equal(readConfig(f).connections, undefined);
});

test('test_command_providers_listsWhatEachOneNeeds', async (t) => {
  const f = fixture(t);

  const { stdout } = await f.run(['providers']);

  assert.match(stdout, /^claude\tClaude Code\tits own sign-in, or an API key$/m);
  assert.match(stdout, /^azure\tAzure OpenAI\tAPI key, endpoint, deployments$/m);
  assert.match(stdout, /^\tChina\thttps:\/\/api\.moonshot\.cn\/v1$/m);
});

test('test_command_accountAdd_claudeWithAnApiKey_keepsItsOwnDirectoryAndKey', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const added = await f.run(['account', 'add', 'claude', 'Claude API', '--api-key'], {}, undefined, apiKey);
  const replaced = await f.run(['account', 'key', 'claude-claude-api'], {}, undefined, 'sk-test-replacement');
  const signIn = await f.run(['sign-in', 'claude-claude-api']);

  assert.equal(added.status, 0, added.stderr);
  assert.match(added.stdout, /^Account ID: claude-claude-api$/m);
  assert.doesNotMatch(added.stdout, /sign-in/);
  const [entry] = readConfig(f).connections;
  assert.deepEqual(entry, { id: 'claude-claude-api', provider: 'claude', name: 'Claude API', auth: 'apiKey', configDir: path.join(f.bridgeHome, 'accounts', 'claude-claude-api') });
  assert.equal(fs.statSync(entry.configDir).mode & 0o777, 0o700);
  assert.equal(replaced.status, 0, replaced.stderr);
  assert.equal(savedKey(f, entry.id), 'sk-test-replacement');
  assert.match(signIn.stderr, /Claude API uses an API key, not a sign-in/);
  assert.doesNotMatch(fs.readFileSync(f.configFile, 'utf8') + added.stdout + added.stderr, new RegExp(apiKey));
});

test('test_command_accountRemove_claudeWithAnApiKey_deletesTheKeyAndKeepsItsId', async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });
  await f.run(['account', 'add', 'claude', 'Claude API', '--api-key'], {}, undefined, apiKey);

  const removed = await f.run(['account', 'remove', 'claude-claude-api']);
  const again = await f.run(['account', 'remove', 'claude-claude-api']);

  assert.equal(removed.status, 0, removed.stderr);
  assert.match(removed.stdout, /API key was deleted/);
  assert.match(again.stdout, /already removed/);
  assert.deepEqual(readConfig(f).connections.map(({ id, removed: isRemoved }) => [id, isRemoved]), [['claude-claude-api', true]]);
  assert.doesNotMatch(fs.readFileSync(path.join(f.bridgeHome, 'credentials.json'), 'utf8'), new RegExp(apiKey));
});

for (const [name, args, message] of [
  ['toolWithoutKeys', ['grok', 'Work', '--api-key'], /Grok does not take an API key/],
  ['apiProvider', ['openrouter', 'Router', '--api-key'], /Leave out --api-key/],
]) test(`test_command_accountAdd_apiKeyFlagFor_${name}_explainsAndSavesNothing`, async (t) => {
  const f = fixture(t);
  f.configure({ port: 18888, models: [] });

  const result = await f.run(['account', 'add', ...args], {}, undefined, apiKey);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, message);
  assert.equal(readConfig(f).connections, undefined);
  assert.equal(fs.existsSync(path.join(f.bridgeHome, 'credentials.json')), false);
});
