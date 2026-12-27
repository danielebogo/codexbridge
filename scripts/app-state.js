// Structured state for the macOS menu. Reads the existing installation only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverProviders, findTools } from './discover-models.js';
import { configuredRoutePort, serviceStatus } from './doctor.js';
import { readLocalAuth } from '../src/localAuth.js';
import { connectionForModel, connectionsFromConfig, isProviderLogin, usesApiKey } from '../src/connections.js';
import { readCredential } from '../src/credentials.js';
import { isModelSelectable, modelsFromConfig } from '../src/modelConfig.js';
import { providerForModel, providerRegistry } from '../src/providerRegistry.js';
import { readUsage, USAGE_FILE } from '../src/usageStore.js';
import { creditSource, readCredits } from '../src/apiCredits.js';
import { redactLog } from '../src/redact.js';
import { probeBridge } from './health-probe.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const home = os.homedir();
const directory = path.join(home, '.codex-claude-bridge');
const logFile = path.join(home, 'Library/Logs/codex-claude-bridge.log');
const exportedLogLines = 500;

/** Returns null before the first installation and hides file details from the app. */
function readConfig() {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(directory, 'config.json'), 'utf8'));
    modelsFromConfig(config);
    return config;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw new Error('The bridge model configuration could not be read.');
  }
}

/**
 * Lists the provider logins some model uses, then every saved connection. Login directories stay
 * out, and one that uses an API key reports only whether it is saved. A credentials file the bridge
 * refuses to read is reported once, through `problems`.
 */
function describeConnections(saved, models, problems) {
  const used = models.map((model) => connectionForModel({ connections: saved }, model));
  const all = new Map([...used, ...saved].map((connection) => [connection.id, connection]));
  const hasKey = (connection) => {
    try { return readCredential(directory, connection) !== null; }
    catch (error) { problems.credentialsError = error.message; return false; }
  };
  return [...all.values()].filter((connection) => !connection.removed)
    .map((connection) => {
      const { id, provider, name, method, auth, billing, disabled, paused, models: modelNames } = connection;
      const { label, company = label } = providerRegistry[provider];
      return { id, provider, providerName: label, company: company ?? undefined, name, method, auth, billing, enabled: !disabled, paused, modelNames, ...(usesApiKey(connection) ? { hasKey: hasKey(connection) } : {}) };
    });
}

/**
 * Describes every provider the app can add an account for: how it connects, who bills for it, and
 * the fields its form needs. It holds no state, so it never depends on the configuration.
 */
function describeProviders() {
  return Object.entries(providerRegistry).map(([id, { label, method, billing, company = label, keyUrl, note, warning, signInHint, bridgeLogin, address, endpoints, modelNames, listsModels, apiKey, host }]) => ({
    id, name: label, method, billing, company: company ?? undefined, keyUrl, note, warning, signInHint, bridgeLogin, endpoints, modelNames,
    ...(address ? { address: { label: address.label, example: address.example, hint: address.hint } } : {}),
    ...(listsModels === false ? { listsModels } : {}),
    ...(apiKey ? { apiKey: Object.fromEntries(['accountName', 'billing', 'keyUrl', 'label', 'choice', 'signInChoice', 'hint', 'refusedPrefix', 'refusal'].map((key) => [key, apiKey[key]])) } : {}), // It can take a key instead of its sign-in.
    ...(host ? { host: { label: host.label, example: host.example, hint: host.hint, pattern: host.pattern, refusal: host.refusal } } : {}),
  }));
}

/** Describes a route and what it supports, using the same defaults as the catalog Codex reads. */
function describeModel(connections, model) {
  const provider = providerRegistry[providerForModel(model)];
  return {
    id: model.slug,
    name: model.alias ?? model.displayName,
    originalName: model.displayName,
    provider: providerForModel(model),
    connection: model.connection, // Omitted for the provider's own login.
    model: model.model ?? model.claudeModel,
    visible: isModelSelectable({ connections }, model),
    reasoning: (model.reasoningEfforts ?? provider.defaultEfforts).length > 0,
    images: (model.inputModalities ?? provider.inputModalities).includes('image'),
    pricing: model.pricing, // Dollars per million tokens. Omitted when unknown.
    contextWindow: model.contextWindow ?? provider.contextWindow, // Omitted until the size is known.
  };
}

