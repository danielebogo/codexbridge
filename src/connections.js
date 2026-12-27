// A connection is one way to reach a provider: an account, an endpoint and who pays for it.
// Each CLI provider has an implicit connection named after it, so configurations written
// before connections existed keep their routes, sessions and permissions unchanged.
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { BILLING_TYPES, providerForModel, providerRegistry } from './providerRegistry.js';

const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SETTINGS = new Set(['id', 'provider', 'name', 'configDir', 'auth', 'baseUrl', 'models', 'billing', 'disabled', 'paused', 'removed']);
const LOGIN_SETTINGS = new Set(['id', 'provider', 'disabled', 'paused', 'removed']);

/** Whether a connection is a provider's own login, which every CLI provider has without listing it. */
export function isProviderLogin({ id, provider }) {
  return id === provider;
}

/** Whether a connection reaches its provider with an API key, over HTTP or through a CLI. */
export function usesApiKey({ baseUrl }) {
  return Boolean(baseUrl); // A key is always bound to an address, and a sign-in never has one.
}

export function isConnectionId(value) {
  return typeof value === 'string' && CONNECTION_ID.test(value);
}

function accountDirectory(entry, provider, fail) {
  if (provider.method !== 'cli') {
    if (entry.configDir !== undefined) fail('configDir applies only to CLI providers');
    return undefined;
  }
  if (!provider.accountVariable) fail(`${provider.label} does not support more than one account`);
  if (typeof entry.configDir !== 'string' || !path.isAbsolute(entry.configDir)) fail('configDir must be an absolute path to a separate CLI login directory');
  return path.resolve(entry.configDir);
}

/** How a CLI account signs in: `apiKey`, or undefined for the CLI's own sign-in. */
function authentication(entry, provider, fail) {
  if (entry.auth === undefined) return undefined;
  if (provider.method !== 'cli' || !provider.apiKey) fail(`auth cannot be set for ${provider.label}`);
  if (entry.auth !== 'apiKey') fail('auth must be apiKey, or left out for the CLI sign-in');
  return entry.auth;
}

function endpoint(entry, provider, auth, fail) {
  if (auth && provider.host && entry.baseUrl !== undefined) {
    try { return provider.host.resolve(entry.baseUrl); } catch (error) { return fail(error.message); }
  }
  if (provider.address) {
    try { return provider.address.resolve(entry.baseUrl); } catch (error) { return fail(error.message); }
  }
  if (entry.baseUrl === undefined) return provider.baseUrl;
  if (!provider.endpoints) fail(`baseUrl cannot be changed for ${provider.label}`);
  if (!provider.endpoints.some(({ baseUrl }) => baseUrl === entry.baseUrl)) fail(`baseUrl must be one of its own addresses: ${provider.endpoints.map(({ baseUrl }) => baseUrl).join(', ')}`);
  return entry.baseUrl;
}

/** The models an account names itself, where the provider needs them. */
function modelNames(entry, provider, fail) {
  const { models } = entry;
  if (!provider.modelNames) {
    if (models !== undefined) fail(`models cannot be set for ${provider.label}`);
    return undefined;
  }
  if (!Array.isArray(models) || !models.length || models.some((model) => typeof model !== 'string' || !model.trim()) || new Set(models).size !== models.length) fail('models must list different model names');
  return Object.freeze([...models]);
}

function parseConnection(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Each connection must be an object.');
  if (!isConnectionId(entry.id)) throw new Error('Each connection needs an id with lowercase letters, numbers and hyphens (48 at most).');
  const fail = (reason) => { throw new Error(`Connection ${entry.id}: ${reason}.`); };
  // A provider's own login can be turned off or removed, but its account is not ours to redefine.
  const isLogin = isProviderLogin(entry) && providerRegistry[entry.id]?.method === 'cli' && Object.keys(entry).every((key) => LOGIN_SETTINGS.has(key));
  if (Object.hasOwn(providerRegistry, entry.id) && !isLogin) fail('this id is reserved for the built-in provider');
  // Names only: a value here may be a credential pasted into the wrong file.
  for (const key of Object.keys(entry)) if (!SETTINGS.has(key)) fail(`unsupported setting ${key}. Save API keys with codexbridge account key ${entry.id}, which keeps them in credentials.json`);
  if (typeof entry.provider !== 'string' || !Object.hasOwn(providerRegistry, entry.provider)) fail('unsupported provider');
  if (!isLogin && (typeof entry.name !== 'string' || !entry.name.trim())) fail('a name is required');
  if (entry.billing !== undefined && !BILLING_TYPES.includes(entry.billing)) fail(`billing must be one of ${BILLING_TYPES.join(', ')}`);
  for (const key of ['disabled', 'paused', 'removed']) if (entry[key] !== undefined && typeof entry[key] !== 'boolean') fail(`${key} must be a boolean`);
  const provider = providerRegistry[entry.provider];
  const auth = authentication(entry, provider, fail);
  const baseUrl = endpoint(entry, provider, auth, fail) ?? (auth && provider.apiKey.baseUrl);
  return Object.freeze({
    id: entry.id,
    provider: entry.provider,
    name: isLogin ? provider.label : entry.name,
    method: provider.method,
    auth,
    billing: entry.billing ?? (auth && provider.apiKey.billing) ?? provider.endpoints?.find((choice) => choice.baseUrl === baseUrl)?.billing ?? provider.billing,
    configDir: isLogin ? undefined : accountDirectory(entry, provider, fail),
    baseUrl,
    models: modelNames(entry, provider, fail),
    disabled: entry.disabled ?? false,
    paused: entry.paused ?? false,
    removed: entry.removed ?? false,
  });
}

