// Failure modes: missing or mismatched launcher/job, invalid local credentials
// or route, a stale server revision, and unavailable provider executables.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readLocalAuth } from '../src/localAuth.js';
import { modelRoutesFromConfig } from '../src/modelConfig.js';
import { checkoutRevision } from '../src/revision.js';
import { findOnPath, providerLabels, providerStatus } from '../src/providerStatus.js';
import { parse, TomlError } from 'smol-toml';
import { probeBridge } from './health-probe.js';

const label = 'com.codex-claude-bridge';
const directRoute = 'https://chatgpt.com/backend-api/codex';
const checkoutRoot = fileURLToPath(new URL('..', import.meta.url));
const launchdPath = '/usr/bin:/bin:/usr/sbin:/sbin';

function readLaunchService() {
  try {
    const output = execFileSync('/bin/launchctl', ['print', `gui/${process.getuid()}/${label}`], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000,
    });
    const args = output.match(/^\targuments = \{\n([\s\S]*?)^\t\}/m)?.[1].trim().split('\n').map((line) => line.trim());
    const pid = Number(output.match(/^\tpid = (\d+)$/m)?.[1]);
    if (!pid || !args?.[1]) return null;
    const environment = output.match(/^\tenvironment = \{\n([\s\S]*?)^\t\}/m)?.[1];
    return { pid, script: args[1], path: environment?.match(/^\s*PATH => (.+)$/m)?.[1] || launchdPath };
  } catch {
    return null;
  }
}

/** Reports an intentional stop, or null when launchd could not be read. */
function readLaunchDisabled() {
  try {
    const output = execFileSync('/bin/launchctl', ['print-disabled', `gui/${process.getuid()}`], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000,
    });
    return [`"${label}" => disabled`, `"${label}" => true`].some((entry) => output.includes(entry));
  } catch {
    return null;
  }
}

function sameFile(left, right) {
  try { return fs.realpathSync(left) === fs.realpathSync(right); }
  catch { return false; }
}

function matchesLauncher(file, script) {
  if (!file) return false;
  try {
    const content = fs.readFileSync(file, 'utf8');
    const quoted = `'${script.replaceAll("'", "'\\''")}'`;
    if (!content.startsWith('#!/bin/sh\n# Managed by codexbridge.\n')) return false;
    const command = content.split('\n')[2] ?? '';
    const suffix = ` ${quoted} "$@"`;
    if (!command.startsWith('exec ') || !command.endsWith(suffix)) return false;
    const nodeWord = command.slice('exec '.length, -suffix.length);
    if (!/^'(?:[^'\n]|'\\'')+'$/.test(nodeWord)) return false;
    const node = nodeWord.slice(1, -1).replaceAll("'\\''", "'");
    return path.isAbsolute(node) && Boolean(findOnPath(node));
  } catch { return false; }
}

