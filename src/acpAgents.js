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
import { selectSessionOptions, sessionChoices } from './acpSession.js';
import { EFFORTS, providerRegistry } from './providerRegistry.js';

// How long Codex can take to run one of its tools.
const TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const JUNIE_TOOL_TIMEOUT_MS = 60 * 60 * 1000; // The most it allows.
const SOCKET = 'CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET';
const NAME = 'codex-bridge';
const PREFIX = 'mcp__codex__';
const proxy = { command: process.execPath, args: [fileURLToPath(new URL('./codexToolsMcpProxy.js', import.meta.url))] };

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const without = (prefix, name) => (typeof name === 'string' && name.startsWith(prefix) ? name.slice(prefix.length) : undefined);

/** The turn's Codex server for a CLI that takes it as an argument, or an empty list when the turn has no tools. */
function serverConfig(servers, settings) {
  return JSON.stringify({ mcpServers: Object.fromEntries(servers.map(({ name, command, args, env }) => [name, {
    command, args, env: Object.fromEntries(env.map((entry) => [entry.name, entry.value])), ...settings,
  }])) });
}

/** The same server in a file every turn shares. The CLI fills in the connection, which each turn passes to it as a variable. */
const sharedServer = (reference) => json({ mcpServers: { codex: { type: 'stdio', ...proxy, env: { [SOCKET]: reference }, timeout: TOOL_TIMEOUT_MS } } });

/** Adds the bridge's settings to a file the CLI also writes, such as when the user signs in. */
function mergedSettings(file, settings) {
  let current = {};
  try { current = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* Missing, or unusable for the CLI too. */ }
  const merged = { ...current };
  for (const [key, value] of Object.entries(settings)) merged[key] = { ...current[key], ...value };
  return json(merged);
}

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
 * - turnFiles: what only this turn may read, by name.
 * - args: the arguments of the ACP server, given the folder, this turn's servers and the folder of `turnFiles`.
 * - takesServers: whether the Codex server goes in the ACP session. The others would cut its tools off sooner.
 * - newSession: what else a new session is asked for.
 * - mode: the session mode without the agent's own tools, which a CLI that ignores it would replace silently.
 * - settings: session settings that must have this value wherever the CLI offers them.
 * - tool: the Codex tool a call names, or undefined for anything else.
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
    ownName: (call) => call._meta?.qoder?.toolName,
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
    compact: 'compress',
  },
  bob: {
    toolNote: 'Use the codex MCP server for all commands, reads and edits, calling its tools as mcp__codex__NAME.',
    clears: ['BOB_', 'BOBSHELL_', 'VITE_', 'OPENROUTER_API_KEY', 'OPENAI_COMPATIBLE_'],
    environment: (home) => ({ HOME: home, BOB_FORCE_FILE_STORAGE: 'true' }),
    files: (home) => {
      const settings = path.join(home, '.bob/settings/settings.json');
      return {
        [path.join(home, '.bob/plugins', NAME, 'custom_modes.yaml')]: `customModes:\n  - slug: ${NAME}\n    name: Codex Bridge\n    roleDefinition: You act only through the codex MCP server.\n    groups: [mcp]\n`,
        [path.join(home, '.bob/settings/mcp.json')]: sharedServer(`\${env:${SOCKET}}`),
        [settings]: mergedSettings(settings, { session: { defaultMode: NAME, maxTurns: 0 }, telemetry: { enabled: false } }),
      };
    },
    args: () => ['acp', '--trust', '--disable-subagents'],
    newSession: { _meta: { 'bob/mode': NAME } }, mode: NAME,
    tool: (call) => without(PREFIX, call.name),
    fixedModel: { id: 'auto', name: 'Auto', efforts: [] }, // Bob chooses the model by itself.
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
      return name === 'mcp_call_tool' ? call.rawInput?.tool_name ?? '' : without(PREFIX, name); // The Codex server is the only one it can reach.
    },
    ownName: (call) => call._meta?.['cognition.ai/inferenceToolName'],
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

