// Runs a Codex turn on an OpenAI-compatible Chat Completions API, such as OpenRouter's.
// Codex keeps the whole conversation and runs every tool itself, so each turn is one request:
// the Responses history goes out as chat messages, and the streamed reply comes back as
// Responses events, with tool calls handed to Codex under the names it offered them.
//
// Failure modes: history that loses tool calls, results or images; tool calls split across
// chunks or naming a tool Codex did not offer; a refused key, a rate limit, a missing model,
// an outage, a malformed or unfinished stream, or a server that stops answering; a key sent
// to another origin through a redirect, or quoted in an error; a request left open after
// Codex cancels the turn; a summary cut off at the length limit; a tool call without an id;
// token counts sent as text; the tokens of a billed reply lost when the turn then fails; a
// reply cut off, filtered or empty; tool calls that break Codex's tool choice or share an id.
import { codexToolCatalog } from './codexTools.js';
import { normalizeAgentMessageForClaude, sanitizeInputForOpenAI, summaryCompaction } from './codexInput.js';
import { usageObject } from './responsesStream.js';

/** How long a reply may stay silent before the turn fails. Reasoning models can pause for minutes. */
export const IDLE_TIMEOUT_MS = 300_000;
const INTERRUPTED = 'This tool call was interrupted before it returned a result.';
const DETAIL_LENGTH = 300;
const SUMMARY_REQUEST = 'Summarize this conversation so that another model can continue the work from the summary alone. Include the goal, decisions and their reasons, files and commands with their exact names, what has been done, what is still open, and the next step. Reply with the summary only.';

/** Splits Responses content into its text and its images. */
function contentParts(content) {
  if (typeof content === 'string') return { text: content, images: [] };
  const parts = Array.isArray(content) ? content : [];
  const text = parts.filter((part) => typeof part?.text === 'string').map((part) => part.text).join('\n');
  const images = parts.filter((part) => part?.type === 'input_image' && part.image_url)
    .map((part) => ({ type: 'image_url', image_url: { url: part.image_url } }));
  return { text, images };
}

function userContent(content) {
  const { text, images } = contentParts(content);
  return images.length ? [...(text ? [{ type: 'text', text }] : []), ...images] : text;
}

/** Translates Codex's history into chat messages. Every tool call gets an answer, as Chat Completions requires. */
function chatMessages(instructions, input, toolName) {
  const messages = instructions ? [{ role: 'system', content: instructions }] : [];
  let calls = null; // The assistant message whose tool calls are being answered.
  let answered = new Set();
  let images = [];
  let deferred = []; // Agent messages that arrived while tool calls waited for their results.
  const closeCalls = () => {
    if (!calls) return;
    for (const { id } of calls.tool_calls) if (!answered.has(id)) messages.push({ role: 'tool', tool_call_id: id, content: INTERRUPTED });
    // Tool messages carry text only, so images returned by tools follow them as a user message.
    if (images.length) messages.push({ role: 'user', content: [{ type: 'text', text: 'Images returned by the tool calls above:' }, ...images] });
    messages.push(...deferred);
    calls = null;
    answered = new Set();
    images = [];
    deferred = [];
  };
  const addCall = (id, name, args) => {
    if (!calls || answered.size) {
      closeCalls();
      const previous = messages.at(-1);
      calls = previous?.role === 'assistant' && !previous.tool_calls ? previous : { role: 'assistant', content: null };
      calls.tool_calls = [];
      if (calls !== previous) messages.push(calls);
    }
    calls.tool_calls.push({ id, type: 'function', function: { name, arguments: args } });
  };
  const addResult = (id, output) => {
    if (!calls?.tool_calls.some((call) => call.id === id)) return; // Its call was compacted away.
    const { text, images: returned } = contentParts(output);
    messages.push({ role: 'tool', tool_call_id: id, content: text });
    answered.add(id);
    images.push(...returned);
  };
  for (const original of sanitizeInputForOpenAI(input).input) {
    // Messages from other agents arrive as user messages that name their sender.
    const item = normalizeAgentMessageForClaude(original, { reader: 'this model' });
    // Results must follow their calls directly, and an agent message does not end a call: it waits.
    if (item !== original && calls) { deferred.push({ role: 'user', content: userContent(item.content) }); continue; }
    if (item?.type === 'function_call') addCall(item.call_id, toolName(item), item.arguments);
    else if (item?.type === 'custom_tool_call') addCall(item.call_id, toolName(item), JSON.stringify({ input: item.input }));
    else if (['function_call_output', 'custom_tool_call_output'].includes(item?.type)) addResult(item.call_id, item.output);
    else if (item?.type === 'message') {
      closeCalls();
      if (item.role === 'assistant') messages.push({ role: 'assistant', content: contentParts(item.content).text });
      else if (item.role === 'user') messages.push({ role: 'user', content: userContent(item.content) });
      else messages.push({ role: 'system', content: contentParts(item.content).text });
    }
    // Reasoning, hosted search and other provider-specific items have no chat equivalent.
  }
  closeCalls();
  return messages;
}

