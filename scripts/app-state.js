// Structured state for the macOS menu. Reads the existing installation only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { discoverProviders } from './discover-models.js';
import { configuredRoutePort, serviceStatus } from './doctor.js';
import { readLocalAuth } from '../src/localAuth.js';
import { connectionForModel, connectionsFromConfig } from '../src/connections.js';
import { isModelSelectable, modelsFromConfig } from '../src/modelConfig.js';
import { providerForModel, providerRegistry } from '../src/providerRegistry.js';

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

/** Lists the provider logins some model uses, then every named connection. Login directories stay out. */
function describeConnections(named, models) {
  const used = models.map((model) => connectionForModel({ connections: named }, model));
  const all = new Map([...used, ...named].map((connection) => [connection.id, connection]));
  return [...all.values()].filter((connection) => !connection.removed)
    .map(({ id, provider, name, method, billing }) => ({ id, provider, name, method, billing }));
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
    images: provider.inputModalities.includes('image'),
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
    const results = await discoverProviders(readConfig() ?? {}, { home });
    console.log(JSON.stringify({
      catalogs: results.filter((result) => result.models).map(({ provider, connection, models }) => ({
        provider,
        connection: connection?.id, // Omitted for the provider's own login.
        models: models.map(({ model, displayName }) => ({ model, name: displayName })),
      })),
    }));
  } else {
    const service = await serviceStatus();
    let models = [];
    let connections = [];
    let modelsError;
    // A broken catalog must not hide the health of the service from the app's monitor.
    try {
      const config = readConfig() ?? { models: [] };
      const named = connectionsFromConfig(config);
      const configured = modelsFromConfig(config);
      connections = describeConnections(named, configured);
      models = configured.map((model) => describeModel(named, model));
    } catch (error) { modelsError = error.message; }
    console.log(JSON.stringify({ ...service, connections, models, modelsError }));
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
