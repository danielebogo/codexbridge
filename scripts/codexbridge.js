#!/usr/bin/env node
// Failure modes: missing install, unavailable providers, invalid commands, moved
// checkouts, and an unrelated executable already using the requested command name.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';
import { withConfigLock } from './config-lock.js';
import { publishInstallation, writeModelConfig } from './discover-models.js';
import { ACCOUNT_ACTIONS, locateTool, manageAccounts, signIn, takesApiKey } from './accounts.js';
import { connectionForModel, connectionProblem, connectionsFromConfig } from '../src/connections.js';
import { isModelSelectable, modelsFromConfig, providerCommands } from '../src/modelConfig.js';
import { providerRegistry } from '../src/providerRegistry.js';
import { nodeRuntime } from './node-runtime.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MARKER = '# Managed by codexbridge.';
const HELP = `Usage:
  codexbridge install     Install or reinstall the bridge service
  codexbridge add         Discover newly installed providers and refresh models
  codexbridge add <account> <model>...  Add only these models of a provider (claude, grok, antigravity, copilot) or named account
  codexbridge list        List bridge model IDs and picker visibility
  codexbridge remove <name>  Hide a model ID or provider (claude, grok, antigravity or copilot) from the picker
  codexbridge hide <id>   Hide one model ID from the picker
  codexbridge show <id>   Show one hidden model ID in the picker again
  codexbridge rename <id> <name>  Change a model's name in the picker, or restore it with ""
  codexbridge account add <claude|grok|copilot> <name>  Add a separate account with its own login
  codexbridge account add claude <name> --api-key  Add a Claude account that pays per token, with its key on standard input
  codexbridge account add copilot <name> [host] --api-key  Add a Copilot account with a GitHub token on standard input
  codexbridge providers   List the providers an account can use, with what each one needs
  codexbridge account add <provider> <name> [address] [--models <id,id>]  Add an API account, with its key on standard input
  codexbridge account add custom <name> <url>  Add any OpenAI-compatible API, with its key on standard input
  codexbridge account models <account> <id,id>  Replace the models of an account that names its own
  codexbridge account key <account>  Replace an API account's key with the one on standard input
  codexbridge account <enable|disable|remove> <account>  Turn an account on or off, or remove it
  codexbridge account pause <account>  Turn an account off and stop its chats too, until account enable
  codexbridge account pause-paid  Pause every metered and credit account, as the monthly budget does
  codexbridge sign-in <account> [host]  Open the CLI's own sign-in for a provider or named account
  codexbridge locate <path>  Use a CLI installed in an unusual place
  codexbridge start       Start the bridge and restore its Codex route
  codexbridge stop        Stop the bridge and restore Codex's direct ChatGPT route
  codexbridge restart     Restart the installed macOS bridge and verify it is healthy
  codexbridge keep-running <on|off>  Start the bridge at login and after an error, or only when you start it
  codexbridge connect     Point Codex at the running bridge again
  codexbridge port <number>  Move the bridge and its Codex route to another local port
  codexbridge status      Show whether the installed bridge is responding
  codexbridge doctor      Inspect the bridge installation and configured providers
  codexbridge uninstall   Remove the bridge service and restore the Codex route
  codexbridge --help      Show this help

Run add after installing and signing in to a supported CLI (Claude Code, Grok, Google Antigravity or GitHub Copilot).
It restores hidden models it rediscovers without restarting the service.
`;

