#!/usr/bin/env node
// Internal Claude-stream compatibility transport. Each CLI keeps its own login and
// sessions; only this turn's Codex MCP servers are supplied over ACP.
import { constants as bufferConstants } from 'node:buffer';
import { spawn } from 'node:child_process';
import { providerCommand } from './providerPrivacy.js';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { createProcessStopper, hasPendingProcessCleanup } from './processControl.js';
import { defaultBufferBudget } from './resourceBudget.js';
import { AgentToolCalls, agentLaunch, agentSignIn, agentTraits, changedMode, configureAgent, isAcpAgent, requireCodexMode } from './acpAgents.js';
import { offeredCodexTools, retainedToolBytes } from './acpSession.js';
import { antigravityToolName, configureAntigravity } from './antigravityAcp.js';
import { configureCopilot, copilotArguments, copilotContext, copilotToolName, takeCopilotPermission } from './copilotAcp.js';
import { GROK_STANDARD_MODEL, GROK_FAST_MODEL, antigravityEnvironment } from './modelConfig.js';
import { providerRegistry } from './providerRegistry.js';

// Leave room for UTF-8 decoding and the parsed JSON object in the adapter.
const ACP_BUFFER_BUDGET = defaultBufferBudget();
const MAX_ACP_MESSAGE_BYTES = Math.min(ACP_BUFFER_BUDGET, bufferConstants.MAX_STRING_LENGTH);
const MAX_INPUT_BYTES = 32 * 1024 * 1024;
const SETUP_TIMEOUT_MS = 30000;
const EXIT_PIPE_GRACE_MS = 1200;
const PROMPT_TIMEOUT_MS = 24 * 60 * 60 * 1000;
// How long Codex can take to run one of its tools, as for the other CLIs.
const TOOL_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const antigravity = process.env.CODEX_BRIDGE_PROVIDER === 'antigravity';
const copilot = process.env.CODEX_BRIDGE_PROVIDER === 'copilot';
const agentId = isAcpAgent(process.env.CODEX_BRIDGE_PROVIDER) ? process.env.CODEX_BRIDGE_PROVIDER : undefined;
const agent = agentId && agentTraits(agentId);
// These run no tool of their own: every action goes through Codex.
const codexToolsOnly = antigravity || copilot || Boolean(agent);
// These have a max effort, and tell the size of the conversation apart from what the turn used.
const reportsConversation = copilot || Boolean(agent);
const provider = agent ? providerRegistry[agentId].label : antigravity ? 'Antigravity' : copilot ? 'Copilot' : 'Grok';
const HELP = `Internal ${provider} ACP bridge: -p --input-format stream-json --output-format stream-json|json --model MODEL --permission-mode MODE --permission-prompts none --effort low|medium|high|xhigh${reportsConversation ? '|max' : ''} --include-partial-messages --resume SESSION`;

function parseArgs(args) {
  const options = { output: 'stream-json', model: codexToolsOnly ? undefined : 'grok-4.7', permission: 'default' };
  const values = {
    '--input-format': 'input', '--output-format': 'output', '--model': 'model',
    '--permission-mode': 'permission', '--permission-prompts': 'prompts', '--effort': 'effort',
    '--resume': 'resume', '--append-system-prompt': 'instructions', '--mcp-config': 'mcp',
    '--allowedTools': 'allowedTools', '--disallowedTools': 'disallowedTools',
  };
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (['-p', '--verbose', '--include-partial-messages'].includes(arg)) continue;
    if (arg === '--confirm-session-model') { options.confirmModel = true; continue; }
    if (arg === '--dangerously-skip-permissions') { options.permission = 'bypassPermissions'; continue; }
    if (arg === '--fork-session' && antigravity) { options.fork = true; continue; }
    if (arg === '--fork-session') throw new Error(`${provider} ACP cannot fork sessions; start a new session and replay the conversation.`);
    if (arg === '/compact') { options.compact = true; continue; }
    if (!values[arg]) throw new Error(`Unsupported ${provider} bridge argument: ${arg}`);
    if (args[index + 1] === undefined) throw new Error(`Missing value for ${arg}.`);
    options[values[arg]] = args[++index];
  }
  if (!options.model) throw new Error('An ACP model is required.');
  if (options.fork && !options.resume) throw new Error('Antigravity fork requires an existing session ID.');
  if (!['stream-json', 'json'].includes(options.output)) throw new Error(`${provider} bridge output format must be stream-json or json.`);
  if (options.input && options.input !== 'stream-json') throw new Error(`${provider} bridge input format must be stream-json.`);
  if (options.prompts && options.prompts !== 'none') throw new Error(`${provider} bridge cannot show interactive permission prompts.`);
  if (!['default', 'dontAsk', 'plan', 'acceptEdits', 'auto', 'bypassPermissions'].includes(options.permission)) throw new Error(`Unsupported ${provider} permission mode.`);
  if (options.effort === 'max' && !reportsConversation) options.effort = 'xhigh';
  if (options.effort && !['low', 'medium', 'high', 'xhigh', ...(reportsConversation ? ['max'] : [])].includes(options.effort)) throw new Error(`${provider} reasoning effort must be low, medium, high, ${reportsConversation ? 'xhigh, or max' : 'or xhigh'}.`);
  return options;
}

