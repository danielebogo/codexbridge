import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { healthProof, prepareLocalAuth } from '../src/localAuth.js';
import { findOnPath, providerStatus } from '../src/providerStatus.js';
import { saveCredential } from '../src/credentials.js';

const checkout = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const run = promisify(execFile);
const route = { slug: 'grok-fixture', displayName: 'Grok fixture', provider: 'grok', model: 'grok-test' };
const availableProviders = {
  grok: { executable: true, models: 1, selectable: 1 },
  claude: { executable: false, models: 0, selectable: 0 },
  antigravity: { executable: false, models: 0, selectable: 0 },
};

function fixture(t, { credentials = true, bridgeDirectory = '.codex-claude-bridge' } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "codexbridge doctor's home "));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const bridgeHome = path.join(home, bridgeDirectory);
  const codexHome = path.join(home, 'codex state');
  const bin = path.join(home, '.local/bin');
  const serviceBin = path.join(home, 'service bin');
  const launchRecord = path.join(home, 'provider was launched');
  fs.mkdirSync(bridgeHome, { mode: 0o700 });
  fs.mkdirSync(codexHome);
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(serviceBin);
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  fs.writeFileSync(path.join(serviceBin, 'grok'), `#!/bin/sh\n: > ${quote(launchRecord)}\nexit 1\n`, { mode: 0o755 });
  const command = path.join(checkout, 'scripts/codexbridge.js');
  const node = path.join(bin, "launcher's node");
  fs.symlinkSync(process.execPath, node);
  fs.writeFileSync(path.join(bin, 'codexbridge'), `#!/bin/sh\n# Managed by codexbridge.\nexec ${quote(node)} ${quote(command)} "$@"\n`, { mode: 0o755 });
  const env = {
    HOME: home,
    CODEX_HOME: codexHome,
    CODEX_CLAUDE_BRIDGE_HOME: bridgeHome,
    PATH: `${bin}${path.delimiter}/usr/bin${path.delimiter}/bin`,
  };
  const localAuth = credentials ? prepareLocalAuth(bridgeHome) : null;
  const configFile = path.join(bridgeHome, 'config.json');
  const authFile = path.join(bridgeHome, 'local-auth.json');
  const codexConfig = path.join(codexHome, 'config.toml');
  const service = { pid: process.pid, script: path.join(checkout, 'src/server.js'), path: serviceBin };
  return { home, env, service, serviceBin, command, node, launchRecord, localAuth, configFile, authFile, codexConfig };
}

