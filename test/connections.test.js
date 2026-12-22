import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { connectionForModel, connectionProblem, connectionsFromConfig, routeIdentity, routeSlug } from '../src/connections.js';
import { fastModelForRoute, isModelSelectable, modelRoutesFromConfig, modelsFromConfig } from '../src/modelConfig.js';
import { providerRegistry } from '../src/providerRegistry.js';
import { connectionState, nativeRuntime } from '../src/providers.js';
import { makeMarker, parseCodexRequest, parseMarker, sanitizeInputForOpenAI } from '../src/codexInput.js';
import { findCodexResults, forgetCodexCalls, waitForCodexResults } from '../src/codexTools.js';
import { claudeEntries } from '../src/catalog.js';
import { hasGrant, saveGrant } from '../src/folderGrants.js';
import { State } from '../src/state.js';

// Failure modes:
// - A 0.2.2 configuration changes meaning, or an existing chat loses its session.
// - Two accounts of one provider share sessions, tool results or folder permissions.
// - A route silently moves to another account, endpoint or billing method.
// - A credential saved in config.json is accepted, or repeated in an error.
const work = { id: 'claude-work', provider: 'claude', name: 'Work', configDir: '/accounts/claude-work' };
const grokWork = { id: 'grok-work', provider: 'grok', name: 'Work', configDir: '/accounts/grok-work' };
const router = { id: 'router', provider: 'openrouter', name: 'OpenRouter' };
const custom = { id: 'lab', provider: 'custom', name: 'Lab', baseUrl: 'https://models.example.test/v1' };
const opus = { slug: 'claude-opus-5-5', displayName: 'Opus 5.5', claudeModel: 'claude-opus-5-5' };
const opusWork = { slug: 'claude-work--claude-opus-5-5', displayName: 'Opus 5.5 (Work)', provider: 'claude', connection: 'claude-work', model: 'claude-opus-5-5' };

test('test_connections_legacyConfiguration_keepsProviderDefaults', () => {
  const user = { models: [opus, { slug: 'grok-4.7', displayName: 'Grok 4.7', provider: 'grok', model: 'grok-4.7' }] };

  const routes = modelRoutesFromConfig(user, {});

  assert.deepEqual(routes.connections, []);
  assert.deepEqual(routes.models, user.models);
  assert.deepEqual(routes.models.map((model) => connectionForModel(routes, model).id), ['claude', 'grok']);
  assert.equal(connectionForModel(routes, opus).method, 'cli');
  assert.equal(connectionForModel(routes, opus).billing, 'subscription');
});

test('test_connections_sameModel_hasIndependentRoutesPerConnection', () => {
  const nemotron = { displayName: 'Nemotron', model: 'nvidia/nemotron' };
  const user = {
    connections: [work, router, custom],
    models: [opus, opusWork,
      { ...nemotron, slug: 'router--nemotron', provider: 'openrouter', connection: 'router' },
      { ...nemotron, slug: 'lab--nemotron', provider: 'custom', connection: 'lab' }],
  };

  const routes = modelRoutesFromConfig(user, {});
  const resolved = routes.models.map((model) => connectionForModel(routes, model));

  assert.deepEqual(resolved.map(({ id, method, billing }) => [id, method, billing]), [
    ['claude', 'cli', 'subscription'],
    ['claude-work', 'cli', 'subscription'],
    ['router', 'openrouter', 'credits'],
    ['lab', 'api', 'metered'],
  ]);
  assert.equal(resolved[2].baseUrl, 'https://openrouter.ai/api/v1');
  assert.equal(resolved[3].baseUrl, custom.baseUrl);
  assert.equal(new Set(routes.models.map((model) => routeIdentity(routes, model))).size, 4);
});

