// Installer discovery is metadata-only: never send a prompt or create a native session.
// Failure modes: absent/logged-out CLIs, stalled or incompatible protocols, invalid
// configuration, model slug collisions, older routes still used by open chats, and
// commands that change the configuration or publish another catalog while providers are read.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { randomUUID } from 'node:crypto';
import { connectionForModel, connectionsFromConfig, isProviderLogin, keyEnvironment, loginEnvironment, routeSlug, usesApiKey, withConnectionState } from '../src/connections.js';
import { SessionModes, agentHome, agentLaunch, agentModels, agentTraits, effortOfChoice, isAcpAgent, sessionSelector } from '../src/acpAgents.js';
import { sessionChoices } from '../src/acpSession.js';
import { providerRegistry, signInCommand } from '../src/providerRegistry.js';
import { antigravityEnvironment, labelList, modelsFromConfig, providerCommands, providerLabels as LABELS } from '../src/modelConfig.js';
import { protectedPath, providerCommand } from '../src/providerPrivacy.js';
import { apiModelsFromCatalog, needsKeyToListModels, readApiCatalog, verifyAnthropicKey, verifyApiKey } from '../src/apiModels.js';
import { readCredential } from '../src/credentials.js';
import { withConfigLock } from './config-lock.js';

const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const LIMIT = 1024 * 1024;
const DISCOVERY_ATTEMPTS = 3;

// Probes run in their own process groups, so a signal to this process does not reach
// them. Without this, a provider CLI that ignores its closed stdin would outlive us.
const activeProbes = new Set();
const SIGNALS = ['SIGHUP', 'SIGINT', 'SIGTERM'];

function endProbes(signal) {
  for (const end of activeProbes) end();
  for (const name of SIGNALS) process.off(name, endProbes);
  process.kill(process.pid, signal);
}

// The handlers stay for the life of the process: removing them between probes could
// drop a signal that has arrived but that Node has not delivered yet.
function trackProbe(end) {
  if (!process.listeners(SIGNALS[0]).includes(endProbes)) for (const name of SIGNALS) process.on(name, endProbes);
  activeProbes.add(end);
}

/** An error that signing in to the CLI resolves, unlike a slow, offline or incompatible one. */
function signedOutError(message = 'CLI is not logged in.') {
  return Object.assign(new Error(message), { signedOut: true });
}

/** Whether a failed login check says that nobody is signed in, instead of just failing. */
function reportsSignedOut(output, options) {
  if (options.agy) return true; // agy documents exit status 1 for this and prints no other sign.
  try { return JSON.parse(output).loggedIn === false; } catch { return false; }
}