async function listen(t, f, { proof = 'valid', runtime, uptimeSeconds, providers = availableProviders } = {}) {
  const requests = [];
  const provedSockets = new WeakSet();
  const server = http.createServer((req, res) => {
    requests.push({ url: req.url, method: req.method, headers: req.headers, socket: req.socket });
    const url = new URL(req.url, 'http://127.0.0.1');
    const challenge = url.searchParams.get('challenge');
    const scope = url.searchParams.get('scope');
    res.setHeader('Content-Type', 'application/json');
    if (f.localAuth && req.method === 'GET' && url.pathname === '/health' && challenge) {
      const identity = healthProof(f.localAuth, challenge, server.address().port, proof === 'legacy' ? undefined : scope);
      if (proof === 'wrong') identity.proof = (identity.proof[0] === '0' ? '1' : '0') + identity.proof.slice(1);
      if (proof === 'disconnect') res.setHeader('Connection', 'close');
      provedSockets.add(req.socket);
      res.end(JSON.stringify(identity));
    } else if (f.localAuth && req.method === 'GET' && req.url === `/${f.localAuth.token}/health` && provedSockets.has(req.socket)) {
      const status = proof === 'legacy'
        ? { ok: true, models: [route.slug], diagnostics: { pid: f.service.pid } }
        : { ok: true, pid: f.service.pid, runtime, uptimeSeconds, providers };
      res.end(JSON.stringify(status));
    } else {
      res.writeHead(404).end('{}');
    }
  });
  t.after(() => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { port: server.address().port, requests };
}

function configure(f, port, { custom = false, incorrect = false, routePort = port, routeToken = f.localAuth?.token ?? '0'.repeat(64) } = {}) {
  const localURL = `http://127.0.0.1:${routePort}/${routeToken}/backend-api/codex`;
  const routeURL = incorrect ? 'https://chatgpt.com/backend-api/codex' : localURL;
  const selectedRoute = custom
    ? `model_provider = "custom"\n[model_providers."custom"]\nbase_url = "${routeURL}" # codex-claude-bridge original="base_url = \\"https://chatgpt.com/backend-api/codex\\""\n`
    : `openai_base_url = "${routeURL}" # codex-claude-bridge\n`;
  fs.writeFileSync(f.configFile, JSON.stringify({ port, models: [route] }));
  fs.writeFileSync(f.codexConfig, selectedRoute);
}

async function diagnoseFixture(f, overrides) {
  const { diagnose } = await import('../scripts/doctor.js');
  return diagnose({ checkout, home: f.home, env: f.env, platform: 'darwin', readService: () => f.service, readDisabled: () => false, ...overrides });
}

function output(result) {
  return result.lines.join('\n');
}

function assertDoctorChallenge(request, capability) {
  const url = new URL(request.url, 'http://127.0.0.1');
  assert.equal(request.method, 'GET');
  assert.equal(url.pathname, '/health');
  assert.match(url.searchParams.get('challenge'), /^[a-f0-9]+$/);
  assert.equal(url.searchParams.get('scope'), 'doctor');
  assert.equal(request.url.includes(capability) || JSON.stringify(request.headers).includes(capability), false);
}

test('test_doctor_healthyInstall_checksLocalHealthWithoutChangingStateOrLaunchingProviders', async (t) => {
  const f = fixture(t);
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8' }).trim();
  const { port, requests } = await listen(t, f, { runtime: { revision, dirty: false } });
  configure(f, port);
  const before = [f.configFile, f.authFile, f.codexConfig].map((file) => fs.readFileSync(file, 'utf8'));

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /grok/i);
  assert.match(output(result), /Claude Code:.*optional/i);
  assert.match(output(result), /Google Antigravity:.*optional/i);
  assert.doesNotMatch(output(result), new RegExp(f.localAuth.token));
  assert.equal(requests.length, 2);
  assertDoctorChallenge(requests[0], f.localAuth.token);
  assert.equal(requests[1].method, 'GET');
  assert.equal(requests[1].url, `/${f.localAuth.token}/health`);
  assert.equal(requests[0].socket, requests[1].socket);
  assert.deepEqual([f.configFile, f.authFile, f.codexConfig].map((file) => fs.readFileSync(file, 'utf8')), before);
  assert.equal(fs.existsSync(f.launchRecord), false);
});

test('test_doctor_preAntigravityListener_doesNotRequireOptionalGoogleStatus', async (t) => {
  const f = fixture(t);
  const { claude, grok } = availableProviders;
  const { port } = await listen(t, f, { providers: { claude, grok } });
  configure(f, port);

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /Google Antigravity:.*restart/i);
});

test('test_doctor_legacyListener_acceptsIdentityWithoutSendingAuthenticatedHealth', async (t) => {
  const f = fixture(t, { bridgeDirectory: 'bridge state' });
  const { port, requests } = await listen(t, f, { proof: 'legacy' });
  configure(f, port, { custom: true });
  f.env.PATH += `${path.delimiter}${f.serviceBin}`;

  const result = await diagnoseFixture(f, { platform: 'linux' });

  assert.equal(result.exitCode, 0, output(result));
  assert.equal(requests.length, 1);
  assertDoctorChallenge(requests[0], f.localAuth.token);
  assert.match(output(result), /warn[^\n]*(?:runtime|revision|version)/i);
  assert.match(output(result), /grok[^\n]*configured/i);
  assert.doesNotMatch(output(result), new RegExp(f.localAuth.token));
});

test('test_doctor_wrongSelectedRoute_failsEvenWithHealthyListener', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port, { incorrect: true });

  const result = await diagnoseFixture(f);

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /(?:route|base_url)/i);
  assert.doesNotMatch(output(result), new RegExp(f.localAuth.token));
});

