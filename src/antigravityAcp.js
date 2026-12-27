import { selectSessionOptions } from './acpSession.js';

// Antigravity presents unqualified MCP names, so permission requests are matched against this turn's offered tools.
export function antigravityToolName(call, tools) {
  const name = call.args?.ToolName;
  if (call.name !== 'call_mcp_tool' || call.kind !== 'execute' || call.args?.ServerName !== 'codex' ||
      !tools.has(name) || call.title !== `MCP Tool ${name}`) return undefined;
  if (call.rawInput && (call.rawInput.ServerName !== 'codex' || call.rawInput.ToolName !== name)) return undefined;
  return `mcp__codex__${name}`;
}

export function configureAntigravity(rpc, sessionId, session, options) {
  return selectSessionOptions(rpc, sessionId, session, [
    ['mode', options.permission === 'plan' ? 'plan' : 'default'],
    ['model', options.model],
    ...(options.effort ? [['thought_level', options.effort]] : []),
  ], { label: 'Antigravity', advice: 'Check the signed-in agy account and installed version.' });
}
