import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureRoute, pauseRoute, resumeRoute } from '../scripts/configure-route.js';
import { execFileSync, spawn } from 'node:child_process';
import http from 'node:http';
import { healthProof, readLocalAuth } from '../src/localAuth.js';

async function isolatedInstaller(t, health = 'valid', providers = ['claude'], discovery = {}) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-installer-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const scripts = path.join(directory, 'scripts');
  const bin = path.join(directory, 'bin');
  const home = path.join(directory, 'test-home');
  fs.mkdirSync(scripts);
  fs.mkdirSync(path.join(directory, 'src'));
  for (const name of ['localAuth.js', 'acpAgents.js', 'acpSession.js', 'apiAddress.js', 'apiModels.js', 'apiProviders.js', 'connections.js', 'credentials.js', 'modelConfig.js', 'models.json', 'providerPrivacy.js', 'providerRegistry.js', 'providerStatus.js']) fs.copyFileSync(new URL(`../src/${name}`, import.meta.url), path.join(directory, 'src', name));
  fs.writeFileSync(path.join(directory, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(bin);
  fs.mkdirSync(path.join(home, '.codex'), { recursive: true });
  for (const name of ['install.sh', 'start.sh', 'stop.sh', 'restart.sh', 'port.sh', 'connect.sh', 'keep-running.sh', 'launch-agent.sh', 'uninstall.sh', 'configure-route.js', 'bridge-endpoint.js', 'health-probe.js', 'discover-models.js', 'config-lock.js', 'accounts.js', 'codexbridge.js', 'node-runtime.js']) {
    const source = fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8');
    fs.writeFileSync(path.join(scripts, name), source.replace(/\$HOME\b/g, '$TEST_INSTALLER_HOME')); // Redirect script paths in the test copy without changing HOME or touching the user's service/config.
  }
  for (const [name, script] of Object.entries({ npm: 'exit 0', zsh: 'exit 1', launchctl: '[ "$1" != print ]', lsof: 'exit 1', curl: 'exit 0', sleep: 'exit 0' })) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  }
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  for (const provider of providers) fs.writeFileSync(path.join(bin, provider), `#!${process.execPath}\n${fs.readFileSync(new URL('./fixtures/discovery-cli.js', import.meta.url), 'utf8')}`, { mode: 0o755 });
  const config = path.join(home, '.codex/config.toml');
  const healthRequests = [];
  const endpoint = http.createServer((req, res) => {
    healthRequests.push(req.url);
    const mode = typeof health === 'function' ? health() : health;
    if (mode === 'invalid-json') return res.end('not json');
    if (mode === 'impostor') return res.end(JSON.stringify({ ok: true }));
    const auth = readLocalAuth(path.join(home, '.codex-claude-bridge'));
    const challenge = new URL(req.url, 'http://localhost').searchParams.get('challenge');
    res.end(JSON.stringify(healthProof(auth, challenge, endpoint.address().port)));
  });
  await new Promise((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => { endpoint.closeAllConnections(); endpoint.close(); });
  const port = endpoint.address().port;
  const run = (name, env = {}, args = []) => new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', [path.join(scripts, name), ...args], { env: { ...process.env, CODEX_CLAUDE_BRIDGE_PORT: String(port), TEST_INSTALLER_HOME: home, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`, DISCOVERY_FIXTURE: JSON.stringify(discovery), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (data) => { stdout += data; });
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    const timer = setTimeout(() => child.kill('SIGKILL'), 15000);
    child.on('close', (status) => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
  });
  return { bin, config, run, home, port, healthRequests };
}

test('reinstalling on a different port updates only the managed Codex route', async (t) => {
  const installer = await isolatedInstaller(t);
  fs.writeFileSync(installer.config, 'openai_base_url = "http://127.0.0.1:18787/backend-api/codex" # codex-claude-bridge\nmodel = "gpt-test"\n');
  const result = await installer.run('install.sh');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(fs.readFileSync(path.join(installer.home, '.codex-claude-bridge/config.json'))).port, installer.port);
  assert.equal(fs.readFileSync(installer.config, 'utf8'), `openai_base_url = "http://127.0.0.1:${installer.port}/${readLocalAuth(path.join(installer.home, '.codex-claude-bridge')).token}/backend-api/codex" # codex-claude-bridge\nmodel = "gpt-test"\n`);
});