test('test_doctor_routeLookingTextInsideMultilineToml_failsRouteCheck', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port);
  const routeText = fs.readFileSync(f.codexConfig, 'utf8');
  fs.writeFileSync(f.codexConfig, `developer_instructions = """\n${routeText}"""\n`);

  const result = await diagnoseFixture(f);

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /fail[^\n]*(?:route|base_url)/i);
  assert.doesNotMatch(output(result), new RegExp(f.localAuth.token));
});

test('test_doctor_launcherWithMissingPinnedNode_failsLauncherCheck', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port);
  fs.unlinkSync(f.node);

  const result = await diagnoseFixture(f);

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /fail[^\n]*launcher/i);
});

test('test_doctor_mismatchedLaunchAgentPid_failsEvenWithHealthyListener', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port);

  const result = await diagnoseFixture(f, { readService: () => ({ ...f.service, pid: f.service.pid + 1 }) });

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /(?:pid|process)/i);
});

test('test_doctor_configuredProviderMissingFromServicePath_failsEvenWhenOnShellPath', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f, { proof: 'legacy' });
  configure(f, port);
  f.env.PATH += `${path.delimiter}${f.serviceBin}`;

  const result = await diagnoseFixture(f, { readService: () => ({ ...f.service, path: '/usr/bin:/bin' }) });

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /fail[^\n]*grok/i);
  assert.equal(fs.existsSync(f.launchRecord), false);
});

test('test_doctor_hiddenOnlyCatalog_reportsUsableRoutesForExistingChats', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f, { proof: 'legacy' });
  configure(f, port);
  fs.writeFileSync(f.configFile, JSON.stringify({ port, models: [{ ...route, hidden: true }] }));

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /warn[^\n]*LaunchAgent[^\n]*unverified/i);
  assert.match(output(result), /grok[^\n]*1 configured model[^\n]*0 in picker/i);
});

test('test_findOnPath_windowsBareCommand_resolvesNativeExeWithoutLaunchingIt', (t) => {
  const f = fixture(t);
  const nativeExe = path.join(f.serviceBin, 'claude.exe');
  fs.writeFileSync(nativeExe, '', { mode: 0o755 });

  assert.equal(findOnPath('claude', f.serviceBin, 'win32'), nativeExe);
});

test('test_findOnPath_windowsBatchShim_isNotANativeExecutable', (t) => {
  const f = fixture(t);
  for (const name of ['claude.cmd', 'grok.BAT']) {
    const shim = path.join(f.serviceBin, name);
    fs.writeFileSync(shim, '', { mode: 0o755 });
    assert.equal(findOnPath(name, f.serviceBin, 'win32'), undefined);
    assert.equal(findOnPath(shim, f.serviceBin, 'win32'), undefined);
  }
});

test('test_providerStatus_antigravity_countsHiddenRoutesAndChecksConfiguredAgyWithoutRunningIt', (t) => {
  const f = fixture(t);
  const config = { agyPath: path.join(f.serviceBin, 'grok'), models: [{ provider: 'antigravity', hidden: true }] };

  const { antigravity } = providerStatus(config, { PATH: '/missing' });

  assert.deepEqual(antigravity, { executable: true, models: 1, selectable: 0 });
  assert.equal(fs.existsSync(f.launchRecord), false);
});

test('test_providerStatus_withoutPosixPath_usesNodeDefaultAndMarksEmptyPathConditional', { skip: process.platform === 'win32' }, () => {
  const config = { models: [route], grokPath: 'true' };

  assert.equal(providerStatus(config, {}).grok.executable, true);
  assert.equal(providerStatus(config, { PATH: '' }).grok.executable, null);
});

test('test_providerStatus_relativeSearchPath_isConditionalAcrossChatDirectories', (t) => {
  const f = fixture(t);
  const config = { models: [route] };
  const relativePath = path.relative(process.cwd(), f.serviceBin);

  assert.equal(providerStatus(config, { PATH: relativePath }).grok.executable, null);
  assert.equal(providerStatus(config, { PATH: [relativePath, f.serviceBin].join(path.delimiter) }).grok.executable, true);
});

