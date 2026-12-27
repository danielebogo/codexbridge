import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import childProcess, { execFile, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { discoverProvider, prepareInstallation } from '../scripts/discover-models.js';
import { withConfigLock } from '../scripts/config-lock.js';
import { claudeEntries } from '../src/catalog.js';
import { modelRoutesFromConfig } from '../src/modelConfig.js';

const run = promisify(execFile);
const command = fileURLToPath(new URL('../scripts/codexbridge.js', import.meta.url));

function fixture(t, providers = ['claude', 'grok'], data = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-discovery-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  fs.writeFileSync(path.join(directory, 'package.json'), '{"type":"module"}');
  const bin = path.join(directory, 'bin');
  fs.mkdirSync(bin);
  for (const provider of providers) fs.writeFileSync(path.join(bin, provider), `#!${process.execPath}\n${fs.readFileSync(new URL('./fixtures/discovery-cli.js', import.meta.url), 'utf8')}`, { mode: 0o755 });
  const configFile = path.join(directory, 'config.json');
  const record = path.join(directory, 'calls.jsonl');
  const options = { home: directory, env: { PATH: bin, DISCOVERY_FIXTURE: JSON.stringify({ ...data, record }), XAI_API_KEY: 'must-be-removed' }, timeoutMs: 5000 };
  const cli = (...args) => run(process.execPath, [command, ...args], {
    env: { ...options.env, HOME: directory, CODEX_CLAUDE_BRIDGE_HOME: directory },
  });
  // Replaces what the provider CLIs launched from now on answer.
  const configure = (next) => { options.env.DISCOVERY_FIXTURE = JSON.stringify({ ...next, record }); };
  // Discovers and publishes models as codexbridge add or the installer does.
  const publish = (publisher) => (publisher === 'add'
    ? cli('add')
    : run(process.execPath, [fileURLToPath(new URL('../scripts/discover-models.js', import.meta.url)), configFile, '18787', directory], { env: { ...options.env, HOME: directory } }));
  return { directory, bin, configFile, record, options, cli, configure, publish, prepare: () => prepareInstallation(configFile, 18787, options) };
}

// Failure modes: interactive login, ambient API credentials, duplicate variants,
// incompatible catalogs, model retirement during a transient Google failure.
test('test_discovery_agy_groupsOnlyAvailableGeminiEffortsWithoutCredentialsOrPrompts', async (t) => {
  const f = fixture(t, ['agy']);
  const catalog = [
    'Fetching available models...',
    'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-xhigh\tGemini 4 Hydrogen (XHigh)',
    'gemini-4-hydrogen-medium\tGemini 4 Hydrogen (Medium)',
    'gemini-4-hydrogen-low\tGemini 4 Hydrogen (Low)',
    'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)',
    'claude-opus-high\tClaude Opus (High)',
    'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)',
  ].join('\r\n');
  fs.writeFileSync(path.join(f.bin, 'agy.json'), JSON.stringify({ catalog, record: f.record }));
  Object.assign(f.options.env, { GOOGLE_API_KEY: 'ignored', GEMINI_API_KEY: 'ignored', AGY_TOKEN: 'ignored', GOOGLE_APPLICATION_CREDENTIALS: 'ignored' });

  const { config } = await f.prepare();

  const calls = fs.readFileSync(f.record, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(calls.map((call) => call.args), [['login', '--status'], ['models']]);
  assert.ok(calls.every((call) => !call.env.some((key) => /GOOGLE|API_KEY|AGY|DISCOVERY_FIXTURE/.test(key))));
  assert.equal(config.agyPath, path.join(f.bin, 'agy'));
  assert.deepEqual(config.models.map((m) => [m.provider, m.slug, m.model, m.displayName, m.reasoningEfforts]), [
    ['antigravity', 'gemini-4-hydrogen', 'gemini-4-hydrogen', 'Gemini 4 Hydrogen', ['low', 'medium', 'high', 'xhigh']],
    ['antigravity', 'gemini-4-carbon', 'gemini-4-carbon', 'Gemini 4 Carbon', ['medium']],
  ]);
  const entries = claudeEntries(config, { contextWindow: () => null });
  assert.deepEqual(entries[1].supported_reasoning_levels.map((level) => level.effort), ['medium']);
  assert.equal(entries[1].default_reasoning_level, 'medium');
  assert.deepEqual(entries[0].service_tiers, []);
  assert.equal(modelRoutesFromConfig(config, { CODEX_CLAUDE_BRIDGE_AGY: '/custom/agy' }).agyPath, '/custom/agy');
});

test('test_discovery_agyLoggedOut_skipsCatalogWithoutHidingKnownModels', async (t) => {
  const f = fixture(t, ['agy', 'grok']);
  const { config } = await f.prepare();
  fs.writeFileSync(f.configFile, JSON.stringify(config));
  fs.writeFileSync(path.join(f.bin, 'agy.json'), JSON.stringify({ loggedIn: false, record: f.record }));

  const result = await f.prepare();

  const calls = fs.readFileSync(f.record, 'utf8').trim().split('\n').map(JSON.parse).filter((call) => !call.provider);
  assert.deepEqual(calls.map((call) => call.args), [['login', '--status']]);
  assert.match(result.warnings.join(' '), /Google Antigravity.*agy login/);
  assert.doesNotMatch(result.warnings.join(' '), /private-account/);
  assert.deepEqual(result.config.models, config.models);
});

test('test_discovery_agyIncompatibleCatalog_doesNotPublishPartialResults', async (t) => {
  const f = fixture(t, ['agy']);
  const catalog = 'gemini-4-carbon-medium\tGemini 4 Carbon (Medium)\ngemini-4-hydrogen-high';
  fs.writeFileSync(path.join(f.bin, 'agy.json'), JSON.stringify({ catalog }));

  await assert.rejects(f.prepare(), /invalid Gemini catalog/);

  assert.equal(fs.existsSync(f.configFile), false);
});

test('test_discovery_agyWithoutSelectableGemini_doesNotInventRoutes', async (t) => {
  const f = fixture(t, ['agy']);
  const catalog = 'claude-opus-high\tClaude Opus (High)\ngemini-4-carbon-max\tGemini 4 Carbon (Max)\n';
  fs.writeFileSync(path.join(f.bin, 'agy.json'), JSON.stringify({ catalog }));

  await assert.rejects(f.prepare(), /no selectable Gemini models/);

  assert.equal(fs.existsSync(f.configFile), false);
});

test('test_catalogs_agyInLocalBin_reportsOneGeminiWithoutInstalling', async (t) => {
  const f = fixture(t, ['agy']);
  const bin = path.join(f.directory, '.local/bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.renameSync(path.join(f.bin, 'agy'), path.join(bin, 'agy'));

  const { stdout } = await run(process.execPath, [fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'catalogs'], { env: { HOME: f.directory, PATH: f.bin } });

  assert.deepEqual(JSON.parse(stdout).catalogs, [{ provider: 'antigravity', models: [{ model: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] }]);
  assert.equal(fs.existsSync(path.join(f.directory, '.codex-claude-bridge')), false);
});

test('test_add_agyOverride_updatesSavedPathAndRestoresOnlyRediscoveredModels', async (t) => {
  const f = fixture(t, ['agy']);
  f.options.env.CODEX_CLAUDE_BRIDGE_AGY = path.join(f.bin, 'agy');
  f.options.env.PATH = '';
  fs.writeFileSync(f.configFile, '{"models":[]}');
  await f.cli('add');
  await f.cli('remove', 'antigravity');
  const removed = JSON.parse(fs.readFileSync(f.configFile));
  delete f.options.env.CODEX_CLAUDE_BRIDGE_AGY;

  await f.cli('add');

  assert.equal(removed.models[0].discoveryHidden, true);
  assert.equal(removed.agyPath, path.join(f.bin, 'agy'));
  assert.match((await f.cli('list')).stdout, /gemini-4-hydrogen\tantigravity\tvisible/);
});

test('test_catalog_manualGeminiRoute_neverGuessesEffortLevels', () => {
  const route = { provider: 'antigravity', slug: 'my-gemini', model: 'gemini-4-carbon', displayName: 'My Gemini' };

  const [entry] = claudeEntries({ models: [route] }, { contextWindow: () => null });

  assert.deepEqual(entry.supported_reasoning_levels, []);
  assert.equal(entry.default_reasoning_level, 'none');
  assert.throws(() => modelRoutesFromConfig({ models: [{ ...route, reasoningEfforts: ['max'] }] }, {}), /effort/i);
});

test('test_discovery_bothProviders_returnsPinnedModelsAndNativeCapabilitiesWithoutPrompts', async (t) => {
  const f = fixture(t);

  const result = await f.prepare();

  assert.equal(result.config.claudePath, path.join(f.bin, 'claude'));
  assert.equal(result.config.grokPath, path.join(f.bin, 'grok'));
  assert.equal(result.config.models.find((m) => m.slug === 'claude-opus-5-5').model, 'claude-opus-5-5');
  const grok = result.config.models.find((m) => m.slug === 'grok-4.7');
  assert.deepEqual(grok.reasoningEfforts, ['low', 'high']);
  assert.equal(grok.contextWindow, 256000);
  assert.equal(fs.existsSync(f.configFile), false, 'prepare does not change installed configuration');
  const calls = fs.readFileSync(f.record, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.some((call) => call.args.includes('session/prompt')), false);
  assert.equal(calls.filter((call) => call.provider === 'grok').some((call) => call.apiKey), false);
  assert.equal(calls.every((call) => call.cwd !== process.cwd()), true);
});

for (const provider of ['claude', 'grok']) test(`test_discovery_${provider}Only_doesNotRequireOtherProvider`, async (t) => {
  const f = fixture(t, [provider]);

  const result = await f.prepare();

  const visible = result.config.models.filter((m) => !m.hidden && !m.discoveryHidden);
  assert.ok(visible.length);
  assert.equal(visible.every((m) => (m.provider ?? 'claude') === provider), true);
});

test('test_discovery_noProviders_failsBeforeChangingConfiguration', async (t) => {
  const f = fixture(t, []);

  await assert.rejects(f.prepare(), /Claude Code|Grok/);

  assert.equal(fs.existsSync(f.configFile), false);
});

test('test_discovery_noProvidersWhileInstalling_preparesNoModels', async (t) => {
  const f = fixture(t, []);

  const result = await prepareInstallation(f.configFile, 18787, { ...f.options, installing: true });

  assert.deepEqual(result.config.models, []);
  assert.deepEqual(result.providers, []);
  assert.match(result.warnings.join(' '), /Claude Code CLI not found/);
});

for (const data of [{ loggedIn: false }, { fail: true }, { malformed: true }, { models: [] }, { models: 'invalid' }, { models: [{}] }, { flood: true }, { hang: true }]) {
  test(`test_discovery_grokFailure_${Object.keys(data)[0]}_isBoundedAndPrivate`, async (t) => {
    const f = fixture(t, ['grok'], { grok: data });

    await assert.rejects(discoverProvider('grok', path.join(f.bin, 'grok'), { ...f.options, timeoutMs: data.hang ? 100 : 5000 }), (error) => {
      assert.doesNotMatch(error.message, /private-token|must-be-removed/);
      assert.match(error.message, /Grok/);
      return true;
    });
  });
}

for (const failed of ['claude', 'grok']) test(`test_discovery_${failed}Unavailable_installsOtherProviderAndReportsLogin`, async (t) => {
  const f = fixture(t, ['claude', 'grok'], { [failed]: { loggedIn: false } });

  const result = await f.prepare();

  assert.ok(result.warnings.some((warning) => warning.includes(failed === 'claude' ? 'Claude' : 'Grok')));
  assert.ok(result.config.models.filter((m) => !m.hidden && !m.discoveryHidden).every((m) => (m.provider ?? 'claude') !== failed));
});

test('test_discovery_reinstall_preservesManualModelsSettingsAndHiddenHistoricalRoutes', async (t) => {
  const f = fixture(t);
  const manual = { slug: 'my-opus', displayName: 'My Opus', claudeModel: 'claude-opus-5-5', hidden: true, priority: 42, defaultEffort: 'max' };
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [manual], extraSystemPrompt: 'keep', hiddenModels: ['gpt-old'], grokPath: path.join(f.bin, 'grok') }));

  const first = await f.prepare();
  fs.writeFileSync(f.configFile, JSON.stringify(first.config));
  const second = await f.prepare();

  assert.deepEqual(second.config.models.find((m) => m.slug === 'my-opus'), manual);
  assert.equal(second.config.models.some((m) => m.slug === 'claude-opus-5-5'), false);
  assert.equal(second.config.extraSystemPrompt, 'keep');
  assert.deepEqual(second.config.hiddenModels, ['gpt-old']);
  assert.deepEqual(second.config, first.config);
});

test('test_discovery_refresh_hidesRemovedAutomaticModelsButKeepsManualVisibility', async (t) => {
  const f = fixture(t, ['grok']);
  const first = await f.prepare();
  first.config.models.push({ slug: 'manual', displayName: 'Manual', provider: 'grok', model: 'grok-custom' });
  fs.writeFileSync(f.configFile, JSON.stringify(first.config));
  f.options.env.DISCOVERY_FIXTURE = JSON.stringify({ grok: { models: [{ modelId: 'grok-new', name: 'Grok New' }] } });

  const second = await f.prepare();

  assert.equal(second.config.models.find((m) => m.slug === 'grok-4.7').discoveryHidden, true);
  assert.equal(second.config.models.find((m) => m.slug === 'manual').discoveryHidden, undefined);
  fs.writeFileSync(f.configFile, JSON.stringify(second.config));
  f.options.env.DISCOVERY_FIXTURE = JSON.stringify({});
  const third = await f.prepare();
  assert.equal(third.config.models.find((m) => m.slug === 'grok-4.7').discoveryHidden, undefined);
});

test('test_discovery_existingDefaultCatalog_retainsRetiredHiddenRouteOnGrokOnlyMigration', async (t) => {
  const f = fixture(t, ['grok']);
  fs.writeFileSync(f.configFile, JSON.stringify({ logLevel: 'debug' }));

  const result = await f.prepare();

  assert.equal(result.config.models.find((m) => m.slug === 'claude-fable-5-1').hidden, true);
  assert.equal(result.config.models.find((m) => m.slug === 'claude-opus-5-5').discoveryHidden, true);
});

for (const original of ['not-json', '[]', '{"models":{}}', '{"models":[{"slug":"bad"}]}']) test('test_discovery_invalidConfiguration_failsWithoutWriting', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.configFile, original);

  await assert.rejects(f.prepare(), /config|model/i);

  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
  assert.equal(fs.existsSync(f.record), false);
});

