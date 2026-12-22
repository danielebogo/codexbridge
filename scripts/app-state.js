// Structured state for the macOS menu. Reads the existing installation only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverProviders, findTools } from './discover-models.js';
import { configuredRoutePort, serviceStatus } from './doctor.js';
import { readLocalAuth } from '../src/localAuth.js';
import { connectionForModel, connectionsFromConfig } from '../src/connections.js';
import { readCredential } from '../src/credentials.js';
import { isModelSelectable, modelsFromConfig } from '../src/modelConfig.js';
import { providerForModel, providerRegistry } from '../src/providerRegistry.js';
import { readUsage, USAGE_FILE } from '../src/usageStore.js';

const home = os.homedir();
const directory = path.join(home, '.codex-claude-bridge');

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
 * out, and an API connection reports only whether its key is saved. A credentials file the bridge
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
      const { id, provider, name, method, billing, disabled } = connection;
      return { id, provider, name, method, billing, enabled: !disabled, ...(method === 'cli' ? {} : { hasKey: hasKey(connection) }) };
    });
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
    // Metadata only, and never written back: new models stay out of the picker until the user adds them.
    const account = process.argv[3];
    const results = await discoverProviders(readConfig() ?? {}, { home, credentialsDirectory: directory, ...(account ? { only: { account } } : {}) });
    console.log(JSON.stringify({
      catalogs: results.filter((result) => result.models).map(({ provider, connection, models }) => ({
        provider,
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
  } else if (process.argv[2] === 'tools') {
    console.log(JSON.stringify({ tools: await findTools(readConfig() ?? {}, { home }) }));
  } else {
    const service = await serviceStatus();
    let models = [];
    let connections = [];
    let modelsError;
    const problems = {};
    // A broken catalog must not hide the health of the service from the app's monitor.
    try {
      const config = readConfig() ?? { models: [] };
      const saved = connectionsFromConfig(config);
      const configured = modelsFromConfig(config);
      connections = describeConnections(saved, configured, problems);
      // A removed account's routes only explain themselves to older chats.
      models = configured.filter((model) => !connectionForModel({ connections: saved }, model).removed).map((model) => describeModel(saved, model));
    } catch (error) { modelsError = error.message; }
    console.log(JSON.stringify({ ...service, connections, models, modelsError, ...problems }));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
