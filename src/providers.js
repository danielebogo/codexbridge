// Provider dispatch reuses native process/tool lifecycle while keeping CLI protocols and durable sessions separate.
import { acpAdapterPath, runClaudeTurn, compactSession, countActiveClaudeTurns, hasActiveClaudeTurns } from './claudeRunner.js';
import { connectionForModel, connectionProblem } from './connections.js';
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
  };
}

/** Points a named account at its own login, without ambient credentials that would bill another one. */
function accountEnvironment({ provider, configDir }) {
  if (!configDir) return {};
  const { accountVariable, accountOverrides } = providerRegistry[provider];
  return { ...Object.fromEntries(accountOverrides.map((key) => [key, undefined])), [accountVariable]: configDir };
}

/** Adapts only the executable, environment and model; auth, streaming and bounded admission remain shared. */
export function nativeRuntime(config, modelCfg, serviceTier) {
  const connection = connectionForModel(config, modelCfg);
  const problem = connectionProblem(connection);
  if (problem) throw new Error(problem);
  if (connection.method !== 'cli') throw new Error(`${connection.name} runs on its API, not on a CLI.`);
  const { provider } = connection;
  const account = accountEnvironment(connection);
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
  const runtime = nativeRuntime(args.config, args.modelCfg, args.serviceTier);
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
  return nativeSlots.run(
    () => compactSession({ ...args, ...nativeRuntime(args.config, args.modelCfg, args.serviceTier) }),
    (error) => ({ ok: false, sessionId: null, error, code: 'server_error' }),
  );
}

export const hasActiveNativeTurns = hasActiveClaudeTurns;
export const countActiveNativeTurns = countActiveClaudeTurns;