// Each probe owns its process group, output budget, deadline and empty working
// directory. Provider diagnostics may contain account details, so never relay them.
// With `options.agentHome`, the CLI is an agent that finds only the settings in that
// folder, and `args` can be left out for those of its ACP server.
async function probe(executable, args, options, onMessage, initial) {
  const unavailable = 'CLI could not be started; check its executable path.';
  let cwd, child, launch;
  const killGroup = () => {
    if (!child?.pid) return;
    try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
  };
  const end = () => {
    killGroup();
    launch?.close();
    if (!cwd) return;
    try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* A dying process may still be writing here. */ }
  };
  // Before the launch, so a signal can never find a running group without an owner.
  trackProbe(end);
  try {
    cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-model-probe-'));
    if (options.agentHome) launch = agentLaunch(options.provider, { home: options.agentHome });
    return await new Promise((resolve, reject) => {
      const env = { ...(options.env ?? process.env), GROK_DISABLE_AUTOUPDATER: '1', GROK_MEMORY: '0', DISABLE_AUTOUPDATER: '1', COPILOT_AUTO_UPDATE: 'false' };
      delete env.XAI_API_KEY;
      // launchd does not inherit the installer's shell overrides. Discover the
      // persistent Claude login and routing the background service will use.
      for (const key of Object.keys(env)) {
        if (key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_') || ['CLAUDE_CONFIG_DIR', 'CLAUDECODE'].includes(key)) delete env[key];
      }
      Object.assign(env, loginEnvironment(options.connection ?? { provider: options.provider }));
      if (options.apiKey) Object.assign(env, keyEnvironment(options.connection, options.apiKey));
      try { child = spawn(...providerCommand(executable, args ?? launch.args), { cwd, env: options.agy ? antigravityEnvironment(env) : launch?.environment(env) ?? env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] }); }
      catch { return reject(new Error(unavailable)); }
      if (!child.pid) {
        // Nothing was launched, and Node may not have created its streams either.
        child.on('error', () => reject(new Error(unavailable)));
        return;
      }
      let buffer = '', bytes = 0, settled = false;
      const finish = (error, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        // Discovery has no work to save. Kill the entire isolated probe group so
        // a helper retaining stdout cannot outlive the installer's deadline.
        killGroup();
        child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
        error ? reject(error) : resolve(value);
      };
      const send = (message) => child.stdin.write(JSON.stringify(message) + '\n');
      const timer = setTimeout(() => finish(new Error('CLI discovery timed out; retry after checking the CLI login.')), options.timeoutMs ?? 30000);
      child.on('error', () => finish(new Error(unavailable)));
      child.stdin.on('error', () => finish(new Error('CLI discovery input closed unexpectedly.')));
      child.stdout.setEncoding('utf8');
      const count = (chunk) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > LIMIT) finish(new Error('CLI discovery output exceeded its limit.'));
      };
      child.stderr.on('data', count);
      child.stdout.on('data', (chunk) => {
        count(chunk);
        if (settled) return;
        buffer += chunk;
        if (!onMessage) return;
        let newline;
        while (!settled && (newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          try { onMessage(JSON.parse(line), send, finish, cwd); }
          catch { finish(new Error('CLI returned an incompatible discovery response; update the CLI and retry.')); }
        }
      });
      child.on('close', (code) => {
        if (settled) return;
        // sandbox-exec reports a failed exec via EX_OSERR rather than Node's spawn error.
        if (process.platform === 'darwin' && code === 71) return finish(new Error(unavailable));
        if (!onMessage && code === 0) {
          if (options.agy || options.text) return finish(null, buffer);
          try { finish(null, JSON.parse(buffer)); }
          catch { finish(new Error('CLI returned invalid discovery JSON.')); }
        } else if (options.loginCheck && code === 1 && reportsSignedOut(buffer, options)) finish(signedOutError());
        else finish(new Error('CLI discovery failed; update the CLI and check its login.'));
      });
      if (options.agy) child.stdin.end();
      if (initial) send(initial);
    });
  } finally {
    activeProbes.delete(end);
    launch?.close();
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function normalizeModels(provider, entries) {
  if (!Array.isArray(entries) || !entries.length) throw new Error('CLI returned no model catalog.');
  const seen = new Set();
  const models = [];
  for (const entry of entries) {
    const id = provider === 'grok' ? entry?.modelId : entry?.resolvedModel || entry?.value;
    const name = provider === 'grok' ? entry?.name : entry?.displayName;
    if (typeof id !== 'string' || !id.trim() || typeof name !== 'string' || !name.trim()) throw new Error('CLI returned an invalid model catalog.');
    // These Claude entries select a mode/account default, rather than one model.
    if (provider === 'claude' && ['default', 'opusplan'].includes(entry.value)) continue;
    if (provider === 'claude' && ['opus', 'sonnet', 'haiku', 'fable', 'best', 'sonnet[1m]', 'opus[1m]'].includes(id)) throw new Error('CLI did not resolve model aliases; update Claude Code and retry.');
    if (seen.has(id)) continue;
    seen.add(id);
    const slug = provider === 'claude' && !id.startsWith('claude-') ? `claude-${id}` : id;
    const model = { slug, displayName: name, provider, model: id, discovered: true };
    if (typeof entry.description === 'string') model.description = entry.description;
    const efforts = provider === 'grok' ? entry._meta?.reasoningEfforts?.map((effort) => effort.value ?? effort.id) : entry.supportedEffortLevels;
    if (efforts !== undefined) {
      if (!Array.isArray(efforts) || efforts.some((effort) => !EFFORTS.includes(effort) || (provider === 'grok' && effort === 'max'))) throw new Error('CLI returned unsupported model capabilities.');
      model.reasoningEfforts = [...new Set(efforts)];
    } else if (entry.supportsEffort === false) model.reasoningEfforts = [];
    const context = entry._meta?.totalContextTokens;
    if (Number.isSafeInteger(context) && context > 0) model.contextWindow = context;
    models.push(model);
  }
  if (!models.length) throw new Error('CLI returned no selectable models.');
  return models;
}

// agy models lists one tab-separated row per effort. ACP selects the base
// model and thought level separately, so the picker needs one route per model.
function antigravityModels(output) {
  const models = new Map();
  for (const line of output.split(/\r?\n/)) {
    const [id, label] = line.split('\t');
    const match = /^(gemini-[a-z0-9][a-z0-9.-]*)-(low|medium|high|xhigh)$/.exec(id);
    if (!match) continue;
    const [, model, effort] = match;
    const displayName = label?.replace(/\s+\((?:low|medium|high|xhigh)\)$/i, '').trim();
    if (!displayName) throw new Error('CLI returned an invalid Gemini catalog.');
    if (!models.has(model)) models.set(model, { slug: model, model, displayName, provider: 'antigravity', discovered: true, reasoningEfforts: [] });
    const route = models.get(model);
    route.reasoningEfforts = EFFORTS.filter((level) => level === effort || route.reasoningEfforts.includes(level));
  }
  if (!models.size) throw new Error('CLI returned no selectable Gemini models.');
  return [...models.values()];
}

const INITIALIZE = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'codex-bridge-model-discovery', version: '1' } } };

