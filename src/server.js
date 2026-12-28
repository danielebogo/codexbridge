#!/usr/bin/env node
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Readable } from 'node:stream';
import { constants as bufferConstants } from 'node:buffer';
import { EventEmitter } from 'node:events';
import WebSocket, { WebSocketServer } from 'ws';
import { loadConfig, loadModelRoutes, BASE_PATH, BRIDGE_HOME } from './config.js';
import { providerCommands, providerLabels } from './modelConfig.js';
import { State } from './state.js';
import { parseCodexRequest, buildClaudeUserMessage, sanitizeInputForOpenAI, makeMarker, isQuestionWaitItem } from './codexInput.js';
import { ResponsesStream, usageObject, rid } from './responsesStream.js';
import { ClaudeSteer } from './claudeSteer.js';
import { claudeCapabilities } from './claudeRunner.js';
import { runNativeTurn, compactNativeSession, countActiveNativeTurns, hasActiveNativeTurns, providerForModel, connectionState } from './providers.js';
import { connectionForModel, connectionIdentity, connectionProblem, isProviderLogin, routeIdentity } from './connections.js';
import { providerRegistry } from './providerRegistry.js';
import { mergeCatalog, fallbackGptModel } from './catalog.js';
import { findCodexResults, cancelWaitingCodexTurns, cancelCodexTurns, waitingCodexTurns, waitingCodexTurnsReferencedBy } from './codexTools.js';
import { diagnostics, diagnosticsSnapshot, logLifecycle, startResourceMonitor } from './diagnostics.js';
import { validateLocalAuth, authenticatedPath, healthProof } from './localAuth.js';
import { DEFAULT_LIMITS, RequestError, readBody, decodeBody } from './requestLimits.js';
import { createDebugDumper } from './debugDumps.js';
import { ResourceBudget, webSocketResourceCeiling, webSocketTransportBytes, withResponseLease } from './resourceBudget.js';
import { reserveContinuation } from './continuationBudget.js';
import { checkoutRevision } from './revision.js';
import { NativeSlots } from './nativeSlots.js';
import { createTurnEndMonitor } from './turnEndMonitor.js';
import { providerStatus } from './providerStatus.js';
import { runApiTurn } from './chatCompletions.js';
import { readCredential } from './credentials.js';
import { isOnDemand, standDown, startedByLogin } from './onDemand.js';
import { createUsageStore } from './usageStore.js';
import { noteProviderOutcome, providerProblems } from './providerHealth.js';
import { IDLE_TIMEOUT_MS } from './chatCompletions.js';

export { decodeBody } from './requestLimits.js';


const HOP_BY_HOP = new Set([
  'host',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
  'content-length',
]);

function makeLogger(level) {
  const ts = () => new Date().toISOString();
  return {
    info: (m) => level !== 'error' && console.log(`${ts()} [bridge] ${m}`),
    error: (m) => console.error(`${ts()} [bridge] ERROR ${m}`),
    debug: (m) => level === 'debug' && console.log(`${ts()} [bridge] ${m}`),
  };
}

// Send Responses events directly, without wrapping them in SSE and parsing them back.
class WebSocketResponse extends EventEmitter {
  constructor(socket, onCompleted, send) {
    super();
    this.socket = socket;
    this.onCompleted = onCompleted;
    this.send = send;
    this.writableEnded = false;
    this.writableFinished = false;
    this.destroyed = false;
    this.onSocketClose = () => this.destroy();
    socket.on('close', this.onSocketClose);
  }

  writeHead() {}

  writeEvent(event) {
    if (this.destroyed || this.writableEnded || this.socket.readyState !== WebSocket.OPEN) return false;
    const json = JSON.stringify(event);
    if (event.type === 'response.completed') this.onCompleted?.(event.response); // Save context before the client can send its next delta.
    return this.send(this.socket, json, false);
  }

  destroy() {
    if (this.destroyed || this.writableEnded) return;
    this.destroyed = true;
    this.socket.off('close', this.onSocketClose);
    this.emit('close'); // Stop this response without closing the shared WebSocket.
  }

  end() {
    if (this.writableEnded) return;
    this.writableEnded = true;
    this.writableFinished = true;
    this.socket.off('close', this.onSocketClose);
    this.emit('close');
  }
}

/** The Codex chat a request belongs to; Claude and GPT routes must agree so cancellation hits exactly one thread. */
export function requestThreadId(headers, body) {
  return String(headers?.['thread-id'] || headers?.['session-id'] || body?.prompt_cache_key || '') || null;
}

function byteLength(data) {
  if (typeof data === 'string') return Buffer.byteLength(data);
  return data?.length ?? 0;
}

/** Codex agent turns always offer tools, in `tools` or (responses-lite) an `additional_tools` item. */
export function carriesAgentTools(body) {
  if (Array.isArray(body?.tools) && body.tools.length > 0) return true;
  return Array.isArray(body?.input) && body.input.some((item) => item?.type === 'additional_tools');
}

// A real Codex agent turn (vs. a housekeeping call like title generation).
// Tools arrive either in `tools` or, in Codex's "responses-lite" shape, as an
// `additional_tools` input item; agent turns also always carry <environment_context>.
export function isAgentTurn(body) {
  if (Array.isArray(body.tools) && body.tools.length > 0) return true;
  const input = Array.isArray(body.input) ? body.input : [];
  return input.some(
    (i) =>
      i?.type === 'additional_tools' ||
      i?.type === 'compaction_trigger' ||
      (i?.type === 'message' &&
        Array.isArray(i.content) &&
        i.content.some((c) => typeof c?.text === 'string' && c.text.includes('<environment_context>'))),
  );
}

