import { fileURLToPath } from 'node:url';

const proxyPath = fileURLToPath(new URL('./codexToolsMcpProxy.js', import.meta.url));

// Antigravity presents unqualified MCP names. Only supply the local Codex
// proxy and match permission requests against this turn's offered catalog.
export function antigravityTools(servers) {
  if (!servers.length) return new Set();
  const [server] = servers;
  if (servers.length !== 1 || server.name !== 'codex' || server.command !== process.execPath ||
      server.args.length !== 1 || server.args[0] !== proxyPath || server.env.length !== 1 ||
      server.env[0].name !== 'CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET' || !server.env[0].value) {
    throw new Error('Antigravity requires the per-turn Codex MCP proxy.');
  }
  let names;
  try { names = JSON.parse(process.env.CODEX_BRIDGE_AGY_TOOLS || '[]'); } catch {}
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(name))) {
    throw new Error('Invalid Antigravity tool catalog. Restart Codex Bridge.');
  }
  return new Set(names);
}

export function antigravityToolName(call, tools) {
  const name = call.args?.ToolName;
  if (call.name !== 'call_mcp_tool' || call.kind !== 'execute' || call.args?.ServerName !== 'codex' ||
      !tools.has(name) || call.title !== `MCP Tool ${name}`) return undefined;
  if (call.rawInput && (call.rawInput.ServerName !== 'codex' || call.rawInput.ToolName !== name)) return undefined;
  return `mcp__codex__${name}`;
}

export async function configureAntigravity(rpc, sessionId, session, options) {
  // Re-read the entire selector set after each change. Effort options can
  // change with the active model, especially when loading an older session.
  let selectors = session.configOptions;
  const get = id => selectors?.find(option => option.id === id);
  const select = async (id, value) => {
    const current = get(id);
    if (!current?.options?.some(option => option.value === value)) {
      throw new Error(`Antigravity does not offer ${id} "${value}". Check the signed-in agy account and installed version.`);
    }
    if (current.currentValue !== value) {
      const result = await rpc.request('session/set_config_option', { sessionId, configId: id, value });
      selectors = result?.configOptions;
    }
  };
  const mode = options.permission === 'plan' ? 'plan' : 'default';
  await select('mode', mode);
  await select('model', options.model);
  if (options.effort) await select('thought_level', options.effort);
  if (get('model')?.currentValue !== options.model || get('mode')?.currentValue !== mode ||
      (options.effort && get('thought_level')?.currentValue !== options.effort)) {
    throw new Error('Antigravity did not confirm the requested model, effort and permission mode. Update agy and retry.');
  }
}