async function readPrompt(options) {
  let input = '';
  let bytes = 0;
  const decoder = new StringDecoder('utf8');
  for await (const chunk of process.stdin) {
    bytes += chunk.length;
    if (bytes > MAX_INPUT_BYTES) throw new Error(`${provider} prompt exceeds the 32 MiB bridge input limit.`);
    input += decoder.write(chunk);
  }
  input += decoder.end();
  if (options.compact || input.trimStart().startsWith('/compact')) {
    if (!options.resume) throw new Error(`${provider} compaction requires an existing session ID.`);
    options.compact = true;
    return [{ type: 'text', text: input.trim() || '/compact' }];
  }
  let envelope;
  try { envelope = JSON.parse(input); } catch { throw new Error('Expected one valid Claude user JSON envelope on stdin.'); }
  if (envelope?.type !== 'user' || envelope.message?.role !== 'user' || !Array.isArray(envelope.message.content)) throw new Error('Expected a user message with a content array.');
  const blocks = envelope.message.content.map((block) => {
    if (block.type === 'text' && typeof block.text === 'string') return { type: 'text', text: block.text };
    if (block.type === 'image') {
      if (block.source?.type === 'url') throw new Error(`URL image input is not supported by the ${provider} ACP bridge; provide an inline base64 image.`);
      if (block.source?.type === 'base64' && typeof block.source.data === 'string' && typeof block.source.media_type === 'string') return { type: 'image', data: block.source.data, mimeType: block.source.media_type };
    }
    throw new Error(`Unsupported ${provider} prompt content type: ${String(block.type)}.`);
  });
  if (!blocks.length) throw new Error(`${provider} prompt content is empty.`);
  const toolNote = agent ? agent.toolNote : antigravity
    ? 'Use the codex MCP server for all commands, reads and edits. Call mcp__codex__NAME as NAME from that server. Never use native tools as a fallback.'
    : copilot
    ? 'Use the codex MCP server for all commands, reads and edits. Codex tools described as mcp__codex__NAME are exposed by Copilot as codex-NAME; use that native alias when calling them.'
    : 'Codex tools described as mcp__codex__NAME are exposed by Grok as codex__NAME; use that native alias when calling them.';
  if (options.instructions) blocks.unshift({ type: 'text', text: `[Codex bridge instructions appended for this turn]\nThese instructions supplement the native ${provider} system instructions.\n${toolNote}\n${options.instructions}\n[End Codex bridge instructions]` });
  return blocks;
}

function mcpServers(options) {
  if (!options.mcp) return [];
  let config;
  try { config = JSON.parse(options.mcp); } catch { throw new Error(`${provider} MCP configuration must be valid JSON.`); }
  if (!config?.mcpServers || typeof config.mcpServers !== 'object' || Array.isArray(config.mcpServers)) throw new Error(`${provider} MCP configuration requires an mcpServers object.`);
  return Object.entries(config.mcpServers).map(([name, server]) => {
    if (!server || typeof server.command !== 'string' || !server.command) throw new Error(`${provider} MCP server ${name} requires a stdio command.`);
    if (server.args !== undefined && (!Array.isArray(server.args) || server.args.some((arg) => typeof arg !== 'string'))) throw new Error(`${provider} MCP server ${name} arguments must be strings.`);
    if (server.env !== undefined && (!server.env || typeof server.env !== 'object' || Array.isArray(server.env) || Object.values(server.env).some((value) => typeof value !== 'string'))) throw new Error(`${provider} MCP server ${name} environment values must be strings.`);
    return { name, command: server.command, args: server.args || [], env: Object.entries(server.env || {}).map(([key, value]) => ({ name: key, value })) };
  });
}

function nativeName(title) {
  return typeof title === 'string' && title.startsWith('codex__') ? `mcp__${title}` : title;
}