/**
 * The running bridge's resource report, with each CLI's own CPU and memory added from ps.
 * A stopped bridge gives `{ running: false }` rather than an error, so the app can say so.
 */
async function readDiagnostics() {
  const service = await serviceStatus();
  if (service.state !== 'running') return { running: false };
  const report = await probeBridge(readLocalAuth(directory), service.port, { diagnostics: true });
  const diagnostics = report?.diagnostics;
  if (!diagnostics) return { running: false };
  const pids = (diagnostics.turns ?? []).map((turn) => turn.pid).filter(Number.isSafeInteger);
  if (pids.length) {
    const usage = await processUsage(pids);
    for (const turn of diagnostics.turns) Object.assign(turn, usage.get(turn.pid) ?? {});
  }
  return { running: true, ...diagnostics };
}

/** CPU percent and resident memory per process. A process that already ended is left out. */
async function processUsage(pids) {
  try {
    const { stdout } = await promisify(execFile)('/bin/ps', ['-o', 'pid=,%cpu=,rss=', '-p', pids.join(',')], { timeout: 2000 });
    return new Map(stdout.trim().split('\n').filter(Boolean).map((line) => {
      const [pid, cpu, rss] = line.trim().split(/\s+/).map(Number);
      return [pid, { cpuPercent: cpu, rssBytes: rss * 1024 }];
    }));
  } catch {
    return new Map(); // ps exits non-zero when none of the processes remain.
  }
}

/** The last lines of the bridge log with keys, the access token and the home path removed. */
function redactedLog() {
  let text;
  try { text = fs.readFileSync(logFile, 'utf8'); } catch { return []; }
  let token;
  try { token = readLocalAuth(directory).token; } catch { /* Keys and the home path are still removed. */ }
  return redactLog(text, { home, token }).split('\n').filter(Boolean).slice(-exportedLogLines);
}