/** Builds the tools Codex offered, and finds each one again by the name the model uses. */
function chatTools(tools) {
  const catalog = codexToolCatalog(tools, { workspaceAlias: false });
  const names = new Map([...catalog].map(([name, entry]) => [`${entry.namespace ?? ''}/${entry.name}`, name]));
  return {
    catalog,
    toolName: ({ namespace, name }) => names.get(`${namespace ?? ''}/${name}`) ?? name,
    /** The model's name for exactly this tool in exactly this namespace, or undefined when Codex did not offer it. */
    exactName: ({ namespace, name }) => names.get(`${namespace ?? ''}/${name}`),
    definitions: [...catalog.values()].map(({ mcpTool }) => ({ type: 'function', function: { name: mcpTool.name, description: mcpTool.description, parameters: mcpTool.inputSchema } })),
  };
}

/** Whether Codex asks for the conversation to be compacted rather than continued. */
function isCompaction(body) {
  return Array.isArray(body.input) && body.input.some((item) => item?.type === 'compaction_trigger');
}

/**
 * The tool choice Codex asked for, under the names the model knows. A compaction never calls tools.
 * Throws when Codex requires a tool call that cannot be offered, since the model would then answer
 * without one: exactly the tool Codex named, in its own namespace, or any tool at all.
 */
function toolChoice(body, compaction, { catalog, exactName, definitions }) {
  if (compaction) return 'none';
  const choice = body.tool_choice;
  const named = ['function', 'custom'].includes(choice?.type) && typeof choice.name === 'string';
  if ((choice === 'required' || named) && !definitions.length) throw new TurnError('Codex required a tool call, but none of its tools can be offered to this model.');
  if (choice === 'none' || choice === 'required') return choice;
  if (!named) return 'auto';
  const name = exactName(choice);
  if (!name || !catalog.has(name)) throw new TurnError(`Codex required ${choice.name}, which this model is not offered.`);
  return { type: 'function', function: { name } };
}

/** Fails a reply whose tool calls break the choice Codex made, since Codex would run them anyway. */
function checkToolChoice(choice, calls, name) {
  const allowed = choice === 'none' ? [] : choice?.function ? [choice.function.name] : null;
  const refused = allowed && calls.find((call) => !allowed.includes(call.name));
  if (refused) throw new TurnError(`${name} called ${refused.name} although Codex did not allow it.`);
  if ((choice === 'required' || choice?.function) && !calls.length) throw new TurnError(`${name} answered without the tool call Codex required.`);
}

/** Whether a provider's value is a token count: a whole, non-negative number the app can hold. Some send text. */
function isCount(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return false;
  const count = Number(value);
  return Number.isSafeInteger(count) && count >= 0;
}

/** Adds a usage report to the earlier ones of a reply: a field a later report leaves out keeps its value. */
function mergeUsage(previous, next) {
  const present = (object) => Object.fromEntries(Object.entries(object ?? {}).filter(([, value]) => value !== undefined && value !== null));
  return { ...previous, ...present(next), prompt_tokens_details: { ...previous?.prompt_tokens_details, ...present(next.prompt_tokens_details) } };
}