test('test_discovery_slugCollision_neverReassignsManualRoute', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [{ slug: 'grok-4.7', displayName: 'Manual Claude', model: 'claude-manual' }] }));

  await assert.rejects(f.prepare(), /collision/i);
});

test('test_catalog_discoveredCapabilitiesAndRetirement_areAdvertisedAccurately', () => {
  const entries = claudeEntries({ models: [{ slug: 'grok-4.5', provider: 'grok', displayName: 'Grok 4.5', reasoningEfforts: ['low', 'medium', 'high'], contextWindow: 256000, discoveryHidden: true }] }, { contextWindow: () => null });

  assert.deepEqual(entries[0].supported_reasoning_levels.map((level) => level.effort), ['low', 'medium', 'high']);
  assert.equal(entries[0].visibility, 'hide');
});

test('test_discovery_claudeAliasWithoutResolvedModel_requestsCLIUpdateInsteadOfMutableRoute', async (t) => {
  const f = fixture(t, ['claude'], { claude: { models: [{ value: 'opus', displayName: 'Opus' }] } });

  await assert.rejects(f.prepare(), /update/i);
});

test('test_catalog_modelWithoutEffort_hasNoReasoningChoices', () => {
  const entries = claudeEntries({ models: [{ slug: 'claude-fast', displayName: 'Fast', reasoningEfforts: [] }], defaultContextWindow: 200000 }, { contextWindow: () => null });

  assert.deepEqual(entries[0].supported_reasoning_levels, []);
  assert.equal(entries[0].default_reasoning_level, 'none');
});