function toolDetails(call, options) {
  if (antigravity) {
    return { name: antigravityToolName(call, options.tools) || call.title, input: call.args?.Arguments || {} };
  }
  if (copilot) return { name: copilotToolName(call, options.tools) || call.title, input: call.rawInput || {} };
  // Grok exposes deferred MCP tools through use_tool; Codex displays the actual
  // offered tool itself, so unwrap only the verified Codex namespace.
  if (call.title === 'use_tool' && /^codex__[A-Za-z0-9_-]+$/.test(call.rawInput?.tool_name || '')) {
    return { name: nativeName(call.rawInput.tool_name), input: call.rawInput.tool_input || {} };
  }
  return { name: nativeName(call.title || call.name || ''), input: call.rawInput || {} };
}

function permissionOutcome(params, options, sessionId) {
  const call = params?.toolCall || {};
  const { name } = agent ? {} : toolDetails(call, options);
  const deniedNames = new Set((options.disallowedTools || '').split(','));
  let allowed = Boolean(sessionId) && params?.sessionId === sessionId && !deniedNames.has(name);
  if (agent) {
    allowed = allowed && options.agentCalls.permit(call);
  } else if (antigravity) {
    allowed = allowed && Boolean(antigravityToolName(call, options.tools));
  } else if (copilot) {
    allowed = allowed && takeCopilotPermission(call, options.codexCalls);
  } else if (allowed) {
    const codex = /^mcp__codex__[A-Za-z0-9_-]+$/.test(name);
    const readable = ['read', 'search'].includes(call.kind);
    const editable = options.permission === 'acceptEdits' && call.kind === 'edit';
    allowed = codex || readable || editable || options.permission === 'bypassPermissions';
  }
  const option = (params?.options || []).find((entry) => entry.kind === (allowed ? 'allow_once' : 'reject_once'));
  return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
}

function observedUsage(source) {
  if (!source || typeof source !== 'object') return undefined;
  const usage = {};
  for (const [target, keys] of Object.entries({
    input_tokens: ['input_tokens', 'inputTokens'], output_tokens: ['output_tokens', 'outputTokens'],
    total_tokens: ['total_tokens', 'totalTokens'],
    cache_read_input_tokens: ['cache_read_input_tokens', 'cachedReadTokens'],
    cache_creation_input_tokens: ['cache_creation_input_tokens', 'cachedWriteTokens'],
  })) {
    const value = keys.map((key) => source[key]).find((entry) => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0);
    if (value !== undefined) usage[target] = value;
  }
  return Object.keys(usage).length ? usage : undefined;
}

// Charge an estimate for decoded containers, strings, and slots before
// JSON.parse materializes them. Punctuation inside quoted text is payload.
function estimateAcpMessageBytes(line, wireBytes, budget) {
  let estimated = wireBytes + line.length * 2;
  if (estimated > budget) return null;
  let quoted = false;
  for (let index = 0; index < line.length; index++) {
    const codeUnit = line.charCodeAt(index);
    if (quoted) {
      if (codeUnit === 0x5c) index++; // Escape.
      else if (codeUnit === 0x22) quoted = false;
      continue;
    }
    switch (codeUnit) {
      case 0x7b: // {
      case 0x5b: // [
        estimated += 128;
        break;
      case 0x22: // "
        quoted = true;
        estimated += 32;
        break;
      case 0x2c: // ,
      case 0x3a: // :
        estimated += 32;
        break;
    }
    if (estimated > budget) return null;
  }
  return estimated;
}

