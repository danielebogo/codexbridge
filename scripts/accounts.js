// Adds, turns off and removes the accounts the bridge uses, and opens a CLI's own sign-in.
// Failure modes: a new account that inherits an old login, two accounts with one name, an
// account other chats still use, ambient settings that sign in to the wrong login, an API
// account saved without its key, a key left behind after its account is removed, a removed
// account's id given to a new one, and a budget pause that lets existing chats keep spending.
//
// A login always belongs to its CLI: the bridge creates an empty directory for it, and
// never reads, copies or deletes what the CLI stores there.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { connectionForModel, connectionsFromConfig, isProviderLogin, withConnectionState } from '../src/connections.js';
import { removeCredential, saveCredential } from '../src/credentials.js';
import { modelsFromConfig, providerCommands } from '../src/modelConfig.js';
import { providerRegistry } from '../src/providerRegistry.js';
import { findOnPath } from '../src/providerStatus.js';
import { findExecutable, writeModelConfig } from './discover-models.js';

/** The numbers of arguments each account action accepts. Only an API account is added with an address. */
export const ACCOUNT_ACTIONS = Object.freeze({ add: [2, 3], key: [1], enable: [1], disable: [1], pause: [1], 'pause-paid': [0], remove: [1] });

/** Billing types whose turns cost money, which the monthly budget pauses. */
const PAID_BILLING = new Set(['metered', 'credits']);

/** Whether an account action needs an API key on standard input. */
export function takesApiKey(action, provider) {
  return action === 'key' || (action === 'add' && Object.hasOwn(providerRegistry, provider) && providerRegistry[provider].method !== 'cli');
}