/** The models of a new Copilot session, without those a plan's or company's policy turned off. */
function copilotModels(session) {
  return session.models?.availableModels?.filter((entry) => [undefined, 'enabled'].includes(entry._meta?.copilotEnablement))
    .map(({ modelId, name }) => ({ id: modelId, name }));
}

/**
 * Copilot and the agents in acpAgents.js list their models only in a new session, which they leave out of their
 * history without a prompt. The efforts belong to the session's model, so each model
 * is selected in turn to read its own. One the CLI then refuses, as Copilot does with Auto on some
 * plans and Droid with models a company must turn on, or does not switch to, is left out.
 */
function sessionCatalog(provider, { modelsOf, newSession = {} }) {
  const models = [];
  const modes = isAcpAgent(provider) ? new SessionModes(provider) : undefined;
  let listed, modelSetting, sessionId;
  let position = 0;
  const select = (send) => send({ jsonrpc: '2.0', id: 3 + position, method: 'session/set_config_option', params: { sessionId, configId: modelSetting, value: listed[position].id } });
  const add = ({ id, name }, efforts) => models.push({ slug: id, displayName: name, provider, model: id, discovered: true, reasoningEfforts: EFFORTS.filter((effort) => efforts.includes(effort)) });
  /** Selects the next model, or finishes. */
  const advance = (send, finish) => {
    if (position < listed.length) return select(send);
    if (models.length) finish(null, models);
    else finish(new Error('CLI returned no selectable models.'));
  };
  return (message, send, finish, cwd) => {
    if (message.method === 'session/update') modes?.update(message.params);
    if (!Number.isInteger(message.id) || message.method) return;
    if (message.error && message.id < 3) return finish(message.id === 2 && message.error.code === -32000 ? signedOutError() : new Error('CLI model initialization failed.'));
    if (message.id === 1) {
      if (message.result?.protocolVersion !== 1) return finish(new Error('CLI does not support model discovery.'));
      return send({ jsonrpc: '2.0', id: 2, method: 'session/new', params: { cwd: isAcpAgent(provider) ? cwd : os.tmpdir(), mcpServers: [], ...newSession } });
    }
    if (message.id === 2) {
      ({ sessionId } = message.result);
      listed = modelsOf(message.result);
      // Devin opens a session without a login, but then offers no model.
      if (!listed?.length) return finish(isAcpAgent(provider) ? signedOutError() : new Error('CLI returned no model catalog.'));
      if (listed.some(({ id, name }) => typeof id !== 'string' || !id.trim() || typeof name !== 'string' || !name.trim())) return finish(new Error('CLI returned an invalid model catalog.'));
      try { modes?.guard(sessionId, message.result, 'its models were not added'); } catch (error) { return finish(error); }
      if (listed[0].isFixed) {
        add(listed[0], []);
        return finish(null, models);
      }
      modelSetting = sessionSelector(message.result.configOptions, 'model')?.id ?? 'model';
      return advance(send, finish);
    }
    const model = listed[position++];
    const configOptions = message.result?.configOptions;
    if (sessionSelector(configOptions, 'model')?.currentValue === model.id) add(model, sessionChoices(sessionSelector(configOptions, 'thought_level')).map(effortOfChoice));
    advance(send, finish);
  };
}