/** Owns bounded JSON-RPC lines and deadlines; never forwards native auth metadata or stderr. */
class AcpConnection {
  constructor(child, events, onRequest) {
    this.child = child;
    this.pending = new Map();
    this.nextId = 0;
    this.failure = null;
    let frame = Buffer.alloc(0);
    let bufferedBytes = 0;
    let chunk;
    let offset = 0;
    let outputClosed = false;
    let waitingForDrain = false;
    let exitTimer;
    let exitGraceStarted;
    let exitGraceRemaining = EXIT_PIPE_GRACE_MS;
    const pauseExitGrace = () => {
      if (!exitTimer) return;
      clearTimeout(exitTimer);
      exitTimer = undefined;
      exitGraceRemaining = Math.max(0, exitGraceRemaining - (performance.now() - exitGraceStarted));
    };
    const resume = () => {
      waitingForDrain = false;
      readAvailable();
    };
    const failAfterExit = () => this.fail(new Error(`${provider} ACP exited before completing the request.`));
    const readAvailable = () => {
      if (this.failure || waitingForDrain) return;
      while (!this.failure) {
        // Pull only when the downstream pipe can accept more. A child exit
        // can auto-resume a flowing stream before the downstream pipe drains.
        if (process.stdout.writableNeedDrain) {
          pauseExitGrace();
          waitingForDrain = true;
          process.stdout.once('drain', resume);
          return;
        }
        if (child.exitCode !== null || child.signalCode !== null) {
          if (!exitTimer) {
            // Count active reads and processing even if a descendant never
            // lets the pipe go idle. Time spent blocked on drain is separate.
            if (exitGraceRemaining === 0) return failAfterExit();
            exitGraceStarted = performance.now();
            exitTimer = setTimeout(failAfterExit, exitGraceRemaining);
          } else if (performance.now() - exitGraceStarted >= exitGraceRemaining) {
            return failAfterExit();
          }
        }
        if (!chunk || offset === chunk.length) {
          chunk = child.stdout.read();
          offset = 0;
          if (!chunk) {
            if (outputClosed) this.fail(new Error(`${provider} ACP output closed before completing the request.`));
            return;
          }
        }
        const newline = chunk.indexOf(0x0a, offset);
        const end = newline < 0 ? chunk.length : newline;
        const wireBytes = bufferedBytes + end - offset;
        const availableBytes = Math.max(0, ACP_BUFFER_BUDGET - events.retainedBytes - (events.options.agentCalls?.retainedBytes ?? 0));
        const frameCapacity = Math.min(MAX_ACP_MESSAGE_BYTES, availableBytes);
        if (wireBytes > frameCapacity) {
          frame = Buffer.alloc(0);
          return this.fail(new Error(`${provider} ACP message exceeds this process's buffering capacity (${frameCapacity} bytes available).`));
        }

        // Coalesce partial reads without retaining a Buffer object per fragment.
        // The fast path decodes a complete line directly from the pipe chunk.
        let line;
        if (bufferedBytes || newline < 0) {
          if (wireBytes > frame.length) {
            const capacity = Math.min(frameCapacity, Math.max(wireBytes, frame.length * 2));
            const grown = Buffer.allocUnsafe(capacity);
            frame.copy(grown, 0, 0, bufferedBytes);
            frame = grown;
          }
          chunk.copy(frame, bufferedBytes, offset, end);
          bufferedBytes = wireBytes;
          if (newline < 0) {
            offset = end;
            continue;
          }
          line = frame.toString('utf8', 0, bufferedBytes);
          frame = Buffer.alloc(0);
          bufferedBytes = 0;
        } else {
          line = chunk.toString('utf8', offset, end);
        }
        offset = newline + 1;
        if (!line.trim()) continue;
        if (estimateAcpMessageBytes(line, wireBytes, availableBytes) === null) {
          return this.fail(new Error(`${provider} ACP message structure exceeds this process's buffering capacity (${availableBytes} bytes available).`));
        }
        let message;
        try { message = JSON.parse(line); } catch { return this.fail(new Error(`${provider} ACP returned malformed JSON.`)); }
        if (!message || message.jsonrpc !== '2.0') return this.fail(new Error(`${provider} ACP returned an invalid JSON-RPC message.`));
        if (message.method && message.id !== undefined) {
          try { this.send({ id: message.id, ...onRequest(message) }); } catch (error) { this.fail(error); }
        } else if (message.method === 'session/update') {
          try { events.update(message.params); } catch (error) { this.fail(error); }
        } else if (message.id !== undefined) {
          const pending = this.pending.get(message.id);
          if (!pending) continue;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) {
            if (antigravity) {
              const hint = message.error.code === -32000 || /auth|login|sign[ -]?in/i.test(message.error.message)
                ? 'Sign in with agy in Terminal, then retry.'
                : 'Check your agy account, model access and CLI version.';
              pending.reject(new Error(`Antigravity ${pending.method} failed (ACP ${message.error.code}). ${hint}`));
              continue;
            }
            if (agent && message.error.code === -32000) {
              pending.reject(new Error(`${provider} is not signed in. ${agentSignIn(agentId)}`));
              continue;
            }
            if (copilot && message.error.code === -32000) {
              pending.reject(new Error(`Copilot ${pending.method} failed: it is not signed in. Run copilot login in Terminal, or replace the account's token in Codex Bridge, then retry.`));
              continue;
            }
            const detail = pending.method === 'authenticate' ? 'Cached Grok login could not be used. Sign in with the Grok CLI separately, then retry.' : String(message.error.message || 'Native request rejected').slice(0, 2000);
            pending.reject(new Error(`${provider} ${pending.method} failed: ${detail}`));
          } else if (!Object.hasOwn(message, 'result')) pending.reject(new Error(`${provider} ${pending.method} returned no result.`));
          else pending.resolve(message.result);
        }
      }
    };
    const closeOutput = () => {
      outputClosed = true;
      readAvailable();
    };
    this.stopReading = () => {
      clearTimeout(exitTimer);
      process.stdout.off('drain', resume);
      child.stdout.off('readable', readAvailable);
      frame = Buffer.alloc(0);
      chunk = null;
    };
    child.stdout.on('readable', readAvailable);
    child.stdout.once('end', closeOutput);
    child.stdout.once('close', closeOutput);
    child.stdout.once('error', closeOutput);
    child.once('exit', readAvailable);
    child.on('error', () => this.fail(new Error(agent ? `Could not start ${provider}. Check the installed ${providerRegistry[agentId].command} path.` : antigravity ? 'Could not start Antigravity. Check the installed agy path.' : copilot ? 'Could not start Copilot. Check the installed copilot path.' : 'Could not start the Grok executable. Check grokPath and the existing Grok installation.')));
    child.stdin.on('error', () => this.fail(new Error(`${provider} ACP input pipe closed before the request completed.`)));
    // Drain a bounded tail for process hygiene; native stderr is never emitted because it may contain login metadata.
    let stderr = '';
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8192); });
  }

  send(message) {
    if (this.failure) throw this.failure;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  request(method, params, timeoutMs = SETUP_TIMEOUT_MS) {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.fail(new Error(`${provider} ${method} timed out after ${timeoutMs / 1000} seconds.`)), timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer });
      try { this.send({ id, method, params }); } catch (error) { this.fail(error); }
    });
  }

  fail(error) {
    if (this.failure) return;
    this.failure = error;
    this.stopReading();
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
    this.onFailure?.();
  }
}