test('test_discovery_shellOnlyClaudeCredentials_doNotAdvertiseAnUnauthenticatedService', async (t) => {
  const f = fixture(t, ['claude'], { claude: { shellOnly: true } });
  Object.assign(f.options.env, { ANTHROPIC_API_KEY: 'private-key', CLAUDE_CODE_OAUTH_TOKEN: 'private-token', CLAUDE_CONFIG_DIR: '/shell-only-login' });

  await assert.rejects(f.prepare(), /login|log.*in/);

  assert.equal(fs.existsSync(f.configFile), false);
});

test('test_discovery_persistedClaudeLogin_ignoresShellOnlyOverrides', async (t) => {
  const f = fixture(t, ['claude']);
  Object.assign(f.options.env, { ANTHROPIC_API_KEY: 'private-key', ANTHROPIC_BASE_URL: 'https://shell-only.invalid', CLAUDE_CODE_OAUTH_TOKEN: 'private-token', CLAUDE_CODE_USE_BEDROCK: '1', CLAUDE_CONFIG_DIR: '/shell-only-login' });

  const result = await f.prepare();

  assert.ok(result.providers.some((provider) => provider.provider === 'claude'));
  const calls = fs.readFileSync(f.record, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(calls.some((call) => call.hasClaudeOverrides), false);
});


const grok = { slug: 'grok-4.7', displayName: 'Grok 4.7', provider: 'grok', model: 'grok-4.7', discovered: true };
const retired = { ...grok, slug: 'grok-4.6', model: 'grok-4.6' };
const claude = { slug: 'claude-opus', displayName: 'Claude Opus', claudeModel: 'claude-opus', hidden: true };
const manual = { ...grok, slug: 'my-grok', discovered: false, priority: 10 };

test('test_list_configuredModels_displaysCopyableSlugsAndPickerVisibilityWithoutChangingConfig', async (t) => {
  const f = fixture(t);
  const original = JSON.stringify({ models: [grok, claude, { ...retired, discoveryHidden: true }] });
  fs.writeFileSync(f.configFile, original);

  const { stdout } = await f.cli('list');

  assert.match(stdout, /^grok-4\.7\s+grok\s+visible$/m);
  assert.match(stdout, /^grok-4\.6\s+grok\s+hidden$/m);
  assert.match(stdout, /^claude-opus\s+claude\s+hidden$/m);
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
  assert.equal(fs.existsSync(f.record), false);
});

test('test_remove_modelSlug_hidesOnlySelectedModelAndPreservesItsRoute', async (t) => {
  const f = fixture(t);
  const config = { models: [grok, retired, claude], extraSystemPrompt: 'keep' };
  fs.writeFileSync(f.configFile, JSON.stringify(config));

  await f.cli('remove', 'grok-4.7');

  const saved = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  assert.deepEqual(saved, { ...config, models: [{ ...grok, discoveryHidden: true }, retired, claude] });
  const entries = claudeEntries(saved, { contextWindow: () => null });
  assert.equal(entries.find((entry) => entry.slug === grok.slug).visibility, 'hide');
  assert.ok(entries.find((entry) => entry.slug === grok.slug).supported_in_api);
  assert.equal(fs.existsSync(f.record), false);
});

test('test_remove_provider_addRestoresRediscoveredRoutesAndPreservesExplicitVisibility', async (t) => {
  const f = fixture(t, ['grok']);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok, retired, claude, manual] }));

  await f.cli('remove', 'grok');
  const removed = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  assert.deepEqual(removed.models, [{ ...grok, discoveryHidden: true }, { ...retired, discoveryHidden: true }, claude, { ...manual, discoveryHidden: true }]);
  assert.equal(fs.existsSync(f.record), false);
  await f.cli('add');

  const restored = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  assert.deepEqual(restored.models.find((model) => model.slug === manual.slug), manual);
  assert.deepEqual(restored.models.find((model) => model.slug === claude.slug), claude);
  assert.equal(restored.models.find((model) => model.slug === grok.slug).discoveryHidden, undefined);
  assert.equal(restored.models.find((model) => model.slug === retired.slug).discoveryHidden, true);
});

