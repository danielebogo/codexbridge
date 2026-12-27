// Agents reached through their CLI's ACP server that need no code of their own in the adapter: how each one
// starts, how it names tools, and what keeps its own tools off. Everything it does must go through Codex.
//
// Each agent has a folder that belongs to the bridge, for its login and settings. The user's own configuration
// of that CLI is never used or changed, because its hooks and MCP servers would act outside Codex's approvals.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { retainedToolBytes, selectSessionOptions, sessionChoices } from './acpSession.js';
import { EFFORTS, providerRegistry } from './providerRegistry.js';

// How long Codex can take to run one of its tools.
const TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const JUNIE_TOOL_TIMEOUT_MS = 60 * 60 * 1000; // The most it allows.
const SETTINGS_ATTEMPTS = 20;
const SETTINGS_RETRY_MS = 50;
const SOCKET = 'CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET';
const NAME = 'codex-bridge';
const PREFIX = 'mcp__codex__';
const proxy = { command: process.execPath, args: [fileURLToPath(new URL('./codexToolsMcpProxy.js', import.meta.url))] };

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const hasEnded = (status) => ['completed', 'failed'].includes(status);
const shown = (name) => String(name).slice(0, 200);
const without = (prefix, name) => (typeof name === 'string' && name.startsWith(prefix) ? name.slice(prefix.length) : undefined);

/** The turn's Codex server for a CLI that takes it as an argument, or an empty list when the turn has no tools. */
function serverConfig(servers, settings) {
  return JSON.stringify({ mcpServers: Object.fromEntries(servers.map(({ name, command, args, env }) => [name, {
    command, args, env: Object.fromEntries(env.map((entry) => [entry.name, entry.value])), ...settings,
  }])) });
}

/** The same server in a file every turn shares. The CLI fills in the connection, which each turn passes to it as a variable. */
const sharedServer = (reference) => json({ mcpServers: { codex: { type: 'stdio', ...proxy, env: { [SOCKET]: reference }, timeout: TOOL_TIMEOUT_MS } } });

const DEVIN_TOOLS = [
  'read', 'edit', 'write', 'grep', 'glob', 'find_file_by_name', 'exec', 'shell_command', 'get_output', 'kill_shell', 'write_to_process',
  'webfetch', 'web_search', 'apply_patch', 'view_image', 'notebook_read', 'notebook_edit', 'todo_write', 'update_plan', 'write_plan',
  'exit_plan_mode', 'ask_user_question', 'request_scope', 'add_workspace_directory', 'skill', 'run_subagent', 'read_subagent',
  'code_search', 'read_page_contents', 'browser_preview', 'close_browser_preview', 'browser_tab', 'computer', 'scripted_tools',
];

/**
 * - toolNote: how the model must call a Codex tool.
 * - clears: the beginning of variables that would use another login, model or setting.
 * - environment: what points the CLI at its own folder, and turns its updates off.
 * - files: what to keep in that folder, by path.
 * - sharedSettings: what to keep in a file the CLI writes too, such as when the user signs in.
 * - turnFiles: what only this turn may read, by name.
 * - args: the arguments of the ACP server, given the folder, this turn's servers and the folder of `turnFiles`.
 * - takesServers: whether the Codex server goes in the ACP session. The others would cut its tools off sooner.
 * - newSession: what else a new session is asked for.
 * - mode: the session mode without the agent's own tools, which a CLI that ignores it would replace silently.
 * - settings: session settings that must have this value wherever the CLI offers them.
 * - tool: the Codex tool a call names, or undefined for anything else.
 * - ownName: the identifier of any tool, where it is not `name`.
 * - titleIsName: the title is the only identifier of a tool, and not just a text to show.
 * - leavesMarkOut: whether a message says nothing about whose tool it is, so that its title only repeats the call's.
 * - asksFirst: it asks for permission before it announces the call.
 * - internal: tools of its own that only find Codex's.
 * - refusesItself: the CLI refuses its own tools only after announcing them, so only a finished one ran.
 * - compact: its command to shorten a conversation, or undefined when it only does so by itself.
 * - hidesCompact: it runs that command without listing it.
 */