/** Translates ACP chunks into the shared runner's stream without replaying text in aggregates. */
class ClaudeEvents {
  constructor(options) {
    this.options = options;
    this.sessionId = null;
    this.active = false;
    this.messageId = null;
    this.blocks = [];
    this.index = -1;
    this.tools = new Set();
    this.toolCalls = new Map();
    this.retainedBytes = 0;
    this.modes = new Map();
  }

  emit(event) {
    if (this.options.output === 'stream-json') process.stdout.write(`${JSON.stringify(event)}\n`);
  }

  stream(event) { this.emit({ type: 'stream_event', session_id: this.sessionId, event }); }

  chunk(type, text) {
    if (!this.messageId) {
      this.messageId = randomUUID();
      this.stream({ type: 'message_start', message: { id: this.messageId, role: 'assistant', content: [] } });
    }
    if (this.blocks.at(-1)?.type !== type) {
      if (this.index >= 0) this.stream({ type: 'content_block_stop', index: this.index });
      this.index++;
      this.blocks.push(type === 'text' ? { type, text: '' } : { type, thinking: '' });
      this.stream({ type: 'content_block_start', index: this.index, content_block: this.blocks.at(-1) });
    }
    const key = type === 'text' ? 'text' : 'thinking';
    this.blocks.at(-1)[key] += text;
    this.retainedBytes += text.length * 2 + 128;
    this.stream({ type: 'content_block_delta', index: this.index, delta: { type: `${key}_delta`, [key]: text } });
  }