test('test_remove_unknownName_failsWithoutModifyingConfig', async (t) => {
  const f = fixture(t);
  const original = JSON.stringify({ models: [grok] });
  fs.writeFileSync(f.configFile, original);

  await assert.rejects(f.cli('remove', 'unknown'), /codexbridge list/);

  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
  assert.equal(fs.existsSync(f.record), false);
});

test('test_show_modelID_restoresOnlyThatModelWithoutRunningProviders', async (t) => {
  const f = fixture(t);
  const config = { models: [{ ...grok, discoveryHidden: true }, { ...retired, discoveryHidden: true }, claude], extraSystemPrompt: 'keep' };
  fs.writeFileSync(f.configFile, JSON.stringify(config));

  await f.cli('show', grok.slug);

  const saved = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
  assert.deepEqual(saved, { ...config, models: [grok, config.models[1], claude] });
  assert.equal(fs.existsSync(f.record), false);
});

test('test_show_explicitlyHiddenModel_showsIt', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [{ ...grok, hidden: true, discoveryHidden: true }] }));

  await f.cli('show', grok.slug);

  assert.deepEqual(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models, [grok]);
});

test('test_show_visibleModel_leavesConfigUntouched', async (t) => {
  const f = fixture(t);
  const original = JSON.stringify({ models: [grok] });
  fs.writeFileSync(f.configFile, original);

  await f.cli('show', grok.slug);

  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
});

for (const name of ['unknown', 'grok']) test(`test_show_${name}_isNotAModelIDAndFailsWithoutModifyingConfig`, async (t) => {
  const f = fixture(t);
  const original = JSON.stringify({ models: [{ ...grok, discoveryHidden: true }] });
  fs.writeFileSync(f.configFile, original);

  await assert.rejects(f.cli('show', name), /No configured model named/);

  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
});

// Failure modes:
// - A manual model ID that is also a provider's name
// - A change published from a configuration read before another command's change
// - A command that dies while it holds the configuration
// - A catalog published after another command selected a different provider executable
// - A model revived by a catalog read before another command found it retired
// - A discovery that other commands overtake every time
test('test_hide_modelNamedLikeItsProvider_hidesOnlyThatModelAndShowRestoresIt', async (t) => {
  const f = fixture(t);
  const alias = { ...manual, slug: 'grok' };
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok, alias] }));

  await f.cli('hide', 'grok');
  const hidden = JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models;
  await f.cli('show', 'grok');
  const shown = JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models;

  assert.deepEqual(hidden, [grok, { ...alias, discoveryHidden: true }]);
  assert.deepEqual(shown, [grok, alias]);
});