function readBridgeConfig(bridgeHome) {
  let config;
  try {
    config = JSON.parse(fs.readFileSync(path.join(bridgeHome, 'config.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    config = {};
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid bridge config');
  return config;
}

function bridgePort(config, env) {
  const configuredPort = env.CODEX_CLAUDE_BRIDGE_PORT || (config.port ?? 18787);
  const port = typeof configuredPort === 'string' ? Number(configuredPort) : configuredPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid bridge port');
  return port;
}

function checkProviders(add, statuses, loaded, configured = []) {
  let possible = 0;
  for (const [provider, label] of Object.entries(providerLabels)) {
    const status = statuses?.[provider];
    // An older listener can still serve the providers it knows during an app upgrade.
    if (loaded && ['antigravity', 'copilot'].includes(provider) && status === undefined) {
      const required = configured.some((model) => model.provider === provider);
      add(required ? 'FAIL' : 'INFO', `${label}: the running service does not report this provider. Restart the bridge when chats are idle to load it.`);
      continue;
    }
    if (![true, false, null].includes(status?.executable) || !Number.isSafeInteger(status.models) || status.models < 0 ||
        !Number.isSafeInteger(status.selectable) || status.selectable < 0 || status.selectable > status.models) {
      add('FAIL', `${label}: provider status unavailable.`);
      continue;
    }
    const counts = `${status.models} ${loaded ? 'loaded' : 'configured'} model${status.models === 1 ? '' : 's'} (${status.selectable} in picker)`;
    if (status.executable === null) {
      if (status.models) possible++;
      add(status.models ? 'WARN' : 'INFO', `${label}: CLI availability depends on the chat directory, ${counts}.`);
    } else if (status.missingPreflight === true && status.models) {
      add('FAIL', `${label}: a fresh CLI check cannot find the executable from the service directory, ${counts}. Set an absolute Claude executable path.`);
    } else if (!status.executable) {
      add(status.models ? 'FAIL' : 'INFO', `${label}: CLI unavailable in the ${loaded ? 'running' : 'configured'} service environment, ${counts}.${status.models ? ' Install it, sign in, then run codexbridge add.' : ' Optional provider skipped.'}`);
    } else if (status.models === 0) {
      add('INFO', `${label}: CLI found, ${counts}. Run codexbridge add to refresh the catalog.`);
    } else {
      possible++;
      add('OK', `${label}: CLI found, ${counts}.`);
    }
  }
  if (!possible) add('FAIL', 'No usable native provider routes found. Install and sign in to Claude Code, Grok, Google Antigravity or GitHub Copilot, then run codexbridge add.');
  add('INFO', 'Provider logins, quotas and responses were not tested.');
}

export function configuredRoutePort(codexHome, auth) {
  const config = parse(fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8'), { integersAsBigInt: true });
  const provider = config.model_provider ?? 'openai';
  if (typeof provider !== 'string') throw new Error('Invalid model provider');
  const route = provider === 'openai' ? config.openai_base_url : config.model_providers?.[provider]?.base_url;
  if (typeof route !== 'string') throw new Error('Missing provider route');
  const url = new URL(route);
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || url.username || url.password ||
      url.search || url.hash || url.pathname !== `/${auth.token}/backend-api/codex`) {
    throw new Error('Route mismatch');
  }
  const port = Number(url.port || 80);
  if (port < 1 || port > 65535) throw new Error('Invalid Codex route port');
  return port;
}

/** Tells whether Codex is set up to use this listener, or null when its configuration cannot be read. */
function usesListener(codexHome, auth, listenerPort) {
  try {
    return configuredRoutePort(codexHome, auth) === listenerPort;
  } catch (error) {
    return error.syscall || error instanceof TomlError ? null : false;
  }
}

function usesDirectChatGPTRoute(codexHome) {
  try {
    const config = parse(fs.readFileSync(path.join(codexHome, 'config.toml'), 'utf8'), { integersAsBigInt: true });
    const provider = config.model_provider ?? 'openai';
    const route = provider === 'openai' ? config.openai_base_url : config.model_providers?.[provider]?.base_url;
    return route === directRoute;
  } catch { return false; }
}

function bridgeDirectory(home, env, mac) {
  return (!mac && env.CODEX_CLAUDE_BRIDGE_HOME) || path.join(home, '.codex-claude-bridge');
}

function validRevision(revision) {
  return typeof revision === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision);
}

async function inspectListener(auth, ports, service) {
  let legacyPort;
  let wrongPid = false;
  for (const port of ports) {
    try {
      const health = await probeBridge(auth, port, { status: true });
      if (health === null && service) {
        // Installation credentials can be shared by more than one process.
        legacyPort ??= port;
        continue;
      }
      if (health !== null && (health?.ok !== true || !Number.isSafeInteger(health.pid) || health.pid < 1)) continue;
      if (service && health && health.pid !== service.pid) {
        wrongPid = true;
        continue;
      }
      return { health, listenerPort: port };
    } catch { /* Try the next installed port if the Codex route is stale. */ }
  }
  return legacyPort ? { health: null, listenerPort: legacyPort } : { wrongPid };
}

/** Reports the installed listener and runtime without the doctor configuration checks. */
export async function serviceStatus({
  home = os.homedir(), env = process.env, platform = process.platform, readService = readLaunchService, readDisabled = readLaunchDisabled,
} = {}) {
  const mac = platform === 'darwin';
  const service = mac ? readService() : null;
  const disabled = mac ? readDisabled() : null;
  const directory = bridgeDirectory(home, env, mac);
  let configuredPort;
  let routePort;
  let auth;
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  try { configuredPort = bridgePort(readBridgeConfig(directory), mac ? {} : env); } catch { /* A valid Codex route can still identify the running port. */ }
  try { auth = readLocalAuth(directory); } catch { /* Report an unverified service if credentials are unavailable. */ }
  if (auth) {
    try { routePort = configuredRoutePort(codexHome, auth); } catch { /* Status can still check the installed port. */ }
  }

  const ports = new Set([routePort, configuredPort].filter(Boolean));
  const { health, listenerPort, wrongPid } = auth ? await inspectListener(auth, ports, service) : {};
  let state = mac ? 'stopped' : 'unreachable';
  if (listenerPort) state = 'running';
  else if (service) state = 'unverified';
  const lines = [`Bridge: ${state}`];
  if (state === 'stopped' && disabled) lines.push('The bridge was stopped on purpose. Run codexbridge start to start it.');
  if (listenerPort) lines.push(`Port: ${listenerPort}`);
  else if (configuredPort) lines.push(`Configured port: ${configuredPort}`);
  if (health?.pid) lines.push(`PID: ${health.pid}`);
  else if (service) lines.push(`LaunchAgent PID: ${service.pid}`);
  if (Number.isSafeInteger(health?.uptimeSeconds) && health.uptimeSeconds >= 0) lines.push(`Uptime: ${health.uptimeSeconds}s`);
  if (validRevision(health?.runtime?.revision)) lines.push(`Running revision: ${health.runtime.revision}${health.runtime.dirty ? ' (local source changes at startup)' : ''}`);
  if (health === null) lines.push('Legacy listener verified. Running revision, listener PID and uptime are unavailable.');
  if (wrongPid) lines.push('The listener PID differs from the LaunchAgent PID.');
  if (!listenerPort) lines.push('Run codexbridge doctor for details.');
  return {
    state, port: listenerPort ?? configuredPort, pid: health?.pid,
    revision: validRevision(health?.runtime?.revision) ? health.runtime.revision : undefined,
    uptimeSeconds: health?.uptimeSeconds, activeTurns: health?.activeTurns, lines, exitCode: listenerPort ? 0 : 1,
    // Consumers must not report an outage unless the service is meant to run and its identity could be checked.
    enabled: disabled === null ? null : !disabled,
    verifiable: Boolean(auth && ports.size),
    connected: listenerPort ? usesListener(codexHome, auth, listenerPort) : null,
    // Accounts whose latest API turn failed: refused key, no credit left or no answer.
    problems: Array.isArray(health?.problems) ? health.problems : [],
  };
}

/** Inspects the installation without changing configuration or launching provider CLIs. */
export async function diagnose({
  checkout = checkoutRoot, home = os.homedir(), env = process.env, platform = process.platform, readService = readLaunchService, readDisabled = readLaunchDisabled,
} = {}) {
  checkout = fs.realpathSync(checkout);
  const lines = [`Codex Bridge doctor`, `Checkout: ${checkout}`];
  let exitCode = 0;
  function add(level, message) {
    lines.push(`[${level}] ${message}`);
    if (level === 'FAIL') exitCode = 1;
  }

  const mac = platform === 'darwin';
  const intentionallyStopped = mac && readDisabled() === true;
  const current = checkoutRevision(checkout);
  const launcher = findOnPath('codexbridge', env.PATH, platform);
  if (matchesLauncher(launcher, path.join(checkout, 'scripts/codexbridge.js'))) add('OK', `Launcher: ${launcher}`);
  else if (mac) add('FAIL', 'Launcher missing from PATH, points elsewhere or its Node executable is unavailable. Run node scripts/codexbridge.js setup from this checkout and check PATH.');
  else add('INFO', 'Managed launcher not found. For a manual installation, run node scripts/codexbridge.js doctor from this checkout.');

  const service = mac ? readService() : null;
  const script = path.join(checkout, 'src/server.js');
  if (mac && !service && intentionallyStopped) add('INFO', 'Bridge was stopped on purpose. Run codexbridge start to start it.');
  else if (mac && !service) add('FAIL', 'Bridge LaunchAgent is not running. Run bash ./scripts/install.sh from this checkout.');
  else if (service && !sameFile(service.script, script)) {
    add('FAIL', 'Bridge LaunchAgent uses another checkout. Run bash ./scripts/install.sh from this checkout when chats are idle.');
    if (typeof service.script === 'string') add('INFO', `LaunchAgent script: ${service.script}`);
  } else if (service) add('OK', `LaunchAgent: ${service.script}`);

  // The installer sets HOME and PATH for launchd and uses the standard bridge
  // directory. Shell-only bridge overrides do not affect that service.
  const bridgeHome = bridgeDirectory(home, env, mac);
  const codexHome = env.CODEX_HOME || path.join(home, '.codex');
  let bridge;
  try {
    const config = readBridgeConfig(bridgeHome);
    const configEnv = mac ? {} : env;
    bridge = { port: bridgePort(config, configEnv), ...modelRoutesFromConfig(config, configEnv), nativeEnvironment: config.nativeEnvironment };
  }
  catch { add('FAIL', 'Bridge configuration is invalid. Check the port, model catalog and provider executable paths in config.json.'); }

  let auth;
  try { auth = readLocalAuth(bridgeHome); }
  catch (error) {
    if (error.code === 'ENOENT') {
      const start = mac ? 'bash ./scripts/install.sh' : 'node src/server.js';
      add('FAIL', `Local bridge credentials are missing. Run ${start} from this checkout when chats are idle.`);
    } else {
      add('FAIL', 'Local bridge credentials are invalid. Check the ownership, permissions and contents of the bridge directory and local-auth.json.');
    }
  }

  let routePort;
  let routePaused = false;
  if (auth) {
    try { routePort = configuredRoutePort(codexHome, auth); }
    catch {
      routePaused = intentionallyStopped && usesDirectChatGPTRoute(codexHome);
      if (routePaused) add('OK', 'Codex uses ChatGPT directly while the bridge is stopped.');
      else add('FAIL', 'Codex route is missing, unreadable or points elsewhere. Check the selected provider in config.toml before reinstalling.');
    }
  }

  const ports = new Set([routePort, bridge?.port].filter(Boolean));
  const { health, listenerPort, wrongPid } = auth ? await inspectListener(auth, ports, service) : {};
  if (auth) {
    if (service && health === null) add('WARN', 'The legacy listener proved installation identity, but its ownership by the LaunchAgent is unverified.');
    if (listenerPort) {
      add('OK', `Bridge health: responding on port ${listenerPort}.`);
      if (intentionallyStopped && routePaused) add('FAIL', 'A bridge listener is still responding after the intentional stop. Check which process owns it.');
      else if (routePort === listenerPort) {
        if (service && health === null) add('INFO', 'Codex route reaches the verified legacy listener.');
        else add('OK', 'Codex route matches this installation.');
        if (bridge && routePort !== bridge.port) {
          const apply = mac
            ? `Run CODEX_CLAUDE_BRIDGE_PORT=${bridge.port} bash ./scripts/install.sh when chats are idle to apply the configured port.`
            : `When chats are idle, restart the manual bridge with node src/server.js and update Codex to use port ${bridge.port}.`;
          add('WARN', `The bridge uses port ${routePort}, but the local configuration specifies ${bridge.port}. ${apply}`);
        }
      } else if (routePort) {
        add('FAIL', `Codex route uses port ${routePort}, but the bridge answered on ${listenerPort}. Point Codex at the running bridge port.`);
      }
    } else if (ports.size && !(intentionallyStopped && routePaused)) {
      add('FAIL', wrongPid
        ? 'The verified listener differs from the LaunchAgent. Check which bridge process owns the configured port.'
        : 'Could not verify the bridge listener. Check the bridge log and restart the service when chats are idle.');
    } else if (intentionallyStopped && routePaused) {
      add('INFO', 'No bridge listener is active; the managed models are out of Codex until you start the bridge.');
    }
  }

  const running = validRevision(health?.runtime?.revision) ? health.runtime : null;
  if (health === null && !(intentionallyStopped && routePaused)) add('WARN', 'Running revision and model routes are unavailable. This older bridge only verifies listener identity.');
  else if (health && !running) add('WARN', 'Running revision unavailable. The service could not identify a Git checkout at startup.');
  else if (running) add('INFO', `Running revision: ${running.revision}${running.dirty ? ' (started with local source changes)' : ''}.`);
  if (current) {
    add('INFO', `Checkout revision: ${current.revision}${current.dirty ? ' (local source changes)' : ''}.`);
    if (running?.revision && running.revision !== current.revision) add('WARN', 'Running revision differs from this checkout. Restart the bridge when chats are idle if you want to load this version.');
    else if (running?.dirty || current.dirty) add('WARN', 'Local source changes prevent an exact comparison of loaded code and checkout.');
  }
  if (health) checkProviders(add, health.providers, true, bridge?.models);
  else if (bridge && intentionallyStopped && routePaused) {
    add('INFO', 'Provider availability was not checked while the bridge is stopped.');
  } else if (bridge) {
    const searchPath = mac ? service?.path || launchdPath : env.PATH;
    checkProviders(add, providerStatus(bridge, { PATH: searchPath }, bridge.models, { platform }), false);
  }
  return { lines, exitCode };
}