  update(params) {
    if (params?.update?.sessionUpdate === 'available_commands_update') {
      this.compactSessionId = params.sessionId;
      this.compactAvailable = params.update.availableCommands?.some((command) => command.name === (agent ? agent.compact : 'compact'));
      this.commandsReady?.(params.sessionId);
      return;
    }
    const mode = agent?.hasMode ? changedMode(params?.update ?? {}) : undefined;
    if (mode !== undefined) {
      this.modes.set(params.sessionId, mode);
      if (params.sessionId === this.guardedSessionId) requireCodexMode(agentId, mode, 'Codex Bridge stopped this turn');
    }
    if (!this.active || params?.sessionId !== this.sessionId) return;
    const update = params.update || {};
    if (['agent_message_chunk', 'agent_thought_chunk'].includes(update.sessionUpdate)) {
      if (update.content?.type !== 'text' || typeof update.content.text !== 'string') throw new Error(`${provider} returned unsupported non-text assistant content.`);
      this.chunk(update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'thinking', update.content.text);
    } else if (agent && ['tool_call', 'tool_call_update'].includes(update.sessionUpdate)) {
      if (typeof update.toolCallId !== 'string' || !update.toolCallId) return;
      const tool = this.options.agentCalls.update(update);
      if (!tool) return;
      this.retainedBytes += update.toolCallId.length * 2 + 512;
      this.emit({ type: 'assistant', session_id: this.sessionId, message: { id: randomUUID(), role: 'assistant', content: [{ type: 'tool_use', id: update.toolCallId, ...tool }] } });
    } else if (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update') {
      const { toolCallId } = update;
      const hasEnded = ['completed', 'failed'].includes(update.status);
      if (hasEnded) this.options.codexCalls?.delete(toolCallId); // Nothing is left to permit.
      if (typeof toolCallId !== 'string' || !toolCallId || this.tools.has(toolCallId)) return;
      if (update.title === undefined && update.rawInput === undefined) return;
      const pending = this.toolCalls.get(toolCallId);
      const { title = pending?.title, rawInput = pending?.rawInput } = update;
      // Completed updates can carry large raw outputs; hold only the
      // metadata required to identify and emit a pending call.
      this.retainedBytes -= pending?.retainedBytes ?? 0;
      const idBytes = toolCallId.length * 2 + 64;
      if (!title || (title === 'use_tool' && !rawInput?.tool_name)) {
        const retainedBytes = idBytes + retainedToolBytes(title, rawInput);
        this.toolCalls.set(toolCallId, { title, rawInput, retainedBytes });
        this.retainedBytes += retainedBytes;
        return;
      }
      this.toolCalls.delete(toolCallId);
      this.tools.add(toolCallId);
      this.retainedBytes += idBytes;
      const tool = toolDetails(antigravity ? update : { title, rawInput }, this.options);
      const codexTool = copilot && copilotToolName({ title }, this.options.tools);
      if (codexTool && !hasEnded) this.options.codexCalls.set(toolCallId, codexTool.slice('mcp__codex__'.length));
      this.emit({ type: 'assistant', session_id: this.sessionId, message: { id: randomUUID(), role: 'assistant', content: [{ type: 'tool_use', id: toolCallId, ...tool }] } });
    } else if (update.sessionUpdate === 'usage_update') {
      if (reportsConversation) { this.context = copilotContext(update) ?? this.context; return; }
      const usage = observedUsage(update.usage || update);
      if (usage) this.usage = { ...this.usage, ...usage };
    }
  }

  /** Refuses a session in which the agent has its own tools, now or when an update says that its mode changed. */
  guardMode(sessionId, session) {
    this.guardedSessionId = sessionId;
    requireCodexMode(agentId, this.modes.get(sessionId) ?? session?.modes?.currentModeId, 'the turn was not sent');
  }

  finish(result) {
    // Codex compacts by the conversation's size, so it learns it only when the session has a command for that.
    if (agent && !agent.hidesCompact && !(this.compactAvailable && this.compactSessionId === this.sessionId)) this.context = undefined;
    if (this.index >= 0) this.stream({ type: 'content_block_stop', index: this.index });
    const reported = reportsConversation ? this.conversationUsage(observedUsage(result?.usage)) : { ...this.usage, ...observedUsage(result?._meta), ...observedUsage(result?.usage) };
    const usage = Object.keys(reported).length ? reported : undefined;
    if (this.messageId) {
      this.stream({ type: 'message_stop' });
      this.emit({ type: 'assistant', session_id: this.sessionId, message: { id: this.messageId, role: 'assistant', content: this.blocks, ...(usage ? { usage } : {}) } });
    }
    return usage;
  }

  /** Tells the conversation's size from what the whole turn used, whose input includes the cached tokens. */
  conversationUsage(turn) {
    // A total alone does not say what was sent and what was written, so the turn stays without usage.
    if (turn?.input_tokens !== undefined && turn.output_tokens !== undefined) {
      const { input_tokens: input, output_tokens, cache_read_input_tokens = 0, cache_creation_input_tokens = 0 } = turn;
      this.turnUsage = { input_tokens: Math.max(0, input - cache_read_input_tokens - cache_creation_input_tokens), output_tokens, cache_read_input_tokens, cache_creation_input_tokens };
    }
    if (!this.context) return {};
    return { input_tokens: this.context.used, output_tokens: turn?.output_tokens ?? 0, cache_read_input_tokens: Math.min(turn?.cache_read_input_tokens ?? 0, this.context.used) };
  }

  result(error, usage) {
    const result = error ? error.message : this.blocks.filter((block) => block.type === 'text').map((block) => block.text).join('');
    const event = { type: 'result', subtype: error ? 'error_during_execution' : 'success', is_error: Boolean(error), session_id: this.sessionId, result, ...(usage ? { usage } : {}), ...(this.turnUsage ? { turnUsage: this.turnUsage } : {}), ...(this.context?.size ? { modelUsage: { [this.options.model]: { contextWindow: this.context.size } } } : {}) };
    if (this.options.output === 'json') process.stdout.write(`${JSON.stringify(event)}\n`);
    else this.emit(event);
  }
}