test('test_remove_providerNameThatIsAlsoAModelID_stillHidesTheProvider', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok, { ...manual, slug: 'grok' }, claude] }));

  await f.cli('remove', 'grok');

  assert.deepEqual(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models.map((model) => !!model.discoveryHidden), [true, true, false]);
});

test('test_hide_providerName_isNotAModelIDAndFailsWithoutModifyingConfig', async (t) => {
  const f = fixture(t);
  const original = JSON.stringify({ models: [grok] });
  fs.writeFileSync(f.configFile, original);

  await assert.rejects(f.cli('hide', 'grok'), /No configured model named/);

  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
});

test('test_hide_hiddenModel_leavesConfigUntouched', async (t) => {
  const f = fixture(t);
  const original = JSON.stringify({ models: [claude] });
  fs.writeFileSync(f.configFile, original);

  await f.cli('hide', claude.slug);

  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
});

/** Waits for a condition another process brings about. */
async function until(condition) {
  for (let attempt = 0; attempt < 400; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail('The other process did not get there in time.');
}

/** Starts discovery and returns once its provider is running, so its first read of the configuration is over. */
async function suspendDiscovery(t, publisher, models) {
  const f = fixture(t, ['grok']);
  const gate = path.join(f.directory, 'release');
  f.configure({ grok: { release: gate } });
  fs.writeFileSync(f.configFile, JSON.stringify({ models, extraSystemPrompt: 'keep' }));
  const publishing = f.publish(publisher);
  await until(() => fs.existsSync(f.record));
  const finish = async () => {
    fs.writeFileSync(gate, '');
    await publishing;
    const config = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
    assert.equal(config.extraSystemPrompt, 'keep');
    return Object.fromEntries(config.models.map((model) => [model.slug, model]));
  };
  return { ...f, finish };
}

for (const publisher of ['add', 'install']) {
  test(`test_${publisher}_modelShownDuringDiscovery_staysShown`, async (t) => {
    const f = await suspendDiscovery(t, publisher, [{ ...grok, hidden: true }, claude]);

    await f.cli('show', grok.slug);
    await f.cli('show', claude.slug);
    const models = await f.finish();

    assert.equal(models[grok.slug].hidden, undefined);
    assert.equal(models[claude.slug].hidden, undefined);
    assert.equal(fs.readFileSync(f.record, 'utf8').trim().split('\n').length, 1, 'Visibility alone does not repeat discovery.');
  });

  test(`test_${publisher}_executableSelectedDuringDiscovery_publishesItsCatalog`, async (t) => {
    const f = fixture(t, ['grok']);
    const before = path.join(f.bin, 'grok');
    const after = path.join(f.directory, 'other', 'grok');
    const gate = path.join(f.directory, 'release');
    fs.mkdirSync(path.dirname(after));
    fs.copyFileSync(before, after);
    f.configure({
      [before]: { release: gate, models: [{ modelId: 'grok-old', name: 'Old' }] },
      [after]: { models: [{ modelId: 'grok-new', name: 'New' }] },
    });
    fs.writeFileSync(f.configFile, JSON.stringify({ models: [], grokPath: before }));
    const publishing = f.publish(publisher);
    await until(() => fs.existsSync(f.record));

    f.options.env.CODEX_CLAUDE_BRIDGE_GROK = after;
    await f.cli('add');
    fs.writeFileSync(gate, '');
    await publishing;

    const config = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
    assert.equal(config.grokPath, after);
    assert.deepEqual(config.models.map((model) => [model.slug, !!model.discoveryHidden]), [['grok-new', false]]);
    const calls = fs.readFileSync(f.record, 'utf8').trim().split('\n').map((line) => JSON.parse(line).executable);
    assert.deepEqual(calls, [before, after, after]);
  });

  test(`test_${publisher}_catalogPublishedDuringDiscovery_isReadAgain`, async (t) => {
    const f = fixture(t, ['grok']);
    const gate = path.join(f.directory, 'release');
    f.configure({ grok: { release: gate } });
    fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok], grokPath: path.join(f.bin, 'grok') }));
    const publishing = f.publish(publisher);
    await until(() => fs.existsSync(f.record));

    f.configure({ grok: { models: [{ modelId: 'grok-new', name: 'New' }] } });
    await f.cli('add');
    fs.writeFileSync(gate, '');
    await publishing;

    assert.equal(fs.readFileSync(f.record, 'utf8').trim().split('\n').length, 3);
    assert.ok(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models.some((model) => model.slug === 'grok-new'));
  });

  test(`test_${publisher}_modelRetiredDuringDiscovery_staysHiddenAndRoutable`, async (t) => {
    const f = fixture(t, ['grok']);
    const gate = path.join(f.directory, 'release');
    const current = [{ modelId: grok.model, name: 'Grok 4.7' }];
    const original = { models: [grok, retired], grokPath: path.join(f.bin, 'grok'), port: 18787 };
    fs.writeFileSync(f.configFile, JSON.stringify(original));
    f.configure({ grok: { release: gate, models: [...current, { modelId: retired.model, name: 'Grok 4.6' }], released: { models: current } } });
    const publishing = f.publish(publisher);
    await until(() => fs.existsSync(f.record));

    f.configure({ grok: { models: current } });
    await f.cli('add');
    const { catalogRevision, ...overtaking } = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
    fs.writeFileSync(gate, '');
    await publishing;

    const hidden = [grok, { ...retired, discoveryHidden: true }];
    assert.deepEqual(overtaking, { ...original, models: hidden }, 'The other command only hides the model.');
    const saved = JSON.parse(fs.readFileSync(f.configFile, 'utf8'));
    assert.deepEqual(saved.models, hidden);
    const entry = claudeEntries(saved, { contextWindow: () => null }).find((model) => model.slug === retired.slug);
    assert.equal(entry.visibility, 'hide');
    assert.ok(entry.supported_in_api);
    assert.equal(fs.readFileSync(f.record, 'utf8').trim().split('\n').length, 3);
  });

  test(`test_${publisher}_everyPublication_changesTheCatalogRevision`, async (t) => {
    const f = fixture(t, ['grok']);
    fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok] }));

    const revisions = [];
    for (let publication = 0; publication < 2; publication++) {
      await f.publish(publisher);
      revisions.push(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).catalogRevision);
    }

    assert.equal(new Set(revisions.filter(Boolean)).size, 2);
  });

  test(`test_${publisher}_overtakenEveryTime_failsWithoutPublishing`, async (t) => {
    const f = fixture(t, ['grok']);
    f.configure({ grok: { overtake: f.configFile } });
    fs.writeFileSync(f.configFile, JSON.stringify({ models: [retired] }));

    await assert.rejects(f.publish(publisher), /kept changing.*again/);

    assert.deepEqual(JSON.parse(fs.readFileSync(f.configFile, 'utf8')), { models: [retired], overtaken: 3 });
    assert.equal(fs.existsSync(`${f.configFile}.lock`), false);
  });

  test(`test_${publisher}_modelsHiddenDuringDiscovery_restoresOnlyTheRediscoveredOne`, async (t) => {
    const { hidden, ...visibleClaude } = claude;
    const f = await suspendDiscovery(t, publisher, [grok, visibleClaude]);

    await f.cli('hide', grok.slug);
    await f.cli('remove', 'claude');
    const models = await f.finish();

    assert.equal(models[grok.slug].discoveryHidden, undefined);
    assert.equal(models[claude.slug].discoveryHidden, true);
  });
}