const agents = Object.freeze({
  qoder: {
    toolNote: 'Use the codex MCP server for all commands, reads and edits, calling its tools as mcp__codex__NAME.',
    clears: ['QODER_', 'QODERCN_', 'QWEN_QODER_', 'MCP_'],
    // It also adds its files to the global git ignore list, which must be its own.
    environment: (home) => ({ QODER_CONFIG_DIR: home, XDG_CONFIG_HOME: home, MCP_TOOL_TIMEOUT: String(TOOL_TIMEOUT_MS), QODER_MCP_TOOL_IDLE_TIMEOUT: String(TOOL_TIMEOUT_MS) }),
    args: ({ servers }) => [
      '--acp', '--tools', '', '--disallowed-tools', 'ImageUnderstand', '--strict-mcp-config', '--setting-sources', '', '--permission-mode', 'default',
      '--settings', JSON.stringify({ mcp: { lazyLoad: false }, general: { enableAutoUpdate: false }, privacy: { usageStatisticsEnabled: false } }),
      '--mcp-config', serverConfig(servers, { type: 'stdio', timeout: TOOL_TIMEOUT_MS }),
    ],
    tool: (call) => without(PREFIX, call._meta?.qoder?.toolName),
    ownName: (call) => call._meta?.qoder?.toolName, asksFirst: true,
    compact: 'compact', hidesCompact: true,
  },
  junie: {
    toolNote: 'Use the codex MCP server for all commands, reads and edits. Codex tools described as mcp__codex__NAME are exposed by Junie as mcp_codex_NAME; use that alias when calling them.',
    clears: ['JUNIE_', 'EJ_'],
    environment: (home) => ({ JUNIE_HOME: home, JUNIE_SKIP_UPDATE_CHECK: 'true' }),
    files: (home) => ({
      [path.join(home, NAME, 'agents', `${NAME}.md`)]: `---\nname: ${NAME}\ndescription: Acts only through Codex\ntools: []\nmcpServers: ["codex"]\n---\nYou act only through the codex MCP server.\n`,
    }),
    turnFiles: ({ servers }) => ({ 'mcp.json': serverConfig(servers, { timeout: JUNIE_TOOL_TIMEOUT_MS }) }),
    args: ({ home, turnFolder }) => [
      '--acp=true', `--agent=${NAME}`, '--agent-default-location=false', `--agent-location=${path.join(home, NAME, 'agents')}`,
      '--mcp-default-locations=false', `--mcp-location=${turnFolder}`, '--skill-default-locations=false', '--command-default-location=false',
      '--config-default-locations=false', `--extensions-default-location=${path.join(turnFolder, 'extensions')}`, '--disable-plan-mode', '--skip-update-check',
    ],
    settings: { brave_mode: 'off' }, // It asks before every tool.
    tool: (call) => (call._meta?.is_mcp_tool_call === true && typeof call.title === 'string' ? call.title.replace(/^(?:mcp_+)?codex_+/, '') : undefined),
    ownName: (call) => ([undefined, true].includes(call._meta?.is_mcp_tool_call) ? undefined : call.title ?? 'without a name'),
    titleIsName: true, leavesMarkOut: (call) => call._meta?.is_mcp_tool_call === undefined,
    compact: 'compress',
  },
  bob: {
    toolNote: 'Use the codex MCP server for all commands, reads and edits, calling its tools as mcp__codex__NAME.',
    clears: ['BOB_', 'BOBSHELL_', 'VITE_', 'OPENROUTER_API_KEY', 'OPENAI_COMPATIBLE_'],
    environment: (home) => ({ HOME: home, BOB_FORCE_FILE_STORAGE: 'true' }),
    files: (home) => ({
      [path.join(home, '.bob/plugins', NAME, 'custom_modes.yaml')]: `customModes:\n  - slug: ${NAME}\n    name: Codex Bridge\n    roleDefinition: You act only through the codex MCP server.\n    groups: [mcp]\n`,
      [path.join(home, '.bob/settings/mcp.json')]: sharedServer(`\${env:${SOCKET}}`),
    }),
    sharedSettings: (home) => [path.join(home, '.bob/settings/settings.json'), { session: { defaultMode: NAME, maxTurns: 0 }, telemetry: { enabled: false } }],
    args: () => ['acp', '--trust', '--disable-subagents'],
    newSession: { _meta: { 'bob/mode': NAME } }, mode: NAME,
    tool: (call) => without(PREFIX, call.name),
    fixedModel: { id: 'auto', name: 'Auto' }, // Bob chooses the model by itself.
    compact: 'compact',
  },
  droid: {
    toolNote: 'Use the codex MCP server for all commands, reads and edits. Codex tools described as mcp__codex__NAME are exposed by Droid as codex__NAME; load them with ToolSearch, then use that alias when calling them. Your own tools are refused.',
    clears: ['FACTORY_', 'DROID_'],
    environment: (home) => ({ FACTORY_HOME_OVERRIDE: home, FACTORY_DROID_AUTO_UPDATE_ENABLED: 'false', DROID_DISABLE_AUTO_UPDATE: 'true' }),
    files: (home) => ({
      [path.join(home, '.factory/mcp.json')]: sharedServer(`\${${SOCKET}}`),
      [path.join(home, `${NAME}.json`)]: json({
        // Droid runs a tool when its gate cannot start, so the shell refuses for a gate that fails.
        hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `${quote(process.execPath)} ${quote(fileURLToPath(new URL('./droidToolGate.js', import.meta.url)))} || exit 2`, timeout: 10 }] }] },
        maxAutonomyLevel: 'off',
      }),
    }),
    args: ({ home }) => ['acp', '--settings', path.join(home, `${NAME}.json`), '--require-folder-trust', '--no-cloud-sync'],
    settings: { autonomy_level: 'normal' }, // It asks before every tool that changes something.
    tool: (call) => without('codex__', call.name) ?? without(PREFIX, call.name),
    internal: /^ToolSearch$/, refusesItself: true,
  },
  augment: {
    toolNote: 'Use the codex MCP server for all commands, reads and edits. Codex tools described as mcp__codex__NAME are exposed by Auggie as NAME_codex; use that alias when calling them.',
    clears: ['AUGMENT_', 'AUGGIE_'],
    environment: (home) => ({ AUGMENT_CACHE_DIR: home, AUGMENT_DISABLE_AUTO_UPDATE: '1', AUGGIE_ENABLE_TOOL_SEARCH: '0' }),
    args: ({ servers }) => [
      '--acp', '--no-tools', '--no-extensions', '--no-skills', '--no-rules', '--no-prompt-templates', '--disable-context-engine', '--disable-subagents',
      '--remove-tool', 'web-search,github-api', '--mcp-config', serverConfig(servers, { timeoutMs: TOOL_TIMEOUT_MS }),
    ],
    tool: (call) => (typeof call.title === 'string' && call.title.endsWith('_codex') ? call.title.slice(0, -'_codex'.length) : undefined),
    titleIsName: true,
  },
  devin: {
    toolNote: 'Use the codex MCP server for all commands, reads and edits, calling its tools as mcp__codex__NAME.',
    clears: ['DEVIN_', 'WINDSURF_', 'ACP_BACKEND', 'OPENAI_', 'ANTHROPIC_'],
    environment: (home) => ({ XDG_CONFIG_HOME: path.join(home, 'config'), XDG_DATA_HOME: path.join(home, 'data') }),
    files: (home) => ({
      [path.join(home, 'config/devin/config.json')]: json({
        version: 1, auto_update: false, subagents_enabled: false, disabled_tools: DEVIN_TOOLS,
        permissions: { allow: [`${PREFIX}*`], deny: ['read', 'edit', 'grep', 'glob', 'exec', 'web_search', 'Read(**)', 'Write(**)', 'Fetch(*)'] },
        read_config_from: Object.fromEntries(['agents_standard', 'cursor', 'windsurf', 'claude', 'copilot', 'codex', 'kiro', 'opencode', 'zed', 'cloud'].map((source) => [source, false])),
      }),
    }),
    args: () => ['acp', '--process-model', 'in-process'],
    takesServers: true,
    tool: (call) => {
      const name = call._meta?.['cognition.ai/inferenceToolName'];
      return name === 'mcp_call_tool' ? call.rawInput?.tool_name : without(PREFIX, name); // The Codex server is the only one it can reach.
    },
    ownName: (call) => {
      const name = call._meta?.['cognition.ai/inferenceToolName'];
      return name === 'mcp_call_tool' ? undefined : name; // Its tool is in the arguments, which later messages can leave out.
    },
    internal: /^mcp_(?:list|read)_/,
    compact: 'compact',
  },
});

