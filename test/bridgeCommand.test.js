import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "ccb command's test "));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const scripts = path.join(directory, 'scripts');
  const source = path.join(directory, 'src');
  const bin = path.join(directory, 'bin');
  const bridgeHome = path.join(directory, 'bridge');
  for (const folder of [scripts, source, bin]) fs.mkdirSync(folder);
  fs.writeFileSync(path.join(directory, 'package.json'), '{"type":"module"}');
  for (const name of ['codexbridge.js', 'node-runtime.js', 'discover-models.js', 'config-lock.js']) fs.copyFileSync(new URL(`../scripts/${name}`, import.meta.url), path.join(scripts, name));
  for (const name of ['connections.js', 'modelConfig.js', 'models.json', 'providerPrivacy.js', 'providerRegistry.js']) fs.copyFileSync(new URL(`../src/${name}`, import.meta.url), path.join(source, name));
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
  const run = (args, extra = {}, executable = process.execPath) => new Promise((resolve, reject) => {
    const child = spawn(executable, executable === process.execPath ? [path.join(scripts, 'codexbridge.js'), ...args] : args, { env: { ...env, ...extra }, cwd: os.tmpdir(), stdio: ['ignore', 'pipe', 'pipe'] });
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