test('Homebrew Node upgrades leave the launcher and saved LaunchAgent executable', async (t) => {
  const installer = await isolatedInstaller(t);
  const prefix = path.join(installer.home, 'fake brew');
  const formula = 'node@22';
  const nodeAt = (version) => path.join(prefix, 'Cellar', formula, version, 'bin/node');
  const oldNode = nodeAt('22.1.0_1');
  const newNode = nodeAt('22.1.0_2');
  const opt = path.join(prefix, 'opt', formula);
  const stableNode = path.join(opt, 'bin/node');
  for (const executable of [oldNode, newNode]) {
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(executable, `#!/bin/sh\nexec "${process.execPath}" "$@"\n`, { mode: 0o755 });
  }
  const keg = (executable) => path.dirname(path.dirname(executable));
  fs.mkdirSync(path.dirname(opt));
  fs.symlinkSync(keg(oldNode), opt);
  const preload = 'data:text/javascript,' + encodeURIComponent(
    "Object.defineProperty(process, 'execPath', { value: process.env.TEST_BREW_NODE });",
  );

  const result = await installer.run('install.sh', { NODE_OPTIONS: `--import=${preload}`, TEST_BREW_NODE: oldNode });
  assert.equal(result.status, 0, result.stderr);
  const plist = fs.readFileSync(path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist'), 'utf8');
  assert.ok(plist.includes(`<string>${stableNode}</string>`));
  assert.ok(plist.includes(`<string>${path.dirname(stableNode)}:`));

  fs.unlinkSync(opt);
  fs.symlinkSync(keg(newNode), opt);
  fs.rmSync(keg(oldNode), { recursive: true });
  assert.equal(fs.realpathSync(stableNode), fs.realpathSync(newNode));
  const launcher = path.join(installer.home, '.local/bin/codexbridge');
  const help = await new Promise((resolve, reject) => {
    const child = spawn(launcher, ['--help'], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stderr = '';
    child.stdout.resume();
    child.stderr.on('data', (data) => { stderr += data; });
    child.on('error', reject);
    child.on('close', (status) => resolve({ status, stderr }));
  });
  assert.equal(help.status, 0, help.stderr);
});

test('restart reloads the saved agent and proves health without changing configuration', async (t) => {
  const installer = await isolatedInstaller(t, 'valid', ['grok']);
  const providerCalls = path.join(installer.home, 'providers.log');
  const discovery = { DISCOVERY_FIXTURE: JSON.stringify({ record: providerCalls }) };
  assert.equal((await installer.run('install.sh', discovery)).status, 0);
  const bridge = path.join(installer.home, '.codex-claude-bridge');
  const plist = path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist');
  const files = [installer.config, plist, path.join(bridge, 'config.json'), path.join(bridge, 'local-auth.json'), providerCalls];
  const before = files.map((file) => fs.readFileSync(file, 'utf8'));
  const requestedBefore = installer.healthRequests.length;
  const calls = path.join(installer.home, 'launchctl.log');
  fs.writeFileSync(path.join(installer.bin, 'launchctl'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$RESTART_CALLS"\n[ "$1" != print ]\n', { mode: 0o755 });
  fs.writeFileSync(path.join(installer.bin, 'plutil'), '#!/bin/sh\ncase "$2" in Label) echo com.codex-claude-bridge;; ProgramArguments.0|ProgramArguments.1) command -v node;; *) exit 1;; esac\n', { mode: 0o755 });

  const result = await installer.run('restart.sh', { ...discovery, RESTART_CALLS: calls, CODEX_CLAUDE_BRIDGE_PORT: '1' });

  assert.equal(result.status, 0, result.stderr);
  const launchCalls = fs.readFileSync(calls, 'utf8');
  assert.match(launchCalls, /^bootout gui\/\d+\/com\.codex-claude-bridge$/m);
  assert.match(launchCalls, /^bootstrap gui\/\d+ /m);
  assert.ok(installer.healthRequests.length > requestedBefore);
  assert.deepEqual(files.map((file) => fs.readFileSync(file, 'utf8')), before);
  const token = readLocalAuth(bridge).token;
  assert.equal(installer.healthRequests.slice(requestedBefore).some((url) => url.includes(token)), false);
});

test('restart leaves launchd alone when the saved Node executable is missing', async (t) => {
  const installer = await isolatedInstaller(t);
  const plist = path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist');
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  fs.writeFileSync(plist, 'stub');
  const calls = path.join(installer.home, 'launchctl.log');
  fs.writeFileSync(path.join(installer.bin, 'launchctl'), '#!/bin/sh\n: > "$RESTART_CALLS"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(installer.bin, 'plutil'), '#!/bin/sh\ncase "$2" in Label) echo com.codex-claude-bridge;; ProgramArguments.0) echo /nonexistent/node;; ProgramArguments.1) command -v node;; *) exit 1;; esac\n', { mode: 0o755 });

  const result = await installer.run('restart.sh', { RESTART_CALLS: calls });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Node executable is unavailable/);
  assert.equal(fs.existsSync(calls), false);
  assert.deepEqual(installer.healthRequests, []);
});

test('uninstall restores the direct route even when the bridge line is the entire config', async (t) => {
  const installer = await isolatedInstaller(t);
  fs.writeFileSync(installer.config, 'openai_base_url = "http://127.0.0.1:18787/backend-api/codex" # codex-claude-bridge\n');
  const result = await installer.run('uninstall.sh');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(installer.config, 'utf8'), '');
});

// Reproduce this M1's selected custom provider without touching its real config.
test('custom ChatGPT provider installs and uninstalls without losing unrelated settings', async (t) => {
  const installer = await isolatedInstaller(t);
  const original = 'model_provider = "openai-custom"\nmodel = "gpt-test"\n[model_providers."openai-custom"]\nname = "OpenAI"\nbase_url = "https://chatgpt.com/backend-api/codex" # owner choice\nwire_api = "responses"\n';
  fs.writeFileSync(installer.config, original);
  assert.equal((await installer.run('install.sh')).status, 0);
  assert.match(fs.readFileSync(installer.config, 'utf8'), /base_url = "http:\/\/127.0.0.1:\d+\/[a-f0-9]{64}\/backend-api\/codex/);
  assert.equal((await installer.run('uninstall.sh')).status, 0);
  assert.equal(fs.readFileSync(installer.config, 'utf8'), original);
});

test('custom non-ChatGPT endpoints are rejected before service installation', async (t) => {
  const installer = await isolatedInstaller(t);
  const original = 'model_provider = "private"\n[model_providers.private]\nbase_url = "https://example.test/private"\n';
  fs.writeFileSync(installer.config, original);
  assert.notEqual((await installer.run('install.sh')).status, 0);
  assert.equal(fs.readFileSync(installer.config, 'utf8'), original);
  assert.equal(fs.existsSync(path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist')), false);
});

test('uninstall restores a managed provider even after selecting another provider', () => {
  const original = 'model_provider = "custom"\n[model_providers.custom]\nbase_url = "https://chatgpt.com/backend-api/codex"\n';
  const installed = configureRoute(original, 'http://127.0.0.1:18787/backend-api/codex');
  assert.equal(configureRoute(installed.replace('model_provider = "custom"', 'model_provider = "openai"'), '', true), original.replace('model_provider = "custom"', 'model_provider = "openai"'));
});

test('pausing the bridge restores the direct OpenAI route and start restores the bridge route', () => {
  const original = 'model = "gpt-test"\n';
  const localRoute = 'http://127.0.0.1:18787/secret/backend-api/codex';
  const installed = configureRoute(original, localRoute);

  const paused = pauseRoute(installed);

  assert.match(paused, /^openai_base_url = "https:\/\/chatgpt\.com\/backend-api\/codex" # codex-claude-bridge\n/);
  assert.equal(pauseRoute(paused), paused);
  assert.equal(resumeRoute(paused, localRoute), installed);
  assert.equal(configureRoute(paused, '', true), original);
});

test('pausing a selected custom provider preserves its original route for uninstall', () => {
  const original = 'model_provider = "custom"\nmodel = "gpt-test"\n[model_providers.custom]\nname = "OpenAI"\nbase_url = "https://chatgpt.com/backend-api/codex"\nwire_api = "responses"\n';
  const localRoute = 'http://127.0.0.1:18787/secret/backend-api/codex';
  const installed = configureRoute(original, localRoute);

  const paused = pauseRoute(installed);

  assert.match(paused, /base_url = "https:\/\/chatgpt\.com\/backend-api\/codex" # codex-claude-bridge original=/);
  assert.equal(resumeRoute(paused, localRoute), installed);
  assert.equal(configureRoute(paused, '', true), original);
});

test('pausing or resuming refuses a managed route changed to another endpoint', () => {
  const localRoute = 'http://127.0.0.1:18787/secret/backend-api/codex';
  const installed = configureRoute('model = "gpt-test"\n', localRoute);
  const changed = installed.replace(localRoute, 'https://example.test/codex');

  assert.throws(() => pauseRoute(changed), /no longer points to the bridge/i);
  assert.throws(() => resumeRoute(changed, localRoute), /no longer points to the bridge/i);
});

for (const health of ['impostor', 'invalid-json']) test(`installer refuses ${health} health responses before changing Codex route`, async (t) => {
  const installer = await isolatedInstaller(t, health);
  const original = 'model = "gpt-test"\n';
  fs.writeFileSync(installer.config, original);

  const result = await installer.run('install.sh');

  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(installer.config, 'utf8'), original);
  assert.ok(installer.healthRequests.length > 0);
  const token = readLocalAuth(path.join(installer.home, '.codex-claude-bridge')).token;
  assert.equal(installer.healthRequests.some((url) => url.includes(token)), false);
  assert.match(result.stderr, /identity|proof|start/i);
});

for (const providers of [['grok'], ['claude', 'grok'], ['agy'], ['claude', 'grok', 'agy']]) test(`installer discovers ${providers.join(' and ')} without manual model config`, async (t) => {
  const installer = await isolatedInstaller(t, 'valid', providers);

  const result = await installer.run('install.sh');

  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(installer.home, '.codex-claude-bridge/config.json')));
  const visible = config.models.filter((model) => !model.hidden && !model.discoveryHidden);
  const expected = providers.map((name) => name === 'agy' ? 'antigravity' : name);
  assert.deepEqual([...new Set(visible.map((model) => model.provider ?? 'claude'))].sort(), expected.sort());
  const plist = fs.readFileSync(path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist'), 'utf8');
  for (const provider of providers) assert.ok(plist.includes(path.dirname(config[`${provider}Path`])));
});

for (const providers of [[], ['grok']]) test(`test_installer_${providers.length ? 'loggedOutProvider' : 'noProvider'}_installsWithNoModelsAndAWarning`, async (t) => {
  const installer = await isolatedInstaller(t, 'valid', providers, { grok: { loggedIn: false } });
  fs.writeFileSync(installer.config, 'model = "gpt-test"\n');

  const result = await installer.run('install.sh');

  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(fs.readFileSync(path.join(installer.home, '.codex-claude-bridge/config.json')));
  assert.deepEqual(config.models, []);
  assert.doesNotMatch(result.stdout, /choose a detected/);
  assert.match(result.stderr, /No provider is ready\. Sign in to a supported CLI \(Claude Code, .*, or Devin\) and rerun the installer, or add an API account in Codex Bridge Settings → Providers\./);
  assert.doesNotMatch(result.stderr, /private-token-do-not-print/);
  assert.match(fs.readFileSync(installer.config, 'utf8'), /^openai_base_url = "http:\/\/127\.0\.0\.1:\d+\/.+\/backend-api\/codex" # codex-claude-bridge$/m);
  const plist = fs.readFileSync(path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist'), 'utf8');
  const servicePath = plist.match(/<key>PATH<\/key><string>([^<]*)<\/string>/)[1];
  assert.equal(servicePath.split(':').includes(''), false, 'An empty PATH entry would search the working directory.');
});

// An API-only reinstall must preserve routes and must not claim that the user needs a CLI.
test('test_installer_existingApiRoutes_keepsThePickerWithoutSuggestingACli', async (t) => {
  const installer = await isolatedInstaller(t, 'valid', []);
  const directory = path.join(installer.home, '.codex-claude-bridge');
  const models = [{ slug: 'router--nemotron', displayName: 'Nemotron', provider: 'openrouter', connection: 'router', model: 'nvidia/nemotron' }];
  fs.mkdirSync(directory, { mode: 0o700 });
  fs.writeFileSync(path.join(directory, 'config.json'), JSON.stringify({
    connections: [{ id: 'router', provider: 'openrouter', name: 'OpenRouter' }],
    models,
  }));

  const result = await installer.run('install.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'config.json'))).models, models);
  assert.doesNotMatch(result.stderr, /No provider is ready/);
  assert.doesNotMatch(result.stdout, /choose a detected/);
  assert.match(result.stdout, /Quit and reopen/);
});

/** Writes the configuration, private URL and Codex route a 0.2.2 installation left, with one model hidden and Gemini removed. */
function install022(installer) {
  const bridgeHome = path.join(installer.home, '.codex-claude-bridge');
  const token = 'a'.repeat(64);
  const config = fs.readFileSync(new URL('./fixtures/config-0.2.2.json', import.meta.url), 'utf8').replaceAll('BIN', installer.bin);
  fs.mkdirSync(bridgeHome, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(bridgeHome, 'config.json'), config, { mode: 0o600 });
  fs.writeFileSync(path.join(bridgeHome, 'local-auth.json'), JSON.stringify({ token, installationId: 'b'.repeat(32) }), { mode: 0o600 });
  fs.writeFileSync(installer.config, `openai_base_url = "http://127.0.0.1:18787/${token}/backend-api/codex" # codex-claude-bridge\nmodel = "gpt-test"\n`);
  return { bridgeHome, token };
}

test('test_installer_over022Installation_keepsTheRouteAndRestoresDiscoveredModels', async (t) => {
  const installer = await isolatedInstaller(t, 'valid', ['claude', 'grok', 'agy']);
  const { bridgeHome, token } = install022(installer);

  const result = await installer.run('install.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(installer.config, 'utf8'), `openai_base_url = "http://127.0.0.1:${installer.port}/${token}/backend-api/codex" # codex-claude-bridge\nmodel = "gpt-test"\n`);
  assert.equal(JSON.parse(fs.readFileSync(path.join(bridgeHome, 'local-auth.json'))).token, token);
  const models = JSON.parse(fs.readFileSync(path.join(bridgeHome, 'config.json'))).models;
  // 0.2.2 restored the models remove and hide had hidden when discovery ran again; an explicit hidden flag stays.
  assert.deepEqual(models.map(({ slug, hidden, discoveryHidden }) => [slug, Boolean(hidden || discoveryHidden)]), [
    ['claude-opus-5-5', false], ['claude-fable-5-2', true], ['claude-fable-5-1', true], ['grok-4.7', false], ['gemini-4-hydrogen', false],
  ]);
  assert.equal(models.find(({ slug }) => slug === 'claude-fable-5-1').hidden, true);
  assert.doesNotMatch(result.stderr + result.stdout, new RegExp(token));
});

async function isolatedAppMigration(t, { failBootstrap = false } = {}) {
  const installer = await isolatedInstaller(t, 'valid', ['grok']);
  const previous = fs.realpathSync(path.dirname(installer.bin));
  const contents = path.join(previous, 'Applications/Codex Bridge.app/Contents');
  const payload = path.join(contents, 'Resources/bridge');
  const runtime = path.join(contents, 'Helpers/node');
  fs.mkdirSync(path.dirname(runtime), { recursive: true });
  fs.symlinkSync(process.execPath, runtime);
  fs.mkdirSync(payload, { recursive: true });
  fs.cpSync(path.join(previous, 'scripts'), path.join(payload, 'scripts'), { recursive: true });
  fs.cpSync(new URL('../src', import.meta.url), path.join(payload, 'src'), { recursive: true });
  fs.copyFileSync(path.join(previous, 'package.json'), path.join(payload, 'package.json'));
  fs.symlinkSync(fileURLToPath(new URL('../node_modules', import.meta.url)), path.join(payload, 'node_modules'));
  for (const name of ['app-state.js', 'migrate-app.sh', 'doctor.js']) {
    const source = fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url), 'utf8');
    fs.writeFileSync(path.join(payload, 'scripts', name), source
      .replace(/\$HOME\b/g, '$TEST_INSTALLER_HOME')
      .replace('const home = os.homedir();', 'const home = process.env.TEST_INSTALLER_HOME;'));
  }

  fs.writeFileSync(installer.config, '');
  fs.writeFileSync(path.join(previous, 'src/server.js'), '');
  const installed = await installer.run('install.sh');
  assert.equal(installed.status, 0, installed.stderr);
  const plist = path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist');
  const service = path.join(previous, 'loaded-runtime');
  const oldRuntime = execFileSync('/usr/bin/plutil', ['-extract', 'ProgramArguments.0', 'raw', '-o', '-', plist], { encoding: 'utf8' }).trim();
  fs.writeFileSync(service, oldRuntime);
  fs.writeFileSync(path.join(installer.bin, 'launchctl'), `#!/bin/sh
set -eu
case "$1" in
  print-disabled) printf '\\t\\t"com.codex-claude-bridge" => %s\\n' "\${MIGRATION_STATE:-enabled}";;
  print) test -f "$MIGRATION_SERVICE";;
  bootout) rm -f "$MIGRATION_SERVICE";;
  bootstrap)
    runtime="$(plutil -extract ProgramArguments.0 raw -o - "$3")"
    if [ "$MIGRATION_FAIL_BOOTSTRAP" = yes ] && [ "$runtime" = "$MIGRATION_APP_NODE" ]; then exit 1; fi
    printf '%s' "$runtime" > "$MIGRATION_SERVICE"
    ;;
  *) exit 1;;
esac
`, { mode: 0o755 });
  const stateFiles = [
    installer.config,
    path.join(installer.home, '.codex-claude-bridge/config.json'),
    path.join(installer.home, '.codex-claude-bridge/local-auth.json'),
  ];
  const invoke = (env = {}) => installer.run(path.relative(path.join(previous, 'scripts'), path.join(payload, 'scripts/migrate-app.sh')), {
    MIGRATION_SERVICE: service,
    MIGRATION_APP_NODE: runtime,
    MIGRATION_FAIL_BOOTSTRAP: failBootstrap ? 'yes' : 'no',
    ...env,
  });
  return { ...installer, invoke, stateFiles, runtime, payload, oldRuntime, plist, service };
}

test('app migration adopts the embedded runtime without changing existing Codex or model state', { skip: process.platform !== 'darwin' }, async (t) => {
  const fixture = await isolatedAppMigration(t);
  const before = fixture.stateFiles.map((file) => fs.readFileSync(file));
  const requestsBefore = fixture.healthRequests.length;

  const result = await fixture.invoke();

  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(fixture.service, 'utf8'), fixture.runtime);
  const job = fs.readFileSync(fixture.plist, 'utf8');
  assert.ok(job.includes(path.join(fixture.payload, 'src/server.js')));
  assert.ok(job.includes(`${path.dirname(fixture.runtime)}:`));
  assert.ok(fs.readFileSync(path.join(fixture.home, '.local/bin/codexbridge'), 'utf8').includes(path.join(fixture.payload, 'scripts/codexbridge.js')));
  assert.deepEqual(fixture.stateFiles.map((file) => fs.readFileSync(file)), before);
  assert.equal(fixture.healthRequests.length, requestsBefore + 1);
});

test('app migration restores the original LaunchAgent when loading the app service fails', { skip: process.platform !== 'darwin' }, async (t) => {
  const fixture = await isolatedAppMigration(t, { failBootstrap: true });
  const files = [...fixture.stateFiles, fixture.plist];
  const before = files.map((file) => fs.readFileSync(file));

  const result = await fixture.invoke();

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /The previous bridge is running again/);
  assert.equal(fs.readFileSync(fixture.service, 'utf8'), fixture.oldRuntime);
  assert.deepEqual(files.map((file) => fs.readFileSync(file)), before);
});

test('app migration leaves the running bridge alone if Codex points at another route', { skip: process.platform !== 'darwin' }, async (t) => {
  const fixture = await isolatedAppMigration(t);
  fs.writeFileSync(fixture.config, 'openai_base_url = "https://chatgpt.com/backend-api/codex"\n');
  const job = fs.readFileSync(fixture.plist);
  const requestsBefore = fixture.healthRequests.length;

  const result = await fixture.invoke();

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Could not verify the existing Codex route/);
  assert.equal(fs.readFileSync(fixture.service, 'utf8'), fixture.oldRuntime);
  assert.deepEqual(fs.readFileSync(fixture.plist), job);
  assert.equal(fixture.healthRequests.length, requestsBefore);
});

test('app migration leaves an intentionally stopped bridge alone', { skip: process.platform !== 'darwin' }, async (t) => {
  const fixture = await isolatedAppMigration(t);
  const job = fs.readFileSync(fixture.plist);

  const result = await fixture.invoke({ MIGRATION_STATE: 'disabled' });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Start Bridge in the menu bar app before migrating/);
  assert.equal(fs.readFileSync(fixture.service, 'utf8'), fixture.oldRuntime);
  assert.deepEqual(fs.readFileSync(fixture.plist), job);
});

/** Installs against a launchctl that remembers loaded and disabled services, like launchd does. */
async function isolatedService(t) {
  let state;
  let survives = false; // A bridge that answers without launchd.
  let healthy = true;
  const health = () => ((fs.existsSync(path.join(state, 'loaded')) && healthy) || survives ? 'valid' : 'invalid-json');
  const installer = await isolatedInstaller(t, health, ['grok']);
  state = path.join(installer.home, 'launchd');
  fs.mkdirSync(state);
  const loaded = path.join(state, 'loaded');
  const disabled = path.join(state, 'disabled');
  const calls = path.join(state, 'calls');
  fs.writeFileSync(path.join(installer.bin, 'launchctl'), `#!/bin/sh
set -eu
cd "$LAUNCHD_STATE"
printf '%s\\n' "$*" >> calls
case "$1" in
  print) test -f loaded; if [ ! -f idle ]; then printf 'service = {\\n\\tpid = 42\\n}\\n'; fi;;
  print-disabled) if [ -f disabled ]; then state=disabled; else state=enabled; fi
    printf 'disabled services = {\\n\\t\\t"com.example.other" => disabled\\n\\t\\t"com.codex-claude-bridge" => %s\\n}\\n' "$state";;
  disable) [ "\${LAUNCHD_FAIL:-}" = disable ] || touch disabled;;
  enable) rm -f disabled;;
  bootout)
    if [ "\${LAUNCHD_PAUSE:-}" = bootout ]; then touch paused; while [ -f paused ]; do /bin/sleep 0.05; done; fi
    [ "\${LAUNCHD_FAIL:-}" = bootout ] || rm loaded;;
  bootstrap)
    if [ "\${LAUNCHD_PAUSE:-}" = bootstrap ]; then touch paused; while [ -f paused ]; do /bin/sleep 0.05; done; fi
    if [ "\${LAUNCHD_FAIL:-}" = bootstrap ] || [ -f disabled ]; then exit 5; fi; rm -f idle; touch loaded;;
  *) exit 64;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(installer.bin, 'lsof'), '#!/bin/sh\nexit "${TEST_LSOF:-1}"\n', { mode: 0o755 });
  const run = (name, env = {}, args = []) => installer.run(name, { LAUNCHD_STATE: state, ...env }, args);
  fs.writeFileSync(path.join(path.dirname(installer.bin), 'src/server.js'), '');
  const installed = await run('install.sh');
  assert.equal(installed.status, 0, installed.stderr);
  const bridge = path.join(installer.home, '.codex-claude-bridge');
  const files = [installer.config, path.join(installer.home, 'Library/LaunchAgents/com.codex-claude-bridge.plist'), path.join(bridge, 'config.json'), path.join(bridge, 'local-auth.json')];
  return {
    run,
    scripts: path.join(path.dirname(installer.bin), 'scripts'),
    agents: path.dirname(files[1]),
    paused: path.join(state, 'paused'),
    bridge,
    agent: files[1],
    startRequest: path.join(bridge, 'start-requested'),
    exitProcess: () => { fs.writeFileSync(path.join(state, 'idle'), ''); },
    failHealth: () => { healthy = false; },
    keepAnswering: () => { survives = true; },
    status: () => ({ loaded: fs.existsSync(loaded), disabled: fs.existsSync(disabled) }),
    port: () => JSON.parse(fs.readFileSync(files[2], 'utf8')).port,
    route: () => fs.readFileSync(installer.config, 'utf8'),
    setRoute: (text) => fs.writeFileSync(installer.config, text),
    configuration: () => files.map((file) => fs.readFileSync(file, 'utf8')),
    takeCalls: () => { const text = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8') : ''; fs.rmSync(calls, { force: true }); return text; },
  };
}

const launchd = { skip: process.platform !== 'darwin' };

test('stop unloads and disables the bridge, and start brings back the same configuration', launchd, async (t) => {
  const service = await isolatedService(t);
  const configuration = service.configuration();

  const stopped = await service.run('stop.sh');
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.deepEqual(service.status(), { loaded: false, disabled: true });
  assert.match(service.route(), /^openai_base_url = "https:\/\/chatgpt\.com\/backend-api\/codex" # codex-claude-bridge\n/);
  assert.doesNotMatch(service.route(), /127\.0\.0\.1|secret/);
  const started = await service.run('start.sh');

  assert.equal(started.status, 0, started.stderr);
  assert.match(started.stdout, /running and healthy/);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
  assert.equal(service.route(), configuration[0]);
  assert.deepEqual(service.configuration(), configuration);
});

test('stop fails if launchd does not persist the disabled state', launchd, async (t) => {
  const service = await isolatedService(t);
  const result = await service.run('stop.sh', { LAUNCHD_FAIL: 'disable' });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /did not record the bridge as stopped/);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

test('repeated stop and start commands keep the state without interrupting a running bridge', launchd, async (t) => {
  const service = await isolatedService(t);
  for (let attempt = 0; attempt < 2; attempt++) assert.equal((await service.run('stop.sh')).status, 0);
  assert.deepEqual(service.status(), { loaded: false, disabled: true });
  assert.equal((await service.run('start.sh')).status, 0);
  service.takeCalls();

  const repeated = await service.run('start.sh');

  assert.equal(repeated.status, 0, repeated.stderr);
  assert.doesNotMatch(service.takeCalls(), /^(bootout|bootstrap)/m);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

test('restart keeps an intentionally stopped bridge stopped', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('stop.sh');
  service.takeCalls();

  const result = await service.run('restart.sh');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /codexbridge start/);
  assert.doesNotMatch(service.takeCalls(), /^(bootstrap|enable)/m);
  assert.deepEqual(service.status(), { loaded: false, disabled: true });
});

test('a stop that cannot unload the bridge does not record the stop', launchd, async (t) => {
  const service = await isolatedService(t);
  const configuration = service.configuration();

  const result = await service.run('stop.sh', { LAUNCHD_FAIL: 'bootout' });

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Could not unload/);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
  assert.deepEqual(service.configuration(), configuration);
});

test('stop reports a bridge that keeps running outside launchd', launchd, async (t) => {
  const service = await isolatedService(t);
  const configuration = service.configuration();
  service.keepAnswering();

  const result = await service.run('stop.sh');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /started outside it still responds on port \d+/);
  assert.deepEqual(service.status(), { loaded: false, disabled: true });
  assert.deepEqual(service.configuration(), configuration);
});

test('stop succeeds when an unrelated process takes the port', launchd, async (t) => {
  const service = await isolatedService(t);

  const result = await service.run('stop.sh', { TEST_LSOF: '0' });

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(service.status(), { loaded: false, disabled: true });
});

test('a start that never becomes healthy leaves an intentionally stopped bridge stopped', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('stop.sh');
  service.failHealth();
  service.takeCalls();

  const result = await service.run('start.sh');

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /did not become healthy/);
  assert.match(service.takeCalls(), /^bootstrap/m);
  assert.deepEqual(service.status(), { loaded: false, disabled: true });
  assert.match(service.route(), /https:\/\/chatgpt\.com\/backend-api\/codex/);
});

test('a running bridge that stops answering is neither unloaded nor disabled by start', launchd, async (t) => {
  const service = await isolatedService(t);
  service.failHealth();

  assert.notEqual((await service.run('start.sh')).status, 0);

  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

test('a start requested during a stop waits and then starts the bridge', launchd, async (t) => {
  const service = await isolatedService(t);
  const stopping = service.run('stop.sh', { LAUNCHD_PAUSE: 'bootout' });
  await waitFor(() => fs.existsSync(service.paused));
  service.takeCalls();

  const starting = service.run('start.sh');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const callsDuringStop = service.takeCalls();
  fs.rmSync(service.paused);
  const [stopped, started] = await Promise.all([stopping, starting]);

  assert.equal(callsDuringStop, '');
  assert.equal(stopped.status, 0, stopped.stderr);
  assert.equal(started.status, 0, started.stderr);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

async function waitFor(condition) {
  for (let attempt = 0; !condition(); attempt++) {
    assert.ok(attempt < 200, 'condition was not met in time');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Holds the lock every service command takes, until the returned function is called. */
async function holdServiceLock(t, directory) {
  const holder = spawn('/usr/bin/perl', ['-e', '$| = 1; open(my $lock, "<", $ARGV[0]) or die; flock($lock, 2) or die; print "held"; <STDIN>', directory], { stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => holder.kill());
  await new Promise((resolve) => holder.stdout.once('data', resolve));
  return () => holder.stdin.end();
}

for (const name of ['start.sh', 'stop.sh', 'restart.sh', 'install.sh', 'uninstall.sh']) {
  test(`${name} waits for another service command to finish`, launchd, async (t) => {
    const service = await isolatedService(t);
    const configuration = service.configuration();
    const release = await holdServiceLock(t, service.agents);
    service.takeCalls();

    const running = service.run(name);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const callsWhileLocked = service.takeCalls();
    const configurationWhileLocked = service.configuration();
    release();
    const result = await running;

    assert.equal(callsWhileLocked, '');
    assert.deepEqual(configurationWhileLocked, configuration);
    assert.equal(result.status, 0, result.stderr);
    assert.notEqual(service.takeCalls(), '');
  });
}

test('reinstalling on another port during a start publishes nothing until the start finishes', launchd, async (t) => {
  const service = await isolatedService(t);
  const installed = service.port();
  await service.run('stop.sh');
  const configuration = service.configuration();

  const starting = service.run('start.sh', { LAUNCHD_PAUSE: 'bootstrap' });
  await waitFor(() => fs.existsSync(service.paused));
  const reinstalling = service.run('install.sh', { CODEX_CLAUDE_BRIDGE_PORT: String(installed + 1) });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const configurationDuringStart = service.configuration();
  fs.rmSync(service.paused);
  const started = await starting;
  await reinstalling;

  assert.deepEqual(configurationDuringStart, configuration);
  assert.equal(started.status, 0, started.stderr);
  assert.equal(service.port(), installed + 1);
});

test('app migration waits for another service command to finish', launchd, async (t) => {
  const fixture = await isolatedAppMigration(t);
  const release = await holdServiceLock(t, path.dirname(fixture.plist));

  const running = fixture.invoke();
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const runtimeWhileLocked = fs.readFileSync(fixture.service, 'utf8');
  release();
  const result = await running;

  assert.equal(runtimeWhileLocked, fixture.oldRuntime);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(fs.readFileSync(fixture.service, 'utf8'), fixture.runtime);
});

for (const [reason, env] of [['launchd refuses the service', { LAUNCHD_FAIL: 'bootstrap' }], ['the port is in use', { TEST_LSOF: '0' }]]) {
  test(`start stays stopped when ${reason}`, launchd, async (t) => {
    const service = await isolatedService(t);
    await service.run('stop.sh');

    const result = await service.run('start.sh', env);

    assert.notEqual(result.status, 0);
    assert.deepEqual(service.status(), { loaded: false, disabled: true });
  });
}

test('start loads an enabled bridge that is not running', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('stop.sh');
  await service.run('start.sh');
  assert.notEqual((await service.run('restart.sh', { LAUNCHD_FAIL: 'bootstrap' })).status, 0);
  assert.deepEqual(service.status(), { loaded: false, disabled: false });

  const result = await service.run('start.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

test('installing again ends an intentional stop', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('stop.sh');

  const result = await service.run('install.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

test('uninstall leaves no stop behind for a later installation', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('stop.sh');

  const result = await service.run('uninstall.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(service.status(), { loaded: false, disabled: false });
});

test('stop and start need an installed LaunchAgent', async (t) => {
  const installer = await isolatedInstaller(t);

  for (const name of ['stop.sh', 'start.sh']) {
    const result = await installer.run(name);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not installed/);
  }
});

test('the app can start a stopped bridge installed from another checkout', launchd, async (t) => {
  const service = await isolatedService(t);
  const route = service.route();
  await service.run('stop.sh');
  const app = path.join(service.agents, '../../Codex Bridge.app/Contents/Resources/bridge');
  fs.cpSync(path.join(service.scripts, '..', 'scripts'), path.join(app, 'scripts'), { recursive: true });
  fs.cpSync(path.join(service.scripts, '..', 'src'), path.join(app, 'src'), { recursive: true });
  fs.writeFileSync(path.join(app, 'package.json'), '{"type":"module"}');

  const result = await service.run(path.relative(service.scripts, path.join(app, 'scripts/start.sh')));

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
  assert.equal(service.route(), route);
});

/** Listens on another port as the bridge does while launchd has it loaded. */
async function listenAsBridge(t, service) {
  const endpoint = http.createServer((req, res) => {
    if (!service.status().loaded) return res.end('not json');
    const challenge = new URL(req.url, 'http://localhost').searchParams.get('challenge');
    return res.end(JSON.stringify(healthProof(readLocalAuth(service.bridge), challenge, endpoint.address().port)));
  });
  await new Promise((resolve) => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => { endpoint.closeAllConnections(); endpoint.close(); });
  return endpoint.address().port;
}

test('test_port_healthyOnTheNewPort_movesTheBridgeAndItsRoute', launchd, async (t) => {
  const service = await isolatedService(t);
  const old = service.port();
  const route = service.route();
  const port = await listenAsBridge(t, service);

  const result = await service.run('port.sh', {}, [String(port)]);

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /reopen Codex/);
  assert.equal(service.port(), port);
  assert.equal(service.route(), route.replace(`:${old}/`, `:${port}/`));
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

test('test_port_neverHealthy_returnsToTheOldPort', launchd, async (t) => {
  const service = await isolatedService(t);
  const configuration = service.configuration();

  const result = await service.run('port.sh', {}, [String(service.port() === 65535 ? 65534 : service.port() + 1)]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /did not become healthy/);
  assert.match(result.stderr, /running again on port/);
  assert.deepEqual(service.configuration(), configuration);
  assert.deepEqual(service.status(), { loaded: true, disabled: false });
});

test('test_port_stoppedBridge_staysStoppedAndStartsOnTheNewPort', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('stop.sh');
  const paused = service.route();
  const port = await listenAsBridge(t, service);

  const result = await service.run('port.sh', {}, [String(port)]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(service.status(), { loaded: false, disabled: true });
  assert.equal(service.route(), paused);

  const started = await service.run('start.sh');
  assert.equal(started.status, 0, started.stderr);
  assert.ok(service.route().includes(`127.0.0.1:${port}/`));
});

test('test_port_invalidOrUsed_changesNothing', launchd, async (t) => {
  const service = await isolatedService(t);
  const configuration = service.configuration();
  service.takeCalls();

  for (const port of ['', '80', '70000', '1e4', '18787x']) {
    const result = await service.run('port.sh', {}, [port]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /1024 to 65535/);
  }
  const used = await service.run('port.sh', { TEST_LSOF: '0' }, [String(service.port() === 65535 ? 65534 : service.port() + 1)]);

  assert.match(used.stderr, /already uses port/);
  assert.deepEqual(service.configuration(), configuration);
  assert.doesNotMatch(service.takeCalls(), /^(bootout|bootstrap)/m);
});

test('test_connect_routeLost_restoresItWithoutRestarting', launchd, async (t) => {
  const service = await isolatedService(t);
  const route = service.route();
  service.setRoute('model = "gpt"\n');
  service.takeCalls();

  const result = await service.run('connect.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /reopen Codex/);
  assert.ok(service.route().startsWith(route.split('\n')[0]));
  assert.match(service.route(), /^model = "gpt"$/m);
  assert.doesNotMatch(service.takeCalls(), /^(bootout|bootstrap|enable)/m);
});

test('test_connect_customEndpointOrStoppedBridge_changesNothing', launchd, async (t) => {
  const service = await isolatedService(t);
  const route = service.route();
  const custom = 'openai_base_url = "https://proxy.example.com/v1"\n';
  service.setRoute(custom);
  const refused = await service.run('connect.sh');
  assert.notEqual(refused.status, 0);
  assert.match(refused.stderr, /Error: Codex's route could not be restored/);
  assert.equal(service.route(), custom);

  service.setRoute(route);
  await service.run('stop.sh');
  const paused = service.route();
  const stopped = await service.run('connect.sh');
  assert.match(stopped.stderr, /The bridge is stopped/);
  assert.equal(service.route(), paused);
});

/** Reads what launchd will do with the saved LaunchAgent. */
function savedAgent(service) {
  const agent = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', service.agent], { encoding: 'utf8' }));
  return { runAtLoad: agent.RunAtLoad, keepAlive: agent.KeepAlive, onDemand: agent.EnvironmentVariables.CODEX_BRIDGE_ON_DEMAND };
}

test('test_keepRunning_offAndOn_changeOnlyTheSavedAgent', launchd, async (t) => {
  const service = await isolatedService(t);
  const route = service.route();
  assert.deepEqual(savedAgent(service), { runAtLoad: true, keepAlive: true, onDemand: undefined });
  service.takeCalls();

  const off = await service.run('keep-running.sh', {}, ['off']);
  assert.equal(off.status, 0, off.stderr);
  // The process still starts at login, because it has to return Codex to its direct route.
  assert.deepEqual(savedAgent(service), { runAtLoad: true, keepAlive: false, onDemand: '1' });
  assert.equal(fs.statSync(service.agent).mode & 0o777, 0o600);
  assert.equal((await service.run('keep-running.sh', {}, ['off'])).status, 0);

  const on = await service.run('keep-running.sh', {}, ['on']);
  assert.equal(on.status, 0, on.stderr);
  assert.deepEqual(savedAgent(service), { runAtLoad: true, keepAlive: true, onDemand: undefined });
  assert.equal((await service.run('keep-running.sh', {}, ['on'])).status, 0);
  assert.equal(service.route(), route);
  assert.equal(service.takeCalls(), '');
});

test('test_keepRunning_invalidChoice_changesNothing', launchd, async (t) => {
  const service = await isolatedService(t);
  const saved = fs.readFileSync(service.agent, 'utf8');

  const result = await service.run('keep-running.sh', {}, ['maybe']);

  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(service.agent, 'utf8'), saved);
});

test('test_install_afterKeepRunningOff_keepsTheChoice', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('keep-running.sh', {}, ['off']);

  const result = await service.run('install.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(savedAgent(service), { runAtLoad: true, keepAlive: false, onDemand: '1' });
});

test('test_start_loadedServiceWithoutAProcess_loadsItAgainAsRequested', launchd, async (t) => {
  const service = await isolatedService(t);
  fs.rmSync(service.startRequest, { force: true });
  service.takeCalls();
  assert.equal((await service.run('start.sh')).status, 0);
  assert.doesNotMatch(service.takeCalls(), /^(bootout|bootstrap)/m);

  service.exitProcess();
  const result = await service.run('start.sh');

  assert.equal(result.status, 0, result.stderr);
  assert.match(service.takeCalls(), /^bootout[\s\S]*^bootstrap/m);
  assert.ok(fs.existsSync(service.startRequest));
});

test('test_start_launchdRefusesTheService_leavesNoRequest', launchd, async (t) => {
  const service = await isolatedService(t);
  await service.run('stop.sh');

  const result = await service.run('start.sh', { LAUNCHD_FAIL: 'bootstrap' });

  assert.notEqual(result.status, 0);
  assert.equal(fs.existsSync(service.startRequest), false);
});