test('test_providerStatus_claudeRelativePaths_checksLiveServiceDirectoryFirst', (t) => {
  const f = fixture(t);
  const model = { slug: 'claude-fixture', provider: 'claude', model: 'claude-fixture', displayName: 'Claude fixture' };
  const config = { models: [model], claudePath: './claude' };
  const live = () => providerStatus(config, { PATH: '/usr/bin:/bin' }, config.models, { cwd: f.serviceBin });

  assert.equal(live().claude.executable, false, 'A fresh Claude preflight cannot start from this directory.');
  fs.writeFileSync(path.join(f.serviceBin, 'claude'), '', { mode: 0o755 });
  assert.equal(live().claude.executable, null, 'The chat directory still controls availability during the turn.');
});

test('test_providerStatus_claudeTurnPath_checksTheOverrideAndServicePreflightSeparately', (t) => {
  const f = fixture(t);
  const models = [route, { slug: 'claude-fixture', provider: 'claude', model: 'claude-fixture', displayName: 'Claude fixture' }];
  fs.writeFileSync(path.join(f.serviceBin, 'claude'), '', { mode: 0o755 });
  const missing = path.join(f.home, 'missing bin');

  const badTurn = providerStatus({ models, nativeEnvironment: { PATH: missing } }, { PATH: f.serviceBin });
  const badPreflight = providerStatus({ models, nativeEnvironment: { PATH: f.serviceBin } }, { PATH: missing });

  assert.equal(badTurn.claude.executable, false);
  assert.equal(badTurn.grok.executable, true, 'Grok uses the service environment.');
  assert.equal(badPreflight.claude.executable, false);
  assert.equal(badPreflight.claude.missingPreflight, true);
});

test('test_doctor_runningProviderUnavailable_failsEvenWhenConfiguredProviderIsExecutable', async (t) => {
  const f = fixture(t);
  const providers = { ...availableProviders, grok: { executable: false, models: 1, selectable: 1 } };
  const { port } = await listen(t, f, { providers });
  configure(f, port);

  const result = await diagnoseFixture(f);

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /fail[^\n]*grok[^\n]*1 loaded model[^\n]*1 in picker/i);
  assert.equal(fs.existsSync(f.launchRecord), false);
});

test('test_doctor_invalidConfiguredProviderPath_reportsFailureAndPreservesRunningStatus', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port);
  fs.writeFileSync(f.configFile, JSON.stringify({ port, models: [route], grokPath: ' ' }));

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 1, output(result));
  assert.match(output(result), /fail[^\n]*config/i);
  assert.match(output(result), /ok[^\n]*grok[^\n]*1 loaded model/i);
});

test('test_doctor_manualPort_acceptsNumericStringAndIgnoresEmptyOverride', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port);
  fs.writeFileSync(f.configFile, JSON.stringify({ port: String(port), models: [route] }));
  f.env.CODEX_CLAUDE_BRIDGE_PORT = '';

  const result = await diagnoseFixture(f, { platform: 'linux' });

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /ok[^\n]*codex route/i);
});

test('test_doctor_relativeProviderPath_warnsWithoutReportingMissingExecutable', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f, { proof: 'legacy' });
  configure(f, port);
  fs.writeFileSync(f.configFile, JSON.stringify({ port, models: [route], grokPath: './bin/grok' }));

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /warn[^\n]*grok[^\n]*chat directory/i);
});

test('test_doctor_portDrift_usesPersistedCodexRouteAndWarns', async (t) => {
  const f = fixture(t);
  const configured = await listen(t, f);
  const active = await listen(t, f);
  configure(f, configured.port, { custom: true, routePort: active.port });

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /warn[^\n]*port/i);
  assert.ok(output(result).includes(`CODEX_CLAUDE_BRIDGE_PORT=${configured.port} bash ./scripts/install.sh`));
  assert.equal(configured.requests.length, 0);
  assert.equal(active.requests.length, 2);
  assertDoctorChallenge(active.requests[0], f.localAuth.token);
});