try {
  if (process.argv[2] === 'check-migration') {
    let port;
    try {
      port = configuredRoutePort(path.join(home, '.codex'), readLocalAuth(directory));
    } catch {
      throw new Error('Could not verify the existing Codex route. Run codexbridge doctor before migrating.');
    }
    if (port !== Number(process.argv[3])) throw new Error('Codex points to a different bridge port. Run codexbridge doctor before migrating.');
  } else if (process.argv[2] === 'catalogs') {
    // Never written back: new models stay out of the picker until the user adds them. Keys are proved
    // too: Claude's always, for free, because Claude Code lists models with any key. An API account is asked
    // only when named, by the app's explicit check, and some prove their key with a one-token chat.
    const account = process.argv[3];
    const results = await discoverProviders(readConfig() ?? {}, { home, credentialsDirectory: directory, verifyKey: true, ...(account ? { only: { account } } : {}) });
    console.log(JSON.stringify({
      catalogs: results.filter((result) => result.models).map(({ provider, connection, models, keyUnproved }) => ({
        provider, keyUnproved, // Set when the list answers anyone, so it does not prove the key.
        connection: connection?.id, // Omitted for the provider's own login.
        models: models.map(({ model, displayName, contextWindow, inputModalities, pricing }) => ({
          model, name: displayName,
          ...(contextWindow && providerRegistry[provider].method !== 'cli' ? { contextWindow } : {}),
          ...(inputModalities?.includes('image') ? { images: true } : {}),
          ...(pricing ? { pricing } : {}),
        })),
      })),
      // Only the kind of problem: a CLI's own message can contain account details.
      problems: results.filter((result) => result.reason).map(({ provider, connection, reason }) => ({ provider, connection: connection?.id, reason })),
    }));
  } else if (process.argv[2] === 'usage') {
    // Counts only. The bridge never records prompts, replies or keys there, and the app leaves the file alone.
    let usage;
    try { usage = readUsage(path.join(directory, USAGE_FILE)); } catch { throw new Error('The usage record could not be read. The bridge keeps it aside and starts a new one at the next turn.'); }
    console.log(JSON.stringify(usage));
  } else if (process.argv[2] === 'diagnostics') {
    console.log(JSON.stringify(await readDiagnostics()));
  } else if (process.argv[2] === 'credits') {
    // OpenRouter and the hosts whose balance CodexBar reads. A failed read names the account, never the key or the reply.
    const config = readConfig() ?? {};
    const accounts = connectionsFromConfig(config).filter((connection) => creditSource(connection) && !connection.removed && !connection.disabled);
    const credits = await Promise.all(accounts.flatMap((connection) => {
      const apiKey = readCredential(directory, connection);
      return apiKey ? [readCredits({ connection, apiKey })] : [];
    }));
    console.log(JSON.stringify({ credits }));
  } else if (process.argv[2] === 'export') {
    // For bug reports: identifiers, counts and a redacted log tail. No addresses, keys or login folders.
    const config = readConfig() ?? { models: [] };
    const saved = connectionsFromConfig(config);
    const problems = {};
    const connections = describeConnections(saved, modelsFromConfig(config), problems)
      .map(({ id, provider, method, auth, billing, enabled, hasKey }) => ({ id, provider, method, auth, billing, enabled, hasKey }));
    const models = modelsFromConfig(config).map((model) => ({ slug: model.slug, provider: providerForModel(model), connection: model.connection, visible: isModelSelectable({ connections: saved }, model) }));
    let diagnostics;
    try { diagnostics = await readDiagnostics(); } catch (error) { diagnostics = { running: null, error: redactLog(error.message, { home }) }; }
    let usage = null;
    try { usage = readUsage(path.join(directory, USAGE_FILE)); } catch { /* An unreadable record is left out. */ }
    const { state, port, revision, uptimeSeconds, enabled, connected } = await serviceStatus();
    // A problem's message names files under the home folder, which names the user.
    for (const [field, message] of Object.entries(problems)) problems[field] = redactLog(message, { home });
    console.log(JSON.stringify({
      generatedAt: new Date().toISOString(),
      platform: { os: process.platform, release: os.release(), arch: process.arch, node: process.version },
      service: { state, port, revision, uptimeSeconds, enabled, connected },
      connections, models, diagnostics, usage, ...problems,
      log: redactedLog(),
    }, null, 2));
  } else if (process.argv[2] === 'providers') {
    console.log(JSON.stringify({ providers: describeProviders() }));
  } else if (process.argv[2] === 'tools') {
    console.log(JSON.stringify({ tools: await findTools(readConfig() ?? {}, { home, credentialsDirectory: directory }) }));
  } else {
    const service = await serviceStatus();
    let models = [];
    let connections = [];
    let removedLogins;
    let modelsError;
    const problems = {};
    // A broken catalog must not hide the health of the service from the app's monitor.
    try {
      const config = readConfig() ?? { models: [] };
      const saved = connectionsFromConfig(config);
      const configured = modelsFromConfig(config);
      connections = describeConnections(saved, configured, problems);
      // A provider's own login is listed nowhere else once removed, and an unlisted one is in use.
      removedLogins = saved.filter((connection) => connection.removed && isProviderLogin(connection)).map(({ id }) => id);
      // A removed account's routes only explain themselves to older chats.
      models = configured.filter((model) => !connectionForModel({ connections: saved }, model).removed).map((model) => describeModel(saved, model));
    } catch (error) { modelsError = error.message; removedLogins = undefined; }
    console.log(JSON.stringify({ ...service, connections, models, removedLogins, modelsError, ...problems }));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
