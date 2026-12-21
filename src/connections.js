// A connection is one way to reach a provider: an account, an endpoint and who pays for it.
// Each CLI provider has an implicit connection named after it, so configurations written
// before connections existed keep their routes, sessions and permissions unchanged.
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { BILLING_TYPES, providerForModel, providerRegistry } from './providerRegistry.js';

const CONNECTION_ID = /^[a-z0-9][a-z0-9-]{0,47}$/;
const SETTINGS = new Set(['id', 'provider', 'name', 'configDir', 'baseUrl', 'billing', 'removed']);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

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

function endpoint(entry, provider, fail) {
  if (provider.method !== 'api') {
    if (entry.baseUrl !== undefined) fail(`baseUrl cannot be changed for ${provider.label}`);
    return provider.baseUrl;
  }
  let url;
  try { url = new URL(entry.baseUrl); } catch { fail('baseUrl must be a complete URL'); }
  if (url.username || url.password || url.search || url.hash) fail('baseUrl cannot contain credentials, a query or a fragment');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) fail('baseUrl must use https unless it is on this Mac');
  return url.href.replace(/\/+$/, '');
}

function parseConnection(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Each connection must be an object.');
  if (!isConnectionId(entry.id)) throw new Error('Each connection needs an id with lowercase letters, numbers and hyphens (48 at most).');
  const fail = (reason) => { throw new Error(`Connection ${entry.id}: ${reason}.`); };
  if (Object.hasOwn(providerRegistry, entry.id)) fail('this id is reserved for the built-in provider');
  // Names only: a value here may be a credential pasted into the wrong file.
  for (const key of Object.keys(entry)) if (!SETTINGS.has(key)) fail(`unsupported setting ${key}. Credentials belong in the Keychain, not in config.json`);
  if (typeof entry.provider !== 'string' || !Object.hasOwn(providerRegistry, entry.provider)) fail('unsupported provider');
  if (typeof entry.name !== 'string' || !entry.name.trim()) fail('a name is required');
  if (entry.billing !== undefined && !BILLING_TYPES.includes(entry.billing)) fail(`billing must be one of ${BILLING_TYPES.join(', ')}`);
  if (entry.removed !== undefined && typeof entry.removed !== 'boolean') fail('removed must be a boolean');
  const provider = providerRegistry[entry.provider];
  return Object.freeze({
    id: entry.id,
    provider: entry.provider,
    name: entry.name,
    method: provider.method,
    billing: entry.billing ?? provider.billing,
    configDir: accountDirectory(entry, provider, fail),
    baseUrl: endpoint(entry, provider, fail),
    removed: entry.removed ?? false,
  });
}

/** Validates the named connections in config.json. Built-in CLI connections are not listed there. */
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
  if (id === provider && providerRegistry[provider].method === 'cli') {
    const { label, method, billing } = providerRegistry[provider];
    return { id, provider, name: label, method, billing, removed: false };
  }
  const connection = connections.find((entry) => entry.id === id);
  if (!connection) throw new Error(`Connection ${id} is not configured. Add it in Codex Bridge or choose another model.`);
  if (connection.provider !== provider) throw new Error(`Connection ${id} belongs to ${connection.provider}, not ${provider}.`);
  return connection;
}

/** Explains why a connection cannot run a turn, or returns null when it can. */
export function connectionProblem(connection) {
  if (connection.removed) return `The connection ${connection.name} was removed from Codex Bridge. Choose another model to continue this chat.`;
  if (connection.method !== 'cli') return `${connection.name} (${providerRegistry[connection.provider].label}) uses an API connection, which this version cannot run yet. Choose another model.`;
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

/** A stable model ID for a named connection. Provider IDs can contain characters Codex does not expect. */
export function routeSlug(connectionId, model) {
  const readable = model.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  if (readable === model) return `${connectionId}--${model}`;
  return `${connectionId}--${readable}-${createHash('sha256').update(model).digest('hex').slice(0, 8)}`;
}