test('test_doctor_forgedCodexRoute_checksOnlyConfiguredPortAndFails', async (t) => {
  const f = fixture(t);
  const configured = await listen(t, f);
  const forged = await listen(t, f);
  configure(f, configured.port, { routePort: forged.port, routeToken: '0'.repeat(64) });

  const result = await diagnoseFixture(f);

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /fail[^\n]*(?:route|base_url)/i);
  assert.equal(forged.requests.length, 0);
  assert.equal(configured.requests.length, 2);
  assertDoctorChallenge(configured.requests[0], f.localAuth.token);
});

test('test_doctor_staleCodexRoute_failsRouteAndReportsVerifiedConfiguredListener', async (t) => {
  const f = fixture(t);
  const configured = await listen(t, f);
  const stale = await listen(t, f, { proof: 'wrong' });
  configure(f, configured.port, { routePort: stale.port });

  const result = await diagnoseFixture(f);

  assert.notEqual(result.exitCode, 0);
  assert.equal(stale.requests.length, 1);
  assertDoctorChallenge(stale.requests[0], f.localAuth.token);
  assert.equal(configured.requests.length, 2);
  assertDoctorChallenge(configured.requests[0], f.localAuth.token);
  assert.match(output(result), /fail[^\n]*(?:route|base_url)/i);
  assert.match(output(result), new RegExp(`\\[OK\\][^\\n]*\\b${configured.port}\\b`, 'i'));
  assert.doesNotMatch(output(result), new RegExp(f.localAuth.token));
});

test('test_doctor_portZero_failsRouteEvenWhenBridgeHealthSucceeds', async (t) => {
  const f = fixture(t);
  const configured = await listen(t, f);
  configure(f, configured.port, { routePort: 0 });

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 1, output(result));
  assert.match(output(result), /fail[^\n]*route/i);
  assert.match(output(result), /ok[^\n]*bridge health/i);
  assert.equal(configured.requests.length, 2);
});

test('test_doctor_legacyRouteListener_prefersPidMatchedConfiguredBridge', async (t) => {
  const f = fixture(t);
  const registered = await listen(t, f);
  const stray = await listen(t, f, { proof: 'legacy' });
  configure(f, registered.port, { routePort: stray.port });

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 1, output(result));
  assert.match(output(result), /fail[^\n]*codex route/i);
  assert.equal(registered.requests.length, 2, 'Verify the running LaunchAgent instead of accepting an unbound proof.');
  assert.equal(stray.requests.length, 1, 'Legacy listeners receive only the challenge.');
});

test('test_doctor_staleRuntimeRevision_warnsWithoutFailingHealth', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f, { runtime: { revision: '0'.repeat(40), dirty: false } });
  configure(f, port);

  const result = await diagnoseFixture(f);

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /warn[^\n]*(?:stale|differs|older|mismatch|different)/i);
});

for (const proof of ['wrong', 'disconnect']) {
  test(`test_doctor_${proof}Proof_doesNotSendAuthenticatedHealth`, async (t) => {
    const f = fixture(t);
    const { port, requests } = await listen(t, f, { proof });
    configure(f, port);

    const result = await diagnoseFixture(f);

    assert.notEqual(result.exitCode, 0);
    assert.equal(requests.length, 1);
    assertDoctorChallenge(requests[0], f.localAuth.token);
    assert.match(output(result), /fail[^\n]*(?:health|listener|identity|proof)/i);
    assert.doesNotMatch(output(result), new RegExp(f.localAuth.token));
  });
}

test('test_doctor_missingAuthentication_leavesItMissing', async (t) => {
  const f = fixture(t, { credentials: false });
  const { port, requests } = await listen(t, f);
  configure(f, port);

  const result = await diagnoseFixture(f);

  assert.notEqual(result.exitCode, 0);
  assert.match(output(result), /auth|credential/i);
  assert.deepEqual(requests, []);
  assert.equal(fs.existsSync(f.authFile), false);
});