/** Validates the connections in config.json. A provider's own login is listed only once it is turned off or removed. */
export function connectionsFromConfig(user) {
  const entries = user.connections ?? [];
  if (!Array.isArray(entries)) throw new Error('Expected a list of connections.');
  const connections = entries.map(parseConnection);
  const ids = new Set();
  // Two connections on one login directory would share the sessions they must keep apart.
  const directories = new Set(Object.values(providerRegistry)
    .filter((provider) => provider.accountDirectory)
    .map((provider) => path.join(os.homedir(), provider.accountDirectory)));
  for (const { id, configDir } of connections) {
    if (ids.has(id)) throw new Error(`Connection ${id} is listed more than once.`);
    ids.add(id);
    if (configDir === undefined) continue;
    if (directories.has(configDir)) throw new Error(`Connection ${id}: configDir is already used by another connection.`);
    directories.add(configDir);
  }
  return connections;
}

/** Finds the connection a model names. There is never a substitute: a missing one is an error. */
export function connectionForModel({ connections = [] }, model) {
  const provider = providerForModel(model);
  const id = model.connection ?? provider;
  const connection = connections.find((entry) => entry.id === id);
  if (!connection && id === provider && providerRegistry[provider].method === 'cli') {
    const { label, method, billing } = providerRegistry[provider];
    return { id, provider, name: label, method, billing, disabled: false, paused: false, removed: false };
  }
  if (!connection) throw new Error(`Connection ${id} is not configured. Add it in Codex Bridge or choose another model.`);
  if (connection.provider !== provider) throw new Error(`Connection ${id} belongs to ${connection.provider}, not ${provider}.`);
  return connection;
}

/**
 * Saves whether a connection is turned off, paused or removed. A provider's own login is listed
 * only while it is. A pause is a turned-off account whose existing chats stop too, set when the
 * monthly budget is reached.
 */
export function withConnectionState(entries = [], { id, provider }, { disabled = false, paused = false, removed = false } = {}) {
  const { disabled: _disabled, paused: _paused, removed: _removed, ...settings } = entries.find((entry) => entry.id === id) ?? { id, provider };
  const updated = { ...settings, ...(disabled ? { disabled } : {}), ...(paused ? { paused } : {}), ...(removed ? { removed } : {}) };
  const others = entries.filter((entry) => entry.id !== id);
  return isProviderLogin(updated) && !disabled && !paused && !removed ? others : [...others, updated];
}

/** Explains why a connection cannot run a turn, or returns null when it can. */
export function connectionProblem(connection) {
  if (connection.removed) return `The connection ${connection.name} was removed from Codex Bridge. Choose another model to continue this chat.`;
  if (connection.paused) return `Codex Bridge paused ${connection.name} because this month's spending reached its budget. Turn it on in Codex Bridge to continue.`;
  return null;
}

/** What must stay the same while a connection is live: another value means another account or endpoint. */
export function connectionIdentity({ id, provider, configDir = null, baseUrl = null }) {
  return JSON.stringify([id, provider, configDir, baseUrl]);
}

/** The identity of the connection behind a model. */
export function routeIdentity(config, model) {
  return connectionIdentity(connectionForModel(config, model));
}

/** Variables that point a CLI at one login and remove what would use another. A login of its own keeps the defaults. */
export function loginEnvironment({ provider, configDir }) {
  const { accountVariable, accountOverrides = [], isolatesLogin } = providerRegistry[provider];
  if (!configDir && !isolatesLogin) return {};
  return { ...Object.fromEntries(accountOverrides.map((key) => [key, undefined])), ...(configDir ? { [accountVariable]: configDir } : {}) };
}

/** Variables that give a CLI an account's key, and the host it was saved for. */
export function keyEnvironment({ provider, baseUrl }, key) {
  const { apiKey, host } = providerRegistry[provider];
  return { [apiKey.variable]: key, ...apiKey.environment, ...(host ? { [host.variable]: new URL(baseUrl).host } : {}) };
}

/** A stable model ID for a named connection. Provider IDs can contain characters Codex does not expect. */
export function routeSlug(connectionId, model) {
  const readable = model.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (readable === model) return `${connectionId}--${model}`;
  return `${connectionId}--${readable}-${createHash('sha256').update(model).digest('hex').slice(0, 8)}`;
}