/** Reads the CLI's own model catalog, using its existing login without inference. */
export async function discoverProvider(provider, executable, given = {}) {
  const options = { ...given, provider };
  try {
    if (provider === 'copilot') {
      return await probe(executable, ['--acp', '--stdio', '--no-auto-update', '--disable-builtin-mcps', '--no-custom-instructions', '--available-tools=codex'], options, sessionCatalog(provider, { modelsOf: copilotModels }), INITIALIZE);
    }
    if (isAcpAgent(provider)) {
      return await probe(executable, undefined, { ...options, agentHome: agentHome(options.credentialsDirectory, provider) }, sessionCatalog(provider, { modelsOf: (session) => agentModels(provider, session), newSession: agentTraits(provider).newSession }), INITIALIZE);
    }
    if (provider === 'claude') {
      const auth = await probe(executable, ['auth', 'status'], { ...options, loginCheck: true });
      if (auth?.loggedIn !== true) throw signedOutError();
      const models = await probe(executable, ['--print', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--no-session-persistence', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--settings', '{"disableAllHooks":true}', '--setting-sources', 'user'], options, (message, _send, finish) => {
        if (message.type !== 'control_response' || message.response?.request_id !== 'catalog') return;
        if (message.response.subtype !== 'success') return finish(new Error('CLI model initialization failed.'));
        finish(null, message.response.response?.models);
      }, { type: 'control_request', request_id: 'catalog', request: { subtype: 'initialize', hooks: {} } });
      return normalizeModels(provider, models);
    }
    if (provider === 'antigravity') {
      const agy = { ...options, agy: true };
      await probe(executable, ['login', '--status'], { ...agy, loginCheck: true });
      return antigravityModels(await probe(executable, ['models'], agy));
    }
    if (provider !== 'grok') throw new Error('Unsupported provider.');
    let models;
    return await probe(executable, ['agent', '--no-leader', 'stdio'], options, (message, send, finish) => {
      if (message.id !== 1 && message.id !== 2) return;
      if (message.error) return finish(message.id === 2 ? signedOutError('CLI cached login failed.') : new Error('CLI model initialization failed.'));
      if (message.id === 1) {
        if (message.result?.protocolVersion !== 1 || !Array.isArray(message.result.authMethods)) return finish(new Error('CLI does not support cached-login discovery.'));
        // Grok offers its cached login only while one is saved.
        if (!message.result.authMethods.some((method) => method.id === 'cached_token')) return finish(signedOutError());
        models = normalizeModels(provider, message.result._meta?.modelState?.availableModels);
        send({ jsonrpc: '2.0', id: 2, method: 'authenticate', params: { methodId: 'cached_token', _meta: { headless: true } } });
      } else finish(null, models);
    }, INITIALIZE);
  } catch (error) {
    throw Object.assign(new Error(`${LABELS[provider] ?? 'Provider'}: ${error.message} ${Object.hasOwn(LABELS, provider) ? `Run ${signInCommand(provider)} if needed.` : ''}`), { signedOut: error.signedOut === true });
  }
}

/** Reads the version a CLI reports, or undefined when it does not answer. */
async function readVersion(executable, options) {
  try { return /\d+\.\d+[\w-]*(?:\.[\w-]+)*/.exec(await probe(executable, ['--version'], { ...options, text: true, ...(isAcpAgent(options.provider) ? { agentHome: agentHome(options.credentialsDirectory, options.provider) } : {}) }))?.[0]; }
  catch { return undefined; }
}

/** Lists the supported CLIs on this Mac without checking their logins. A missing one has no path. */
export async function findTools(config, options = {}) {
  return Promise.all(Object.keys(providerCommands).map(async (provider) => {
    const executable = findExecutable(provider, config, options);
    const found = executable ? { path: executable, version: await readVersion(executable, { ...options, provider }) } : {};
    return { provider, command: providerCommands[provider], ...found, multipleAccounts: Boolean(providerRegistry[provider].accountVariable) };
  }));
}