test('test_visibility_changes_keepTheCatalogRevision', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok, claude], catalogRevision: 'current' }));

  for (const args of [['hide', grok.slug], ['show', grok.slug], ['remove', 'grok']]) {
    await f.cli(...args);

    assert.equal(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).catalogRevision, 'current');
  }
});

test('test_hide_concurrentCommands_keepEveryChange', async (t) => {
  const f = fixture(t);
  const slugs = Array.from({ length: 8 }, (_, index) => `manual-${index}`);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: slugs.map((slug) => ({ ...manual, slug })) }));

  await Promise.all(slugs.map((slug) => f.cli('hide', slug)));

  assert.ok(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models.every((model) => model.discoveryHidden));
  assert.deepEqual(fs.readdirSync(f.directory).filter((name) => name.startsWith('config.json')), ['config.json']);
});

test('test_hide_configHeldByAnotherCommand_waitsAndKeepsItsChange', async (t) => {
  const f = fixture(t);
  const lock = `${f.configFile}.lock`;
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok, retired] }));
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, `${process.pid}-holder`), '');

  const hiding = f.cli('hide', grok.slug);
  await until(() => fs.readdirSync(f.directory).some((name) => name.startsWith('config.json.lock.')));
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok, { ...retired, discoveryHidden: true }] }));
  fs.rmSync(lock, { recursive: true });
  await hiding;

  assert.deepEqual(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models.map((model) => model.discoveryHidden), [true, true]);
});

test('test_hide_configHeldByADeadCommand_takesItOver', async (t) => {
  const f = fixture(t);
  const lock = `${f.configFile}.lock`;
  const dead = spawn(process.execPath, ['-e', '']);
  await new Promise((resolve) => dead.on('close', resolve));
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [grok] }));
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, `${dead.pid}-holder`), '');

  await f.cli('hide', grok.slug);

  assert.equal(JSON.parse(fs.readFileSync(f.configFile, 'utf8')).models[0].discoveryHidden, true);
  assert.equal(fs.existsSync(lock), false);
});

test('test_lock_heldTooLong_failsWithoutRunningTheUpdate', async (t) => {
  const f = fixture(t);
  const lock = `${f.configFile}.lock`;
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, `${process.ppid}-holder`), '');

  await assert.rejects(withConfigLock(f.configFile, () => assert.fail('The configuration is held.'), 50), /Another command is changing/);

  assert.deepEqual(fs.readdirSync(f.directory).filter((name) => name.startsWith('config.json')), ['config.json.lock']);
});

test('test_lock_failedUpdate_isReleased', async (t) => {
  const f = fixture(t);

  await assert.rejects(withConfigLock(f.configFile, () => { throw new Error('rejected'); }), /rejected/);

  assert.equal(await withConfigLock(f.configFile, () => 'next', 50), 'next');
});

test('test_catalogs_readyProvider_reportsModelsWithoutChangingConfiguration', async (t) => {
  const f = fixture(t, ['claude', 'grok'], { grok: { fail: true } });
  const bridge = path.join(f.directory, '.codex-claude-bridge');
  fs.mkdirSync(bridge);
  const config = path.join(bridge, 'config.json');
  fs.writeFileSync(config, '{"models":[]}');

  const result = await run(process.execPath, [fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'catalogs'], { env: { ...f.options.env, HOME: f.directory } });

  assert.deepEqual(JSON.parse(result.stdout).catalogs, [{ provider: 'claude', models: [{ model: 'claude-opus-5-5', name: 'Opus 5.5' }] }]);
  assert.equal(result.stderr, '');
  assert.equal(fs.readFileSync(config, 'utf8'), '{"models":[]}');
  assert.deepEqual(fs.readdirSync(bridge), ['config.json']);
});