test('test_connections_invalidEntries_areRejected', () => {
  const invalid = [
    [{}, /list/],
    [[null], /connection/i],
    [[{ ...work, id: 'Claude Work' }], /id/],
    [[{ ...work, id: 'work:1' }], /id/],
    [[{ ...work, id: 'claude' }], /reserved/],
    [[{ ...work, id: 'openrouter' }], /reserved/],
    [[work, { ...grokWork, id: work.id }], /more than once/],
    [[{ ...work, provider: 'unknown' }], /provider/],
    [[{ ...work, name: ' ' }], /name/],
    [[{ ...work, configDir: undefined }], /configDir/],
    [[{ ...work, configDir: 'relative' }], /configDir/],
    [[work, { ...work, id: 'claude-copy', configDir: '/accounts/claude-work/' }], /configDir/],
    [[{ ...work, configDir: path.join(os.homedir(), '.claude') }], /configDir/],
    [[{ ...work, provider: 'antigravity' }], /account/],
    [[{ ...work, baseUrl: 'https://example.test' }], /baseUrl/],
    [[{ ...router, baseUrl: 'https://example.test' }], /baseUrl/],
    [[{ ...router, configDir: '/accounts/router' }], /configDir/],
    [[{ ...custom, baseUrl: undefined }], /baseUrl/],
    [[{ ...custom, baseUrl: 'http://models.example.test/v1' }], /https/],
    [[{ ...custom, baseUrl: 'https://user:pass@models.example.test/v1' }], /baseUrl/],
    [[{ ...custom, baseUrl: 'https://models.example.test/v1?key=1' }], /baseUrl/],
    [[{ ...custom, billing: 'surprise' }], /billing/],
    [[{ ...work, removed: 'yes' }], /removed/],
    [[{ ...work, disabled: 'yes' }], /disabled/],
    [[{ id: 'claude', provider: 'grok' }], /reserved/],
    [[{ id: 'openrouter', provider: 'openrouter' }], /reserved/],
  ];

  for (const [connections, message] of invalid) {
    assert.throws(() => connectionsFromConfig({ connections }), message, JSON.stringify(connections));
  }
});

test('test_connections_localEndpoint_mayUseHttp', () => {
  for (const baseUrl of ['http://127.0.0.1:1234/v1/', 'http://localhost:1234/v1', 'http://[::1]:1234/v1']) {
    const [connection] = connectionsFromConfig({ connections: [{ ...custom, baseUrl }] });
    assert.equal(connection.baseUrl, baseUrl.replace(/\/$/, ''));
  }
});

test('test_connections_nim_usesNvidiasOwnAddress', () => {
  const [nim] = connectionsFromConfig({ connections: [{ id: 'nim-work', provider: 'nim', name: 'Work' }] });

  assert.deepEqual([nim.method, nim.billing, nim.baseUrl], ['api', 'free', 'https://integrate.api.nvidia.com/v1']);
  assert.throws(() => connectionsFromConfig({ connections: [{ id: 'nim-work', provider: 'nim', name: 'Work', baseUrl: 'https://example.com/v1' }] }), /baseUrl cannot be changed/);
});

test('test_connections_credentialInConfiguration_isRejectedWithoutRepeatingIt', () => {
  for (const key of ['apiKey', 'token', 'headers']) {
    assert.throws(() => connectionsFromConfig({ connections: [{ ...custom, [key]: 'secret-value' }] }), (error) => {
      assert.match(error.message, new RegExp(key));
      assert.match(error.message, /credentials\.json/);
      assert.doesNotMatch(error.message, /secret-value/);
      return true;
    });
  }
});

test('test_models_connectionReferences_mustMatchTheirProvider', () => {
  const connections = [work, router];
  const invalid = [
    { ...opusWork, connection: 'missing' },
    { ...opusWork, connection: 'router' },
    { ...opusWork, connection: 42 },
    { ...opusWork, provider: 'openrouter', connection: undefined },
    { ...opusWork, alias: ' ' },
  ];

  for (const model of invalid) assert.throws(() => modelsFromConfig({ connections, models: [model] }), undefined, JSON.stringify(model));
  assert.equal(modelsFromConfig({ connections, models: [opusWork] })[0], opusWork, 'validation must not add fields that a later save would write back');
});

test('test_routeSlug_isStableUniqueAndSafeForCodex', () => {
  assert.equal(routeSlug('claude-work', 'claude-opus-5-5'), 'claude-work--claude-opus-5-5');
  const free = routeSlug('router', 'nvidia/nemotron-3-ultra:free');
  assert.equal(free, routeSlug('router', 'nvidia/nemotron-3-ultra:free'));
  assert.match(free, /^router--nvidia-nemotron-3-ultra-free-[0-9a-f]{8}$/);
  assert.notEqual(free, routeSlug('router', 'nvidia/nemotron-3-ultra-free'));
  assert.notEqual(free, routeSlug('lab', 'nvidia/nemotron-3-ultra:free'));
});

test('test_routeIdentity_changesWithAccountEndpointOrConnection', () => {
  const routes = (connections) => modelRoutesFromConfig({ connections, models: [] }, {});
  const lab = { slug: 'lab--x', provider: 'custom', connection: 'lab', model: 'x' };
  const original = routeIdentity(routes([work, custom]), opusWork);

  assert.equal(routeIdentity(routes([{ ...work, name: 'Renamed' }, custom]), opusWork), original);
  assert.notEqual(routeIdentity(routes([{ ...work, configDir: '/accounts/other' }]), opusWork), original);
  assert.notEqual(routeIdentity(routes([work]), opus), original);
  assert.notEqual(
    routeIdentity(routes([custom]), lab),
    routeIdentity(routes([{ ...custom, baseUrl: 'https://other.example.test/v1' }]), lab),
  );
});