/** Finds a provider's command in the saved path, on PATH, or where its installer puts it. */
export function findExecutable(provider, config, options = {}) {
  const env = options.env ?? process.env;
  const command = providerCommands[provider];
  const override = env[`CODEX_CLAUDE_BRIDGE_${command.toUpperCase()}`];
  const home = options.home ?? os.homedir();
  const candidates = override ? [override] : [
    config[`${command}Path`],
    ...(env.PATH ?? '').split(path.delimiter).filter(Boolean).map((directory) => path.join(directory, command)),
    path.join(home, provider === 'grok' ? '.grok/bin' : '.local/bin', command),
  ];
  for (const candidate of candidates) {
    if (!candidate || protectedPath(candidate)) continue;
    try { fs.accessSync(candidate, fs.constants.X_OK); if (fs.statSync(candidate).isFile()) return path.resolve(candidate); } catch { /* Try the next known location. */ }
  }
  return null;
}

/** Gives a named account's models their own routes and tells them apart in the picker. */
function modelsForConnection({ id, name }, models) {
  return models.map((model) => ({ ...model, slug: routeSlug(id, model.model), displayName: `${model.displayName} (${name})`, connection: id }));
}

/** The key saved for an account, or the warning and reason to report instead. */
function savedKey(connection, options) {
  try {
    const apiKey = readCredential(options.credentialsDirectory, connection);
    if (apiKey) return { apiKey };
  } catch (error) { return { problem: { warning: error.message, reason: 'failed' } }; }
  return { problem: { warning: `${connection.name} has no API key. Add it with codexbridge account key ${connection.id}.`, reason: 'signedOut' } };
}

/**
 * Reads an API account's catalog with the key saved in `options.credentialsDirectory`. With
 * `options.verifyKey`, an explicit check from the app, it also proves the key where the catalog
 * answers anyone; adding a model only reads the catalog. `keyUnproved` marks a key that no free
 * request could prove, because the list answers anyone or the monthly budget paused the account. An account that names its own models offers those.
 */
async function discoverApiAccount(connection, options) {
  const source = { provider: connection.provider, connection };
  const { apiKey, problem } = savedKey(connection, options);
  if (problem) return { ...source, ...problem };
  const timeout = options.timeoutMs ? { timeoutMs: options.timeoutMs } : {};
  try {
    const named = connection.models?.map((id) => ({ id }));
    const canList = providerRegistry[connection.provider].listsModels !== false;
    // Named models need no list, so only an explicit check reads one, to prove the key.
    const listed = canList && (options.verifyKey || !named) ? await readApiCatalog({ connection, apiKey, ...timeout }) : named;
    const isProved = options.verifyKey && await verifyApiKey({ connection, apiKey, listed: listed.map((entry) => entry?.id), ...timeout });
    const keyUnproved = options.verifyKey && !isProved && !(canList && await needsKeyToListModels({ connection, ...timeout }));
    return { ...source, models: apiModelsFromCatalog(connection, named ?? listed), ...(keyUnproved ? { keyUnproved } : {}) };
  } catch (error) { return { ...source, warning: error.message, reason: error.signedOut ? 'signedOut' : 'failed' }; }
}

/**
 * Reads the catalog of each provider's own login, then of each named CLI account.
 * One that is not ready reports a warning and a reason instead of models. Names stay as the CLI
 * reports them. An account that is turned off or removed is not asked, unless `options.only` names it.
 * An API account is asked only when `options.only` names it: its catalog can list hundreds of
 * models, which the user adds one by one.
 */
export async function discoverProviders(config, options = {}) {
  const all = connectionsFromConfig(config);
  const api = all.filter((connection) => connection.method !== 'cli' && !connection.removed && connection.id === options.only?.account);
  const saved = all.filter((connection) => connection.method === 'cli');
  const accounts = saved.filter((connection) => !isProviderLogin(connection) && !connection.removed);
  const isOff = (id) => saved.some((connection) => connection.id === id && (connection.disabled || connection.removed));
  const targets = [...Object.keys(providerCommands).map((provider) => ({ provider })), ...accounts.map((connection) => ({ provider: connection.provider, connection }))]
    .filter(({ provider, connection }) => {
      const id = connection?.id ?? provider;
      return options.only ? options.only.account === id : !isOff(id);
    });
  return Promise.all([...api.map((connection) => discoverApiAccount(connection, options)), ...targets.map(async ({ provider, connection }) => {
    const source = { provider, ...(connection ? { connection } : {}) };
    const account = connection ? ` (${connection.name})` : '';
    const executable = findExecutable(provider, config, options);
    if (!executable) return { ...source, warning: `${LABELS[provider]}${account} CLI not found; skipped.`, reason: 'notInstalled' };
    const { apiKey, problem } = connection && usesApiKey(connection) ? savedKey(connection, options) : {};
    if (problem) return { ...source, ...problem };
    try {
      const models = await discoverProvider(provider, executable, { ...options, connection, apiKey });
      if (apiKey && options.verifyKey && provider === 'claude') await verifyAnthropicKey({ connection, apiKey, ...(options.timeoutMs ? { timeoutMs: options.timeoutMs } : {}) });
      return { ...source, executable, models };
    } catch (error) { return { ...source, warning: `${error.message}${account}`, reason: error.signedOut ? 'signedOut' : 'failed' }; }
  })]);
}