test('test_catalogs_noReadyProvider_reportsAnEmptyList', async (t) => {
  const f = fixture(t, []);

  const result = await run(process.execPath, [fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'catalogs'], { env: { ...f.options.env, HOME: f.directory } });

  assert.deepEqual(JSON.parse(result.stdout).catalogs, []);
});

function isRunning(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

for (const signal of ['SIGTERM', 'SIGINT']) test(`test_catalogs_${signal}_endsProviderProbesThatIgnoreTheirClosedInput`, async (t) => {
  const f = fixture(t, ['claude', 'grok'], { claude: { hang: true }, grok: { hang: true } });
  const temporary = path.join(f.directory, 'tmp');
  fs.mkdirSync(temporary);
  const child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'catalogs'], { env: { ...f.options.env, HOME: f.directory, TMPDIR: temporary }, stdio: 'ignore' });
  const closed = new Promise((resolve) => child.on('close', (code, name) => resolve({ code, name })));
  const pids = () => (fs.existsSync(f.record) ? fs.readFileSync(f.record, 'utf8').trim().split('\n').map((line) => JSON.parse(line).pid) : []);
  for (let attempt = 0; pids().length < 2 && attempt < 200; attempt++) await new Promise((resolve) => setTimeout(resolve, 25));
  const probes = pids();
  t.after(() => { for (const pid of probes) { try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ } } });
  assert.equal(probes.length, 2);

  child.kill(signal);

  assert.deepEqual(await closed, { code: null, name: signal });
  for (let attempt = 0; probes.some(isRunning) && attempt < 40; attempt++) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(probes.filter(isRunning), []);
  assert.deepEqual(fs.readdirSync(temporary), []);
});

for (const signal of ['SIGTERM', 'SIGINT']) test(`test_catalogs_${signal}DuringTheLaunch_leavesNoProvider`, async (t) => {
  const f = fixture(t, ['claude', 'grok'], { claude: { hang: true }, grok: { hang: true } });
  const temporary = path.join(f.directory, 'tmp');
  const record = path.join(f.directory, 'spawned');
  fs.mkdirSync(temporary);
  const preload = new URL('./fixtures/signal-on-spawn.js', import.meta.url).href;
  const child = spawn(process.execPath, ['--import', preload, fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'catalogs'], {
    env: { ...f.options.env, HOME: f.directory, TMPDIR: temporary, SPAWN_RECORD: record, SPAWN_SIGNAL: signal }, stdio: 'ignore',
  });

  const result = await new Promise((resolve) => child.on('close', (code, name) => resolve({ code, name })));

  const probes = fs.readFileSync(record, 'utf8').trim().split('\n').map(Number);
  t.after(() => { for (const pid of probes) { try { process.kill(pid, 'SIGKILL'); } catch { /* Already gone. */ } } });
  assert.deepEqual(result, { code: null, name: signal });
  for (let attempt = 0; probes.some(isRunning) && attempt < 40; attempt++) await new Promise((resolve) => setTimeout(resolve, 25));
  assert.deepEqual(probes.filter(isRunning), []);
  assert.deepEqual(fs.readdirSync(temporary), []);
});

/** A child process whose launch failed before Node created its streams, as when descriptors run out. */
function childWithoutStreams() {
  const child = new EventEmitter();
  process.nextTick(() => child.emit('error', new Error('spawn EMFILE')));
  return child;
}

for (const [reason, launch] of [
  ['the executable is missing', null],
  ['spawn throws', () => { throw new Error('private-detail'); }],
  ['no descriptors are left', childWithoutStreams],
]) test(`test_discovery_${reason}_failsWithoutLeavingAProbeBehind`, async (t) => {
  const f = fixture(t, []);
  const temporary = path.join(f.directory, 'tmp');
  fs.mkdirSync(temporary);
  const previous = process.env.TMPDIR;
  process.env.TMPDIR = temporary;
  t.after(() => { if (previous === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = previous; });
  if (launch) {
    const original = childProcess.spawn;
    childProcess.spawn = launch;
    syncBuiltinESMExports();
    t.after(() => { childProcess.spawn = original; syncBuiltinESMExports(); });
  }

  await assert.rejects(discoverProvider('grok', path.join(f.bin, 'grok'), f.options), /^Error: Grok: CLI could not be started; check its executable path\./);

  assert.deepEqual(fs.readdirSync(temporary), []);
});

// Failure modes: a second account replaces the first one's routes, a logged-out account
// hides another's models, and a removed connection returns to the picker.
const work = { id: 'claude-work', provider: 'claude', name: 'Work', configDir: '/accounts/work' };
const routes = (config) => config.models.map((model) => [model.slug, model.connection, model.displayName, Boolean(model.discoveryHidden)]);

test('test_discovery_namedAccount_addsItsOwnRoutesWithItsOwnLogin', async (t) => {
  const f = fixture(t, ['claude']);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [], connections: [work] }));

  const { config, providers } = await f.prepare();

  assert.deepEqual(routes(config), [
    ['claude-opus-5-5', undefined, 'Opus 5.5', false],
    ['claude-work--claude-opus-5-5', 'claude-work', 'Opus 5.5 (Work)', false],
  ]);
  assert.deepEqual(config.connections, [work]);
  assert.deepEqual(providers.map(({ provider, connection, count }) => [provider, connection, count]), [['claude', undefined, 1], ['claude', 'claude-work', 1]]);
  const accounts = fs.readFileSync(f.record, 'utf8').trim().split('\n').map((line) => JSON.parse(line).account ?? null);
  assert.deepEqual(accounts.sort(), ['/accounts/work', '/accounts/work', null, null]);
});

