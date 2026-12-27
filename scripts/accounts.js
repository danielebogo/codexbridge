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
import { randomUUID } from 'node:crypto';
import { connectionForModel, connectionsFromConfig, isProviderLogin, loginEnvironment, usesApiKey, withConnectionState } from '../src/connections.js';
import { removeCredential, saveCredential } from '../src/credentials.js';
import { modelsFromConfig, providerCommands } from '../src/modelConfig.js';
import { agentEnvironment, agentHome, agentLaunch, isAcpAgent } from '../src/acpAgents.js';
import { providerRegistry } from '../src/providerRegistry.js';
import { findOnPath } from '../src/providerStatus.js';
import { findExecutable, writeModelConfig } from './discover-models.js';

/** The numbers of arguments each account action accepts. Only an API account is added with an address or model names. */
export const ACCOUNT_ACTIONS = Object.freeze({ add: [2, 3, 4, 5], key: [1], models: [2], enable: [1], disable: [1], pause: [1], 'pause-paid': [0], remove: [1] });

/** Billing types whose turns cost money, which the monthly budget pauses. */
const PAID_BILLING = new Set(['metered', 'credits']);

/** Given after a CLI account's name, it makes the account use an API key instead of the CLI's sign-in. */
const API_KEY_FLAG = '--api-key';