test('test_doctor_manualInstallation_suggestsManualStartupAndPortRecovery', async (t) => {
  const f = fixture(t, { credentials: false });
  const configured = await listen(t, f);
  const active = await listen(t, f);
  configure(f, configured.port, { routePort: active.port });
  f.env.PATH += `${path.delimiter}${f.serviceBin}`;

  const missing = await diagnoseFixture(f, { platform: 'linux' });

  assert.equal(missing.exitCode, 1);
  assert.match(output(missing), /node src\/server\.js/);
  assert.doesNotMatch(output(missing), /scripts\/install\.sh/);
  assert.equal(fs.existsSync(f.authFile), false);

  f.localAuth = prepareLocalAuth(path.dirname(f.authFile));
  configure(f, configured.port, { routePort: active.port });
  const drift = await diagnoseFixture(f, { platform: 'linux' });

  assert.equal(drift.exitCode, 0, output(drift));
  assert.match(output(drift), /warn[^\n]*node src\/server\.js/i);
  assert.doesNotMatch(output(drift), /scripts\/install\.sh/);
});

test('test_doctor_cliAdvertisesDoctorAndReportsMissingInstallation', async (t) => {
  const f = fixture(t, { credentials: false });
  const env = { ...f.env, CODEX_CLAUDE_BRIDGE_HOME: path.join(f.home, 'never installed') };
  const help = await run(process.execPath, [f.command, '--help'], { env, cwd: f.home });

  // Exercise the manual CLI path without consulting the host's launchd domain.
  const manualPlatform = 'data:text/javascript,' + encodeURIComponent("Object.defineProperty(process, 'platform', { value: 'linux' });");
  await assert.rejects(run(process.execPath, ['--import', manualPlatform, f.command, 'doctor'], { env, cwd: f.home }), (error) => {
    const report = error.stdout + error.stderr;
    assert.notEqual(error.code, 0);
    assert.match(report, /config|install|auth/i);
    assert.doesNotMatch(report, /Unknown command: doctor/i);
    return true;
  });

  assert.match(help.stdout, /codexbridge doctor/);
  assert.equal(fs.existsSync(env.CODEX_CLAUDE_BRIDGE_HOME), false);
});


async function statusFixture(f, readService = () => f.service, readDisabled = () => false) {
  const { serviceStatus } = await import('../scripts/doctor.js');
  return serviceStatus({ home: f.home, env: f.env, platform: 'darwin', readService, readDisabled });
}

test('status reports verified service metadata without changing settings', async (t) => {
  const f = fixture(t);
  const runtime = { revision: 'a'.repeat(40), dirty: false };
  const { port, requests } = await listen(t, f, { runtime, uptimeSeconds: 73 });
  configure(f, port);
  const original = fs.readFileSync(f.configFile, 'utf8');

  const result = await statusFixture(f);

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /Bridge: running/);
  assert.ok(result.lines.includes(`Port: ${port}`));
  assert.ok(result.lines.includes(`PID: ${process.pid}`));
  assert.ok(result.lines.includes(`Running revision: ${runtime.revision}`));
  assert.ok(result.lines.includes('Uptime: 73s'));
  assert.equal(requests.length, 2);
  assertDoctorChallenge(requests[0], f.localAuth.token);
  assert.equal(fs.readFileSync(f.configFile, 'utf8'), original);
  assert.equal(fs.existsSync(f.launchRecord), false);
});

test('status separates an unverified listener from an absent service', async (t) => {
  const f = fixture(t);
  const { port, requests } = await listen(t, f, { proof: 'wrong' });
  configure(f, port);

  const unverified = await statusFixture(f);
  const stopped = await statusFixture(f, () => null);

  assert.equal(unverified.exitCode, 1, output(unverified));
  assert.match(output(unverified), /Bridge: unverified/);
  assert.equal(stopped.exitCode, 1, output(stopped));
  assert.match(output(stopped), /Bridge: stopped/);
  assert.equal(requests.length, 2);
  for (const request of requests) assertDoctorChallenge(request, f.localAuth.token);
});