test('test_discovery_oneAccountLoggedOut_leavesTheOtherAccountsModels', async (t) => {
  const f = fixture(t, ['claude']);
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [], connections: [work] }));
  const { config: first } = await f.prepare();
  fs.writeFileSync(f.configFile, JSON.stringify(first));

  f.configure({ [work.configDir]: { loggedIn: false }, claude: { models: [{ value: 'x', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2' }] } });
  const { config, warnings } = await f.prepare();

  assert.deepEqual(routes(config), [
    ['claude-opus-5-5', undefined, 'Opus 5.5', true],
    ['claude-work--claude-opus-5-5', 'claude-work', 'Opus 5.5 (Work)', false],
    ['claude-fable-5-2', undefined, 'Fable 5.2', false],
  ]);
  assert.ok(warnings.some((warning) => warning.includes('Work')), warnings.join('\n'));
});

test('test_discovery_removedConnection_isNotContactedAndCannotBeShown', async (t) => {
  const f = fixture(t, ['claude']);
  const route = { slug: 'claude-work--claude-opus-5-5', displayName: 'Opus 5.5 (Work)', provider: 'claude', connection: 'claude-work', model: 'claude-opus-5-5', discovered: true };
  fs.writeFileSync(f.configFile, JSON.stringify({ models: [route], connections: [{ ...work, removed: true }] }));

  const { config } = await f.prepare();

  assert.deepEqual(config.models[0], route);
  assert.equal(claudeEntries(config, { contextWindow: () => null })[0].visibility, 'hide');
  assert.ok(!fs.readFileSync(f.record, 'utf8').includes(work.configDir));
  await assert.rejects(f.cli('show', route.slug), /removed/);
  assert.match((await f.cli('list')).stdout, /claude-work--claude-opus-5-5\tclaude\thidden/);
});

test('test_catalogs_namedAccount_identifiesItsConnection', async (t) => {
  const f = fixture(t, ['claude']);
  const bridge = path.join(f.directory, '.codex-claude-bridge');
  fs.mkdirSync(bridge);
  fs.writeFileSync(path.join(bridge, 'config.json'), JSON.stringify({ models: [], connections: [work] }));

  const result = await run(process.execPath, [fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'catalogs'], { env: { ...f.options.env, HOME: f.directory } });

  const models = [{ model: 'claude-opus-5-5', name: 'Opus 5.5' }];
  assert.deepEqual(JSON.parse(result.stdout).catalogs, [
    { provider: 'claude', models },
    { provider: 'claude', connection: 'claude-work', models },
  ]);
});

// Failure modes of reporting accounts to the app:
// - A slow or offline provider is presented as an expired sign-in
// - Provider output or a login directory reaches the app
// - An account that was turned off or removed is asked anyway
test('test_catalogs_accountsThatDoNotAnswer_sayWhetherSigningInHelps', async (t) => {
  const f = fixture(t, ['claude', 'grok']);
  const bridge = path.join(f.directory, '.codex-claude-bridge');
  fs.mkdirSync(bridge);
  fs.writeFileSync(path.join(bridge, 'config.json'), JSON.stringify({ models: [], connections: [work, { id: 'claude-off', provider: 'claude', name: 'Off', configDir: '/accounts/off', disabled: true }] }));
  f.configure({ claude: { loggedIn: false }, [work.configDir]: { fail: true }, grok: { loggedIn: false } });
  const read = async (...args) => JSON.parse((await run(process.execPath, [fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'catalogs', ...args], { env: { ...f.options.env, HOME: f.directory } })).stdout);

  const report = await read();

  assert.deepEqual(report.catalogs, []);
  assert.deepEqual(report.problems, [
    { provider: 'claude', reason: 'signedOut' },
    { provider: 'grok', reason: 'signedOut' },
    { provider: 'antigravity', reason: 'notInstalled' },
    ...['copilot', 'qoder', 'junie', 'bob', 'droid', 'augment', 'devin'].map((provider) => ({ provider, reason: 'notInstalled' })),
    { provider: 'claude', connection: 'claude-work', reason: 'failed' },
  ]);
  assert.deepEqual((await read('claude-work')).problems, [{ provider: 'claude', connection: 'claude-work', reason: 'failed' }]);
});

test('test_discovery_grokWithoutASavedLogin_isSignedOut', async (t) => {
  const f = fixture(t, ['grok']);
  f.configure({ grok: { authMethods: [{ id: 'grok.com' }] } });

  await assert.rejects(discoverProvider('grok', path.join(f.bin, 'grok'), f.options), (error) => {
    assert.equal(error.signedOut, true);
    return true;
  });
});

test('test_tools_installedCommands_haveTheirPathAndVersion', async (t) => {
  const f = fixture(t, ['claude', 'grok']);
  f.configure({ claude: { version: '2.1.348 (Claude Code)' }, grok: { fail: true } });

  const { stdout } = await run(process.execPath, [fileURLToPath(new URL('../scripts/app-state.js', import.meta.url)), 'tools'], { env: { ...f.options.env, HOME: f.directory } });

  assert.deepEqual(JSON.parse(stdout).tools, [
    { provider: 'claude', command: 'claude', path: path.join(f.bin, 'claude'), version: '2.1.348', multipleAccounts: true },
    { provider: 'grok', command: 'grok', path: path.join(f.bin, 'grok'), multipleAccounts: true },
    { provider: 'antigravity', command: 'agy', multipleAccounts: false },
    { provider: 'copilot', command: 'copilot', multipleAccounts: true },
    ...Object.entries({ qoder: 'qodercli', junie: 'junie', bob: 'bob', droid: 'droid', augment: 'auggie', devin: 'devin' }).map(([provider, command]) => ({ provider, command, multipleAccounts: false })),
  ]);
});