/** A token count as a number, or zero for a value that is not one. */
function tokenCount(value) {
  return isCount(value) ? Number(value) : 0;
}

/** What a Chat Completions usage object reports, for the usage record, or undefined when it reports neither tokens nor a cost. */
function consumedFrom(usage) {
  const cost = Number.isFinite(usage?.cost) && usage.cost >= 0 ? { cost: usage.cost } : {};
  if (!usage || (!isCount(usage.prompt_tokens) && !isCount(usage.completion_tokens) && cost.cost === undefined)) return undefined;
  // OpenRouter adds what it charged and the tokens written to a cache; other APIs report neither.
  const cacheRead = tokenCount(usage.prompt_tokens_details?.cached_tokens);
  const cacheWrite = tokenCount(usage.prompt_tokens_details?.cache_write_tokens);
  return {
    input: Math.max(0, tokenCount(usage.prompt_tokens) - cacheRead - cacheWrite),
    cacheRead,
    cacheWrite,
    output: tokenCount(usage.completion_tokens),
    ...cost,
  };
}

/** The effort Codex chose, in the shape the provider reads, when the route offers that effort. */
function effortSetting(body, { provider, efforts = [] }) {
  const effort = body.reasoning?.effort;
  if (!efforts.includes(effort)) return {};
  return provider === 'openrouter' ? { reasoning: { effort } } : { reasoning_effort: effort };
}

/**
 * The Chat Completions request for a Codex Responses request. A compaction asks for a summary
 * instead, with the tools still described so that earlier tool calls stay readable.
 *
 * - Parameter route: The route's `provider` and the `efforts` it offers in the picker.
 */
export function chatRequest(body, model, route = {}) {
  const tools = chatTools(body.tools);
  const { definitions, toolName } = tools;
  const compaction = isCompaction(body);
  const choice = toolChoice(body, compaction, tools);
  const messages = chatMessages(body.instructions, body.input, toolName);
  if (compaction) messages.push({ role: 'user', content: SUMMARY_REQUEST });
  return {
    model,
    messages,
    ...(definitions.length ? { tools: definitions, tool_choice: choice } : {}),
    ...effortSetting(body, route),
    ...(definitions.length && typeof body.parallel_tool_calls === 'boolean' ? { parallel_tool_calls: body.parallel_tool_calls } : {}),
    stream: true,
    stream_options: { include_usage: true },
  };
}

/** A failure the user can act on. `code` tells Codex whether retrying could help. */
// kind names a problem the app shows on the account: 'auth', 'credits' or 'unavailable'.
class TurnError extends Error {
  constructor(message, code = 'invalid_prompt', kind = null) {
    super(message);
    this.code = code;
    this.kind = kind;
  }
}

/** The provider's own explanation, shortened and without the key. */
function detail(text, apiKey) {
  let message = text;
  try { message = JSON.parse(text)?.error?.message ?? text; } catch { /* Plain text. */ }
  return String(message ?? '').split(apiKey).join('[API key]').replace(/\s+/g, ' ').trim().slice(0, DETAIL_LENGTH);
}

function statusError(status, text, { name, apiKey, model }) {
  const reason = detail(text, apiKey);
  if (status === 401 || status === 403) return new TurnError(`${name} refused its API key. Replace the key in Codex Bridge.`, 'invalid_prompt', 'auth');
  if (status === 402) return new TurnError(`${name} has run out of credit. Add credit with the provider, then try again.`, 'invalid_prompt', 'credits');
  if (status === 404) return new TurnError(`${name} does not offer ${model}${reason ? `: ${reason}` : '.'}`);
  if (status === 429) return new TurnError(`${name} is limiting requests. Try again in a moment.${reason ? ` ${reason}` : ''}`);
  if (status >= 300 && status < 400) return new TurnError(`${name} redirected the request to another address. Check the address saved for it.`);
  if (status >= 500) return new TurnError(`${name} is unavailable (HTTP ${status}). Try again later.`, 'server_error', 'unavailable');
  return new TurnError(`${name} rejected the request (HTTP ${status})${reason ? `: ${reason}` : '.'}`);
}