test('test_runtime_namedAccount_usesItsOwnLoginAndNoAmbientCredential', () => {
  const config = { claudePath: '/test/claude', grokPath: '/test/grok', connections: connectionsFromConfig({ connections: [work, grokWork] }) };

  const claude = nativeRuntime(config, opusWork);
  const grok = nativeRuntime(config, { slug: 'grok-work--grok-4.7', provider: 'grok', connection: 'grok-work', model: 'grok-4.7' });
  const standard = nativeRuntime(config, opus);

  assert.equal(claude.config.nativeConnection, 'claude-work');
  assert.equal(claude.config.nativeEnvironment.CLAUDE_CONFIG_DIR, work.configDir);
  for (const key of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX']) {
    assert.ok(Object.hasOwn(claude.config.nativeEnvironment, key), key);
    assert.equal(claude.config.nativeEnvironment[key], undefined, `${key} must not replace the account selected by the user`);
  }
  assert.equal(grok.config.nativeEnvironment.GROK_HOME, grokWork.configDir);
  assert.equal(grok.config.nativeEnvironment.CODEX_BRIDGE_GROK_PATH, '/test/grok');
  assert.equal(standard.config.nativeConnection, 'claude');
  assert.equal(standard.config.nativeEnvironment, undefined);
});

test('test_runtime_unavailableConnection_neverFallsBackToAnotherOne', () => {
  const removed = modelRoutesFromConfig({ connections: [{ ...work, removed: true }], models: [opus, opusWork] }, {});
  const http = modelRoutesFromConfig({ connections: [router], models: [] }, {});
  const nemotron = { slug: 'router--x', displayName: 'X', provider: 'openrouter', connection: 'router', model: 'x' };

  assert.match(connectionProblem(connectionForModel(removed, opusWork)), /Work.*removed/);
  assert.equal(connectionProblem(connectionForModel(removed, opus)), null);
  assert.throws(() => nativeRuntime(removed, opusWork), /removed/);
  assert.throws(() => nativeRuntime(http, nemotron), /OpenRouter/);
  assert.throws(() => nativeRuntime({ connections: [] }, opusWork), /claude-work/);
});

test('test_fastMode_neverBorrowsAnotherConnectionsModel', () => {
  const standard = { slug: 'a', provider: 'grok', model: 'grok-4.7' };
  const fast = { slug: 'b', provider: 'grok', model: 'grok-4.7-build-fast' };

  assert.equal(fastModelForRoute([standard, fast], standard), fast.model);
  assert.equal(fastModelForRoute([standard, { ...fast, connection: 'grok-work' }], standard), null);
  assert.equal(fastModelForRoute([standard, fast], { ...standard, connection: 'grok-work' }), null);
});

test('test_state_sameSessionID_isOwnedSeparatelyPerConnection', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-connection-state-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const base = new State(path.join(directory, 'state.json'));
  t.after(() => { clearTimeout(base.timer); clearTimeout(base.catalogTimer); });

  const personal = connectionState(base, 'claude');
  const other = connectionState(base, 'claude-work');
  personal.recordTurn('same-session', 'personal-turn', 'personal-thread', []);
  other.recordTurn('same-session', 'work-turn', 'work-thread', []);

  assert.equal(personal, base);
  assert.equal(personal.ownerThread('same-session'), 'personal-thread');
  assert.equal(other.ownerThread('same-session'), 'work-thread');
  assert.equal(other.isLatestTurn('same-session', 'personal-turn'), false);
});