function launchOptions(options, servers) {
  if (agent) {
    const { command } = providerRegistry[agentId];
    const launch = agentLaunch(agentId, { home: process.env.CODEX_BRIDGE_AGENT_HOME, servers });
    return { ...launch, command: providerCommand(process.env[`CODEX_BRIDGE_${command.toUpperCase()}_PATH`] || command, launch.args), env: launch.environment(process.env) };
  }
  if (antigravity) {
    const args = ['acp', '--disable-telemetry', '--include-default-customizations=false'];
    return { command: providerCommand(process.env.CODEX_BRIDGE_AGY_PATH || 'agy', args), env: antigravityEnvironment(process.env) };
  }
  if (copilot) {
    return { command: providerCommand(process.env.CODEX_BRIDGE_COPILOT_PATH || 'copilot', copilotArguments(servers, TOOL_TIMEOUT_MS)), env: { ...process.env, COPILOT_AUTO_UPDATE: 'false' } };
  }
  const args = ['agent', '--no-leader', '-m', options.model];
  if (options.effort) args.push('--reasoning-effort', options.effort);
  args.push('stdio');
  const env = {
    ...process.env,
    GROK_DISABLE_AUTOUPDATER: '1',
    GROK_SANDBOX_AUTO_ALLOW_BASH: '0',
    GROK_SANDBOX: options.permission === 'bypassPermissions' ? 'off' : options.permission === 'acceptEdits' ? 'workspace' : 'read-only',
  };
  delete env.XAI_API_KEY;
  return { command: providerCommand(process.env.CODEX_BRIDGE_GROK_PATH || 'grok', args), env };
}

async function configureGrok(rpc, sessionId, session, options) {
  let configOptions = session?.configOptions;
  // The loaded model can differ from -m even if the Fast route became hidden
  // after the previous turn or the user chose the standalone Fast model.
  const modelOption = configOptions?.find((option) => option.category === 'model' || option.id === 'model');
  const currentModel = modelOption?.currentValue ?? session?.models?.currentModelId;
  const speedModels = [GROK_STANDARD_MODEL, GROK_FAST_MODEL];
  const switchingSpeedModel = speedModels.includes(options.model) && speedModels.includes(currentModel);
  if (currentModel !== options.model && (options.confirmModel || switchingSpeedModel)) {
    if (!modelOption) throw new Error('Grok did not expose a session model selector. Update Grok Build to use the speed toggle.');
    const selected = await rpc.request('session/set_config_option', {
      sessionId, configId: modelOption.id, value: options.model,
    });
    configOptions = selected?.configOptions;
    if (configOptions?.find((option) => option.id === modelOption.id)?.currentValue !== options.model) {
      throw new Error('Grok did not confirm the requested model for this speed.');
    }
  }
  if (options.effort && configOptions?.some((option) => option.id === 'reasoning_effort')) await rpc.request('session/set_config_option', { sessionId, configId: 'reasoning_effort', value: options.effort });
}