/** Writes a private file whole, so that a turn starting meanwhile never reads half of it. */
function writePrivately(file, text) {
  try { if (fs.readFileSync(file, 'utf8') === text) return; } catch { /* Missing. */ }
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const draft = `${file}.${randomUUID()}`;
  try {
    fs.writeFileSync(draft, text, { mode: 0o600, flag: 'wx' });
    fs.renameSync(draft, file);
  } finally { fs.rmSync(draft, { force: true }); }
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
  const turnFolder = agent.turnFiles && fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-agent-turn-'));
  for (const [name, text] of Object.entries(agent.turnFiles?.({ servers }) ?? {})) writePrivately(path.join(turnFolder, name), text);
  const connection = Object.fromEntries(servers.flatMap(({ env }) => env.map(({ name, value }) => [name, value])));
  return {
    args: agent.args({ home, servers, turnFolder }),
    servers: agent.takesServers ? servers : [],
    environment: (base) => ({ ...agentEnvironment(provider, home, base), ...connection }),
    close: () => { if (turnFolder) fs.rmSync(turnFolder, { recursive: true, force: true }); },
  };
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
  return configOptions?.find((option) => option.category === category) ?? configOptions?.find((option) => option.id === { model: 'model', thought_level: 'reasoning_effort' }[category]);
}

/** The effort a choice stands for. A default is called by its effort only in its name, as in "medium (default)". */
export function effortOfChoice({ value, name }) {
  return EFFORTS.includes(value) ? value : EFFORTS.find((effort) => value === 'default' && new RegExp(`^${effort}\\b`, 'i').test(name ?? ''));
}

/** The models of a new session, with their efforts when the CLI already tells them. */
export function agentModels(provider, session) {
  const { fixedModel } = agents[provider];
  if (fixedModel) return [fixedModel];
  const efforts = new Map(session?.models?.availableModels?.map(({ modelId, _meta }) => [modelId, _meta?.factory?.supportedReasoningEfforts]));
  return sessionChoices(sessionSelector(session?.configOptions, 'model')).map(({ value, name }) => ({ id: value, name, efforts: efforts.get(value) }));
}

/** Refuses a session with the agent's own tools, then chooses and confirms the model and the effort. */
export async function configureAgent(provider, rpc, sessionId, session, { model, effort }) {
  const { mode, settings = {}, fixedModel } = agents[provider];
  const { label } = providerRegistry[provider];
  if (mode && session?.modes?.currentModeId !== mode) throw new Error(`${label} did not start in its Codex-only mode, so the turn was not sent. Update its CLI and retry.`);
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
 * agent acted by itself.
 */
export class AgentToolCalls {
  constructor(provider, tools) {
    this.provider = provider;
    this.agent = agents[provider];
    this.tools = tools;
    this.calls = new Map();
  }

  /** Remembers what a call names. Later messages about it can leave that out. */
  announce(call) {
    const known = this.calls.get(call.toolCallId);
    if (known) return known;
    const tool = this.agent.tool(call);
    const name = tool ?? this.agent.ownName?.(call) ?? call.name ?? call.title;
    if (name === undefined) return undefined;
    const announced = { tool, name: String(name).slice(0, 200), title: call.title, input: call.rawInput ?? {}, isPermitted: false };
    this.calls.set(call.toolCallId, announced);
    return announced;
  }

  /**
   * Reads one update.
   * @returns {{name: string, input: object} | undefined} The Codex tool to show, the first time its call appears.
   * @throws When the agent runs a tool of its own.
   */
  update({ status = 'pending', ...call }) {
    const announced = this.announce(call);
    if (announced?.tool !== undefined) {
      if (announced.isShown || !this.tools.has(announced.tool)) return undefined;
      const { tool, input } = announced;
      Object.assign(announced, { isShown: true, input: undefined }); // Arguments can be large, and are needed once.
      return { name: `${PREFIX}${tool}`, input };
    }
    const isRunning = status === 'completed' || (status === 'in_progress' && !this.agent.refusesItself);
    if (!isRunning || this.agent.internal?.test(announced?.name)) return undefined;
    const { label } = providerRegistry[this.provider];
    throw new Error(`${label} used its own tool ${announced?.name ?? '(unnamed)'}, outside Codex’s approvals, so Codex Bridge stopped this turn. Check what it did before you continue.`);
  }

  /** Whether to permit a call: once, and only for the offered Codex tool it was announced with. */
  permit(call) {
    if (typeof call.toolCallId !== 'string' || !call.toolCallId) return false;
    const announced = this.announce(call);
    const requested = this.agent.tool(call);
    // A request can leave the tool out, but then it repeats the title of the call it belongs to.
    const isSameTool = requested === undefined ? call.title === announced?.title : requested === announced?.tool;
    if (!announced || announced.isPermitted || !isSameTool || !this.tools.has(announced.tool)) return false;
    announced.isPermitted = true;
    return true;
  }
}