test('test_marker_namedConnection_resumesOnlyThatConnection', () => {
  const value = makeMarker('session', 'turn', 'claude', 'claude-work');
  const input = [
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Before' }] },
    { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Earlier reply' }] },
    { type: 'reasoning', encrypted_content: value },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Continue' }] },
  ];
  const parse = (connection) => parseCodexRequest({ input }, () => true, () => [], { provider: 'claude', connection });

  assert.equal(value, 'ccb:v2:claude@claude-work:session:turn');
  assert.equal(makeMarker('session', 'turn', 'claude', 'claude'), 'ccb:v1:session:turn');
  assert.equal(makeMarker('session', 'turn', 'grok', 'grok'), 'ccb:v2:grok:session:turn');
  assert.deepEqual(parseMarker(value), { sid: 'session', turnId: 'turn', provider: 'claude', connection: 'claude-work' });
  assert.equal(parseMarker('ccb:v2:claude@Not Valid:session:turn'), null);
  assert.equal(parseMarker('ccb:v2:claude@:session:turn'), null);
  assert.equal(parse('claude-work').resume.sid, 'session');
  assert.equal(parse('claude').resume, null);
  assert.match(parse('claude').context, /Before/);
  assert.equal(sanitizeInputForOpenAI(input).input.length, 3, 'the marker must stay out of OpenAI requests');
});

test('test_toolResults_reachOnlyTheConnectionThatAsked', () => {
  const turn = { threadId: 'thread', provider: 'claude', connection: 'claude-work' };
  const output = { type: 'function_call_output', call_id: 'connection-call', output: 'result' };
  waitForCodexResults([{ callId: output.call_id, entry: { name: 'exec' } }], turn, 'marker');
  try {
    assert.equal(findCodexResults([output], 'thread', 'claude'), null);
    assert.equal(findCodexResults([output], 'thread', 'claude-work').turn, turn);
  } finally { forgetCodexCalls([output.call_id]); }
});

test('test_folderGrant_isNotSharedAcrossConnections', (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-connection-grants-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const scope = { home, provider: 'claude', threadId: 'thread' };

  saveGrant(scope, '/Volumes/fixture', 'always');

  assert.equal(hasGrant(scope, '/Volumes/fixture'), true);
  assert.equal(hasGrant({ ...scope, connection: 'claude' }, '/Volumes/fixture'), true, 'existing permissions belong to the default connection');
  assert.equal(hasGrant({ ...scope, connection: 'claude-work' }, '/Volumes/fixture'), false);
});

test('test_catalog_aliasAndRemovedConnection_updateOnlyThePicker', () => {
  const user = { connections: [{ ...work, removed: true }], models: [{ ...opus, alias: 'My Opus' }, opusWork] };
  const config = { ...modelRoutesFromConfig(user, {}), defaultContextWindow: 200000 };

  const entries = claudeEntries(config, { contextWindow: () => null });

  assert.deepEqual(entries.map((entry) => [entry.slug, entry.display_name, entry.visibility]), [
    ['claude-opus-5-5', 'My Opus', 'list'],
    ['claude-work--claude-opus-5-5', 'Opus 5.5 (Work)', 'hide'],
  ]);
  assert.deepEqual(config.models.map((model) => isModelSelectable(config, model)), [true, false]);
});

test('test_catalog_apiModel_advertisesOnlyKnownCapabilities', () => {
  const model = { slug: 'router--x', displayName: 'X', provider: 'openrouter', connection: 'router', model: 'x' };
  const config = { ...modelRoutesFromConfig({ connections: [router], models: [model] }, {}), defaultContextWindow: 200000 };

  const [entry] = claudeEntries(config, { contextWindow: () => null });

  assert.deepEqual(entry.supported_reasoning_levels, []);
  assert.deepEqual(entry.input_modalities, ['text']);
  assert.deepEqual(entry.service_tiers, []);
});

test('test_registry_everyProvider_declaresItsMethodBillingAndCapabilities', () => {
  for (const [id, provider] of Object.entries(providerRegistry)) {
    assert.ok(['cli', 'api', 'openrouter'].includes(provider.method), id);
    assert.ok(['subscription', 'metered', 'credits', 'free'].includes(provider.billing), id);
    assert.equal(typeof provider.label, 'string', id);
    assert.equal(typeof provider.nativeFork, 'boolean', id);
    assert.ok(Array.isArray(provider.defaultEfforts), id);
    assert.ok(provider.inputModalities.includes('text'), id);
    assert.equal(provider.method === 'cli', typeof provider.command === 'string', id);
  }
});

test('test_connections_providerLogin_canBeTurnedOffOrRemovedWithoutChangingItsIdentity', () => {
  const plain = modelRoutesFromConfig({ models: [opus] }, {});
  for (const [state, problem] of [[{ disabled: true }, null], [{ removed: true }, /was removed/]]) {
    const routes = modelRoutesFromConfig({ connections: [{ id: 'claude', provider: 'claude', ...state }], models: [opus] }, {});

    assert.equal(isModelSelectable(routes, opus), false);
    assert.equal(routeIdentity(routes, opus), routeIdentity(plain, opus));
    assert.equal(connectionForModel(routes, opus).name, 'Claude Code');
    // Turning a connection off only empties the picker: its chats keep working.
    const found = connectionProblem(connectionForModel(routes, opus));
    if (problem) assert.match(found, problem); else assert.equal(found, null);
  }
});