async function run() {
  if (process.argv.slice(2).includes('--help')) { process.stdout.write(`${HELP}\n`); return; }
  let options = { output: process.argv.includes('json') ? 'json' : 'stream-json' };
  let events = new ClaudeEvents(options);
  let child;
  let stopper;
  let rpc;
  let launch;
  let interrupted = null;
  const interrupt = (signal) => {
    interrupted = signal;
    rpc?.fail(new Error(`${provider} turn interrupted by ${signal}.`));
    void stopper?.stop();
  };
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    options = parseArgs(process.argv.slice(2));
    events = new ClaudeEvents(options);
    const prompt = await readPrompt(options);
    const servers = mcpServers(options);
    if (interrupted) throw new Error(`${provider} turn interrupted by ${interrupted}.`);
    if (codexToolsOnly) { options.tools = offeredCodexTools(servers, provider); options.codexCalls = new Map(); }
    if (agent) options.agentCalls = new AgentToolCalls(agentId, options.tools);
    if (options.compact && agent && !agent.compact) throw new Error(`${provider} shortens long conversations by itself and has no command for it.`);
    launch = launchOptions(options, servers);
    const { command, env } = launch;
    child = spawn(...command, { cwd: process.cwd(), env, stdio: ['pipe', 'pipe', 'pipe'] });
    stopper = createProcessStopper(child, { graceMs: 500, killGraceMs: 500 });
    rpc = new AcpConnection(child, events, (message) => message.method === 'session/request_permission'
      ? { result: permissionOutcome(message.params, options, events.active ? events.sessionId : null) }
      : { error: { code: -32601, message: `Codex ${provider} bridge does not provide this ACP client method.` } });
    const init = await rpc.request('initialize', { protocolVersion: 1, clientCapabilities: copilot ? { _meta: { 'github.com/copilot': { interactive: true } } } : {}, clientInfo: { name: `codex-${agentId ?? provider.toLowerCase()}-bridge`, version: '1' } });
    if (init?.protocolVersion !== 1) throw new Error(`${provider} returned an unsupported ACP protocol version.`);
    if (!codexToolsOnly) {
      if (!init.authMethods?.some((method) => method.id === 'cached_token')) throw new Error('Grok has no cached-token authentication method. Sign in with the Grok CLI separately, then retry.');
      await rpc.request('authenticate', { methodId: 'cached_token', _meta: { headless: true } });
    }
    if (options.fork && !init.agentCapabilities?.sessionCapabilities?.fork) throw new Error('Installed agy does not support ACP session/fork.');
    if (options.resume && !init.agentCapabilities?.loadSession) throw new Error(`Installed ${provider} does not support ACP session/load.`);
    if (prompt.some((block) => block.type === 'image') && !init.agentCapabilities?.promptCapabilities?.image) throw new Error(`Installed ${provider} does not support ACP image prompts.`);
    const method = options.fork ? 'session/fork' : options.resume ? 'session/load' : 'session/new';
    const session = await rpc.request(method, { ...(options.resume ? { sessionId: options.resume } : {}), cwd: process.cwd(), mcpServers: agent ? launch.servers : copilot ? [] : servers, ...(options.resume ? {} : agent?.newSession) });
    const sessionId = options.fork ? session?.sessionId : options.resume || session?.sessionId;
    if (options.fork && sessionId === options.resume) throw new Error('Antigravity did not create a separate fork.');
    if (typeof sessionId !== 'string' || !sessionId) throw new Error(`${provider} ${method} returned no session ID.`);
    if (!options.fork && options.resume && session?.sessionId && session.sessionId !== options.resume) throw new Error(`${provider} session/load returned a different session ID.`);
    if (agent) events.guardMode(sessionId, session);
    // agy and Copilot publish commands asynchronously, after session/load or session/fork.
    if (codexToolsOnly && options.compact && !agent?.hidesCompact && events.compactSessionId !== sessionId) {
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 3000);
        const finish = () => { clearTimeout(timer); resolve(); };
        events.commandsReady = id => { if (id === sessionId) finish(); };
        rpc.onFailure = finish;
      });
      if (rpc.failure) throw rpc.failure;
      if (events.compactSessionId !== sessionId) throw new Error(`${provider} did not publish session commands. Retry compaction.`);
    }
    if (options.compact && !events.compactAvailable && !agent?.hidesCompact) throw new Error(`Installed ${provider} did not advertise the native /compact command; compaction cannot be confirmed.`);
    if (agent) await configureAgent(agentId, rpc, sessionId, session, options);
    else if (antigravity) await configureAntigravity(rpc, sessionId, session, options);
    else if (copilot) await configureCopilot(rpc, sessionId, session, options);
    else await configureGrok(rpc, sessionId, session, options);
    // `/compact` is what Codex asks for, and each agent has its own name for it.
    if (options.compact && agent) prompt[0].text = prompt[0].text.replace(/^\/compact/, `/${agent.compact}`);
    // Only publish session ownership once all pre-prompt checks have passed.
    events.sessionId = sessionId;
    events.emit({ type: 'system', subtype: 'init', session_id: events.sessionId, model: options.model });
    events.active = true;
    const result = await rpc.request('session/prompt', { sessionId: events.sessionId, prompt }, PROMPT_TIMEOUT_MS);
    events.active = false;
    const usage = events.finish(result);
    const stop = result?.stopReason;
    const complete = codexToolsOnly ? stop === 'end_turn' : stop && !['cancelled', 'refusal'].includes(stop);
    if (!complete) throw new Error(`${provider} prompt did not complete (${stop || 'missing stop reason'}).`);
    events.result(null, usage);
  } catch (error) {
    process.exitCode = interrupted === 'SIGTERM' ? 143 : interrupted ? 130 : 1;
    events.result(error);
  } finally {
    rpc?.fail(new Error(`${provider} ACP transport closed.`));
    if (stopper) {
      await stopper.stop();
      // Keep escalation timers alive even if the CLI exits before its MCP children.
      const deadline = Date.now() + 5000;
      while (hasPendingProcessCleanup() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25));
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
    }
    launch?.close?.();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

process.stdout.on('error', () => { process.emit('SIGTERM', 'SIGTERM'); });
void run();