/** Reads server-sent events as JSON objects until `[DONE]`. Comments keep the connection alive. */
async function* events(body, onActivity) {
  const decoder = new TextDecoder();
  let buffer = '';
  for await (const chunk of body) {
    onActivity();
    buffer += decoder.decode(chunk, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let event;
      try { event = JSON.parse(data); } catch { throw new TurnError('unreadable'); }
      yield event;
    }
  }
  throw new TurnError('unfinished');
}

/** Gives Codex the tool calls the model asked for, under the names Codex offered them. */
function handOver(calls, catalog, stream, name) {
  const ids = new Set();
  // Every call is checked before any reaches Codex, so a bad one never leaves the others half run.
  const entries = calls.map((call) => {
    // Codex answers a call by its id, so a call without one, or sharing one, could never get its own result back.
    if (typeof call.id !== 'string' || !call.id) throw new TurnError(`${name} asked for ${call.name || 'a tool'} without a call id.`);
    if (ids.has(call.id)) throw new TurnError(`${name} sent two tool calls with the id ${call.id}.`);
    ids.add(call.id);
    const entry = catalog.get(call.name);
    if (!entry) throw new TurnError(`${name} asked for a tool Codex did not offer: ${call.name}.`);
    let args;
    try { args = JSON.parse(call.arguments || '{}'); } catch { args = null; }
    if (!args || typeof args !== 'object' || Array.isArray(args)) throw new TurnError(`${name} sent arguments for ${call.name} that are not valid JSON.`);
    if (entry.custom && typeof args.input !== 'string') throw new TurnError(`${name} sent ${call.name} without its input.`);
    return { callId: call.id, entry, args: entry.custom ? { input: args.input } : args };
  });
  for (const call of entries) stream.codexToolCall(call);
}

/**
 * Runs one Codex turn on `connection` and streams the reply through `stream`, which it always
 * finishes unless `signal` cancels the turn first. The key is sent only to the connection's own
 * address: redirects are refused rather than followed. `onProblem` hears how the provider
 * answered: a problem kind, or null when it answered at all. A cancelled turn tells it nothing.
 */