test('status distinguishes an intentional stop from a stopped service and an unreadable launchd', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f, { proof: 'wrong' });
  configure(f, port);
  const status = (disabled) => statusFixture(f, () => null, () => disabled);

  const results = [await status(true), await status(false), await status(null)];

  assert.deepEqual(results.map(({ state, enabled, verifiable }) => ({ state, enabled, verifiable })), [
    { state: 'stopped', enabled: false, verifiable: true },
    { state: 'stopped', enabled: true, verifiable: true },
    { state: 'stopped', enabled: null, verifiable: true },
  ]);
  assert.deepEqual(results.map((result) => /codexbridge start/.test(output(result))), [true, false, false]);
});

test('doctor recognizes an intentional stop with Codex returned to ChatGPT directly', async (t) => {
  const f = fixture(t);
  configure(f, 18787);
  fs.writeFileSync(f.codexConfig, 'openai_base_url = "https://chatgpt.com/backend-api/codex" # codex-claude-bridge\n');

  const result = await diagnoseFixture(f, { readService: () => null, readDisabled: () => true });

  assert.equal(result.exitCode, 0, output(result));
  assert.match(output(result), /Codex uses ChatGPT directly while the bridge is stopped/);
  assert.match(output(result), /No bridge listener is active/);
  assert.doesNotMatch(output(result), /route is missing|Could not verify the bridge listener/i);
});

test('status without credentials is not verifiable', async (t) => {
  const f = fixture(t, { credentials: false });
  configure(f, 18787);

  const result = await statusFixture(f);

  assert.equal(result.verifiable, false);
});

test('test_doctor_intentionallyStopped_suggestsStartInsteadOfReinstalling', async (t) => {
  const f = fixture(t);
  configure(f, 18787);

  const result = await diagnoseFixture(f, { readService: () => null, readDisabled: () => true });

  assert.match(output(result), /codexbridge start/);
  assert.doesNotMatch(output(result), /install\.sh/);
});

test('app state reports service health even when the model configuration is unreadable', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port);
  // app-state.js reads the standard locations under HOME.
  fs.symlinkSync(f.env.CODEX_HOME, path.join(f.home, '.codex'));
  fs.writeFileSync(f.configFile, 'not json');

  const { stdout } = await run(process.execPath, [path.join(checkout, 'scripts/app-state.js')], { env: { ...f.env, CODEX_HOME: '' } });

  const state = JSON.parse(stdout);
  assert.equal(state.verifiable, true);
  assert.ok(state.state);
  assert.deepEqual(state.models, []);
  assert.equal(state.modelsError, 'The bridge model configuration could not be read.');
  assert.equal(state.removedLogins, undefined); // Unknown, so the app must not forget any login.
});

test('test_appState_models_describeTheirRouteWithoutLoginPaths', async (t) => {
  const f = fixture(t);
  fs.symlinkSync(f.env.CODEX_HOME, path.join(f.home, '.codex'));
  fs.writeFileSync(f.configFile, JSON.stringify({
    connections: [
      { id: 'grok-work', provider: 'grok', name: 'Work', configDir: '/private-login/work' },
      { id: 'grok-old', provider: 'grok', name: 'Old', configDir: '/private-login/old', removed: true },
    ],
    models: [
      { slug: 'opus', displayName: 'Opus', alias: 'Mine', claudeModel: 'claude-opus-5-5', reasoningEfforts: [] },
      { slug: 'work', displayName: 'Grok (Work)', provider: 'grok', model: 'grok-5', connection: 'grok-work' },
    ],
  }));

  const { stdout } = await run(process.execPath, [path.join(checkout, 'scripts/app-state.js')], { env: { ...f.env, CODEX_HOME: '' } });

  const state = JSON.parse(stdout);
  assert.deepEqual(state.connections, [
    { id: 'claude', provider: 'claude', providerName: 'Claude Code', company: 'Anthropic', name: 'Claude Code', method: 'cli', billing: 'subscription', enabled: true, paused: false },
    { id: 'grok-work', provider: 'grok', providerName: 'Grok', company: 'xAI', name: 'Work', method: 'cli', billing: 'subscription', enabled: true, paused: false },
  ]);
  assert.deepEqual(state.models, [
    { id: 'opus', name: 'Mine', originalName: 'Opus', provider: 'claude', model: 'claude-opus-5-5', visible: true, reasoning: false, images: true },
    { id: 'work', name: 'Grok (Work)', originalName: 'Grok (Work)', provider: 'grok', connection: 'grok-work', model: 'grok-5', visible: true, reasoning: true, images: true, contextWindow: 256000 },
  ]);
  assert.doesNotMatch(stdout, /private-login/);
});