/** Whether an account action needs an API key on standard input. */
export function takesApiKey([action, provider, , ...options]) {
  return action === 'key' || (action === 'add' && Object.hasOwn(providerRegistry, provider) && (providerRegistry[provider].method !== 'cli' || options.includes(API_KEY_FLAG)));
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

/** The model names in a comma-separated list, without repetitions. */
function parseModelNames(list) {
  return [...new Set(list.split(',').map((name) => name.trim()).filter(Boolean))];
}

/** Splits what follows an account's name into its address and the names after `--models`. */
function addOptions(args) {
  const flag = args.indexOf('--models');
  const [baseUrl, ...extra] = flag < 0 ? args : args.slice(0, flag);
  const names = flag < 0 ? undefined : args.slice(flag + 1);
  if (extra.length || (names && names.length !== 1)) throw new Error('Give one address after the name, and the model names as --models name,name.');
  return { baseUrl, modelNames: names && parseModelNames(names[0]) };
}

function addAccount(configFile, provider, givenName, options, apiKey) {
  const isKeyed = options.includes(API_KEY_FLAG);
  const { baseUrl, modelNames } = addOptions(options.filter((option) => option !== API_KEY_FLAG));
  const { config, connections, models } = readConfig(configFile);
  if (!Object.hasOwn(providerRegistry, provider)) throw new Error(`Codex Bridge does not know the provider ${JSON.stringify(provider)}. Run codexbridge providers for the list, or add it as custom with its address.`);
  const { label, method, accountVariable, address, endpoints, modelNames: modelField, apiKey: keyOffer, host } = providerRegistry[provider];
  if (isKeyed && method !== 'cli') throw new Error(`${label} always uses an API key. Leave out ${API_KEY_FLAG}.`);
  if (isKeyed && !keyOffer) throw new Error(`${label} does not take an API key. It signs in with its CLI.`);
  if (method === 'cli' && !accountVariable) throw new Error(`${label} does not support more than one account.`);
  if (method === 'cli' && baseUrl !== undefined && !(isKeyed && host)) throw new Error(`${label} signs in with its CLI and does not take an address.`);
  if (method !== 'cli' && !address && !endpoints && baseUrl !== undefined) throw new Error(`${label} uses its own address. Leave it out.`);
  if (address && baseUrl === undefined) throw new Error(`Give the ${address.label} after the name, such as ${address.example}.`);
  if (modelField && !modelNames?.length) throw new Error(`Name the ${modelField.label} to use, such as --models ${modelField.example.replaceAll(' ', '')}.`);
  if (!modelField && modelNames) throw new Error(`${label} does not take --models. Its models come from its own list.`);
  const name = givenName.trim();
  if (!name) throw new Error('Give the account a name.');
  // A CLI's default login goes by the provider's name. An API provider has no such login.
  const logins = Object.values(providerRegistry).filter((entry) => entry.method === 'cli').map(({ label }) => label);
  const names = [...logins, ...connections.filter(({ removed }) => !removed).map((connection) => connection.name)];
  if (names.some((used) => used.toLowerCase() === name.toLowerCase())) throw new Error(`Another account already uses the name ${name}. Choose another one.`);

  const directory = path.dirname(path.resolve(configFile));
  const { id, configDir } = newAccountDirectory(path.join(directory, 'accounts'), provider, name, connections);
  if (method !== 'cli') {
    const settings = { id, provider, name, ...(modelNames ? { models: modelNames } : {}) };
    const [connection] = connectionsFromConfig({ connections: [{ ...settings, ...(baseUrl === undefined ? {} : { baseUrl }) }] });
    const entry = { ...settings, ...(baseUrl === undefined ? {} : { baseUrl: connection.baseUrl }) };
    const updated = { ...config, models, connections: [...config.connections ?? [], entry] };
    connectionsFromConfig(updated);
    // The key comes first, so that the account never appears without it.
    saveCredential(directory, connection, apiKey);
    try { writeModelConfig(configFile, updated); } catch (error) { removeCredential(directory, id); throw error; }
    console.log(`Added ${name}. Run codexbridge add to discover its models.`);
    console.log(`Account ID: ${id}`); // The app reads the new account from this line.
    return;
  }
  const updated = { ...config, models, connections: [...config.connections ?? [], { id, provider, name, configDir, ...(isKeyed ? { auth: 'apiKey' } : {}), ...(baseUrl === undefined ? {} : { baseUrl: host.resolve(baseUrl) }) }] };
  const connection = connectionsFromConfig(updated).at(-1);
  if (isKeyed) refuseUnusableKey(connection, apiKey);
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  if (isKeyed) saveCredential(directory, connection, apiKey);
  try { writeModelConfig(configFile, updated); } catch (error) { if (isKeyed) removeCredential(directory, id); throw error; }
  console.log(isKeyed ? `Added ${name}. Run codexbridge add to discover its models.` : `Added ${name}. Run codexbridge sign-in ${id}, then codexbridge add.`);
  console.log(`Account ID: ${id}`);
}

/** Replaces the models an account names itself. Routes to a name taken out stay for older chats. */
function replaceModelNames(configFile, id, list) {
  const { config, connections, models } = readConfig(configFile);
  const account = findAccount(connections, id);
  if (!account.models) throw new Error(`${account.name} gets its models from its provider's own list.`);
  const names = parseModelNames(list);
  if (!names.length) throw new Error('Give at least one model name.');
  const entries = config.connections.map((entry) => entry.id === id ? { ...entry, models: names } : entry);
  writeModelConfig(configFile, { ...config, models, connections: entries });
  console.log(`${account.name} now offers ${names.join(', ')}. Run codexbridge add ${id} <model> to use one in Codex.`);
}

/** Refuses a kind of key the provider's CLI never accepts, before it is saved. */
function refuseUnusableKey({ provider }, key) {
  const { refusedPrefix, refusal, hint } = providerRegistry[provider].apiKey ?? {};
  if (refusedPrefix && String(key).trim().startsWith(refusedPrefix)) throw new Error(`${refusal} Use ${hint[0].toLowerCase()}${hint.slice(1)}`);
}

function replaceKey(configFile, id, apiKey) {
  const { connections } = readConfig(configFile);
  const account = findAccount(connections, id);
  refuseUnusableKey(account, apiKey);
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
  // Removing a removed account with a key again deletes a key that an earlier removal could not.
  const retired = connections.find((connection) => connection.id === id && connection.removed && usesApiKey(connection));
  if (retired) {
    deleteApiKey(configFile, retired, `${retired.name} was already removed`);
    console.log(`${retired.name} was already removed. Its API key is deleted.`);
    return;
  }
  const account = findAccount(connections, id);
  const routes = models.filter((model) => connectionForModel({ connections }, model).id === id);
  // An empty directory was never signed in to. Any other stays, because its login is the user's.
  if (!usesApiKey(account) && !isProviderLogin(account) && !routes.length) {
    try { fs.rmdirSync(account.configDir); } catch { /* It holds a login, or is already gone. */ }
  }
  // It stays listed as removed, so its id never names another account: the running bridge, the usage
  // record, old chats and a sign-in still open in Terminal all know an account by its id.
  const entries = withConnectionState(config.connections, account, { removed: true });
  // This login can come back, and must then show only what the user chooses.
  if (isProviderLogin(account)) for (const model of routes) model.discoveryHidden = true;
  writeModelConfig(configFile, { ...config, models, connections: entries });
  // A removed account cannot be turned on again, so its key has no further use. It goes after
  // the account, so that a failed write never leaves an account without its key.
  if (usesApiKey(account)) deleteApiKey(configFile, account, `Removed ${account.name}`);
  const kept = usesApiKey(account) ? 'Its API key was deleted.' : 'Its login stays in the CLI.';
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

export function manageAccounts(configFile, [action, id, name, ...options], apiKey) {
  if (action === 'add') { addAccount(configFile, id, name, options, apiKey); return; }
  if (action === 'models') { replaceModelNames(configFile, id, name); return; }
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
  if (!provider) throw new Error(`Choose a command named ${new Intl.ListFormat('en', { type: 'disjunction' }).format(Object.values(providerCommands))}.`);
  if (!findOnPath(file)) throw new Error(`${file} cannot be run by Codex Bridge. Choose another copy.`);
  writeModelConfig(configFile, { ...config, [`${command}Path`]: path.resolve(file) });
  console.log(`${providerRegistry[provider].label} will use ${path.resolve(file)}.`);
}

/**
 * The server a login belongs to, as an argument for its CLI: the first one its sign-in was opened for. The app
 * reads and writes the same files. A file appears whole and only when missing, so no other sign-in can move a
 * login. It stays even when the CLI then fails to start, because the app may have followed it meanwhile.
 */
function boundHost(directory, { id, name }, { option, example, resolve }, given) {
  const file = path.join(directory, 'sign-in-hosts', id);
  const hostName = (address) => new URL(resolve(address)).host;
  const wanted = given === undefined ? undefined : hostName(given);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const draft = path.join(path.dirname(file), `.${randomUUID()}`);
  try {
    fs.writeFileSync(draft, wanted ?? example, { mode: 0o600 });
    fs.linkSync(draft, file);
  } catch (error) { if (error.code !== 'EEXIST') throw error; } finally { fs.rmSync(draft, { force: true }); }
  const bound = fs.readFileSync(file, 'utf8').trim();
  if (wanted !== undefined && wanted !== bound) throw new Error(`${name} signs in to ${bound}. Add another account for ${wanted}, or delete ${file} if this login should move there.`);
  return bound === example ? [] : [option, resolve(bound)];
}

/**
 * Runs the CLI's own sign-in in this terminal, for the login the bridge service will use. A removed
 * provider login can sign in again; it stays removed until `codexbridge add` adds one of its models. `host` is
 * another server of the same provider, for a CLI that can sign in to one. A later sign-in returns to it.
 */
export function signIn(configFile, id, host) {
  const { config, connections } = readConfig(configFile);
  const account = findAccount(connections, id, { removedLogin: true });
  const { provider, configDir, name } = account;
  if (usesApiKey(account)) throw new Error(`${name} uses an API key, not a sign-in. Replace its key in Codex Bridge, or with codexbridge account key ${id}.`);
  const { label, signIn: args, signInHint, accountVariable, host: hostField } = providerRegistry[provider];
  if (host !== undefined && !hostField) throw new Error(`${label} does not take a host.`);
  const executable = findExecutable(provider, config);
  if (!executable) throw new Error(`${label} CLI not found. Install it, then sign in again.`);
  const hostArgs = hostField ? boundHost(path.dirname(path.resolve(configFile)), account, hostField, host) : [];
  let env = { ...process.env };
  let cwd;
  if (isAcpAgent(provider)) {
    // Its own folder, so that it neither loads the settings of the folder Terminal opened in nor asks to trust it.
    cwd = agentHome(path.dirname(path.resolve(configFile)), provider);
    agentLaunch(provider, { home: cwd }).close();
    env = agentEnvironment(provider, cwd, env);
  }
  // The service does not inherit these from a shell, so a login made with them would not be found.
  for (const key of ['XAI_API_KEY', accountVariable]) if (key) delete env[key];
  Object.assign(env, loginEnvironment({ provider, configDir }));
  if (signInHint) console.log(`\n${signInHint}\n`);
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...args, ...hostArgs], { stdio: 'inherit', env, cwd });
    child.on('error', () => reject(new Error(`Could not start the ${label} sign-in.`)));
    child.on('close', (code) => resolve(code ?? 1));
  });
}
