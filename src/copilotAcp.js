// GitHub Copilot through `copilot --acp`. Its own tools stay off: every action goes through Codex and its approvals.
import { selectSessionOptions } from './acpSession.js';

const PREFIX = 'codex-';

/**
 * The CLI arguments for one turn. The Codex server goes here rather than in the ACP session, because only this
 * form takes a timeout: Copilot otherwise abandons a tool after three minutes, and a command or a question can
 * take hours.
 */
export function copilotArguments(servers, timeout) {
  const mcpServers = Object.fromEntries(servers.map(({ name, command, args, env }) => [name, {
    type: 'local', command, args, env: Object.fromEntries(env.map((entry) => [entry.name, entry.value])), tools: ['*'], timeout,
  }]));
  return [
    '--acp', '--stdio', '--no-auto-update', '--disable-builtin-mcps', '--no-ask-user',
    '--no-custom-instructions', // The bridge already passes the project's instructions.
    '--available-tools=codex', // The server's name stands for all its tools, and leaves out Copilot's own.
    '--secret-env-vars=COPILOT_GITHUB_TOKEN',
    ...(servers.length ? ['--additional-mcp-config', JSON.stringify({ mcpServers })] : []),
  ];
}

/** The Codex tool a tool call names, or undefined for anything else. */
export function copilotToolName(call, tools) {
  const name = typeof call.title === 'string' && call.title.startsWith(PREFIX) ? call.title.slice(PREFIX.length) : undefined;
  return tools.has(name) ? `mcp__codex__${name}` : undefined;
}

/**
 * Whether a permission request belongs to a Codex tool call already announced, which it uses up: `calls` maps
 * each announced call to its tool. The request names the tool without its server, so its name alone proves nothing.
 */
export function takeCopilotPermission(call, calls) {
  const announced = calls.get(call.toolCallId);
  calls.delete(call.toolCallId);
  return announced !== undefined && [announced, `${PREFIX}${announced}`].includes(call.title);
}

export function configureCopilot(rpc, sessionId, session, options) {
  return selectSessionOptions(rpc, sessionId, session, [
    ['model', options.model],
    ...(options.effort ? [['reasoning_effort', options.effort]] : []),
  ], { label: 'Copilot', advice: 'Refresh its models in Codex Bridge, or check that your plan includes it.' });
}

/** The size of the conversation, which Codex compacts by. The prompt's own usage adds up every request of the turn. */
export function copilotContext(update) {
  return Number.isSafeInteger(update.used) && update.used >= 0 ? { used: update.used, size: update.size } : undefined;
}
