// Provider dispatch reuses native process/tool lifecycle while keeping CLI protocols and durable sessions separate.
import { acpAdapterPath, runClaudeTurn, compactSession, hasActiveClaudeTurns } from './claudeRunner.js';
import { fastModelForRoute, providerCommands } from './modelConfig.js';

// Failure modes: unsupported provider, missing native model, foreign session ownership,
// and a Grok fork compaction that cannot safely mutate its parent's native session.
export function providerForModel(model) {
  const provider = model.provider ?? 'claude';
  if (typeof provider !== 'string' || !Object.hasOwn(providerCommands, provider)) throw new Error(`Unsupported provider: ${provider}.`);
  return provider;
}

/** Leaves existing Claude state keys intact and isolates other providers even when native IDs coincide. */
export function providerState(state, provider) {
  if (provider === 'claude') return state;
  providerForModel({ provider });
  const key = (sid) => sid == null ? sid : `${provider}:${sid}`;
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

/** Adapts only the executable, environment and model; auth, streaming and bounded admission remain shared. */
export function nativeRuntime(config, modelCfg, serviceTier) {
  const provider = providerForModel(modelCfg);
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
      ...(provider !== 'claude' ? {
        claudePath: acpAdapterPath,
        nativeEnvironment: provider === 'antigravity'
          ? { CODEX_BRIDGE_PROVIDER: provider, CODEX_BRIDGE_AGY_PATH: config.agyPath || 'agy' }
          : { CODEX_BRIDGE_PROVIDER: provider, CODEX_BRIDGE_GROK_PATH: config.grokPath || 'grok' },
      } : {}),
    },
    modelCfg: { ...modelCfg, claudeModel: fast ? fastModel : model, speedArgs },
  };
}

export function runNativeTurn({ nativeSlots, ...args }) {
  const runtime = nativeRuntime(args.config, args.modelCfg, args.serviceTier);
  const state = providerState(args.state, runtime.config.nativeProvider);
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
