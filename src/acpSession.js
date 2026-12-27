// What the ACP adapter needs for CLIs that must act only through Codex: the tools this turn offers and
// session settings that are confirmed before the prompt.
import { fileURLToPath } from 'node:url';

const proxyPath = fileURLToPath(new URL('./codexToolsMcpProxy.js', import.meta.url));

/** The tools Codex offered this turn, after checking that only the local Codex proxy supplies them. */
export function offeredCodexTools(servers, label) {
  if (!servers.length) return new Set();
  const [server] = servers;
  if (servers.length !== 1 || server.name !== 'codex' || server.command !== process.execPath ||
      server.args.length !== 1 || server.args[0] !== proxyPath || server.env.length !== 1 ||
      server.env[0].name !== 'CODEX_CLAUDE_BRIDGE_TOOLS_SOCKET' || !server.env[0].value) {
    throw new Error(`${label} requires the per-turn Codex MCP proxy.`);
  }
  let names;
  try { names = JSON.parse(process.env.CODEX_BRIDGE_TOOL_NAMES || '[]'); } catch {}
  if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(name))) {
    throw new Error(`Invalid ${label} tool catalog. Restart Codex Bridge.`);
  }
  return new Set(names);
}

/** The choices of a session setting, which a CLI can present in groups. */
export function sessionChoices(selector) {
  return selector?.options?.flatMap((option) => option.options ?? [option]) ?? [];
}

/**
 * Chooses session settings in order and confirms them all, so a turn never runs on another model or effort.
 * The whole set is read again after each change, because the efforts depend on the model. Returns the last one.
 */
export async function selectSessionOptions(rpc, sessionId, session, wanted, { label, advice }) {
  let selectors = session?.configOptions;
  const get = id => selectors?.find(option => option.id === id);
  for (const [id, value] of wanted) {
    const current = get(id);
    if (!sessionChoices(current).some(option => option.value === value)) {
      throw new Error(`${label} does not offer ${id} "${value}". ${advice}`);
    }
    if (current.currentValue === value) continue;
    const result = await rpc.request('session/set_config_option', { sessionId, configId: id, value });
    selectors = result?.configOptions;
  }
  if (wanted.some(([id, value]) => get(id)?.currentValue !== value)) {
    throw new Error(`${label} did not confirm the requested ${wanted.map(([id]) => id.replaceAll('_', ' ')).join(', ')}. Update its CLI and retry.`);
  }
  return selectors;
}

/**
 * Estimates the memory that parsed values keep after their message. The explicit worklist lets even deeply
 * nested arguments need no recursive walk.
 */
export function retainedToolBytes(...values) {
  const pending = values;
  let bytes = 0;
  while (pending.length) {
    const value = pending.pop();
    if (typeof value === 'string') {
      bytes += 32 + value.length * 2;
    } else if (Array.isArray(value)) {
      bytes += 128 + value.length * 32;
      for (const item of value) pending.push(item);
    } else if (value && typeof value === 'object') {
      bytes += 128;
      for (const key of Object.keys(value)) {
        bytes += 64 + key.length * 2;
        pending.push(value[key]);
      }
    }
  }
  return bytes;
}
