// Pure model-data validation shared by the server and installer.
import fs from 'node:fs';
import { connectionForModel, connectionsFromConfig } from './connections.js';
import { EFFORTS, providerRegistry } from './providerRegistry.js';

const cliProviders = Object.entries(providerRegistry).filter(([, provider]) => provider.method === 'cli');
export const providerCommands = Object.freeze(Object.fromEntries(cliProviders.map(([id, { command }]) => [id, command])));
export const providerLabels = Object.freeze(Object.fromEntries(cliProviders.map(([id, { label }]) => [id, label])));

/** The CLI providers' identifiers, for messages that list them. */
export const providerList = new Intl.ListFormat('en', { type: 'disjunction' }).format(Object.keys(providerCommands));

/** Their names, for messages that say what to install. */
export const labelList = new Intl.ListFormat('en', { type: 'disjunction' }).format(Object.values(providerLabels));

/** Use the local agy login for both catalog probes and turns, never a shell API key. */
export function antigravityEnvironment({ HOME, PATH, USER, LANG, TMPDIR }) {
  return { HOME, PATH, USER, LANG, TMPDIR };
}

const CLAUDE_FAST_MODELS = new Set(['claude-fable-5-2', 'claude-opus-5-5']);
export const GROK_STANDARD_MODEL = 'grok-4.7';
export const GROK_FAST_MODEL = 'grok-4.7-build-fast';

/** Returns the native model to use for Fast when the route supports the toggle. */
export function fastModelForRoute(models, route) {
  const provider = route.provider ?? 'claude';
  const model = route.model ?? route.claudeModel;
  if (provider === 'claude') return CLAUDE_FAST_MODELS.has(model) ? model : null;
  const connection = route.connection ?? provider;
  if (provider === 'grok' && model === GROK_STANDARD_MODEL &&
      models?.some((entry) => entry.provider === 'grok' && (entry.connection ?? 'grok') === connection && entry.model === GROK_FAST_MODEL && !entry.hidden && !entry.discoveryHidden)) {
    return GROK_FAST_MODEL;
  }
  return null;
}

export function modelsFromConfig(user) {
  const models = user.models === undefined ? JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url), 'utf8')) : user.models;
  const connections = connectionsFromConfig(user);
  const slugs = new Set();
  if (!Array.isArray(models)) throw new Error('Expected a model list');
  for (const model of models) {
    const provider = model?.provider ?? 'claude';
    const nativeModel = model?.model ?? (provider === 'claude' ? model?.claudeModel : undefined);
    if (!model || typeof provider !== 'string' || !Object.hasOwn(providerRegistry, provider) || ['slug', 'displayName'].some((key) => typeof model[key] !== 'string' || !model[key].trim()) || typeof nativeModel !== 'string' || !nativeModel.trim() || slugs.has(model.slug)) {
      throw new Error(`Each model needs a unique slug, displayName, supported provider (${providerList}), and native model (model, or legacy claudeModel).`);
    }
    connectionForModel({ connections }, model); // A route must never load without the exact connection it names.
    if (model.alias !== undefined && (typeof model.alias !== 'string' || !model.alias.trim())) throw new Error('Model alias must be a non-empty string');
    if (model.hidden !== undefined && typeof model.hidden !== 'boolean') throw new Error('Model hidden must be a boolean');
    for (const key of ['discovered', 'discoveryHidden']) if (model[key] !== undefined && typeof model[key] !== 'boolean') throw new Error(`Model ${key} must be a boolean`);
    if (model.reasoningEfforts !== undefined && (!Array.isArray(model.reasoningEfforts) || model.reasoningEfforts.some((effort) => !EFFORTS.includes(effort)))) throw new Error('Model reasoningEfforts must be a list of supported effort levels');
    if (model.inputModalities !== undefined && (!Array.isArray(model.inputModalities) || !model.inputModalities.includes('text') || model.inputModalities.some((kind) => !['text', 'image'].includes(kind)))) throw new Error('Model inputModalities must list text, and image when the model reads images');
    if (model.pricing !== undefined && (!model.pricing || ['input', 'output'].some((key) => typeof model.pricing[key] !== 'number' || !Number.isFinite(model.pricing[key]) || model.pricing[key] < 0))) throw new Error('Model pricing must give input and output dollars per million tokens');
    if (provider === 'antigravity' && model.reasoningEfforts?.includes('max')) throw new Error('Google Antigravity does not support max effort. Run codexbridge add to discover available levels.');
    slugs.add(model.slug);
  }
  return models;
}

/** Whether the picker offers a model. Hidden routes and those of unavailable connections still exist for older chats. */
export function isModelSelectable(config, model) {
  if (model.hidden || model.discoveryHidden) return false;
  const { disabled, removed } = connectionForModel(config, model);
  return !disabled && !removed;
}

/** Resolves the same provider executables for catalog reload and read-only diagnostics. */
export function modelRoutesFromConfig(user, env) {
  const routes = { models: modelsFromConfig(user) };
  for (const command of Object.values(providerCommands)) {
    const key = `${command}Path`;
    const executable = env[`CODEX_CLAUDE_BRIDGE_${command.toUpperCase()}`] || (user[key] ?? command);
    if (typeof executable !== 'string' || !executable.trim()) throw new Error(`Expected a non-empty ${key}`);
    routes[key] = executable;
  }
  routes.connections = connectionsFromConfig(user);
  return routes;
}
