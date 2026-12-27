// Provider dispatch reuses native process/tool lifecycle while keeping CLI protocols and durable sessions separate.
import { acpAdapterPath, runClaudeTurn, compactSession, countActiveClaudeTurns, hasActiveClaudeTurns } from './claudeRunner.js';
import { BRIDGE_HOME } from './config.js';
import { connectionForModel, connectionProblem, usesApiKey } from './connections.js';
import { readCredential } from './credentials.js';
import { fastModelForRoute } from './modelConfig.js';
import { providerForModel, providerRegistry } from './providerRegistry.js';

export { providerForModel };

// Failure modes: unsupported provider, missing native model, foreign session ownership,
// and a Grok fork compaction that cannot safely mutate its parent's native session.
/** Leaves existing Claude state keys intact and isolates other connections even when native IDs coincide. */
export function connectionState(state, connection) {
  if (connection === 'claude') return state;
  const key = (sid) => sid == null ? sid : `${connection}:${sid}`;
  return {
    file: state.file,
    isLatestTurn: (sid, turnId) => state.isLatestTurn(key(sid), turnId),
    ownerThread: (sid) => state.ownerThread(key(sid)),
    agentMessageIds: (sid) => state.agentMessageIds(key(sid)),
    recordAgentMessageIds: (sid, ids) => state.recordAgentMessageIds(key(sid), ids),
    recordTurn: (sid, turnId, threadId, ids) => state.recordTurn(key(sid), turnId, threadId, ids),
    setContextWindow: (model, size) => state.setContextWindow(model, size),
    contextWindow: (model) => state.contextWindow(model),
    sessionSpend: (sid) => state.sessionSpend(key(sid)),
    recordSessionSpend: (sid, total) => state.recordSessionSpend(key(sid), total),
  };
}

/**
 * Points a named account at its own login or key, without ambient credentials that would bill another
 * one. Claude Code keeps the key from the commands, hooks and MCP servers it starts.
 */
function accountEnvironment(connection, credentialsDirectory) {
  const { provider, configDir } = connection;
  if (!configDir) return {};
  const { accountVariable, accountOverrides, apiKey } = providerRegistry[provider];
  const environment = { ...Object.fromEntries(accountOverrides.map((key) => [key, undefined])), [accountVariable]: configDir };
  if (!usesApiKey(connection)) return environment;
  const key = readCredential(credentialsDirectory, connection);
  if (!key) throw new Error(`${connection.name} has no API key. Add it in Codex Bridge, then try again.`);
  return { ...environment, [apiKey.variable]: key, CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' };
}

/** Adapts only the executable, environment and model; auth, streaming and bounded admission remain shared. */
export function nativeRuntime(config, modelCfg, serviceTier, { credentialsDirectory = BRIDGE_HOME } = {}) {
  const connection = connectionForModel(config, modelCfg);
  const problem = connectionProblem(connection);
  if (problem) throw new Error(problem);
  if (connection.method !== 'cli') throw new Error(`${connection.name} runs on its API, not on a CLI.`);
  const { provider } = connection;
  const account = accountEnvironment(connection, credentialsDirectory);
  const model = modelCfg.model ?? modelCfg.claudeModel;
  if (typeof model !== 'string' || !model.trim()) throw new Error(`Missing native model for ${provider} route ${modelCfg.slug}.`);
  const fastModel = fastModelForRoute(config.models, modelCfg);
  const fast = Boolean(fastModel && ['priority', 'fast'].includes(serviceTier));
  const speedArgs = [];
  if (fastModel && provider === 'claude') speedArgs.push('--settings', JSON.stringify({ fastMode: fast }));
  if (fastModel && provider === 'grok') speedArgs.push('--confirm-session-model');
  return {
    config: {
      ...config,
      nativeProvider: provider,
      nativeConnection: connection.id,
      ...(connection.configDir ? { nativeEnvironment: { ...config.nativeEnvironment, ...account } } : {}),
      ...(provider !== 'claude' ? {
        claudePath: acpAdapterPath,
        nativeEnvironment: provider === 'antigravity'
          ? { CODEX_BRIDGE_PROVIDER: provider, CODEX_BRIDGE_AGY_PATH: config.agyPath || 'agy' }
          : { CODEX_BRIDGE_PROVIDER: provider, CODEX_BRIDGE_GROK_PATH: config.grokPath || 'grok', ...account },
      } : {}),
    },
    modelCfg: { ...modelCfg, claudeModel: fast ? fastModel : model, speedArgs },
  };
}

export function runNativeTurn({ nativeSlots, ...args }) {
  let runtime;
  // An account that cannot run, such as one without its key, must tell the chat instead of dropping its request.
  try { runtime = nativeRuntime(args.config, args.modelCfg, args.serviceTier); } catch (error) { args.stream.fail(error.message); return Promise.resolve(); }
  const state = connectionState(args.state, runtime.config.nativeConnection);
  return nativeSlots.run(
    (nativeDone) => runClaudeTurn({ ...args, ...runtime, state, nativeDone }),
    (message) => args.stream.fail(message, 'server_error'),
  );
}

export function compactNativeSession({ nativeSlots, ...args }) {
  if (providerForModel(args.modelCfg) === 'grok' && args.fork) {
    return Promise.resolve({ ok: false, sessionId: null, error: 'Grok cannot compact a fork before its first message. Send a normal Grok message to create its separate session first.' });
  }
  let runtime;
  try { runtime = nativeRuntime(args.config, args.modelCfg, args.serviceTier); } catch (error) { return Promise.resolve({ ok: false, sessionId: null, error: error.message }); }
  return nativeSlots.run(
    () => compactSession({ ...args, ...runtime }),
    (error) => ({ ok: false, sessionId: null, error, code: 'server_error' }),
  );
}

export const hasActiveNativeTurns = hasActiveClaudeTurns;
export const countActiveNativeTurns = countActiveClaudeTurns;
