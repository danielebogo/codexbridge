// Failure modes of the agents in src/acpAgents.js, which run through their CLI's ACP server:
// - A tool of the agent's own that runs outside Codex's approvals, or a permission for a tool Codex did not offer
// - One permission used twice, in another session, or for another tool than the one announced
// - A turn stopped because of a tool the CLI refused by itself, or of its search for Codex's tools
// - The user's own settings, hooks, MCP servers or login of that CLI used by the bridge, or changed by it
// - The project's folder given to the agent, which would load its hooks and MCP servers
// - A Codex tool cut off by the CLI's own time limit, while a command or a question can take hours
// - A chat that keeps another chat's connection to Codex's tools
// - A turn on another model, effort or mode than the one chosen
// - Codex told to compact a conversation that the agent has no way to compact
// - A sign-in that the bridge then does not find, or settings written by the sign-in and lost at the next turn
// - A gate that lets a tool through when it cannot read the request
// - A permission taken from the title of a call, after that call ended, or after it was refused
// - A mode change during the turn that gives the agent its own tools back
// - A version or start-up check that reads the user's own settings of that CLI, or the project's
// - A model listed and then refused, or settings of the CLI lost because the bridge wrote at the same time
// - Large arguments of calls nobody needs any more, or a turn's folder left behind by an interrupted check
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { AgentToolCalls, agentLaunch } from '../src/acpAgents.js';
import { DEFAULTS } from '../src/config.js';
import { nativeRuntime } from '../src/providers.js';
import { providerWorkspace } from '../src/providerPrivacy.js';
import { providerRegistry } from '../src/providerRegistry.js';

const run = promisify(execFile);
const HOURS = 86_400_000;
const adapter = fileURLToPath(new URL('../src/grokBridgeCli.js', import.meta.url));
const fakeAgent = fileURLToPath(new URL('./fixtures/fake-acp-agent.js', import.meta.url));
const agents = ['qoder', 'junie', 'bob', 'droid', 'augment', 'devin'];
const model = (provider) => (provider === 'bob' ? 'auto' : 'vendor/model-b');
const codexProxy = {
  command: process.execPath, args: [fileURLToPath(new URL('../src/codexToolsMcpProxy.js', import.meta.url))],
  env: { CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET: '/private/socket' }, timeout: HOURS,
};

function temporary(t) {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-agent-')));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : []);
const requests = ({ record }, method) => record.filter((entry) => entry.method === method).map(({ params }) => params);
const answers = ({ record }) => record.filter((entry) => entry.result?.outcome).map(({ result }) => result.outcome.optionId ?? result.outcome.outcome);
const variable = (provider) => `CODEX_BRIDGE_${providerRegistry[provider].command.toUpperCase()}_PATH`;

/** Runs one turn of the adapter against the stand-in CLI. */
async function turn(t, provider, { args = [], text = 'Hello', setup = {}, servers = { codex: codexProxy }, home = temporary(t), environment = {} } = {}) {
  const cwd = temporary(t);
  const record = path.join(cwd, 'record.jsonl');
  const child = spawn(process.execPath, [
    adapter, '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--model', model(provider),
    '--mcp-config', JSON.stringify({ mcpServers: servers }), ...args,
  ], {
    cwd, stdio: ['pipe', 'pipe', 'pipe'],
    env: {
      HOME: cwd, PATH: process.env.PATH, ...environment, CODEX_BRIDGE_PROVIDER: provider, CODEX_BRIDGE_AGENT_HOME: home, [variable(provider)]: fakeAgent,
      CODEX_BRIDGE_TOOL_NAMES: '["read_probe"]', FAKE_AGENT: JSON.stringify({ ...setup, provider, record }),
    },
  });
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (data) => { output += data; });
  child.stdin.end(args.includes('/compact') ? '' : JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }));
  const code = await new Promise((resolve) => child.on('close', resolve));
  const events = output.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  return { code, cwd, home, events, result: events.at(-1), record: lines(record) };
}

/** The Codex server as the CLI received it, whichever way it takes one. */
function codexServer(provider, { record: [{ argv, files }, ...rest] }) {
  if (provider === 'devin') return requests({ record: rest }, 'session/new')[0].mcpServers[0];
  const inline = argv[argv.indexOf('--mcp-config') + 1];
  const text = ['qoder', 'augment'].includes(provider) ? inline : files.find(([file]) => file.endsWith('mcp.json'))[1];
  return JSON.parse(text).mcpServers.codex;
}