function readConfig(configFile) {
  let config;
  try { config = JSON.parse(fs.readFileSync(configFile, 'utf8')); }
  catch { throw new Error('Could not read bridge config.json. Check that it is readable and contains valid JSON.'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a bridge configuration object.');
  return { config, connections: connectionsFromConfig(config), models: modelsFromConfig(config) };
}

/**
 * Finds a named account or a provider's own login that has not been removed. With
 * `removedLogin`, a provider's own login that was removed is found too: it can come back.
 */
function findAccount(connections, id, { removedLogin = false } = {}) {
  const saved = connections.find((connection) => connection.id === id);
  if (saved ? !saved.removed || (removedLogin && isProviderLogin(saved)) : Object.hasOwn(providerCommands, id)) return saved ?? connectionForModel({}, { provider: id });
  throw new Error(`No account named ${JSON.stringify(id)}.`);
}

/** Chooses an ID that no account ever had and a directory without an earlier login. */
function newAccountDirectory(accounts, provider, name, connections) {
  const readable = name.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28).replace(/^-+|-+$/g, '');
  const base = `${provider}-${readable || 'account'}`;
  for (let number = 1; ; number++) {
    const id = number === 1 ? base : `${base}-${number}`;
    const configDir = path.join(accounts, id);
    if (!connections.some((connection) => connection.id === id) && !fs.existsSync(configDir)) return { id, configDir };
  }
}

function addAccount(configFile, provider, givenName, baseUrl, apiKey) {
  const { config, connections, models } = readConfig(configFile);
  if (!Object.hasOwn(providerRegistry, provider)) throw new Error('Choose claude, grok, nim, openrouter or custom.');
  const { label, method, accountVariable, baseUrl: ownAddress } = providerRegistry[provider];
  if (method === 'cli' && !accountVariable) throw new Error(`${label} does not support more than one account.`);
  if (method === 'cli' && baseUrl !== undefined) throw new Error(`${label} signs in with its CLI and does not take an address.`);
  if (method !== 'cli' && ownAddress && baseUrl !== undefined) throw new Error(`${label} uses its own address. Leave it out.`);
  if (method !== 'cli' && !ownAddress && baseUrl === undefined) throw new Error('Give the address of the API, such as https://api.example.com/v1.');
  const name = givenName.trim();
  if (!name) throw new Error('Give the account a name.');
  // A CLI's default login goes by the provider's name. An API provider has no such login.
  const logins = Object.values(providerRegistry).filter((entry) => entry.method === 'cli').map(({ label }) => label);
  const names = [...logins, ...connections.filter(({ removed }) => !removed).map((connection) => connection.name)];
  if (names.some((used) => used.toLowerCase() === name.toLowerCase())) throw new Error(`Another account already uses the name ${name}. Choose another one.`);

  const directory = path.dirname(path.resolve(configFile));
  const { id, configDir } = newAccountDirectory(path.join(directory, 'accounts'), provider, name, connections);
  if (method !== 'cli') {
    const [connection] = connectionsFromConfig({ connections: [{ id, provider, name, ...(baseUrl === undefined ? {} : { baseUrl }) }] });
    const entry = { id, provider, name, ...(baseUrl === undefined ? {} : { baseUrl: connection.baseUrl }) };
    const updated = { ...config, models, connections: [...config.connections ?? [], entry] };
    connectionsFromConfig(updated);
    // The key comes first, so that the account never appears without it.
    saveCredential(directory, connection, apiKey);
    try { writeModelConfig(configFile, updated); } catch (error) { removeCredential(directory, id); throw error; }
    console.log(`Added ${name}. Run codexbridge add to discover its models.`);
    console.log(`Account ID: ${id}`); // The app reads the new account from this line.
    return;
  }
  const updated = { ...config, models, connections: [...config.connections ?? [], { id, provider, name, configDir }] };
  connectionsFromConfig(updated);
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeModelConfig(configFile, updated);
  console.log(`Added ${name}. Run codexbridge sign-in ${id}, then codexbridge add.`);
  console.log(`Account ID: ${id}`);
}

function replaceKey(configFile, id, apiKey) {
  const { connections } = readConfig(configFile);
  const account = findAccount(connections, id);
  saveCredential(path.dirname(path.resolve(configFile)), account, apiKey);
  console.log(`Saved a new API key for ${account.name}.`);
}

/** Deletes a removed API account's key, explaining what was done when that fails. */
function deleteApiKey(configFile, account, done) {
  try { removeCredential(path.dirname(path.resolve(configFile)), account.id); } catch (error) {
    throw new Error(`${done}, but its API key could not be deleted from credentials.json (${error.message}). Run codexbridge account remove ${account.id} again, or delete the entry for ${account.id} in that file.`);
  }
}

function removeAccount(configFile, id) {
  const { config, connections, models } = readConfig(configFile);
  // Removing a removed API account again deletes a key that an earlier removal could not.
  const retired = connections.find((connection) => connection.id === id && connection.removed && connection.method !== 'cli');
  if (retired) {
    deleteApiKey(configFile, retired, `${retired.name} was already removed`);
    console.log(`${retired.name} was already removed. Its API key is deleted.`);
    return;
  }
  const account = findAccount(connections, id);
  const routes = models.filter((model) => connectionForModel({ connections }, model).id === id);
  let entries;
  // An API account stays listed as removed, so its id never names another endpoint: the running
  // bridge, the usage record and old chats all know an account by its id.
  if (account.method === 'cli' && !isProviderLogin(account) && !routes.length) {
    // No chat can refer to it, so nothing has to explain where it went.
    entries = config.connections.filter((entry) => entry.id !== id);
    // An empty directory was never signed in to. Any other stays, because its login is the user's.
    try { fs.rmdirSync(account.configDir); } catch { /* It holds a login, or is already gone. */ }
  } else {
    entries = withConnectionState(config.connections, account, { removed: true });
    // This login can come back, and must then show only what the user chooses.
    if (isProviderLogin(account)) for (const model of routes) model.discoveryHidden = true;
  }
  writeModelConfig(configFile, { ...config, models, connections: entries });
  // A removed account cannot be turned on again, so its key has no further use. It goes after
  // the account, so that a failed write never leaves an account without its key.
  if (account.method !== 'cli') deleteApiKey(configFile, account, `Removed ${account.name}`);
  const kept = account.method === 'cli' ? 'Its login stays in the CLI.' : 'Its API key was deleted.';
  console.log(`Removed ${account.name}. ${kept} Changes apply when Codex refreshes its model list.`);
}

/**
 * Changes the accounts in config.json, and their API keys in credentials.json. Call it under the
 * configuration lock. `apiKey` is what the user piped in, for the actions that take one.
 */
/**
 * Pauses every paid account not paused yet, in one change, as the app does when the monthly budget is
 * reached. It reads the configuration itself, so it never depends on what the app last saw.
 */
function pausePaidAccounts(configFile) {
  const { config, connections, models } = readConfig(configFile);
  const due = connections.filter((connection) => PAID_BILLING.has(connection.billing) && !connection.removed && !connection.paused);
  if (!due.length) { console.log('Every paid account is already paused.'); return; }
  let entries = config.connections ?? [];
  for (const account of due) entries = withConnectionState(entries, account, { disabled: true, paused: true });
  writeModelConfig(configFile, { ...config, models, connections: entries });
  console.log(`Paused ${due.map(({ name }) => name).join(', ')}. Their models leave the picker, and their chats stop until you turn them on.`);
}

export function manageAccounts(configFile, [action, id, name, baseUrl], apiKey) {
  if (action === 'add') { addAccount(configFile, id, name, baseUrl, apiKey); return; }
  if (action === 'pause-paid') { pausePaidAccounts(configFile); return; }
  if (action === 'key') { replaceKey(configFile, id, apiKey); return; }
  if (action === 'remove') { removeAccount(configFile, id); return; }
  const { config, connections, models } = readConfig(configFile);
  const account = findAccount(connections, id);
  // Only enable ends a pause, so turning a paused account off keeps its chats stopped.
  const paused = action === 'pause' || (action === 'disable' && account.paused);
  const disabled = paused || action === 'disable';
  writeModelConfig(configFile, { ...config, models, connections: withConnectionState(config.connections, account, { disabled, paused }) });
  if (action === 'pause') console.log(`Paused ${account.name}. Its models leave the picker, and its chats stop until you turn it on.`);
  else if (paused) console.log(`Turned off ${account.name}. It stays paused, so its chats stay stopped until you turn it on.`);
  else if (disabled) console.log(`Turned off ${account.name}. Its models leave the picker, and existing chats can still use them.`);
  else console.log(`Turned on ${account.name}. The models you had chosen return to the picker.`);
}

/** Uses a CLI installed where discovery does not look. Call it under the configuration lock. */
export function locateTool(configFile, file) {
  const { config } = readConfig(configFile);
  const command = path.basename(file);
  if (!path.isAbsolute(file)) throw new Error('Give the complete path of the CLI.');
  const provider = Object.keys(providerCommands).find((id) => providerCommands[id] === command);
  if (!provider) throw new Error('Choose a command named claude, grok or agy.');
  if (!findOnPath(file)) throw new Error(`${file} cannot be run by Codex Bridge. Choose another copy.`);
  writeModelConfig(configFile, { ...config, [`${command}Path`]: path.resolve(file) });
  console.log(`${providerRegistry[provider].label} will use ${path.resolve(file)}.`);
}

/**
 * Runs the CLI's own sign-in in this terminal, for the login the bridge service will use. A removed
 * provider login can sign in again; it stays removed until `codexbridge add` adds one of its models.
 */
export function signIn(configFile, id) {
  const { config, connections } = readConfig(configFile);
  const { provider, configDir, method, name } = findAccount(connections, id, { removedLogin: true });
  if (method !== 'cli') throw new Error(`${name} uses an API key, not a sign-in. Replace its key in Codex Bridge, or with codexbridge account key ${id}.`);
  const { label, signIn: args, accountVariable, accountOverrides = [] } = providerRegistry[provider];
  const executable = findExecutable(provider, config);
  if (!executable) throw new Error(`${label} CLI not found. Install it, then sign in again.`);
  const env = { ...process.env };
  // The service does not inherit these from a shell, so a login made with them would not be found.
  for (const key of ['XAI_API_KEY', accountVariable, ...(configDir ? accountOverrides : [])]) if (key) delete env[key];
  if (configDir) env[accountVariable] = configDir;
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: 'inherit', env });
    child.on('error', () => reject(new Error(`Could not start the ${label} sign-in.`)));
    child.on('close', (code) => resolve(code ?? 1));
  });
}