/** Reads the current configuration and the models it routes, without changing it. */
function readInstallation(configFile, port) {
  let config = {}, exists = false;
  try {
    config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
    exists = true;
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error('Cannot read bridge config.json; repair its JSON before installing.');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a bridge configuration object.');
  const effectivePort = port ?? config.port ?? 18787;
  if (!Number.isSafeInteger(effectivePort) || effectivePort < 1 || effectivePort > 65535) throw new Error('Bridge config port must be an integer from 1 to 65535.');
  return { config, exists, effectivePort, previous: modelsFromConfig(config) };
}

/** Reads the configuration and the ready providers' catalogs, which can take as long as their CLIs need to answer. */
async function discoverInstallation(configFile, port, options) {
  const installation = readInstallation(configFile, port);
  if (options.only) requireTurnedOn(installation.config, options.only.account);
  const results = await discoverProviders(installation.config, { credentialsDirectory: path.dirname(path.resolve(configFile)), ...options });
  if (options.only) return { installation, results: [wantedModels(options.only, results)] };
  // Without any provider there is nothing to add, unless the user turned one off. Installing
  // continues anyway, because the user can add an API account in the app afterwards.
  const isOff = connectionsFromConfig(installation.config).some(({ disabled, removed }) => disabled || removed);
  if (!options.installing && !isOff && !results.some((result) => result.models)) throw new Error(`No provider is ready. Install and sign in to a supported CLI (${labelList}), then rerun the installer. ${results.map((result) => result.warning).join(' ')}`);
  return { installation, results };
}

/** Refuses to add models that would stay out of the picker. */
function requireTurnedOn(config, account) {
  const connection = connectionsFromConfig(config).find(({ id }) => id === account);
  if (connection?.disabled) throw new Error(`${connection.name} is turned off. Run codexbridge account enable ${account} first.`);
}

/** Narrows one account's catalog to the models the user asked for. */
function wantedModels({ account, models: wanted }, [result]) {
  if (!result) throw new Error(`The account ${account} is not configured.`);
  if (!result.models) throw new Error(result.warning);
  const missing = wanted.find((model) => !result.models.some((entry) => entry.model === model));
  if (missing) throw new Error(`${result.connection?.name ?? LABELS[result.provider]} does not offer ${missing}.`);
  return { ...result, models: result.models.filter((entry) => wanted.includes(entry.model)) };
}

/** What out-of-date results are recognized by: provider executables, other settings and the catalog revision. */
function discoveryState({ config: { models, ...settings } }) {
  return settings;
}

/**
 * Adds discovered models to a configuration.
 *
 * With `only`, the results hold just the models the user chose, so nothing else is retired or shown.
 * Choosing a model of a removed provider login also ends the removal.
 */
function mergeDiscovery({ config, exists, effectivePort, previous }, results, only) {
  const available = results.filter((result) => result.models);
  if (only && Object.hasOwn(providerCommands, only.account) && config.connections) config.connections = withConnectionState(config.connections, { id: only.account, provider: only.account });
  const connectionOf = (model) => connectionForModel({ connections }, model).id;
  const connections = connectionsFromConfig(config);
  const answered = new Set(available.map((result) => result.connection?.id ?? result.provider));
  // Existing implicit defaults are real routes too. Retain them during migration;
  // on a fresh installation only list providers that answered successfully.
  const models = (exists || config.models !== undefined ? previous : previous.filter((model) => answered.has(connectionOf(model)))).map((model) => ({ ...model, ...(config.models === undefined ? { discovered: true } : {}) }));
  // A failed probe cannot confirm that a previously discovered model was retired.
  for (const model of models) {
    if (!only && model.discovered && (config.models === undefined || answered.has(connectionOf(model)))) model.discoveryHidden = true;
  }
  for (const result of available) {
    if (result.executable) config[`${providerCommands[result.provider]}Path`] = result.executable;
    const owner = result.connection ?? (providerRegistry[result.provider].resellsModels ? { id: result.provider, name: LABELS[result.provider] } : undefined);
    for (const model of owner ? modelsForConnection(owner, result.models) : result.models) {
      const matches = models.filter((old) => connectionOf(old) === connectionOf(model) && (old.model ?? old.claudeModel) === model.model);
      if (matches.length) {
        for (const old of matches) {
          delete old.discoveryHidden; // Restore matching routes hidden by remove or a previous discovery.
          if (only) delete old.hidden; // Naming a model is an explicit choice.
          if (!old.discovered) continue; // Preserve the settings of manual routes.
          for (const key of ['reasoningEfforts', 'contextWindow', 'inputModalities', 'pricing']) {
            delete old[key];
            if (model[key] !== undefined) old[key] = model[key];
          }
          old.model = model.model;
        }
      } else {
        if (models.some((old) => old.slug === model.slug)) throw new Error(`Model slug collision (${model.slug}); rename the existing manual route before installing.`);
        models.push(model);
      }
    }
  }
  config.port = effectivePort;
  config.models = models;
  modelsFromConfig(config);
  // The agents are optional extras, so a missing one is not worth a line for each.
  return { config, warnings: results.filter((result) => result.warning && !(result.reason === 'notInstalled' && isAcpAgent(result.provider))).map((result) => result.warning), providers: available.map((result) => ({ provider: result.provider, ...(result.connection ? { connection: result.connection.id } : {}), count: result.models.length, executable: result.executable })) };
}

/** Validates and prepares an installation without changing installed files. */
export async function prepareInstallation(configFile, port, options = {}) {
  const { installation, results } = await discoverInstallation(configFile, port, options);
  return mergeDiscovery(installation, results);
}

/**
 * Discovers models and publishes them, keeping visibility other commands change meanwhile.
 *
 * Results are out of date once another command changes a setting, such as a provider's
 * executable, or publishes a catalog, so discovery then starts again. Every publication
 * changes the catalog revision, because one that only retires a model looks like hiding it.
 */
export async function publishInstallation(configFile, port, options = {}) {
  for (let attempt = 0; attempt < DISCOVERY_ATTEMPTS; attempt++) {
    const { installation, results } = await discoverInstallation(configFile, port, options);
    const published = await withConfigLock(configFile, () => {
      const current = readInstallation(configFile, port);
      if (!isDeepStrictEqual(discoveryState(current), discoveryState(installation))) return null;
      const result = mergeDiscovery(current, results, options.only);
      writeModelConfig(configFile, { ...result.config, catalogRevision: randomUUID() });
      return result;
    });
    if (published) return published;
  }
  throw new Error('The bridge configuration kept changing during model discovery. Run the command again.');
}

/** Atomically publishes validated discovery data without changing service identity or routes. */
export function writeModelConfig(configFile, config) {
  fs.mkdirSync(path.dirname(configFile), { recursive: true, mode: 0o700 });
  const temporary = `${configFile}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temporary, configFile);
  } finally { fs.rmSync(temporary, { force: true }); }
}

async function main() {
  const [configFile, port, home] = process.argv.slice(2);
  const result = await publishInstallation(configFile, Number(port), { home, installing: true });
  for (const warning of result.warnings) console.error(warning);
  // Automatic discovery skips API accounts. A reinstall can retain their models without finding any CLI.
  if (!result.providers.length && !result.config.models.length && !result.config.connections?.some(({ removed }) => !removed)) {
    console.error(`No provider is ready. Sign in to a supported CLI (${labelList}) and rerun the installer, or add an API account in Codex Bridge Settings → Providers.`);
  } else if (!result.providers.length) {
    console.error('No CLI returned a catalog. Your existing configuration was kept. Review them in Codex Bridge Settings → Providers.');
  }
  for (const { provider, count } of result.providers) console.error(`${LABELS[provider]}: discovered ${count} models.`);
  process.stdout.write([...new Set(result.providers.map(({ executable }) => path.dirname(executable)))].join(path.delimiter));
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