export function createBridge(initialConfig, state = new State(), runtime = null) {
  let config = initialConfig ?? loadConfig();
  const auth = validateLocalAuth(config.localAuth);
  const limits = { ...DEFAULT_LIMITS, ...config.limits };
  for (const [name, value] of Object.entries(limits)) {
    if (['maxBodyBytes', 'maxDecodedBytes', 'maxWebSocketPayloadBytes', 'maxWebSocketQueueBytes', 'maxWebSockets'].includes(name) && value == null) continue;
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Bridge limit ${name} must be a positive safe integer.`);
  }
  if (limits.toolWaitTimeoutMs > DEFAULT_LIMITS.toolWaitTimeoutMs) throw new Error('Bridge limit toolWaitTimeoutMs cannot exceed 24 hours.');
  const nativeSlots = new NativeSlots(limits.maxNativeProcesses);
  const watchTurnEnd = config.monitorCodexTurnEnd === false ? undefined : createTurnEndMonitor();
  const resources = new ResourceBudget(limits.maxBufferedBytes, { onPressure: (bytes) => {
    for (const client of contextLeases.keys()) {
      if (bytes <= resources.capacity - resources.used) break;
      dropContext(client); // Optional replay caches must not block new work permanently.
    }
  } });
  const payloadCeiling = webSocketResourceCeiling(resources.capacity, limits.maxWebSocketPayloadBytes);
  const contextLeases = new Map();
  const pausedSources = new WeakMap();
  const sendCleanups = new WeakMap();
  const continuationCredits = new Set();
  const log = makeLogger(config.logLevel);
  // Beside the bridge state, so a bridge with its own state keeps its own usage record.
  const usage = createUsageStore(path.dirname(state.file), { log });
  const debugDump = config.debugDumpDir ? createDebugDumper(config.debugDumpDir) : null;
  const claudeSlugs = new Map(config.models.map((m) => [m.slug, m]));
  const routeIdentities = new Map(config.models.map((model) => [model.slug, routeIdentity(config, model)]));
  let modelSnapshot = JSON.stringify({ models: config.models, ...Object.fromEntries(Object.values(providerCommands).map((command) => [`${command}Path`, config[`${command}Path`]])), connections: config.connections });
  let warnedInvalidModels = false;
  function refreshModels() {
    if (initialConfig) return; // An explicitly supplied embedded/test configuration stays owned by its caller.
    try {
      const routes = loadModelRoutes();
      const { models } = routes;
      const snapshot = JSON.stringify(routes);
      warnedInvalidModels = false;
      if (snapshot === modelSnapshot) return;
      const known = config.connections ?? [];
      for (const connection of routes.connections) {
        const previous = known.find(({ id }) => id === connection.id);
        if (previous && connectionIdentity(previous) !== connectionIdentity(connection)) throw new Error('A live connection cannot change account or endpoint. Use a new connection.');
      }
      for (const model of models) {
        const previous = routeIdentities.get(model.slug);
        if (previous && previous !== routeIdentity(routes, model)) throw new Error('A live model slug cannot change provider or connection. Use a new slug.');
      }
      for (const model of models) {
        claudeSlugs.set(model.slug, model); // Retain removed routes so an existing chat or waiting tool result still reaches Claude.
        routeIdentities.set(model.slug, routeIdentity(routes, model));
      }
      // A deleted connection keeps refusing its old chats, so they never reach another account or OpenAI.
      // A provider's own login is different: leaving the list means it is in normal use again.
      const deleted = known.filter((old) => !isProviderLogin(old) && !routes.connections.some(({ id }) => id === old.id)).map((connection) => ({ ...connection, removed: true }));
      config = { ...config, ...routes, connections: [...routes.connections, ...deleted] }; // Existing native turns keep the configuration object and model they were admitted with.
      modelSnapshot = snapshot;
      log.info(`model catalog reloaded: ${models.map((model) => model.slug).join(', ')}`);
    } catch {
      if (!warnedInvalidModels) log.error('invalid model configuration; keeping the last valid model catalog'); // A partial or malformed JSON edit must not reroute Claude chats to GPT or flood the log.
      warnedInvalidModels = true;
    }
  }
  const isClaude = (model) => claudeSlugs.has(model);
  const lastClaudeResponses = new WeakMap(); // Responses with store=false live only on their socket, never in the on-disk session index.
  const claudeSteer = new ClaudeSteer();
  const activeWebSocketTurns = new Set(); // A slot stays reserved while a waiting native turn is stopped and replaced.
  const pendingWebSocketReplacements = new Set();

  function previousResponseError(id) {
    return { type: 'invalid_request_error', code: 'previous_response_not_found', message: `Previous response with id '${id}' not found.`, param: 'previous_response_id' };
  }

  // A GPT or API-model agent turn that continues a chat whose Claude process still waits for Codex
  // tool results means the chat moved on to that model (for example Stop, then a GPT message):
  // those results can never reach Claude. The request must carry that turn's own pending call or marker, so prewarm frames,
  // housekeeping, other threads (side chats, sub-agents) and auxiliary GPT calls that only share the
  // thread ID leave the waiting tool alone. GPT traffic never waits for Claude to exit.
  function cancelAfterModelSwitch(threadId, body, route, reason = 'gpt-switch') {
    if (!threadId || !body || body.generate === false || !carriesAgentTools(body)) return; // Stricter than isAgentTurn: a summary of the history with <environment_context> but no tools is housekeeping.
    claudeSteer.retireForGpt(threadId, body.input); // An auxiliary GPT call can reuse the thread ID without this chat's history.
    const pending = waitingCodexTurns(threadId); // Usually empty: skip scanning the GPT request's history.
    if (!pending.length) return;
    const turns = waitingCodexTurnsReferencedBy(body.input, threadId);
    if (!turns.length) {
      logLifecycle(log, 'model-switch-kept-waiting', { thread: threadId, model: body.model, route, waitingTurns: pending.map((turn) => turn.id).join(',') }); // Visible if a rollback or edit leaves a Claude turn waiting.
      return;
    }
    claudeSteer.clear(threadId); // The input explicitly referenced this chat's waiting Claude process.
    logLifecycle(log, 'model-switch', { thread: threadId, model: body.model, route, cancelling: turns.map((turn) => turn.id).join(',') });
    cancelCodexTurns(turns, reason).catch((error) => log.error(`stopping waiting Claude turns after a model switch failed: ${error.message}`));
  }

  function forwardHeaders(req, { bodyRewritten }) {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const key = k.toLowerCase();
      if (HOP_BY_HOP.has(key)) continue;
      if (key === 'accept-encoding') continue; // fetch negotiates and decodes itself
      if (bodyRewritten && key === 'content-encoding') continue;
      headers[key] = v;
    }
    if (bodyRewritten) headers['content-type'] = 'application/json';
    return headers;
  }

  async function passthrough(req, res, subpath, query, body, { bodyRewritten = false } = {}) {
    const url = `${config.upstream}${subpath}${query}`;
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    let upstream;
    try {
      upstream = await fetch(url, {
        method: req.method,
        headers: forwardHeaders(req, { bodyRewritten }),
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : body,
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) return;
      log.error(`upstream ${subpath} failed: ${err.message}`);
      if (!res.headersSent) {
        res.writeHead(502, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `bridge could not reach OpenAI: ${err.message}` } }));
      }
      return;
    }
    const headers = {};
    upstream.headers.forEach((v, k) => {
      if (HOP_BY_HOP.has(k) || k === 'content-encoding') return;
      headers[k] = v;
    });
    res.writeHead(upstream.status, headers);
    if (!upstream.body) return res.end();
    Readable.fromWeb(upstream.body)
      .on('error', () => res.destroy())
      .pipe(res);
  }

  async function handleModels(req, res, subpath, query) {
    // An older client receives a different GPT list; sharing its fallback made GPT-6
    // disappear in the desktop picker during outages. Hash account context, never credentials.
    const cacheKey = crypto.createHash('sha256').update(JSON.stringify([
      config.upstream, query, req.headers['chatgpt-account-id'] || req.headers.authorization || null,
    ])).digest('hex');
    let upstreamModels = null;
    let etag = null;
    try {
      const r = await fetch(`${config.upstream}${subpath}${query}`, {
        headers: forwardHeaders(req, { bodyRewritten: false }),
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) {
        const json = await r.json();
        if (!Array.isArray(json.models)) throw new Error('model catalog response has no model list');
        upstreamModels = json.models;
        etag = r.headers.get('etag');
        state.setUpstreamModels(upstreamModels, cacheKey);
      } else {
        log.error(`model catalog upstream returned ${r.status}`);
      }
    } catch (err) {
      log.error(`model catalog fetch failed: ${err.message}`);
    }
    if (!upstreamModels) upstreamModels = state.upstreamCatalog(cacheKey);
    if (!upstreamModels) {
      // A successful Claude-only response would replace Codex's full list with an incomplete one.
      res.writeHead(503, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Model catalog unavailable; no cached catalog for this client.', type: 'server_error' } }));
    }
    const models = mergeCatalog(config, state, upstreamModels);
    const headers = { 'content-type': 'application/json' };
    if (etag) {
      const extra = JSON.stringify([config.models, config.hiddenModels, state.data.contextWindows]);
      headers.etag = `"ccb-${crypto.createHash('sha1').update(etag + extra).digest('hex').slice(0, 16)}"`;
    }
    res.writeHead(200, headers);
    res.end(JSON.stringify({ models }));
  }

  function requestResources(headers) {
    const threadId = requestThreadId(headers);
    const entries = [...continuationCredits];
    const entry = entries.find((item) => threadId && item.threadId === threadId)
      || (!threadId && entries.find((item) => !item.threadId || waitingCodexTurns(item.threadId).length));
    // This lends memory only. Provider/session/tool-result ownership is still
    // checked from the parsed request before any native turn can be resumed.
    return entry?.credit?.budget || resources;
  }

  function codexTurnId(headers, body) {
    return headers['turn-id'] || headers['x-codex-turn-id'] || body.client_metadata?.turn_id;
  }

  function inspectSteer(headers, body, threadId, provider, isCompaction) {
    if (provider !== 'claude' || isCompaction) return null;
    return claudeSteer.inspect(threadId, codexTurnId(headers, body), body.model, body.input);
  }

  /** Runs a turn on an API connection. Codex keeps the history and runs the tools, so nothing waits here between turns. */
  async function handleApiResponses(res, body, modelCfg, connection) {
    const stream = new ResponsesStream(res, { model: body.model, onUsage: countUsage(modelCfg, connection) });
    stream.begin();
    let apiKey;
    try { apiKey = readCredential(BRIDGE_HOME, connection); } catch (error) { stream.fail(error.message); return; }
    if (!apiKey) {
      stream.fail(`${connection.name} has no API key. Add it in Codex Bridge, then try again.`);
      return;
    }
    // A key that cannot be read now proves nothing, so the outcome counts.
    const isCurrentKey = () => { try { return readCredential(BRIDGE_HOME, connection) === apiKey; } catch { return true; } };
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableFinished) controller.abort(); });
    await runApiTurn({ body, stream, connection, apiKey, model: modelCfg.model, efforts: modelCfg.reasoningEfforts ?? [], signal: controller.signal, keepAliveMs: config.keepAliveSeconds * 1000, onProblem: (kind) => noteProviderOutcome(connection.id, kind, { isCurrent: isCurrentKey }) });
    stream.end(); // A turn Codex cancelled ends here without a reply, and counts as incomplete.
  }

  /** Whether a connection is still configured and not removed, so that its problems are worth reporting. */
  const isCurrentConnection = (id) => (config.connections ?? []).some((connection) => connection.id === id && !connection.removed);

  /** The resource snapshot with the limits in force and the providers' latest problems. */
  function currentDiagnostics() {
    const { maxConcurrentRequests, maxNativeProcesses, maxBufferedBytes, maxWebSockets, maxWebSocketQueueMessages, bodyTimeoutMs, toolWaitTimeoutMs } = limits;
    return diagnosticsSnapshot({
      state,
      limits: { maxConcurrentRequests, maxNativeProcesses, maxBufferedBytes: resources.capacity ?? maxBufferedBytes, maxWebSockets, maxWebSocketQueueMessages, bodyTimeoutMs, toolWaitTimeoutMs, apiIdleTimeoutMs: IDLE_TIMEOUT_MS, keepAliveSeconds: config.keepAliveSeconds },
      providers: providerProblems(isCurrentConnection),
    });
  }

  /** Counts how a response on a route ended, for the Usage page. */
  function countUsage(model, connection) {
    return (outcome, consumed) => usage.record({ model, connection, outcome, consumed });
  }

  async function handleClaudeResponses(req, res, { body, modelCfg, lease, slot }) {
    if (body.previous_response_id) { // HTTP has no connection cache; require replay rather than silently losing earlier context.
      res.writeHead(400, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: previousResponseError(body.previous_response_id) }));
      return;
    }
    const connection = connectionForModel(config, modelCfg);
    const problem = connectionProblem(connection);
    if (problem) {
      const stream = new ResponsesStream(res, { model: body.model });
      stream.begin();
      stream.fail(problem);
      return;
    }
    if (connection.method !== 'cli') {
      cancelAfterModelSwitch(requestThreadId(req.headers, body), body, 'api', 'model-switch');
      return handleApiResponses(res, body, modelCfg, connection);
    }
    const { provider } = connection;
    const { nativeFork } = providerRegistry[provider];
    const nativeState = connectionState(state, connection.id);
    const isLatest = (sid, turnId) => nativeState.isLatestTurn(sid, turnId);
    const parse = (ownsMarker = isLatest, resumeAfter = null) => parseCodexRequest(body, ownsMarker, (sid) => nativeState.agentMessageIds(sid), { provider, connection: connection.id, resumeAfter });
    let parsed = parse();
    // Log request structure, never prompt text or credentials, when tracing missing side-chat context.
    log.debug(`${provider} request shape ${JSON.stringify({ keys: Object.keys(body), inputCount: Array.isArray(body.input) ? body.input.length : 0, sandboxMode: parsed.sandboxMode, hasCwd: Boolean(parsed.cwd), hasResume: Boolean(parsed.resume) })}`);
    // Side chats / forked threads start from the parent's history: give them their own
    // fork of the parent's Claude session instead of taking over the parent's session.
    const threadId = requestThreadId(req.headers, body);
    const owner = parsed.marker ? nativeState.ownerThread(parsed.marker.sid) : null;
    const differentSessionOwner = Boolean(owner && threadId && owner !== threadId); // Compaction also uses inherited markers that are no longer the parent's latest turn.
    if (!nativeFork && differentSessionOwner && !parsed.hasCompactionTrigger) parsed = parse(() => false); // These have no fork operation: replay this fork into a new native session without mutating its parent.
    parsed.threadId = threadId;
    const turnId = codexTurnId(req.headers, body);
    parsed.codexTurnId = typeof turnId === 'string' ? turnId : crypto.randomUUID();
    parsed.fork = nativeFork && Boolean(parsed.resume && differentSessionOwner);
    const stream = new ResponsesStream(res, { model: body.model, onUsage: countUsage(modelCfg, connection) });

    // Codex ran tools a waiting Claude turn asked for: that same Claude process continues in this response.
    const results = findCodexResults(body.input, threadId, connection.id);
    if (results && !parsed.hasCompactionTrigger) { // A compact request may contain the just-finished tool result; resuming normal work here gives Codex zero compaction items.
      stream.begin();
      results.turn.resume(stream, results, turnId);
      return;
    }
    const steerInfo = inspectSteer(req.headers, body, threadId, provider, parsed.hasCompactionTrigger);
    const steerAttempt = steerInfo ? claudeSteer.claim(steerInfo, res, slot) : null;
    if (!steerAttempt) claudeSteer.clear(threadId);
    let credit;
    let entry;
    try {
      await cancelWaitingCodexTurns(threadId, parsed.hasCompactionTrigger ? 'compaction' : 'new-request');
      await steerAttempt?.previous;
      if (res.destroyed || (steerAttempt && !steerAttempt.start())) {
        if (!res.destroyed) res.destroy();
        return;
      }
      const resumeAfter = steerAttempt?.resumeAfter(body.input);
      if (resumeAfter) {
        // If Codex kept the prior response, its newer marker covers more of the saved session.
        const latest = parse();
        parsed = latest.resume?.sid === resumeAfter.sid && latest.resume.index > resumeAfter.index
          ? latest
          : parse(isLatest, resumeAfter);
        Object.assign(parsed, { threadId, codexTurnId: turnId, fork: false });
      }

      credit = !parsed.hasCompactionTrigger && Array.isArray(body.tools) && body.tools.length
        ? reserveContinuation(resources, Math.ceil(lease.bytes() * 1.25) + 64 * 1024)
        : null;
      entry = credit && { threadId, credit };
      if (entry) continuationCredits.add(entry);
      stream.begin();
      if (parsed.hasCompactionTrigger) {
        // Codex wants to compact a Claude thread: compact the Claude session instead.
        const sid = parsed.marker?.sid;
        if (provider !== 'claude' && !sid) {
          const label = providerLabels[provider];
          stream.fail(`Send a normal ${label} message before compacting this conversation; no ${label} session has received its history yet.`);
          return;
        }
        let newSid = sid;
        if (sid) {
          stream.reasoning(`**Compacting ${provider === 'grok' ? 'Grok Build' : providerLabels[provider]} context**`);
          const keep = setInterval(() => stream.keepAlive(), config.keepAliveSeconds * 1000);
          const toolOutputs = (body.input || []).slice((parsed.marker?.index ?? -1) + 1).filter((item) => !isQuestionWaitItem(item) && ['function_call_output', 'custom_tool_call_output'].includes(item?.type)); // These results may not have reached the stopped native turn; retain them even when retrying a failed compact.
          const r = await compactNativeSession({ config, nativeSlots, sid, cwd: parsed.cwd, log, threadId, modelCfg, serviceTier: body.service_tier, toolOutputs, fork: differentSessionOwner })
            .finally(() => clearInterval(keep));
          if (!r.ok) {
            stream.fail(r.error, r.code); // A failed compaction must not replace Codex's history or claim the parent's session.
            return;
          }
          newSid = r.sessionId;
        }
        const turnId = rid('t');
        stream.compaction(newSid ? makeMarker(newSid, turnId, provider, connection.id) : 'ccb:v1:none:none');
        if (newSid) nativeState.recordTurn(newSid, turnId, parsed.threadId, nativeState.agentMessageIds(sid)); // Compaction does not deliver new messages, and a fork inherits only IDs already received by its parent.
        stream.complete(usageObject());
        return;
      }

      const userMessage = buildClaudeUserMessage(parsed, { newSession: !parsed.resume });
      if (config.debugDumpDir) dump('claude-prompt', { parsed: { ...parsed, images: parsed.images.length }, userMessage });
      await runNativeTurn({
        config,
        nativeSlots,
        resources,
        watchTurnEnd,
        state,
        stream,
        parsed,
        modelCfg,
        effort: body.reasoning?.effort,
        serviceTier: body.service_tier,
        userMessage,
        log,
        req,
        codexTools: body.tools,
        steerAttempt,
        replayWithoutResume: () => Object.assign(parse(() => false), { threadId, codexTurnId: parsed.codexTurnId, fork: false }),
      });
    } finally {
      steerAttempt?.finish();
      if (entry) continuationCredits.delete(entry);
      credit?.close();
    }
  }

  function dump(kind, obj) {
    try {
      debugDump?.(kind, obj);
    } catch (error) {
      log.error(`debug metadata dump failed: ${error.message}`);
    }
  }

  function localOnly(req) {
    const addr = req.socket.remoteAddress || '';
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(addr)) return 'not loopback';
    if (req.headers.origin) return 'browser origin';
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) return 'bad host';
    return null;
  }

  function rejectWebSocket(socket, status = '426 Upgrade Required', message = '') {
    const body = message ? JSON.stringify({ error: { message } }) : '';
    const headers = message ? 'Content-Type: application/json\r\n' : '';
    socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n${headers}Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  }

  function dropContext(client) {
    contextLeases.get(client)?.release();
    contextLeases.delete(client);
    lastClaudeResponses.delete(client);
    diagnostics.setContextBytes(client, 0);
  }

  // Prepending history to a JSON array reuses its brackets and adds one comma
  // only when there are items on both sides.
  function replayPrefixBytes(previous, appendedCount) {
    if (!previous?.input.length) return 0;
    return previous.bytes - 2 + (appendedCount ? 1 : 0);
  }

  function watchClientWebSocket(client) {
    client.once('close', () => dropContext(client));
    diagnostics.trackSocket(client, 'client', log);
    client.on('error', (error) => {
      log.error(`client websocket failed: ${error.message}`);
      client.terminate(); // A malformed client frame emits an error; close that client rather than crashing every chat in the bridge.
    });
  }

  function closeWebSocket(socket, code, reason) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.close(code, reason);
    // A source paused for a pending send must still read the close handshake.
    socket.resume();
    const timer = setTimeout(() => socket.terminate(), 1000);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
  }

  function closeOverloadedSocket(socket) {
    closeWebSocket(socket, 1009, 'WebSocket buffer limit exceeded');
  }

  // Loopback replies do not need another deflate pass. Upstream sends still
  // use negotiated compression, including frames held during the handshake.
  function sendWebSocket(socket, data, binary, {
    reservation = null, source = null, budget = resources, compress = false, pendingBytes, onSent,
  } = {}) {
    if (socket.readyState !== WebSocket.OPEN) { reservation?.release(); return false; }
    const bytes = byteLength(data);
    if (limits.maxWebSocketQueueBytes != null && socket.bufferedAmount + bytes > limits.maxWebSocketQueueBytes) {
      reservation?.release(); closeOverloadedSocket(socket); return false;
    }
    let lease = reservation;
    try { lease ??= budget.acquire(bytes); }
    catch {
      closeWebSocket(socket, 1013, 'Bridge buffering capacity reached; retry later');
      if (source) closeWebSocket(source, 1013, 'Bridge buffering capacity reached; retry later');
      return false;
    }
    if (source) { pausedSources.set(source, (pausedSources.get(source) || 0) + 1); source.pause(); }
    let pending = sendCleanups.get(socket);
    if (!pending) {
      pending = new Set(); sendCleanups.set(socket, pending);
      socket.once('close', () => { for (const release of [...pending]) release(); sendCleanups.delete(socket); });
    }
    let released = false;
    const release = (error) => {
      if (released) return;
      released = true; lease.release(); pending.delete(release);
      if (socket.readyState === WebSocket.OPEN) {
        if (error) {
          // A failed callback need not be followed by a transport close.
          // Never leave the remaining handshake queue waiting on this write.
          socket.terminate();
        } else {
          diagnostics.sampleSocket(socket);
          onSent?.();
        }
      }
      if (source) {
        const remaining = (pausedSources.get(source) || 1) - 1;
        pausedSources.set(source, remaining);
        if (!remaining && source.readyState === WebSocket.OPEN) source.resume();
      }
    };
    pending.add(release);
    try { socket.send(data, { binary, compress }, release); }
    catch (error) { release(error); return false; }
    diagnostics.sampleSocket(socket, pendingBytes);
    return true;
  }

  function routeWebSocketMessage(req, client, data, isBinary, forwardGpt) {
    refreshModels();
    let lease;
    let retained = false;
    try {
      lease = requestResources(req.headers).acquire(byteLength(data) * 3); // Buffer plus estimated decoded text/JSON working set.
      let body;
      try { body = isBinary ? null : JSON.parse(data.toString()); } catch { body = null; }
      const modelCfg = claudeSlugs.get(body?.model);
      let previous;
      const delta = body?.input || [];
      if (body?.previous_response_id && (modelCfg || body.previous_response_id.startsWith('resp_ccb_'))) {
        previous = lastClaudeResponses.get(client);
        if (previous?.id !== body.previous_response_id) { // Reconnects or GPT-owned parents need the client to replay its full context.
          sendWebSocket(client, JSON.stringify({ type: 'error', status: 400, error: previousResponseError(body.previous_response_id) }), false);
          return;
        }
        lease.grow(previous.bytes * 3);
        delete body.previous_response_id;
        if (modelCfg) {
          // Native turns consume the object directly. Measure only the new part
          // of the request, using the exact size of the cached prefix.
          body.input = Array.isArray(delta) ? delta : [...delta];
          const bytes = byteLength(JSON.stringify(body)) + replayPrefixBytes(previous, body.input.length);
          if (bytes > payloadCeiling) return closeOverloadedSocket(client);
        }
        body.input = [...previous.input, ...delta];
        if (!modelCfg) {
          data = JSON.stringify(body); // GPT switches need the whole history in place of the bridge ID.
          if (byteLength(data) > payloadCeiling) return closeOverloadedSocket(client);
        }
      }
      const metadata = body?.client_metadata || {};
      const frameHeaders = { ...req.headers, 'thread-id': metadata.thread_id || req.headers['thread-id'] };
      if (!modelCfg) {
        cancelAfterModelSwitch(requestThreadId(frameHeaders, body), body, 'websocket');
        // GPT frame. Strip bridge-minted items first, exactly like the HTTP path in
        // handle() does. Bug fixed 2026-09-24: this path used to forward frames
        // untouched, so a GPT side chat forked from an Opus thread that Claude had
        // compacted sent our `cmp_ccb_…` compaction marker to OpenAI, which failed
        // with "The encrypted content for item cmp_ccb_… could not be verified".
        // Clean frames (the normal case) are still forwarded byte-for-byte.
        if (Array.isArray(body?.input)) {
          const s = sanitizeInputForOpenAI(body.input);
          if (s.changed) {
            body.input = s.input;
            return forwardGpt(JSON.stringify(body), false, body.model);
          }
        }
        return forwardGpt(data, isBinary, body?.model);
      }
      const threadId = requestThreadId(frameHeaders, body);
      let admission = null;
      const generation = {};
      const onCompleted = (response) => {
        if (admission?.generation === generation) admission.turn = waitingCodexTurnsReferencedBy(response.output, threadId)[0] ?? null;
        dropContext(client);
        if (client.readyState !== WebSocket.OPEN) return;
        // The request lease already covers temporary tools, instructions and metadata.
        // Only the replay array lives beyond this turn, including its JSON delimiters.
        const appended = [...delta, ...response.output];
        let contextBytes;
        try {
          contextBytes = byteLength(JSON.stringify(appended)) + replayPrefixBytes(previous, appended.length);
        } catch (error) {
          if (!(error instanceof RangeError)) throw error;
          log.debug('Replay exceeds JSON serialization limits; the client must resend its history.');
          return;
        }
        if (contextBytes > payloadCeiling) return;
        try { contextLeases.set(client, resources.acquire(contextBytes * 2)); } catch { return; }
        const input = previous ? previous.input.concat(appended) : appended;
        lastClaudeResponses.set(client, { id: response.id, bytes: contextBytes, input });
        diagnostics.setContextBytes(client, contextBytes); // Bounded cache; an oversized history requires client replay.
      };
      if (body.generate === false) {
        const stream = new ResponsesStream(new WebSocketResponse(client, onCompleted, (socket, data, binary) => sendWebSocket(socket, data, binary, { budget: lease.budget })), { model: body.model });
        stream.begin();
        stream.complete(usageObject());
        return;
      }
      if (!isAgentTurn(body)) {
        body.model = fallbackGptModel(config, state);
        if (body.reasoning?.effort && !['low', 'medium', 'high'].includes(body.reasoning.effort)) body.reasoning.effort = 'medium';
        if (Array.isArray(body.input)) body.input = sanitizeInputForOpenAI(body.input).input;
        return forwardGpt(JSON.stringify(body), false, body.model);
      }
      const turnReq = {
        headers: {
          ...frameHeaders,
          'turn-id': metadata.turn_id || req.headers['turn-id'],
        },
      };
      const hasCompactionTrigger = Array.isArray(body.input) && body.input.some((item) => item?.type === 'compaction_trigger');
      const isContinuation = !hasCompactionTrigger && findCodexResults(body.input, threadId, connectionForModel(config, modelCfg).id);
      const rejectCapacity = () => {
        sendWebSocket(client, JSON.stringify({ type: 'error', status: 503, error: { message: 'Bridge Claude turn capacity reached; retry after another turn completes.' } }), false);
      };
      const turnFailed = (error) => {
        if (error instanceof RequestError && error.status === 503) return closeWebSocket(client, 1013, 'Bridge buffering capacity reached; retry later');
        log.error(`Claude websocket turn crashed: ${error.stack || error}`);
        if (client.readyState === WebSocket.OPEN) client.close(1011, 'Claude turn failed');
      };
      function startTurn() {
        let finished;
        if (admission) {
          admission.generation = generation;
          admission.turn = null;
          admission.settled = false;
          admission.finished = new Promise((resolve) => { finished = resolve; });
        }
        const response = new WebSocketResponse(client, onCompleted, (socket, data, binary) => sendWebSocket(socket, data, binary, { budget: lease.budget }));
        retained = true;
        withResponseLease(response, lease, () => handleClaudeResponses(turnReq, response, { body, modelCfg, lease, slot: admission })).catch(turnFailed).finally(() => {
          finished?.();
          if (admission?.generation !== generation) return;
          admission.settled = true;
          if (!admission.replacing) activeWebSocketTurns.delete(admission);
        });
      }
      if (isContinuation) return startTurn();
      if (pendingWebSocketReplacements.has(threadId)) return rejectCapacity();
      const steer = inspectSteer(turnReq.headers, body, threadId, providerForModel(modelCfg), hasCompactionTrigger)?.replaces;
      const steerSlot = steer?.pending?.slot ?? steer?.active?.slot;
      if (steerSlot && activeWebSocketTurns.has(steerSlot)) {
        admission = steerSlot;
        return startTurn(); // Keep the original slot reserved across same-turn replacements.
      }
      if (activeWebSocketTurns.size >= limits.maxConcurrentRequests) {
        const waiting = new Set(waitingCodexTurns(threadId));
        admission = [...activeWebSocketTurns].find((slot) => slot.threadId === threadId && !slot.replacing && waiting.has(slot.turn));
        if (!admission) return rejectCapacity();
        admission.replacing = true;
        pendingWebSocketReplacements.add(threadId);
        retained = true;
        cancelCodexTurns([admission.turn], hasCompactionTrigger ? 'compaction' : 'new-request')
          .then(() => admission.finished) // Child exit precedes the original handler's cleanup; keep its slot through both.
          .then(() => {
            if (client.readyState !== WebSocket.OPEN) { activeWebSocketTurns.delete(admission); lease.release(); return; }
            admission.replacing = false;
            startTurn();
          })
          .catch((error) => {
            admission.replacing = false;
            if (admission.settled) activeWebSocketTurns.delete(admission);
            lease.release();
            turnFailed(error);
          })
          .finally(() => pendingWebSocketReplacements.delete(threadId));
        return;
      }
      admission = { threadId, turn: null, replacing: false };
      activeWebSocketTurns.add(admission);
      startTurn();
    } catch (error) {
      if (error instanceof RequestError && error.status === 503) closeWebSocket(client, 1013, 'Bridge buffering capacity reached; retry later');
      else { log.error(`WebSocket routing failed: ${error.message}`); client.close(1011, 'Bridge routing failed'); }
    } finally { if (!retained) lease?.release(); }
  }

  // Failure modes: resource pressure before construction, failed/stalled upgrades,
  // and client disconnects. Keep the base lease until the actual transport closes.
  function openUpstreamWebSocket(target, headers) {
    const lease = resources.acquire(webSocketTransportBytes);
    let transportAssigned = false;
    try {
      const upstream = new WebSocket(target, {
        headers, maxPayload: payloadCeiling, handshakeTimeout: 15000,
        perMessageDeflate: { zlibDeflateOptions: { level: 1 } },
        finishRequest(request) {
          request.once('socket', (transport) => {
            transportAssigned = true;
            transport.once('close', () => lease.release());
          });
          request.end();
        },
      });
      upstream.once('close', () => {
        if (!transportAssigned) lease.release();
      });
      return upstream;
    } catch (error) {
      lease.release();
      throw error;
    }
  }

  let webSockets = 0;
  function proxyWebSocket(req, socket, head) {
    socket.on('error', (error) => {
      log.error(`websocket connection failed: ${error.message}`);
      socket.destroy(); // A client can disconnect during a rejected upgrade; the October 2 EPIPE otherwise killed the whole bridge.
    });
    const denied = localOnly(req);
    if (denied) return rejectWebSocket(socket, '403 Forbidden');
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = authenticatedPath(url.pathname, auth.token);
    if (pathname === null) return rejectWebSocket(socket, '401 Unauthorized');
    if (pathname !== `${BASE_PATH}/responses`) return rejectWebSocket(socket, '404 Not Found');
    refreshModels();
    if (limits.maxWebSockets != null && webSockets >= limits.maxWebSockets) {
      return rejectWebSocket(socket, '503 Service Unavailable', 'Bridge connection capacity reached; retry after a connection closes or adjust limits.maxWebSockets.');
    }
    let transportLease;
    // Idle transports have no validated tool result and cannot borrow continuation credit.
    try { transportLease = resources.acquire(webSocketTransportBytes); }
    catch (error) { return rejectWebSocket(socket, '503 Service Unavailable', error.message); }
    webSockets++;
    socket.once('close', () => { webSockets--; transportLease.release(); });

    // Some Codex clients omit the model hint, even in current prewarm requests.
    // Accept the socket and route its frames by model instead of making those
    // clients repeatedly fail the upgrade and retry over HTTP.
    const model = String(req.headers['x-codex-routing-hint'] || '').match(/(?:^|;)\s*model=([\w.-]+)/)?.[1];
    if (!model || isClaude(model)) {
      // A fresh side chat can start with Claude, or omit the hint entirely.
      // Open GPT lazily if a frame on this socket needs it.
      const wss = new WebSocketServer({ noServer: true, perMessageDeflate: true, maxPayload: payloadCeiling });
      wss.handleUpgrade(req, socket, head, (client) => {
        watchClientWebSocket(client);
        log.info(`local routed websocket model=${model || 'unhinted'}`);
        let upstream;
        const pendingGpt = [];
        let pendingBytes = 0;
        function discardPending() {
          for (const queued of pendingGpt.splice(0)) queued.lease.release();
          pendingBytes = 0;
        }
        // Avoid allocating every masked/compressed frame at once after a slow
        // upgrade. The sender holds the source paused across successive writes.
        function drainPending() {
          if (client.readyState !== WebSocket.OPEN || upstream.readyState !== WebSocket.OPEN) return;
          const queued = pendingGpt.shift();
          if (!queued) return;
          pendingBytes -= queued.lease.bytes();
          sendWebSocket(upstream, queued.data, queued.isBinary, {
            source: client, compress: true, reservation: queued.lease, pendingBytes, onSent: drainPending,
          });
        }
        const forwardGpt = (data, isBinary, frameModel) => {
          if (client.readyState !== WebSocket.OPEN) return;
          const cap = limits.maxWebSocketQueueBytes;
          // ws can emit another already-decoded frame even while the source is paused.
          const tooLarge = cap != null && pendingBytes + (upstream?.bufferedAmount ?? 0) + byteLength(data) > cap;
          if (tooLarge || pendingGpt.length >= limits.maxWebSocketQueueMessages) {
            discardPending();
            upstream?.terminate();
            return closeOverloadedSocket(client);
          }
          if (!upstream) {
            const target = new URL(`${config.upstream}/responses${url.search}`);
            target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
            const headers = { ...req.headers, 'x-codex-routing-hint': `model=${frameModel || fallbackGptModel(config, state)}` };
            for (const key of Object.keys(headers)) {
              if (['host', 'connection', 'upgrade', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions'].includes(key)) delete headers[key];
            }
            upstream = openUpstreamWebSocket(target, headers);
            diagnostics.trackSocket(upstream, 'upstream', log);
            upstream.once('open', drainPending);
            upstream.on('message', (message, binary) => {
              sendWebSocket(client, message, binary, { source: upstream });
            });
            upstream.on('error', (error) => {
              log.error(`GPT websocket upstream failed: ${error.message}`);
              if (client.readyState === WebSocket.OPEN) client.close(1011, 'Upstream WebSocket failed');
            });
            upstream.on('close', () => { discardPending(); client.close(); });
          }
          if (upstream.readyState === WebSocket.OPEN && !pendingGpt.length) {
            sendWebSocket(upstream, data, isBinary, { source: client, compress: true });
          } else if (upstream.readyState === WebSocket.CONNECTING || upstream.readyState === WebSocket.OPEN) {
            const lease = resources.acquire(byteLength(data));
            pendingGpt.push({ data, isBinary, lease });
            pendingBytes += lease.bytes();
            diagnostics.sampleSocket(upstream, pendingBytes);
          }
        };
        client.on('message', (data, isBinary) => routeWebSocketMessage(req, client, data, isBinary, forwardGpt));
        client.on('close', () => { discardPending(); upstream?.terminate(); });
      });
      return;
    }

    const target = new URL(`${config.upstream}/responses${url.search}`);
    target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:';
    const headers = { ...req.headers };
    for (const key of Object.keys(headers)) {
      if (['host', 'connection', 'upgrade', 'sec-websocket-key', 'sec-websocket-version', 'sec-websocket-extensions'].includes(key)) delete headers[key];
    }
    let upstream;
    try { upstream = openUpstreamWebSocket(target, headers); }
    catch (error) {
      const status = error instanceof RequestError ? '503 Service Unavailable' : '502 Bad Gateway';
      return rejectWebSocket(socket, status, error instanceof RequestError ? error.message : 'Could not open the upstream WebSocket.');
    }
    socket.pause();
    // A paused prewarm must still notice EOF while the upstream upgrade waits.
    // read(0) observes an empty EOF without consuming an early WebSocket frame.
    const observeEnd = () => { if (socket.readableLength === 0) socket.read(0); };
    const abortUpgrade = () => socket.destroy();
    const stopObservingEnd = () => {
      socket.off('readable', observeEnd);
      socket.off('end', abortUpgrade);
    };
    socket.on('readable', observeEnd);
    socket.once('end', abortUpgrade);
    socket.once('close', stopObservingEnd);
    diagnostics.trackSocket(upstream, 'upstream', log);
    let upstreamResponse;
    let client;
    upstream.on('upgrade', (response) => { upstreamResponse = response; });
    upstream.on('open', () => {
      stopObservingEnd();
      const wss = new WebSocketServer({ noServer: true, perMessageDeflate: true, maxPayload: payloadCeiling });
      wss.on('headers', (responseHeaders) => {
        // Keep Codex's routing and capability headers; ws creates its own handshake headers.
        for (let i = 0; i < upstreamResponse.rawHeaders.length; i += 2) {
          const name = upstreamResponse.rawHeaders[i];
          if (!/^(?:upgrade|connection|content-length|sec-websocket-.*)$/i.test(name)) {
            responseHeaders.push(`${name}: ${upstreamResponse.rawHeaders[i + 1]}`);
          }
        }
      });
      wss.handleUpgrade(req, socket, head, (connectedClient) => {
        client = connectedClient;
        watchClientWebSocket(client);
        log.info(`proxied GPT websocket model=${model}`);
        socket.resume();
        client.on('message', (data, isBinary) => routeWebSocketMessage(req, client, data, isBinary, (message, binary) => sendWebSocket(upstream, message, binary, { source: client, compress: true })));
        upstream.on('message', (data, isBinary) => {
          sendWebSocket(client, data, isBinary, { source: upstream });
        });
        client.on('close', () => upstream.close());
        upstream.on('close', () => client.close());
      });
    });
    upstream.on('unexpected-response', (_request, response) => {
      stopObservingEnd();
      response.resume();
      socket.resume();
      rejectWebSocket(socket, `${response.statusCode} ${response.statusMessage}`);
      upstream.terminate(); // An unexpected-response listener takes ownership of aborting the failed upgrade.
    });
    upstream.on('error', (error) => {
      log.error(`GPT websocket upstream failed: ${error.message}`);
      if (client) client.close(1011, 'Upstream WebSocket failed');
      else if (!socket.destroyed && !socket.writableEnded) {
        stopObservingEnd();
        socket.resume();
        rejectWebSocket(socket, '502 Bad Gateway');
      }
    });
    socket.on('close', () => upstream.terminate());
  }

  async function handle(req, res, inputProcessed, lease) {
    const denied = localOnly(req);
    if (denied) {
      res.writeHead(403);
      return res.end();
    }
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      const challenge = url.searchParams.get('challenge');
      return res.end(JSON.stringify(/^[a-f0-9]{64}$/.test(challenge || '') ? healthProof(auth, challenge, req.socket.localPort, url.searchParams.get('scope')) : { ok: true }));
    }
    const pathname = authenticatedPath(url.pathname, auth.token);
    if (pathname === null) {
      res.writeHead(401, { connection: 'close' });
      return res.end();
    }
    if (pathname === '/health' && req.headers['x-codexbridge-health-diagnostics'] === '1') {
      // For the app's Advanced page: counts, sizes and identifiers only, without refreshing model routes.
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, diagnostics: currentDiagnostics() }));
    }
    if (pathname === '/health' && req.headers['x-codexbridge-health-snapshot'] === '1') {
      // Read the loaded state without refreshing model routes or pruning diagnostics.
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({
        ok: true,
        pid: process.pid,
        uptimeSeconds: Math.floor(process.uptime()),
        activeTurns: countActiveNativeTurns(),
        runtime,
        providers: providerStatus(config, process.env, claudeSlugs.values(), { cwd: process.cwd() }),
        problems: providerProblems(isCurrentConnection).slice(0, 20),
      }));
    }
    refreshModels();
    if (pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, models: config.models.map((m) => m.slug), diagnostics: currentDiagnostics() }));
    }
    if (pathname !== BASE_PATH && !pathname.startsWith(`${BASE_PATH}/`)) {
      res.writeHead(404);
      return res.end();
    }
    const subpath = pathname.slice(BASE_PATH.length) || '/';
    const query = url.search || '';

    if (req.method === 'GET' && subpath === '/models') return handleModels(req, res, subpath, query);
    if (req.method === 'GET' || req.method === 'HEAD') return passthrough(req, res, subpath, query, undefined);

    const raw = await readBody(req, { maxBytes: limits.maxBodyBytes, timeoutMs: limits.bodyTimeoutMs, lease });
    if (res.destroyed) return;
    const encoding = req.headers['content-encoding'];
    const decoded = await decodeBody(raw, encoding, limits.maxDecodedBytes, { lease });
    if (res.destroyed) return;
    let body = null;
    const isJson = String(req.headers['content-type'] || '').includes('json');
    if (isJson) {
      if (decoded.length > bufferConstants.MAX_STRING_LENGTH) throw new RequestError(503, 'Request exceeds this Node runtime’s JSON string capacity.');
      lease.grow(decoded.length * 2); // Estimated UTF-16 text and parsed JSON; not a strict RSS measurement.
      try {
        body = JSON.parse(decoded.toString('utf8'));
      } catch (err) {
        log.error(`could not read ${subpath} body: ${err.message}`);
      }
    }
    inputProcessed(); // A tool handoff can close this response while its native process waits for the next request.
    if (!body) return passthrough(req, res, subpath, query, raw);
    if (config.debugDumpDir && subpath.startsWith('/responses')) dump('request', { subpath, body });

    const modelCfg = claudeSlugs.get(body.model);
    if (subpath === '/responses' && modelCfg && isAgentTurn(body)) {
      try {
        return await handleClaudeResponses(req, res, { body, modelCfg, lease });
      } catch (err) {
        if (err instanceof RequestError) throw err;
        log.error(`claude turn crashed: ${err.stack || err}`);
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: String(err.message || err) } }));
        } else if (!res.writableEnded) res.end();
        return;
      }
    }

    if (subpath === '/responses' && !modelCfg) cancelAfterModelSwitch(requestThreadId(req.headers, body), body, 'http');

    // Everything else goes to OpenAI. Housekeeping calls made "as" a Claude model
    // (titles, summaries, memories) are answered by a GPT model instead.
    let rewritten = false;
    if (isClaude(body.model)) {
      body.model = fallbackGptModel(config, state);
      if (body.reasoning?.effort && !['low', 'medium', 'high'].includes(body.reasoning.effort)) body.reasoning.effort = 'medium';
      rewritten = true;
      log.info(`routed Claude-model housekeeping request ${subpath} to ${body.model}`);
    }
    if (Array.isArray(body.input)) {
      const s = sanitizeInputForOpenAI(body.input);
      if (s.changed) {
        body.input = s.input;
        rewritten = true;
      }
    }
    if (rewritten) {
      lease.grow(decoded.length * 2);
      return passthrough(req, res, subpath, query, JSON.stringify(body), { bodyRewritten: true });
    }
    return passthrough(req, res, subpath, query, raw);
  }

  let activeRequests = 0;
  const server = http.createServer((req, res) => {
    if (activeRequests >= limits.maxConcurrentRequests) {
      res.writeHead(503, { connection: 'close' });
      return res.end(JSON.stringify({ error: { message: 'Bridge request capacity reached; retry after another request completes.' } }));
    }
    activeRequests++;
    diagnostics.requestStarted();
    const lease = requestResources(req.headers).acquire();
    let responseClosed = false;
    let processingFinished = false;
    let capacityReleased = false;
    function releaseCapacity() {
      if (capacityReleased || !responseClosed || !processingFinished) return;
      capacityReleased = true;
      activeRequests--;
      diagnostics.requestFinished();
    }
    function inputProcessed() {
      processingFinished = true;
      releaseCapacity();
    }
    res.once('close', () => { responseClosed = true; releaseCapacity(); });
    withResponseLease(res, lease, () => handle(req, res, inputProcessed, lease)).catch((err) => {
      log.error(`request failed: ${err.stack || err}`);
      if (res.destroyed) return;
      if (!res.headersSent) res.writeHead(err instanceof RequestError ? err.status : 500, { 'content-type': 'application/json', connection: 'close' });
      if (!req.complete) res.once('finish', () => req.destroy());
      res.end(JSON.stringify({ error: { message: err instanceof RequestError ? err.message : 'Bridge request failed; check the bridge log.' } }));
    }).finally(inputProcessed);
  });

  server.on('upgrade', proxyWebSocket);

  server.requestTimeout = limits.bodyTimeoutMs;
  server.headersTimeout = Math.min(60000, limits.bodyTimeoutMs);
  server.keepAliveTimeout = 65000;

  return { server, log, config, state, usage };
}

const isMain = process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
  if (startedByLogin(BRIDGE_HOME)) {
    const log = makeLogger('info');
    if (standDown({ onError: log.error })) {
      log.info('left stopped after login; start it from Codex Bridge or with codexbridge start');
      process.exit(0);
    }
  }
  const runtime = checkoutRevision(fileURLToPath(new URL('..', import.meta.url)));
  const { server, log, config, state, usage } = createBridge(undefined, undefined, runtime);
  for (const provider of new Set(config.models.map(providerForModel).filter((id) => Object.hasOwn(providerCommands, id)))) {
    const key = `${providerCommands[provider]}Path`;
    claudeCapabilities(config[key], provider, BRIDGE_HOME).then((caps) => {
      if (!caps.ok) log.error(`${provider} CLI not found at "${config[key]}" — set ${key} in ${BRIDGE_HOME}/config.json`);
      else log.info(`${provider} CLI ok (${config[key]})`);
    }).catch((error) => log.error(error.message));
  }
  server.listen(config.port, config.host, () => {
    log.info(`listening on http://${config.host}:${config.port}${BASE_PATH} → ${config.upstream}`);
    log.info(`Native models: ${config.models.map((m) => `${m.displayName} (${m.slug})`).join(', ')}`);
    startResourceMonitor({ log, state }); // Started only after a successful listen, so a failed second instance logs nothing extra.
  });
  // Reload after code updates: exit once idle and let launchd restart us with the new code.
  let active = 0;
  let reloadPending = false;
  let exiting = false;
  const exitGracefully = async () => { // Planned exits must save the final marker; startup failures must not overwrite another bridge's state.
    if (exiting) return;
    exiting = true;
    await usage.flush(); // The last turns' usage is written asynchronously and would otherwise be lost.
    // A reload still listens while the usage is saved: a turn admitted meanwhile finishes first, and the idle check tries again.
    if (reloadPending && (active > 0 || hasActiveNativeTurns())) {
      exiting = false;
      return;
    }
    state.flush(); // Synchronous and last, so a turn that ran during the usage flush keeps its marker.
    process.exit(0);
  };
  const restartIfIdle = () => {
    if (active === 0 && !hasActiveNativeTurns()) exitGracefully(); // Codex tool handoffs end the HTTP response while the native turn still waits for its result.
  };
  server.on('request', (req, res) => {
    active++;
    res.on('close', () => {
      active--;
      if (reloadPending) restartIfIdle();
    });
  });
  server.on('upgrade', (_req, socket) => {
    active++;
    socket.on('close', () => {
      active--;
      if (reloadPending) restartIfIdle();
    });
  });
  const srcDir = path.dirname(fs.realpathSync(fileURLToPath(import.meta.url)));
  // Nothing would start an on-demand bridge again after a reload.
  const ignoresChanges = isOnDemand();
  try {
    fs.watch(srcDir, { persistent: false }, (_e, file) => {
      if (ignoresChanges || !file || !file.endsWith('.js') || reloadPending) return;
      reloadPending = true;
      log.info(`${file} changed; restarting when idle`);
      setInterval(restartIfIdle, 500); // A native turn can finish after its response closes, so retry the pending idle reload without interrupting it.
    });
  } catch (err) {
    log.error(`could not watch ${srcDir}: ${err.message}`);
  }
  const stop = () => server.close(exitGracefully);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