/** Whether a provider is one of these agents. */
export function isAcpAgent(provider) {
  return Object.hasOwn(agents, provider);
}

/** The folder in the bridge's own that holds an agent's login and settings. */
export function agentHome(bridgeHome, provider) {
  return path.join(bridgeHome, 'agents', provider);
}

/** An environment in which the CLI finds only the login and settings the bridge keeps for it. */
export function agentEnvironment(provider, home, base) {
  const { clears, environment } = agents[provider];
  const cleared = [...clears, 'NODE_OPTIONS', 'BUN_OPTIONS'];
  return { ...Object.fromEntries(Object.entries(base).filter(([key]) => !cleared.some((prefix) => key.startsWith(prefix)))), ...environment(home) };
}

/** Reads a file, or undefined when it is missing. Any other failure is an error, never a reason to replace it. */
function readIfPresent(file) {
  try { return fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** Replaces a private file whole, so that a turn starting meanwhile never reads half of it, unless it is no longer `expected`. */
function replacePrivately(file, expected, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const draft = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(draft, text, { mode: 0o600, flag: 'wx' });
    if (readIfPresent(file) !== expected) return false;
    fs.renameSync(draft, file);
    return true;
  } finally { fs.rmSync(draft, { force: true }); }
}

/** Keeps a file only the bridge writes. Turns that start together write the same text. */
function writePrivately(file, text) {
  const current = readIfPresent(file);
  if (current !== text) replacePrivately(file, current, text);
}

/**
 * Keeps the bridge's settings in a file the CLI also writes. It is written only when one of them is missing, and
 * read again when it is incomplete or changes meanwhile, because the CLI can be saving a sign-in.
 */
function keepSettings(file, settings) {
  for (let attempt = 0; attempt < SETTINGS_ATTEMPTS; attempt++) {
    if (attempt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, SETTINGS_RETRY_MS);
    const text = readIfPresent(file);
    let current;
    try { current = text === undefined ? {} : JSON.parse(text); } catch { continue; }
    if (!current || typeof current !== 'object' || Array.isArray(current)) break;
    const merged = { ...current };
    for (const [key, value] of Object.entries(settings)) merged[key] = { ...current[key], ...value };
    if (isDeepStrictEqual(merged, current) || replacePrivately(file, text, json(merged))) return;
  }
  throw new Error(`Cannot use the settings in ${file}; repair or delete that file, then retry.`);
}

/**
 * Prepares an agent's folder and says how to start its ACP server.
 * @returns {{args: string[], servers: object[], environment: (base: object) => object, close: () => void}}
 *   `servers` go in the ACP session. Call `close` after the CLI ends.
 */
export function agentLaunch(provider, { home, servers = [] }) {
  const agent = agents[provider];
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  for (const [file, text] of Object.entries(agent.files?.(home) ?? {})) writePrivately(file, text);
  if (agent.sharedSettings) keepSettings(...agent.sharedSettings(home));
  const turnFolder = agent.turnFiles && fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-agent-turn-'));
  const close = () => { if (turnFolder) fs.rmSync(turnFolder, { recursive: true, force: true }); };
  try {
    for (const [name, text] of Object.entries(agent.turnFiles?.({ servers }) ?? {})) writePrivately(path.join(turnFolder, name), text);
  } catch (error) {
    close();
    throw error;
  }
  const connection = Object.fromEntries(servers.flatMap(({ env }) => env.map(({ name, value }) => [name, value])));
  return {
    args: agent.args({ home, servers, turnFolder }),
    servers: agent.takesServers ? servers : [],
    environment: (base) => ({ ...agentEnvironment(provider, home, base), ...connection }),
    close,
  };
}

/** Prepares an agent's folder and says where to run a command of its CLI that is not a turn, such as its sign-in. */
export function agentShell(provider, home, base) {
  agentLaunch(provider, { home }).close();
  return { cwd: home, env: agentEnvironment(provider, home, base) };
}

/** What the adapter needs to know about an agent during a turn. */
export function agentTraits(provider) {
  const { toolNote, compact, hidesCompact = false, newSession = {} } = agents[provider];
  return { toolNote, compact, hidesCompact, newSession };
}

/** The command that signs in to the login the bridge uses for an agent. */
export function agentSignIn(provider) {
  return `Sign in from Codex Bridge Settings → Providers, or run codexbridge sign-in ${provider} in Terminal, then retry.`;
}

/** Finds the session setting for a kind of choice, whose name depends on the CLI. */
export function sessionSelector(configOptions, category) {
  return configOptions?.find((option) => option.category === category) ?? configOptions?.find((option) => option.id === { model: 'model', thought_level: 'reasoning_effort', mode: 'mode' }[category]);
}

/** The effort a choice stands for. A default is called by its effort only in its name, as in "medium (default)". */
export function effortOfChoice({ value, name }) {
  return EFFORTS.includes(value) ? value : EFFORTS.find((effort) => value === 'default' && new RegExp(`^${effort}\\b`, 'i').test(name ?? ''));
}

/** The models of a new session. `isFixed` marks the only one of an agent that takes no choice. */
export function agentModels(provider, session) {
  const { fixedModel } = agents[provider];
  return fixedModel ? [{ ...fixedModel, isFixed: true }] : sessionChoices(sessionSelector(session?.configOptions, 'model')).map(({ value, name }) => ({ id: value, name }));
}

/** The session mode an update says the agent changed to, or undefined for other updates. */
function changedMode({ sessionUpdate, currentModeId, configOptions }) {
  if (sessionUpdate === 'current_mode_update') return currentModeId;
  return sessionUpdate === 'config_option_update' ? sessionSelector(configOptions, 'mode')?.currentValue : undefined;
}

/** Follows the mode of an agent's sessions, because another one than the Codex-only mode gives it its own tools. */
export class SessionModes {
  constructor(provider) {
    this.required = agents[provider].mode;
    this.label = providerRegistry[provider].label;
    this.reported = new Map();
  }

  /** Reads one update of any session. Those of a new session can come before the answer that names it. */
  update({ sessionId, update } = {}) {
    const mode = this.required && changedMode(update ?? {});
    if (mode === undefined) return;
    // The two kinds of update must agree, so a later one replaces only its own kind.
    this.reported.set(sessionId, { ...this.reported.get(sessionId), [update.sessionUpdate]: mode });
    if (sessionId === this.guarded) this.check([mode], 'Codex Bridge stopped this turn');
  }

  /** Refuses a session unless all it said about its mode agrees, then keeps refusing a change. */
  guard(sessionId, session, consequence) {
    this.guarded = sessionId;
    const told = [...Object.values(this.reported.get(sessionId) ?? {}), session?.modes?.currentModeId, sessionSelector(session?.configOptions, 'mode')?.currentValue];
    this.check(told.filter((mode) => mode !== undefined), consequence);
  }

  check(modes, consequence) {
    if (!this.required || (modes.length && modes.every((mode) => mode === this.required))) return;
    throw new Error(`${this.label} is not in its Codex-only mode, so ${consequence}. Update its CLI and retry.`);
  }
}

/** Chooses and confirms the settings, the model and the effort of a session. */
export async function configureAgent(provider, rpc, sessionId, session, { model, effort }) {
  const { settings = {}, fixedModel } = agents[provider];
  const { label } = providerRegistry[provider];
  if (fixedModel) return;
  const rules = { label, advice: `Refresh its models in Codex Bridge. If none appear, sign in again: codexbridge sign-in ${provider}.` };
  const required = Object.entries(settings).filter(([id]) => session?.configOptions?.some((option) => option.id === id));
  required.push([sessionSelector(session?.configOptions, 'model')?.id ?? 'model', model]);
  const configOptions = await selectSessionOptions(rpc, sessionId, session, required, rules);
  if (!effort) return;
  // The efforts depend on the model, so they are read after it changed.
  const selector = sessionSelector(configOptions, 'thought_level');
  const choice = sessionChoices(selector).find((option) => effortOfChoice(option) === effort);
  await selectSessionOptions(rpc, sessionId, { configOptions }, [...required, [selector?.id ?? 'reasoning effort', choice?.value ?? effort]], rules);
}

/**
 * Follows an agent's tool calls in one turn: which are Codex's, which may be permitted, and which show that the
 * agent acted by itself. `retainedBytes` is what it keeps of them.
 */
export class AgentToolCalls {
  constructor(provider, tools) {
    this.provider = provider;
    this.agent = agents[provider];
    this.tools = tools;
    this.calls = new Map();
    this.retainedBytes = 0;
  }

  /** The tool a message names, or undefined when it leaves that out. A title to show is not a name. */
  identify(call) {
    if (this.agent.titleIsName && call.name !== undefined && call.name !== call.title) return { name: String(call.name) };
    const tool = this.agent.tool(call);
    const name = tool ?? this.agent.ownName?.(call) ?? call.name ?? (this.agent.titleIsName ? call.title : undefined);
    return name === undefined ? undefined : { tool, name: String(name) };
  }

  /** Whether a message names another tool than its call was announced with. */
  contradicts({ identity, title }, call) {
    const named = this.identify(call);
    if (!identity || !named || (call.title === title && call.name === undefined && this.agent.leavesMarkOut?.(call))) return false;
    return named.tool !== identity.tool || named.name !== identity.name;
  }

  /** What is known of a call, from its first message on. */
  record(toolCallId) {
    if (!this.calls.has(toolCallId)) {
      this.calls.set(toolCallId, { canBePermitted: true });
      this.retainedBytes += retainedToolBytes(toolCallId);
    }
    return this.calls.get(toolCallId);
  }

  /** Remembers what a call names. Later messages about it can leave that out. */
  announce(call) {
    const announced = this.record(call.toolCallId);
    if (!announced.identity) {
      announced.identity = this.identify(call);
      if (announced.identity) this.retainedBytes += retainedToolBytes(announced.identity.name);
    }
    if (announced.title === undefined && call.title !== undefined) {
      announced.title = call.title;
      this.retainedBytes += retainedToolBytes(call.title);
    }
    return announced;
  }

  /** Keeps the arguments of a call that is not shown yet, or lets them go. They can be large. */
  keepInput(announced, input) {
    this.retainedBytes += (input === undefined ? 0 : retainedToolBytes(input)) - (announced.input === undefined ? 0 : retainedToolBytes(announced.input));
    announced.input = input;
  }

  /**
   * Reads one update.
   * @returns {{name: string, input: object} | undefined} The Codex tool to show, the first time its call appears.
   * @throws When the agent runs a tool of its own, or a call turns out to be of another tool.
   */
  update({ status = 'pending', ...call }) {
    // Without an ID it belongs to no other message, but still shows what the agent did.
    const announced = typeof call.toolCallId === 'string' && call.toolCallId ? this.announce(call) : { identity: this.identify(call), title: call.title, isShown: true };
    const { label } = providerRegistry[this.provider];
    if (this.contradicts(announced, call)) {
      throw new Error(`${label} changed a call of ${shown(announced.identity.name)} to ${shown(this.identify(call).name)}, so Codex Bridge stopped this turn. Check what it did before you continue.`);
    }
    if (hasEnded(status)) announced.canBePermitted = false;
    const { tool, name = announced.title } = announced.identity ?? {};
    if (tool !== undefined) {
      if (announced.isShown || !this.tools.has(tool)) return undefined;
      const input = call.rawInput ?? announced.input ?? {};
      this.keepInput(announced, undefined);
      announced.isShown = true;
      return { name: `${PREFIX}${tool}`, input };
    }
    const isRunning = status === 'completed' || (status === 'in_progress' && !this.agent.refusesItself);
    if (!isRunning || this.agent.internal?.test(name)) return undefined;
    throw new Error(`${label} used its own tool ${shown(name ?? '(unnamed)')}, outside Codex’s approvals, so Codex Bridge stopped this turn. Check what it did before you continue.`);
  }

  /**
   * Whether to permit a call: only at its first request, while it is open, and for the offered Codex tool it was
   * announced with. The request itself is no announcement, except from an agent that asks first.
   */
  permit(call) {
    if (typeof call.toolCallId !== 'string' || !call.toolCallId) return false;
    const announced = this.agent.asksFirst && !this.calls.has(call.toolCallId) ? this.announce(call) : this.record(call.toolCallId);
    const { canBePermitted, identity, title } = announced;
    announced.canBePermitted = false;
    // A request can leave the tool out, but then it repeats the title of the call it belongs to.
    const isSameCall = this.identify(call) ? !this.contradicts(announced, call) : typeof call.title === 'string' && call.title !== '' && call.title === title;
    const isPermitted = canBePermitted && !hasEnded(call.status) && isSameCall && this.tools.has(identity?.tool);
    if (isPermitted && !announced.isShown) this.keepInput(announced, call.rawInput);
    return isPermitted;
  }
}
