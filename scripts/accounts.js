// Adds, turns off and removes the accounts the bridge uses, and opens a CLI's own sign-in.
// Failure modes: a new account that inherits an old login, two accounts with one name, an
// account other chats still use, and ambient settings that sign in to the wrong login.
//
// A login always belongs to its CLI: the bridge creates an empty directory for it, and
// never reads, copies or deletes what the CLI stores there.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { connectionForModel, connectionsFromConfig, isProviderLogin, withConnectionState } from '../src/connections.js';
import { modelsFromConfig, providerCommands } from '../src/modelConfig.js';
import { providerRegistry } from '../src/providerRegistry.js';
import { findOnPath } from '../src/providerStatus.js';
import { findExecutable, writeModelConfig } from './discover-models.js';

/** The number of arguments each account action needs. */
export const ACCOUNT_ACTIONS = Object.freeze({ add: 2, enable: 1, disable: 1, remove: 1 });

function readConfig(configFile) {
  let config;
  try { config = JSON.parse(fs.readFileSync(configFile, 'utf8')); }
  catch { throw new Error('Could not read bridge config.json. Check that it is readable and contains valid JSON.'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a bridge configuration object.');
  return { config, connections: connectionsFromConfig(config), models: modelsFromConfig(config) };
}

/** Finds a named account or a provider's own login that has not been removed. */
function findAccount(connections, id) {
  const saved = connections.find((connection) => connection.id === id);
  if (saved ? !saved.removed : Object.hasOwn(providerCommands, id)) return saved ?? connectionForModel({}, { provider: id });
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

function addAccount(configFile, provider, givenName) {
  const { config, connections, models } = readConfig(configFile);
  if (!Object.hasOwn(providerCommands, provider)) throw new Error('Choose claude or grok for a separate account.');
  if (!providerRegistry[provider].accountVariable) throw new Error(`${providerRegistry[provider].label} does not support more than one account.`);
  const name = givenName.trim();
  if (!name) throw new Error('Give the account a name.');
  const names = [...Object.values(providerRegistry).map(({ label }) => label), ...connections.filter(({ removed }) => !removed).map((connection) => connection.name)];
  if (names.some((used) => used.toLowerCase() === name.toLowerCase())) throw new Error(`Another account already uses the name ${name}. Choose another one.`);

  const { id, configDir } = newAccountDirectory(path.join(path.dirname(path.resolve(configFile)), 'accounts'), provider, name, connections);
  const updated = { ...config, models, connections: [...config.connections ?? [], { id, provider, name, configDir }] };
  connectionsFromConfig(updated);
  fs.mkdirSync(configDir, { recursive: true, mode: 0o700 });
  writeModelConfig(configFile, updated);
  console.log(`Added ${name}. Run codexbridge sign-in ${id}, then codexbridge add.`);
}

function removeAccount(configFile, id) {
  const { config, connections, models } = readConfig(configFile);
  const account = findAccount(connections, id);
  const routes = models.filter((model) => connectionForModel({ connections }, model).id === id);
  let entries;
  if (!isProviderLogin(account) && !routes.length) {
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
  console.log(`Removed ${account.name}. Its login stays in the CLI. Changes apply when Codex refreshes its model list.`);
}

/** Changes the accounts in config.json. Call it under the configuration lock. */
export function manageAccounts(configFile, action, id, name) {
  if (action === 'add') { addAccount(configFile, id, name); return; }
  if (action === 'remove') { removeAccount(configFile, id); return; }
  const { config, connections, models } = readConfig(configFile);
  const account = findAccount(connections, id);
  const disabled = action === 'disable';
  writeModelConfig(configFile, { ...config, models, connections: withConnectionState(config.connections, account, { disabled }) });
  console.log(disabled
    ? `Turned off ${account.name}. Its models leave the picker, and existing chats can still use them.`
    : `Turned on ${account.name}. The models you had chosen return to the picker.`);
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

/** Runs the CLI's own sign-in in this terminal, for the login the bridge service will use. */
export function signIn(configFile, id) {
  const { config, connections } = readConfig(configFile);
  const { provider, configDir } = findAccount(connections, id);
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