test('test_appState_apiConnections_tellWhetherAKeyIsSavedWithoutIt', async (t) => {
  const f = fixture(t);
  fs.symlinkSync(f.env.CODEX_HOME, path.join(f.home, '.codex'));
  const connections = [
    { id: 'custom-lab', provider: 'custom', name: 'Lab', baseUrl: 'https://api.example.com/v1' },
    { id: 'custom-moved', provider: 'custom', name: 'Moved', baseUrl: 'https://new.example.com/v1' },
    { id: 'openrouter-router', provider: 'openrouter', name: 'Router' },
  ];
  fs.writeFileSync(f.configFile, JSON.stringify({ connections, models: [] }));
  const bridge = path.dirname(f.configFile);
  saveCredential(bridge, { ...connections[0], method: 'api' }, 'sk-test-saved-key', { exclude: () => {} });
  saveCredential(bridge, { ...connections[1], method: 'api', baseUrl: 'https://old.example.com/v1' }, 'sk-test-saved-key', { exclude: () => {} });
  const appState = async () => JSON.parse((await run(process.execPath, [path.join(checkout, 'scripts/app-state.js')], { env: { ...f.env, CODEX_HOME: '' } })).stdout);

  const saved = await appState();
  fs.chmodSync(path.join(bridge, 'credentials.json'), 0o644);
  const exposed = await appState();

  assert.deepEqual(saved.connections.map(({ id, hasKey }) => [id, hasKey]), [['custom-lab', true], ['custom-moved', false], ['openrouter-router', false]]);
  assert.equal(saved.credentialsError, undefined);
  assert.doesNotMatch(JSON.stringify(saved), /sk-test-saved-key/);
  assert.deepEqual(exposed.connections.map(({ id, hasKey }) => [id, hasKey]), [['custom-lab', false], ['custom-moved', false], ['openrouter-router', false]]);
  assert.match(exposed.credentialsError, /other users/);
});

test('test_appState_removedProviderLogin_isListedApartFromAnUnlistedOne', async (t) => {
  const f = fixture(t);
  fs.symlinkSync(f.env.CODEX_HOME, path.join(f.home, '.codex'));
  const appState = async () => JSON.parse((await run(process.execPath, [path.join(checkout, 'scripts/app-state.js')], { env: { ...f.env, CODEX_HOME: '' } })).stdout);
  fs.writeFileSync(f.configFile, JSON.stringify({ connections: [], models: [] }));
  const none = await appState();
  fs.writeFileSync(f.configFile, JSON.stringify({
    connections: [
      { id: 'grok', provider: 'grok', removed: true },
      { id: 'claude', provider: 'claude', disabled: true },
      { id: 'grok-old', provider: 'grok', name: 'Old', configDir: '/private-login/old', removed: true },
    ],
    models: [],
  }));

  const removed = await appState();

  assert.deepEqual(none.removedLogins, []);
  assert.deepEqual(removed.removedLogins, ['grok']);
  assert.equal(removed.connections.some(({ id }) => id === 'grok'), false);
});

test('test_status_codexRoute_tellsWhetherCodexUsesTheListener', async (t) => {
  const f = fixture(t);
  const { port } = await listen(t, f);
  configure(f, port);
  assert.equal((await statusFixture(f)).connected, true);

  configure(f, port, { incorrect: true });
  assert.equal((await statusFixture(f)).connected, false);
  fs.writeFileSync(f.codexConfig, 'model = "gpt"\n');
  assert.equal((await statusFixture(f)).connected, false);
  // Neither of these says what Codex uses.
  fs.writeFileSync(f.codexConfig, 'model = \n');
  assert.equal((await statusFixture(f)).connected, null);
  fs.rmSync(f.codexConfig);
  assert.equal((await statusFixture(f)).connected, null);
});