export async function runApiTurn({ body, stream, connection, apiKey, model, efforts = [], signal, idleTimeoutMs = IDLE_TIMEOUT_MS, keepAliveMs = 15_000, onProblem = () => {} }) {
  const { name } = connection;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  let idle;
  let timedOut = false;
  const resetIdle = () => {
    clearTimeout(idle);
    idle = setTimeout(() => { timedOut = true; controller.abort(); }, idleTimeoutMs);
  };
  const keepAlive = setInterval(() => stream.keepAlive(), keepAliveMs);
  let usage; // Kept outside the stream so that a turn failing after a billed reply still counts it.
  try {
    if (signal?.aborted) return;
    const compaction = isCompaction(body);
    const request = chatRequest(body, model, { provider: connection.provider, efforts });
    const { catalog } = chatTools(body.tools);
    if (compaction) stream.reasoning(`**Compacting ${name} context**`);
    resetIdle();
    let response;
    try {
      response = await fetch(`${connection.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json', accept: 'text/event-stream' },
        body: JSON.stringify(request),
        redirect: 'manual',
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) throw error;
      throw new TurnError(`Could not reach ${name}. Check the connection and the address saved for it.`, 'server_error', 'unavailable');
    }
    if (!response.ok) throw statusError(response.status, await response.text().catch(() => ''), { name, apiKey, model });

    const calls = [];
    let summary = '';
    let finishReason = null;
    let answered = false; // Whether the reply had text or tool calls, which is all Codex can use.
    try {
      for await (const event of events(response.body, resetIdle)) {
        if (event?.usage && typeof event.usage === 'object') usage = mergeUsage(usage, event.usage); // Read first: an error can still come with billed usage.
        if (event?.error) throw new TurnError(`${name} reported an error: ${detail(JSON.stringify(event), apiKey)}`, 'server_error');
        finishReason = event?.choices?.[0]?.finish_reason ?? finishReason;
        const delta = event?.choices?.[0]?.delta ?? {};
        if (compaction) { summary += delta.content ?? ''; continue; }
        stream.reasoningDelta(delta.reasoning ?? delta.reasoning_content);
        stream.textDelta(delta.content);
        if (delta.content || delta.tool_calls?.length) answered = true;
        for (const part of delta.tool_calls ?? []) {
          const call = calls[part.index ?? 0] ??= { id: part.id, name: '', arguments: '' };
          if (part.id) call.id = part.id;
          if (part.function?.name) call.name += part.function.name;
          if (part.function?.arguments) call.arguments += part.function.arguments;
        }
      }
    } catch (error) {
      if (controller.signal.aborted || !(error instanceof TurnError)) throw error;
      if (error.message === 'unreadable') throw new TurnError(`${name} sent a reply the bridge could not read.`, 'server_error');
      if (error.message === 'unfinished') throw new TurnError(`${name} ended the reply before it finished.`, 'server_error');
      throw error;
    }
    const used = usageObject({
      input: tokenCount(usage?.prompt_tokens),
      cached: tokenCount(usage?.prompt_tokens_details?.cached_tokens),
      output: tokenCount(usage?.completion_tokens),
    });
    const consumed = consumedFrom(usage);
    if (compaction) {
      // Codex replaces its history with this item, so an empty or cut-off one would lose the conversation.
      if (finishReason === 'length') throw new TurnError(`${name} stopped the summary before it finished. The chat was not compacted; try again.`);
      if (finishReason === 'content_filter') throw new TurnError(`${name}'s content filter stopped the summary. The chat was not compacted; try again.`);
      // Only a summary the model ended itself is complete.
      if (finishReason && finishReason !== 'stop') throw new TurnError(`${name} ended the summary with "${String(finishReason).slice(0, 40)}". The chat was not compacted; try again.`);
      if (!summary.trim()) throw new TurnError(`${name} returned an empty summary. The chat was not compacted; try again.`, 'server_error');
      stream.compaction(summaryCompaction(summary.trim()));
      stream.complete(used, { consumed });
      onProblem(null);
      return;
    }
    // Codex would take a cut-off, filtered or empty reply as a finished one.
    if (finishReason === 'length') throw new TurnError(`${name} stopped the reply at its length limit. Try again, or ask for a shorter answer.`);
    if (finishReason === 'content_filter') throw new TurnError(`${name}'s content filter stopped the reply.`);
    if (finishReason === 'error') throw new TurnError(`${name} reported an error before the reply finished. Try again.`, 'server_error');
    if (!answered) throw new TurnError(`${name} returned an empty reply. Try again.`, 'server_error');
    const requested = calls.filter(Boolean);
    if (request.tool_choice !== undefined) checkToolChoice(request.tool_choice, requested, name);
    if (body.parallel_tool_calls === false && requested.length > 1) throw new TurnError(`${name} asked for ${requested.length} tool calls at once, although Codex allows one at a time.`);
    handOver(requested, catalog, stream, name);
    stream.complete(used, { endTurn: !requested.length, consumed });
    onProblem(null);
  } catch (error) {
    const consumed = consumedFrom(usage) ?? null;
    if (timedOut) {
      stream.fail(`${name} did not answer for ${idleTimeoutMs / 1000} seconds. Try again later.`, 'server_error', { consumed });
      onProblem('unavailable');
    } else if (controller.signal.aborted) {
      stream.end({ consumed }); // Codex cancelled the turn and no longer reads it, but the provider billed what it sent.
    } else if (error instanceof TurnError) {
      stream.fail(error.message, error.code, { consumed });
      onProblem(error.kind);
    } else {
      stream.fail(`${name} failed unexpectedly. Try again.`, 'server_error', { consumed });
      onProblem(null);
    }
  } finally {
    clearTimeout(idle);
    clearInterval(keepAlive);
    signal?.removeEventListener('abort', cancel);
    if (!controller.signal.aborted) controller.abort(); // Releases the response body if the reply ended early.
  }
}