/** Installs a user-owned launcher, preserving any unrelated command of that name. */
export function installCommand(directory = path.join(os.homedir(), '.local/bin')) {
  const destination = path.resolve(directory);
  const file = path.join(destination, 'codexbridge');
  try {
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !fs.readFileSync(file, 'utf8').startsWith(`#!/bin/sh\n${MARKER}\n`)) throw new Error(`An unrelated command already exists at ${file}; choose a different command directory.`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  fs.mkdirSync(destination, { recursive: true });
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  const launcher = `#!/bin/sh\n${MARKER}\nexec ${quote(nodeRuntime())} ${quote(path.join(ROOT, 'scripts/codexbridge.js'))} "$@"\n`;
  const temporary = `${file}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, launcher, { mode: 0o755, flag: 'wx' });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
  console.log(`Command installed: ${file}`);
  if (!(process.env.PATH || '').split(path.delimiter).includes(destination)) console.log(`Add this directory to your shell PATH:\n  export PATH=${quote(destination)}:"$PATH"`);
}

/** Reads the API key piped to a command. Arguments would show it to every process on this Mac. */
function readApiKey() {
  const key = process.stdin.isTTY ? '' : fs.readFileSync(0, 'utf8');
  if (!key.trim()) throw new Error('Give the API key on standard input, for example by piping it from pbpaste.');
  return key;
}

/** Lists every provider an account can be added for, and what its account needs. */
function listProviders() {
  console.log('PROVIDER\tNAME\tNEEDS');
  for (const [id, { label, method, apiKey, address, endpoints, modelNames }] of Object.entries(providerRegistry)) {
    const needs = method === 'cli' ? ['its own sign-in', apiKey && 'or an API key'].filter(Boolean) : ['API key', address?.label.toLowerCase(), modelNames?.label.toLowerCase()].filter(Boolean);
    console.log([id, label, needs.join(', ')].join('\t'));
    for (const { name, baseUrl } of endpoints ?? []) console.log(`\t${name}\t${baseUrl}`);
  }
}

function runScript(command, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn('/bin/bash', [path.join(ROOT, 'scripts', `${command}.sh`), ...args], { stdio: 'inherit' });
    child.on('error', () => reject(new Error(`Cannot start bridge ${command}; check the checkout at ${ROOT}.`)));
    child.on('close', (code) => resolve(code ?? 1));
  });
}

// The number of arguments each command that changes one model or provider needs.
const MODEL_COMMANDS = { remove: 1, hide: 1, show: 1, rename: 2 };

/** Whether a command received the arguments it needs. The first one always names something. */
function hasValidArguments(command, args) {
  if (command === 'add') return args.length !== 1 && args.every((arg) => arg.trim());
  if (command === 'account') return Object.hasOwn(ACCOUNT_ACTIONS, args[0] ?? '') && ACCOUNT_ACTIONS[args[0]].includes(args.length - 1);
  if (command === 'sign-in') return [1, 2].includes(args.length) && args.every((arg) => arg.trim());
  const expected = ['locate', 'port', 'keep-running'].includes(command) ? 1 : MODEL_COMMANDS[command] ?? 0;
  return args.length === expected && (!expected || Boolean(args[0].trim()));
}

/** Lists the catalog or changes how the picker presents it. Changes run under the configuration lock. */
function manageCatalog(command, configFile, name, newName) {
  let config;
  try { config = JSON.parse(fs.readFileSync(configFile, 'utf8')); }
  catch { throw new Error('Could not read bridge config.json. Check that it is readable and contains valid JSON.'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Expected a bridge configuration object.');
  const models = modelsFromConfig(config);
  const provider = (model) => model.provider ?? 'claude';
  const connections = connectionsFromConfig(config);
  const hidden = (model) => !isModelSelectable({ connections }, model);

  if (command === 'list') {
    if (!models.length) { console.log('No bridge models configured. Run codexbridge add to discover models.'); return; }
    console.log('MODEL ID\tPROVIDER\tPICKER');
    for (const model of models) {
      const id = /[\s\p{Cc}]/u.test(model.slug) ? JSON.stringify(model.slug) : model.slug;
      console.log([id, provider(model), hidden(model) ? 'hidden' : 'visible'].join('\t'));
    }
    return;
  }

  // A model ID can also be a provider's name, so only remove treats the name as a provider.
  const byProvider = command === 'remove' && Object.hasOwn(providerCommands, name);
  const matches = models.filter((model) => (byProvider ? provider(model) : model.slug) === name);
  if (!matches.length) throw new Error(`No configured model ${command === 'remove' ? 'or provider ' : ''}named ${JSON.stringify(name)}. Run codexbridge list for model IDs.`);

  if (command === 'show') {
    const [model] = matches;
    const connection = connectionForModel({ connections }, model);
    if (connection.removed) throw new Error(connectionProblem(connection));
    if (connection.disabled) throw new Error(`${connection.name} is turned off. Run codexbridge account enable ${connection.id} first.`);
    if (!hidden(model)) { console.log('The model is already shown in the picker.'); return; }
    // Naming one model is an explicit choice, so it also ends an explicit hidden flag.
    delete model.hidden;
    delete model.discoveryHidden;
    writeModelConfig(configFile, { ...config, models });
    console.log(`Showed ${model.displayName} in the picker. Changes apply when Codex refreshes its model list.`);
    return;
  }

  if (command === 'rename') {
    const [model] = matches;
    const alias = newName.trim();
    // The picker shows only names, so two visible routes with the same one could not be told apart.
    const taken = models.find((other) => other !== model && !hidden(other) && (other.alias ?? other.displayName).toLowerCase() === alias.toLowerCase());
    if (taken) throw new Error(`${taken.slug} already uses the name ${alias}. Choose another one.`);
    if (alias && alias !== model.displayName) model.alias = alias; else delete model.alias;
    writeModelConfig(configFile, { ...config, models });
    console.log(`${model.slug} is now called ${model.alias ?? model.displayName}. Changes apply when Codex refreshes its model list.`);
    return;
  }

  const visible = matches.filter((model) => !hidden(model));
  if (!visible.length) { console.log('Matching models are already hidden from the picker.'); return; }

  for (const model of visible) model.discoveryHidden = true;
  writeModelConfig(configFile, { ...config, models });
  console.log(`Hid ${visible.length} model${visible.length === 1 ? '' : 's'} from the picker. Existing chats can still use them.`);
  console.log('Changes apply when Codex refreshes its model list. Run codexbridge show to restore one model, or codexbridge add to restore all models the provider lists.');
}

async function main() {
  const [command = '--help', ...args] = process.argv.slice(2);
  // setup is also used by install.sh before any service or Codex-route mutation.
  if (command === 'setup' && args.length <= 1) { installCommand(args[0]); return; }
  if (!hasValidArguments(command, args)) throw new Error(HELP);
  if (['--help', '-h', 'help'].includes(command)) { console.log(HELP); return; }
  if (command === 'doctor' || command === 'status') {
    const { diagnose, serviceStatus } = await import('./doctor.js');
    const result = await (command === 'doctor' ? diagnose() : serviceStatus());
    console.log(result.lines.join('\n'));
    process.exitCode = result.exitCode;
    return;
  }
  if (['install', 'start', 'stop', 'restart', 'uninstall', 'port', 'connect', 'keep-running'].includes(command)) { process.exitCode = await runScript(command, args); return; }
  if (!['add', 'list', 'providers', 'account', 'sign-in', 'locate', ...Object.keys(MODEL_COMMANDS)].includes(command)) throw new Error(`Unknown command: ${command}\n${HELP}`);
  if (command === 'providers') { listProviders(); return; }
  const home = process.env.CODEX_CLAUDE_BRIDGE_HOME || path.join(os.homedir(), '.codex-claude-bridge');
  const configFile = path.join(home, 'config.json');
  if (!fs.existsSync(configFile)) throw new Error('Bridge configuration not found. Run codexbridge install first.');
  if (command === 'list') { manageCatalog(command, configFile); return; }
  if (command === 'sign-in') { process.exitCode = await signIn(configFile, args[0], args[1]); return; }
  if (command === 'locate') { await withConfigLock(configFile, () => locateTool(configFile, args[0])); return; }
  if (command === 'account') {
    const apiKey = takesApiKey(args) ? readApiKey() : undefined;
    await withConfigLock(configFile, () => manageAccounts(configFile, args, apiKey));
    return;
  }
  if (command !== 'add') { await withConfigLock(configFile, () => manageCatalog(command, configFile, ...args)); return; }
  const only = args.length ? { account: args[0], models: args.slice(1) } : undefined;
  const result = await publishInstallation(configFile, undefined, { only });
  for (const warning of result.warnings) console.error(warning);
  if (only) { console.log(`Added ${only.models.join(', ')}. Changes apply when Codex refreshes its model list.`); return; }
  for (const { provider, connection, count } of result.providers) console.log(`${connection ?? provider}: discovered ${count} models.`);
  console.log('Model catalog updated. Changes apply when Codex refreshes its model list.');
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1; });
}