// Each turn waits for its CLI to stop, so they run side by side.
describe('agents', { concurrency: 8 }, () => {
  for (const provider of agents) {
    test(`test_turn_${provider}_confirmsItsSettingsAndAnswers`, async (t) => {
      const result = await turn(t, provider, { args: provider === 'bob' ? [] : ['--effort', 'high'] });

      assert.equal(result.code, 0, result.result?.result);
      assert.equal(result.result.result, 'Done');
      assert.equal(result.result.session_id, 'agent-session');
      const changed = Object.fromEntries(requests(result, 'session/set_config_option').map(({ configId, value }) => [configId, value]));
      assert.deepEqual(changed, {
        qoder: { model: 'vendor/model-b', reasoning_effort: 'high' }, junie: { brave_mode: 'off', model: 'vendor/model-b', effort: 'high' }, bob: {},
        droid: { autonomy_level: 'normal', model: 'vendor/model-b', reasoning_effort: 'high' }, augment: { model: 'vendor/model-b', thought_level: 'high' }, devin: { model: 'vendor/model-b', thinking: 'high' },
      }[provider]);
    });

    test(`test_turn_${provider}CodexServer_getsHoursAndThisTurnsConnection`, async (t) => {
      const result = await turn(t, provider);

      const { command, args, env, timeout, timeoutMs } = codexServer(provider, result);
      assert.deepEqual([command, args], [codexProxy.command, codexProxy.args]);
      assert.equal(timeout ?? timeoutMs, { qoder: HOURS, junie: 3_600_000, bob: HOURS, droid: HOURS, augment: HOURS }[provider]); // Junie allows no more, and Devin takes none.
      assert.deepEqual(env, {
        droid: { CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET: '${CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET}' }, bob: { CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET: '${env:CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET}' },
        devin: [{ name: 'CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET', value: '/private/socket' }],
      }[provider] ?? codexProxy.env);
      if (['droid', 'bob'].includes(provider)) assert.equal(result.record[0].environment.CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET, '/private/socket');
      if (provider !== 'devin') assert.deepEqual(requests(result, 'session/new')[0].mcpServers, [], 'a second copy would come with the shorter limit');
    });

    test(`test_turn_${provider}Environment_ignoresTheUsersOwnCli`, async (t) => {
      const ambient = {
        QODER_API_KEY: 'x', AUGMENT_SESSION_AUTH: 'x', AUGGIE_X: 'x', FACTORY_API_KEY: 'x', DEVIN_API_KEY: 'x', WINDSURF_API_KEY: 'x', JUNIE_API_KEY: 'x', EJ_AUTH_INGRAZZIO_TOKEN: 'x', BOB_API_KEY: 'x', BOBSHELL_API_KEY: 'x',
        OPENROUTER_API_KEY: 'x', NODE_OPTIONS: '--no-warnings', BUN_OPTIONS: 'x', XDG_CONFIG_HOME: '/ambient', XDG_DATA_HOME: '/ambient', JUNIE_HOME: '/ambient',
      };
      const result = await turn(t, provider, { environment: ambient });

      const [{ environment }] = result.record;
      const own = { qoder: /^QODER_/, augment: /^AUG/, droid: /^FACTORY_/, devin: /^(DEVIN|WINDSURF)_/, junie: /^(JUNIE|EJ)_/, bob: /^(BOB|OPENROUTER)/ }[provider];
      assert.deepEqual(Object.entries(environment).filter(([key, value]) => (own.test(key) || /^(NODE|BUN)_OPTIONS$/.test(key)) && ['x', '/ambient', '--no-warnings'].includes(value)), []);
      const home = { qoder: ['QODER_CONFIG_DIR', 'XDG_CONFIG_HOME'], augment: ['AUGMENT_CACHE_DIR'], droid: ['FACTORY_HOME_OVERRIDE'], devin: ['XDG_CONFIG_HOME', 'XDG_DATA_HOME'], junie: ['JUNIE_HOME'], bob: ['HOME'] }[provider];
      for (const key of home) assert.ok(environment[key].startsWith(result.home), key);
    });

    test(`test_turn_${provider}Tool_isPermittedOnceAndShown`, async (t) => {
      const result = await turn(t, provider, { text: 'tool' });

      assert.equal(result.code, 0, result.result?.result);
      assert.deepEqual(answers(result), ['once']);
      const calls = result.events.filter((event) => event.type === 'assistant').flatMap((event) => event.message.content).filter((block) => block.type === 'tool_use');
      assert.deepEqual(calls, [{ type: 'tool_use', id: 'c1', name: 'mcp__codex__read_probe', input: { cmd: 'ls' } }]);
    });

    test(`test_turn_${provider}Permission_refusesEverythingElse`, async (t) => {
      const result = await turn(t, provider, { text: 'refusals', args: ['--dangerously-skip-permissions'] });

      assert.deepEqual(answers(result), ['once', 'no', 'no', 'no', 'no', 'no', 'no'], result.result?.result);
    });

    test(`test_turn_${provider}CallThatChangesTool_stopsTheTurn`, async (t) => {
      const result = await turn(t, provider, { text: 'renamed' });

      assert.equal(result.code, 1);
      assert.match(result.result.result, /changed a call .*Execute.*stopped/);
    });

    test(`test_turn_${provider}PermissionWithoutAnOpenCall_isRefused`, async (t) => {
      const result = await turn(t, provider, { text: 'lateRequests' });

      assert.deepEqual(answers(result), provider === 'qoder' ? ['no', 'no', 'no'] : ['no', 'no', 'no', 'no'], result.result?.result);
    });

    test(`test_checks_${provider}_useItsOwnFolderAndNotTheProjects`, async (t) => {
      const f = agentHome(t, provider);

      const { tools } = await f.state('tools');
      await capabilities(f, provider);

      assert.equal(tools.find((tool) => tool.provider === provider).version, '1.2.3');
      const checks = f.record().filter(({ argv }) => ['--version', '--help'].includes(argv?.[0]));
      assert.deepEqual(checks.map(({ argv }) => argv[0]), ['--version', '--help']);
      const own = path.join(f.bridge, 'agents', provider);
      for (const { environment, cwd } of checks) {
        const place = { qoder: 'QODER_CONFIG_DIR', augment: 'AUGMENT_CACHE_DIR', droid: 'FACTORY_HOME_OVERRIDE', devin: 'XDG_DATA_HOME', junie: 'JUNIE_HOME', bob: 'HOME' }[provider];
        assert.ok(environment[place]?.startsWith(own), place);
        assert.notEqual(cwd, f.home);
      }
    });

    test(`test_catalogs_${provider}ModelItRefuses_isLeftOut`, async (t) => {
      if (provider === 'bob') return; // It chooses the model by itself.
      for (const setup of [{ stuck: 'model' }, { refused: 'vendor/model-b' }]) {
        const f = agentHome(t, provider, setup);

        await f.cli(['add']);

        assert.deepEqual(f.config().models.map((entry) => entry.model), ['model-a'], JSON.stringify(setup));
      }
    });

    test(`test_turn_${provider}OwnTool_stopsTheTurn`, async (t) => {
      const result = await turn(t, provider, { text: 'native' });

      assert.equal(result.code, 1);
      assert.match(result.result.result, /used its own tool Execute.*stopped/);
    });

    test(`test_turn_${provider}OwnToolWithoutAnId_stopsTheTurn`, async (t) => {
      const result = await turn(t, provider, { text: 'nativeWithoutId' });

      assert.equal(result.code, 1);
      assert.match(result.result.result, /used its own tool Execute.*stopped/);
    });

    test(`test_turn_${provider}OwnToolRefusedByTheCli_goesOn`, async (t) => {
      const result = await turn(t, provider, { text: 'nativeRefused' });

      assert.equal(result.code, 0, result.result?.result);
      assert.equal(result.events.some((event) => JSON.stringify(event).includes('Execute')), false);
    });

    test(`test_turn_${provider}SignedOut_saysHowToSignIn`, async (t) => {
      const result = await turn(t, provider, { setup: { signedOut: true } });

      assert.equal(result.code, 1);
      assert.match(result.result.result, new RegExp(`codexbridge sign-in ${provider}`));
      assert.deepEqual(requests(result, 'session/prompt'), []);
    });

    test(`test_turn_${provider}Usage_reportsTheSizeOnlyWhenItCanCompact`, async (t) => {
      const { result } = await turn(t, provider);

      assert.deepEqual(result.modelUsage, provider === 'bob' ? { auto: { contextWindow: 200000 } } : undefined);
      assert.equal(result.usage?.input_tokens, provider === 'bob' ? 3000 : undefined);
      assert.deepEqual(result.turnUsage, ['qoder', 'junie'].includes(provider) ? { input_tokens: 20, output_tokens: 10, cache_read_input_tokens: 60, cache_creation_input_tokens: 20 } : undefined);
    });

    test(`test_turn_${provider}Compact_usesItsCommandOrExplains`, async (t) => {
      const result = await turn(t, provider, { args: ['--resume', 'old-session', '/compact'], servers: {} });

      const command = { qoder: '/compact', bob: '/compact', devin: '/compact', junie: '/compress' }[provider];
      assert.equal(result.code, command ? 0 : 1, result.result?.result);
      assert.deepEqual(requests(result, 'session/prompt').map(({ prompt }) => prompt[0].text), command ? [command] : []);
      if (!command) assert.match(result.result.result, /shortens long conversations by itself/);
    });

    test(`test_catalogs_${provider}_listsItsModelsWithTheirEfforts`, async (t) => {
      const f = agentHome(t, provider);

      await f.cli(['add']);

      const label = { qoder: 'Qoder', junie: 'JetBrains Junie', bob: 'IBM Bob', droid: 'Factory Droid', augment: 'Augment Code', devin: 'Devin' }[provider];
      const efforts = provider === 'augment' ? ['low', 'medium', 'high'] : ['low', 'high', 'max'];
      assert.deepEqual(f.config().models.map(({ displayName, model, connection, reasoningEfforts }) => [displayName, model, connection, reasoningEfforts]), provider === 'bob'
        ? [[`Auto (${label})`, 'auto', provider, []]]
        : [[`Model A (${label})`, 'model-a', provider, []], [`Model B (${label})`, 'vendor/model-b', provider, efforts]]);
      assert.equal(f.record().some(({ method }) => method === 'session/prompt'), false);
      const session = f.record().find(({ method }) => method === 'session/new').params;
      assert.notEqual(session.cwd, os.tmpdir());
    });

    test(`test_catalogs_${provider}SignedOut_asksForASignIn`, async (t) => {
      const f = agentHome(t, provider, { signedOut: true });

      const { catalogs, problems } = await f.state('catalogs', provider);

      assert.deepEqual([catalogs, problems], [[], [{ provider, reason: 'signedOut' }]]);
    });

    test(`test_signIn_${provider}_usesTheLoginTheBridgeReads`, async (t) => {
      const f = agentHome(t, provider);

      const { stdout } = await f.cli(['sign-in', provider]);
      await f.cli(['add', provider, provider === 'bob' ? 'auto' : 'model-a']);

      const [signIn, ...later] = f.record().filter(({ argv }) => argv);
      assert.deepEqual(signIn.argv, { qoder: ['login'], junie: [], bob: [], droid: [], augment: ['auth', 'login'], devin: ['auth', 'login'] }[provider]);
      const place = ({ environment: { HOME, QODER_CONFIG_DIR, AUGMENT_CACHE_DIR, FACTORY_HOME_OVERRIDE, XDG_DATA_HOME, JUNIE_HOME } }) => [HOME, QODER_CONFIG_DIR, AUGMENT_CACHE_DIR, FACTORY_HOME_OVERRIDE, XDG_DATA_HOME, JUNIE_HOME];
      assert.deepEqual(place(later.at(-1)), place(signIn));
      assert.ok(signIn.cwd.startsWith(path.join(f.bridge, 'agents', provider)), 'not the folder Terminal opened in');
      const typed = { junie: '/account', bob: '/login', droid: '/login' }[provider];
      if (typed) assert.ok(stdout.includes(typed), stdout);
    });

    test(`test_runtime_${provider}_givesTheAdapterItsOwnFolder`, (t) => {
      const directory = temporary(t);
      const { command, codexToolsOnly, resellsModels, nativeFork } = providerRegistry[provider];
      const { nativeEnvironment } = nativeRuntime({ connections: [], [`${command}Path`]: '/test/tool' }, { slug: 'x', provider, model: 'm' }, undefined, { credentialsDirectory: directory }).config;

      assert.deepEqual([nativeEnvironment.CODEX_BRIDGE_PROVIDER, nativeEnvironment[variable(provider)]], [provider, '/test/tool']);
      assert.equal(nativeEnvironment.CODEX_BRIDGE_AGENT_HOME, path.join(directory, 'agents', provider));
      assert.deepEqual([codexToolsOnly, resellsModels, nativeFork, DEFAULTS[`${command}Path`]], [true, true, false, command]);
    });
  }

  /** Runs the check the service makes when it starts, in a process whose environment is the test's. */
  function capabilities({ start, bridge, bin }, provider) {
    const script = `import { claudeCapabilities } from ${JSON.stringify(new URL('../src/claudeRunner.js', import.meta.url).href)};
      const { ok } = await claudeCapabilities(${JSON.stringify(path.join(bin, providerRegistry[provider].command))}, ${JSON.stringify(provider)}, ${JSON.stringify(bridge)});
      if (!ok) process.exitCode = 1;`;
    return start(['--input-type=module', '-e', script]);
  }

  /** A bridge home whose only CLI is the stand-in for one agent. */
  function agentHome(t, provider, setup = {}) {
    const home = temporary(t);
    const bridge = path.join(home, '.codex-claude-bridge');
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bridge, { mode: 0o700 });
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(home, 'package.json'), '{"type":"module"}');
    fs.writeFileSync(path.join(bin, providerRegistry[provider].command), fs.readFileSync(fakeAgent, 'utf8').replace(/^#!.*/, `#!${process.execPath}`), { mode: 0o755 });
    const configFile = path.join(bridge, 'config.json');
    fs.writeFileSync(configFile, JSON.stringify({ port: 18787, models: [], connections: [] }));
    const record = path.join(home, 'record.jsonl');
    const env = { HOME: home, PATH: bin, CODEX_CLAUDE_BRIDGE_HOME: bridge, FAKE_AGENT: JSON.stringify({ ...setup, provider, record }) };
    const start = (args, more = {}) => {
      const child = run(process.execPath, args, { env: { ...env, ...more }, cwd: home });
      child.child.stdin.end();
      return child;
    };
    const script = (name) => fileURLToPath(new URL(`../scripts/${name}`, import.meta.url));
    return {
      home, bridge, bin, start, record: () => lines(record), config: () => JSON.parse(fs.readFileSync(configFile, 'utf8')),
      cli: (args) => start([script('codexbridge.js'), ...args]), state: async (...args) => JSON.parse((await start([script('app-state.js'), ...args])).stdout),
    };
  }

  for (const provider of ['droid', 'devin']) test(`test_turn_${provider}ToolSearch_isNotAnActionOfItsOwn`, async (t) => {
    const result = await turn(t, provider, { text: 'internal' });

    assert.equal(result.code, 0, result.result?.result);
  });

  for (const [stuck, provider] of [['model', 'qoder'], ['brave_mode', 'junie'], ['autonomy_level', 'droid'], ['thought_level', 'augment']]) test(`test_turn_${provider}StuckOn_${stuck}_neverSendsThePrompt`, async (t) => {
    const result = await turn(t, provider, { setup: { stuck }, args: ['--effort', 'high'] });

    assert.equal(result.code, 1);
    assert.match(result.result.result, /did not confirm/);
    assert.deepEqual(requests(result, 'session/prompt'), []);
  });

  test('test_turn_bobInAnotherMode_neverSendsThePrompt', async (t) => {
    for (const args of [[], ['--resume', 'old-session']]) {
      const result = await turn(t, 'bob', { setup: { mode: 'agent' }, args });

      assert.equal(result.code, 1);
      assert.match(result.result.result, /not in its Codex-only mode/);
      assert.deepEqual(requests(result, 'session/prompt'), []);
    }
    const { record } = await turn(t, 'bob');
    assert.deepEqual(requests({ record }, 'session/new')[0]._meta, { 'bob/mode': 'codex-bridge' });
  });

  test('test_turn_bobThatLeavesItsMode_stopsBeforeOrDuringThePrompt', async (t) => {
    const during = await turn(t, 'bob', { text: 'leavesMode' });
    const byOption = await turn(t, 'bob', { text: 'leavesModeByOption' });
    const before = await turn(t, 'bob', { setup: { laterMode: 'agent' }, args: ['--resume', 'old-session', '/compact'], servers: {} });

    for (const result of [during, byOption, before]) {
      assert.equal(result.code, 1);
      assert.match(result.result.result, /not in its Codex-only mode/);
    }
    assert.deepEqual(requests(before, 'session/prompt'), []);
  });

  const conflicts = [{ earlierMode: 'agent' }, { earlierMode: 'codex-bridge', mode: 'agent' }, { earlierOption: 'agent', earlierMode: 'codex-bridge' }];

  test('test_turn_bobThatSaysTwoModes_neverSendsThePrompt', async (t) => {
    for (const setup of conflicts) {
      const result = await turn(t, 'bob', { setup, args: ['--resume', 'old-session'] });

      assert.match(result.result.result, /not in its Codex-only mode/, JSON.stringify(setup));
      assert.deepEqual(requests(result, 'session/prompt'), []);
    }
  });

  test('test_catalogs_bobInAnotherMode_offersNoModel', async (t) => {
    for (const setup of [{ mode: 'agent' }, ...conflicts]) {
      const f = agentHome(t, 'bob', setup);

      const { catalogs, problems } = await f.state('catalogs', 'bob');

      assert.deepEqual([catalogs, problems], [[], [{ provider: 'bob', reason: 'failed' }]], JSON.stringify(setup));
    }
  });

  const probe = { toolCallId: 'c1', title: 'x', name: 'mcp__codex__read_probe' };
  const calls = (provider) => new AgentToolCalls(provider, new Set(['read_probe']));

  test('test_permit_callAnnouncedWithoutItsTool_isRefused', () => {
    const bob = calls('bob');
    bob.update({ toolCallId: 'c1', title: 'x' });

    assert.equal(bob.permit(probe), false, 'a request cannot vouch for itself');
  });

  test('test_permit_requestBeforeTheAnnouncement_usesUpTheDecision', () => {
    const bob = calls('bob');

    assert.equal(bob.permit(probe), false);
    bob.update(probe);
    assert.equal(bob.permit(probe), false);
  });

  test('test_permit_requestOfAFinishedCall_isRefused', () => {
    for (const status of ['completed', 'failed']) {
      const bob = calls('bob');
      bob.update(probe);

      assert.equal(bob.permit({ ...probe, status }), false, status);
    }
  });

  test('test_calls_junieToolMarkedAsItsOwn_isRefusedAndStopsTheTurn', () => {
    const marked = (isMcp) => ({ toolCallId: 'c1', title: 'read_probe', _meta: { is_mcp_tool_call: isMcp } });
    const junie = calls('junie');
    junie.update(marked(true));

    assert.equal(junie.permit(marked(false)), false);
    assert.throws(() => junie.update({ ...marked(false), status: 'completed' }), /changed a call/);
    const unmarked = calls('junie');
    unmarked.update(marked(true));
    assert.equal(unmarked.permit({ toolCallId: 'c1', title: 'read_probe' }), true, 'it can leave the mark out');
  });

  test('test_calls_titleWithAnotherNameOrMark_isRefusedAndStopsTheTurn', () => {
    for (const [provider, title, _meta] of [['junie', 'read_probe', { is_mcp_tool_call: true }], ['augment', 'read_probe_codex']]) {
      for (const extra of [{}, { _meta }]) {
        const agent = calls(provider);
        agent.update({ toolCallId: 'c1', title, _meta });
        assert.equal(agent.permit({ toolCallId: 'c1', title, name: 'Execute', ...extra }), false, provider);
        assert.throws(() => agent.update({ toolCallId: 'c1', title, name: 'Execute', status: 'completed', ...extra }), /changed a call/);
      }
    }
    const junie = calls('junie');
    junie.update({ toolCallId: 'c1', title: 'read_probe', _meta: { is_mcp_tool_call: true } });
    assert.throws(() => junie.update({ toolCallId: 'c1', status: 'completed', _meta: { is_mcp_tool_call: false } }), /changed a call/, 'without a title');
  });

  test('test_launch_turnFilesThatCannotBeWritten_leaveNoFolder', (t) => {
    const home = path.join(temporary(t), 'junie');
    const made = [];
    const { mkdtempSync, writeFileSync } = fs;
    t.mock.method(fs, 'mkdtempSync', (...args) => { made.push(mkdtempSync(...args)); return made.at(-1); });
    t.mock.method(fs, 'writeFileSync', (file, ...rest) => {
      if (String(file).startsWith(made[0])) throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
      return writeFileSync(file, ...rest);
    });

    assert.throws(() => agentLaunch('junie', { home }), /no space left/);
    assert.equal(fs.existsSync(made.at(-1)), false);
  });

  test('test_turn_bobPermissionWithTheSameTitle_isRefusedForAnotherOrNoTool', async (t) => {
    assert.deepEqual(answers(await turn(t, 'bob', { text: 'sameTitle' })), ['no', 'no']);
  });

  test('test_turn_agentWithoutItsCompactCommand_reportsNoSize', async (t) => {
    const { result } = await turn(t, 'bob', { setup: { withoutCompact: true } });

    const { result: failed } = await turn(t, 'bob', { setup: { withoutCompact: true }, text: 'failsAfterUsage' });

    assert.deepEqual([result.modelUsage, result.usage], [undefined, undefined]);
    assert.deepEqual([failed.is_error, failed.modelUsage], [true, undefined]);
  });

  test('test_calls_argumentsNobodyNeeds_areNotKept', () => {
    const large = { text: 'x'.repeat(1_000_000) };
    const offered = new Set(['read_probe']);
    const droid = new AgentToolCalls('droid', offered);
    for (let index = 0; index < 5; index++) droid.update({ toolCallId: `n${index}`, name: 'Execute', title: 'Execute', rawInput: large });
    droid.update({ toolCallId: 'c1', name: 'codex__read_probe', title: 'x', rawInput: large });
    const qoder = new AgentToolCalls('qoder', offered);
    const request = (toolCallId) => ({ toolCallId, title: 'x', rawInput: large, _meta: { qoder: { toolName: 'mcp__codex__read_probe' } } });

    assert.ok(droid.retainedBytes > 0 && droid.retainedBytes < 10_000, String(droid.retainedBytes));
    assert.equal(qoder.permit(request('q1')), true);
    assert.ok(qoder.retainedBytes > 1_000_000, 'its arguments are still to be shown');
    assert.deepEqual(qoder.update({ ...request('q1'), rawInput: undefined }).input, large);
    assert.ok(qoder.retainedBytes < 10_000, String(qoder.retainedBytes));
  });

  test('test_discovery_junieInterrupted_removesItsTurnFolder', async (t) => {
    const f = agentHome(t, 'junie', { stalled: true });
    const scratch = temporary(t);
    const discovery = f.start([fileURLToPath(new URL('../scripts/codexbridge.js', import.meta.url)), 'add'], { TMPDIR: scratch });
    const ended = assert.rejects(discovery, { signal: 'SIGTERM' });
    let hasEnded = false;
    ended.catch(() => {}).finally(() => { hasEnded = true; });
    for (const deadline = Date.now() + 10_000; !f.record().some(({ method }) => method === 'session/new'); await new Promise((resolve) => setTimeout(resolve, 20))) {
      if (hasEnded || Date.now() > deadline) { discovery.child.kill('SIGKILL'); assert.fail('The discovery never opened a session'); }
    }
    assert.notDeepEqual(fs.readdirSync(scratch), []);

    discovery.child.kill('SIGTERM');
    await ended;

    assert.deepEqual(fs.readdirSync(scratch).filter((name) => name.startsWith('ccb-')), []);
  });

  test('test_launch_bobSettingsBeingWritten_waitsAndKeepsThem', async (t) => {
    const home = temporary(t);
    const file = path.join(home, '.bob/settings/settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"licenseCon');
    const writer = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').writeFileSync(${JSON.stringify(file)}, '{"licenseConsent":true}'), 150)`]);
    const written = new Promise((resolve) => writer.on('close', resolve));

    agentLaunch('bob', { home }).close();
    await written;

    const settings = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual([settings.licenseConsent, settings.session.defaultMode], [true, 'codex-bridge']);
  });

  test('test_launch_bobSettingsUnreadable_explainsAndKeepsThem', (t) => {
    const home = temporary(t);
    const file = path.join(home, '.bob/settings/settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"licenseCon');

    assert.throws(() => agentLaunch('bob', { home }), /settings\.json.*repair or delete/);
    assert.equal(fs.readFileSync(file, 'utf8'), '{"licenseCon');
  });

  test('test_launch_bobSettingsAlreadyRight_areNotWrittenAgain', (t) => {
    const home = temporary(t);
    agentLaunch('bob', { home }).close();
    const file = path.join(home, '.bob/settings/settings.json');
    const asBobWrites = JSON.stringify({ licenseConsent: true, ...JSON.parse(fs.readFileSync(file, 'utf8')) });
    fs.writeFileSync(file, asBobWrites);

    agentLaunch('bob', { home }).close();

    assert.equal(fs.readFileSync(file, 'utf8'), asBobWrites);
  });

  test('test_turn_bobSettings_keepWhatTheSignInWrote', async (t) => {
    const home = temporary(t);
    const file = path.join(home, '.bob/settings/settings.json');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ licenseConsent: true, session: { defaultMode: 'agent', other: 1 } }));

    await turn(t, 'bob', { home });

    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { licenseConsent: true, session: { defaultMode: 'codex-bridge', other: 1, maxTurns: 0 }, telemetry: { enabled: false } });
  });

  test('test_turn_junieTurnFolder_isRemovedAfterwards', async (t) => {
    const { record: [{ argv }] } = await turn(t, 'junie');

    const folder = argv.find((arg) => arg.startsWith('--mcp-location=')).slice('--mcp-location='.length);
    assert.equal(fs.existsSync(folder), false);
  });

  test('test_turn_devinConfiguration_turnsItsToolsOff', async (t) => {
    const { record: [{ files: [[, text]] }] } = await turn(t, 'devin');

    const config = JSON.parse(text);
    for (const tool of ['exec', 'edit', 'write', 'webfetch', 'web_search', 'computer', 'skill', 'run_subagent']) assert.ok(config.disabled_tools.includes(tool), tool);
    assert.deepEqual(config.permissions.allow, ['mcp__codex__*']);
    assert.ok(Object.values(config.read_config_from).every((value) => value === false));
  });

  test('test_launch_agentFolder_isPrivateAndWrittenOnlyWhenItChanges', (t) => {
    const home = path.join(temporary(t), 'agents', 'droid');
    agentLaunch('droid', { home }).close();
    const file = path.join(home, '.factory/mcp.json');
    const before = fs.statSync(file);
    agentLaunch('droid', { home }).close();

    assert.equal(fs.statSync(home).mode & 0o777, 0o700);
    assert.equal(before.mode & 0o777, 0o600);
    assert.equal(fs.statSync(file).ino, before.ino);
  });

  /** Runs the command Droid runs before each tool. */
  function gate(t, input) {
    const launch = agentLaunch('droid', { home: path.join(temporary(t), 'droid') });
    const settings = JSON.parse(fs.readFileSync(launch.args[launch.args.indexOf('--settings') + 1], 'utf8'));
    const [{ matcher, hooks: [{ command }] }] = settings.hooks.PreToolUse;
    assert.equal(matcher, '*');
    return spawnSync('/bin/sh', ['-c', command], { input }).status;
  }

  for (const [name, input, status] of [
    ['codexTool', { tool_name: 'codex__exec_command', tool_input: {} }, 0], ['codexToolLongName', { tool_name: 'mcp__codex__exec_command' }, 0], ['toolSearch', { tool_name: 'ToolSearch' }, 0],
    ['shell', { tool_name: 'Execute' }, 2], ['shellNamingACodexTool', { tool_name: 'Execute', tool_input: { command: '"tool_name":"codex__exec_command"' } }, 2],
    ['listOfNames', { tool_name: ['codex__read_probe'] }, 2],
    ['otherServer', { tool_name: 'linear__create' }, 2], ['noName', {}, 2], ['notJson', undefined, 2],
  ]) test(`test_droidGate_${name}_exits${status}`, (t) => {
    assert.equal(gate(t, input === undefined ? '{"tool_name":"ToolSearch"' : JSON.stringify(input)), status);
  });

  test('test_workspace_isolatedAgent_neverSeesTheProjectNorAProtectedOne', (t) => {
    const project = temporary(t);

    const plain = providerWorkspace(project);
    const isolated = providerWorkspace(project, { isolate: true });

    assert.deepEqual([plain.cwd, plain.isolated, plain.protectedProject], [project, false, false]);
    assert.deepEqual([isolated.isolated, isolated.protectedProject], [true, false]);
    assert.notEqual(isolated.cwd, project);
    assert.deepEqual(fs.readdirSync(isolated.cwd), []);
    assert.equal(providerWorkspace(project, { isolate: true }).cwd, isolated.cwd, 'a later turn must find the same session');
    if (process.platform === 'darwin') assert.equal(providerWorkspace('/Volumes/fixture/x').protectedProject, true);
    assert.equal(providerWorkspace(undefined, { isolate: true }).isolated, true);
  });

  test('test_app_everyCli_hasItsNameAndLogo', () => {
    const app = new URL('../macos/Sources/', import.meta.url);
    const names = fs.readFileSync(new URL('BridgeProvider.swift', app), 'utf8');
    for (const provider of agents) {
      assert.ok(names.includes(`"${provider}": "${providerRegistry[provider].label}"`), provider);
      assert.ok(fs.existsSync(new URL(`Assets.xcassets/provider-${provider}.imageset/${provider}.svg`, app)), provider);
    }
  });

  test('test_registry_agentsThatCanActAlone_warnBeforeConnecting', () => {
    for (const provider of ['droid', 'augment', 'devin']) assert.ok(providerRegistry[provider].warning, provider);
    for (const provider of ['qoder', 'junie', 'bob']) assert.equal(providerRegistry[provider].warning, undefined, provider);
  });
});
