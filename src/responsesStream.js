import { consumedFromResponses } from './usageStore.js';
import crypto from 'node:crypto';
import { ACTIVITY_ID_PREFIX } from './codexInput.js';
import { keyStartLength, redactKey } from './redact.js';

export function rid(prefix) {
  return `${prefix}${crypto.randomBytes(12).toString('hex')}`;
}

// Writes an OpenAI Responses API event stream in the shape Codex parses
// (codex-rs/codex-api/src/sse/responses.rs).
export class ResponsesStream {
  // onUsage(outcome, consumed) hears once how the response ended: 'completed', 'failed' or 'incomplete'.
  constructor(res, { model, onUsage }) {
    this.res = res;
    this.model = model;
    this.onUsage = onUsage;
    this.usageReported = false;
    this.id = rid('resp_ccb_');
    this.seq = 0;
    this.outputIndex = 0;
    this.output = [];
    this.open = null; // { kind: 'message'|'reasoning', item, text, held }
    this.key = undefined; // The account's API key, removed from the text even when it arrives in pieces.
    this.closed = false;
    this.createdAt = Math.floor(Date.now() / 1000);
  }

  begin() {
    this.res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    this.send('response.created', { response: this.responseObject('in_progress') });
    this.send('response.in_progress', { response: this.responseObject('in_progress') });
  }

  responseObject(status, extra = {}) {
    return {
      id: this.id,
      object: 'response',
      created_at: this.createdAt,
      status,
      model: this.model,
      output: status === 'in_progress' ? [] : this.output,
      ...extra,
    };
  }

  send(type, payload) {
    if (this.closed || this.res.writableEnded || this.res.destroyed) return;
    const event = { type, sequence_number: this.seq++, ...payload };
    if (this.res.writeEvent) this.res.writeEvent(event);
    else this.res.write(`event: ${type}\ndata: ${JSON.stringify(event)}\n\n`);
  }

  keepAlive() {
    this.send('response.in_progress', { response: this.responseObject('in_progress') });
  }

  // ---- assistant text ------------------------------------------------------
  textDelta(delta, phase) {
    if (!delta) return;
    if (this.open?.kind !== 'message' || (this.open.workspaceDetails && phase !== 'commentary')) {
      this.closeOpen('commentary');
      const item = {
        id: rid(phase === 'commentary' ? ACTIVITY_ID_PREFIX : 'msg_ccb_'),
        type: 'message',
        role: 'assistant',
        status: 'in_progress',
        content: [],
        ...(phase && { phase }),
      };
      this.open = { kind: 'message', item, text: '', held: '' };
      this.send('response.output_item.added', { output_index: this.outputIndex, item });
      this.send('response.content_part.added', {
        item_id: item.id,
        output_index: this.outputIndex,
        content_index: 0,
        part: { type: 'output_text', text: '', annotations: [] },
      });
    }
    this.append(delta);
  }

  /** Adds text to the open item, holding back an ending that could begin the key until more text decides it. */
  append(delta) {
    const text = redactKey(this.open.held + delta, this.key);
    const ready = text.length - keyStartLength(text, this.key);
    this.open.held = text.slice(ready);
    this.sendDelta(text.slice(0, ready));
  }

  sendDelta(delta) {
    if (!delta) return;
    this.open.text += delta;
    const position = { item_id: this.open.item.id, output_index: this.outputIndex };
    if (this.open.kind === 'message') this.send('response.output_text.delta', { ...position, content_index: 0, delta });
    else this.send('response.reasoning_summary_text.delta', { ...position, summary_index: 0, delta });
  }

  // A completed annotation can render in the timeline while the tool is still running.
  activity(text) {
    this.closeOpen('commentary');
    this.textDelta(text, 'commentary');
    this.closeOpen('commentary');
  }

  workspaceActivity(text, details) {
    if (this.open?.workspaceDetails) this.textDelta(`  \n${text}`, 'commentary');
    else {
      this.closeOpen('commentary');
      this.textDelta(text, 'commentary');
      this.open.workspaceDetails = [];
    }
    this.finishWorkspaceThinking(this.open);
    if (details) this.open.workspaceDetails.push(details);
  }

  hasOpenMessage({ includeWorkspace = true } = {}) {
    return this.open?.kind === 'message' && (includeWorkspace || !this.open.workspaceDetails);
  }

  // ---- reasoning (thinking + diagnostic details) ---------------------------------
  finishWorkspaceThinking(group) {
    if (!group.workspaceThinking) return;
    group.workspaceDetails.push(group.workspaceThinking);
    group.workspaceThinking = '';
  }

  closeThinking() {
    if (this.open?.workspaceDetails) this.finishWorkspaceThinking(this.open);
    else this.closeOpen('commentary');
  }

  reasoningDelta(delta, { marker } = {}) {
    if (!delta) return;
    if (this.open?.workspaceDetails && !marker) {
      // Keep the activity streaming across internal reasoning between workspace calls.
      this.open.workspaceThinking = (this.open.workspaceThinking ?? '') + delta;
      return;
    }
    if (this.open?.kind !== 'reasoning') {
      this.closeOpen('commentary');
      const item = { id: rid('rs_ccb_'), type: 'reasoning', summary: [], encrypted_content: marker ?? null };
      this.open = { kind: 'reasoning', item, text: '', held: '' };
      this.send('response.output_item.added', { output_index: this.outputIndex, item });
      this.send('response.reasoning_summary_part.added', {
        item_id: item.id,
        output_index: this.outputIndex,
        summary_index: 0,
        part: { type: 'summary_text', text: '' },
      });
    }
    this.append(delta);
  }

  // A complete one-shot reasoning item.
  reasoning(text, opts) {
    if (this.open?.workspaceDetails && !opts?.marker) {
      this.finishWorkspaceThinking(this.open);
      if (text) this.open.workspaceDetails.push(text);
      return;
    }
    this.closeOpen('commentary');
    this.reasoningDelta(text, opts);
    this.closeOpen('commentary');
  }

  // Invisible item carrying the session marker so the next request can be matched.
  marker(marker) {
    this.closeOpen('commentary');
    const item = { id: rid('rs_ccb_'), type: 'reasoning', summary: [], encrypted_content: marker };
    this.send('response.output_item.added', { output_index: this.outputIndex, item });
    this.send('response.output_item.done', { output_index: this.outputIndex, item });
    this.output.push(item);
    this.outputIndex++;
  }

  // ---- native web search cards --------------------------------------------
  webSearchStart(action) {
    this.closeOpen('commentary');
    const item = { id: rid('ws_ccb_'), type: 'web_search_call', status: 'in_progress', action };
    this.send('response.output_item.added', { output_index: this.outputIndex, item });
    const handle = { item, outputIndex: this.outputIndex };
    this.outputIndex++;
    return handle;
  }

  webSearchDone(handle) {
    // Codex clears its active item on completion, so finish live workspace text before closing the web card.
    if (this.open?.workspaceDetails) this.closeOpen('commentary');
    const item = { ...handle.item, status: 'completed' };
    this.send('response.output_item.done', { output_index: handle.outputIndex, item });
    this.output.push(item);
  }

  // A call for Codex to run with its own tool executor (see src/codexTools.js).
  codexToolCall({ callId, entry, args }) {
    this.closeOpen('commentary');
    const item = entry.custom
      ? { id: rid('ctc_ccb_'), type: 'custom_tool_call', status: 'completed', call_id: callId, name: entry.name, input: String(args.input ?? '') }
      : { id: rid('fc_ccb_'), type: 'function_call', call_id: callId, name: entry.name, ...(entry.namespace ? { namespace: entry.namespace } : {}), arguments: JSON.stringify(args) };
    if (!entry.custom && entry.namespace === 'collaboration' && ['spawn_agent', 'send_message', 'followup_task'].includes(entry.name)) {
      item.encrypted_function_args = []; // Codex treats an omitted field as encrypted collaboration text; Claude supplies plaintext, so declare it before Codex delivers the message.
    }
    this.send('response.output_item.added', { output_index: this.outputIndex, item });
    this.send('response.output_item.done', { output_index: this.outputIndex, item });
    this.output.push(item);
    this.outputIndex++;
  }

  compaction(encryptedContent) {
    this.closeOpen('commentary');
    const item = { id: rid('cmp_ccb_'), type: 'compaction', encrypted_content: encryptedContent };
    this.send('response.output_item.added', { output_index: this.outputIndex, item });
    this.send('response.output_item.done', { output_index: this.outputIndex, item });
    this.output.push(item);
    this.outputIndex++;
  }

  // ---- closing ---------------------------------------------------------------
  closeOpen(phase) {
    const o = this.open;
    if (!o) return;
    this.sendDelta(o.held); // The text ended, so it was not the key.
    this.open = null;
    if (o.kind === 'message') {
      const content = [{ type: 'output_text', text: o.text, annotations: [] }];
      this.send('response.output_text.done', {
        item_id: o.item.id,
        output_index: this.outputIndex,
        content_index: 0,
        text: o.text,
      });
      this.send('response.content_part.done', {
        item_id: o.item.id,
        output_index: this.outputIndex,
        content_index: 0,
        part: content[0],
      });
      const item = { ...o.item, status: 'completed', content, phase: o.workspaceDetails ? 'commentary' : phase };
      this.send('response.output_item.done', { output_index: this.outputIndex, item });
      this.output.push(item);
    } else {
      this.send('response.reasoning_summary_text.done', {
        item_id: o.item.id,
        output_index: this.outputIndex,
        summary_index: 0,
        text: o.text,
      });
      this.send('response.reasoning_summary_part.done', {
        item_id: o.item.id,
        output_index: this.outputIndex,
        summary_index: 0,
        part: { type: 'summary_text', text: o.text },
      });
      const item = { ...o.item, summary: [{ type: 'summary_text', text: o.text }] };
      this.send('response.output_item.done', { output_index: this.outputIndex, item });
      this.output.push(item);
    }
    this.outputIndex++;
    if (o.workspaceDetails) {
      this.finishWorkspaceThinking(o);
      if (o.workspaceDetails.length) this.reasoning(o.workspaceDetails.join('\n\n'));
    }
  }

  // endTurn=false tells Codex to run this response's tool calls and send their results back.
  // consumed overrides the tokens counted from `usage`; null means they are unknown. usageFollows leaves the
  // counting to a later response of the same turn. outcome is 'failed' when the reply only explains a failure.
  complete(usage, { endTurn = true, consumed = consumedFromResponses(usage), usageFollows = false, outcome = 'completed' } = {}) {
    this.closeOpen('final_answer');
    this.send('response.completed', {
      response: this.responseObject('completed', { usage, end_turn: endTurn }),
    });
    if (usageFollows) this.usageReported = true;
    else this.reportUsage(outcome, consumed);
    this.end();
  }

  // Default to non-retryable; Codex may rerun a provider after a server error.
  // `consumed` keeps the tokens of a reply the provider billed before the turn failed.
  fail(message, code = 'invalid_prompt', { consumed = null } = {}) {
    this.closeOpen('commentary');
    this.send('response.failed', {
      response: this.responseObject('failed', { error: { code, message } }),
    });
    this.reportUsage('failed', consumed);
    this.end();
  }

  reportUsage(outcome, consumed) {
    if (this.usageReported) return;
    this.usageReported = true;
    this.onUsage?.(outcome, consumed);
  }

  // Ends a response that neither completed nor failed, such as one Codex cancelled, without sending
  // anything more. `consumed` keeps the tokens the provider billed before then.
  end({ consumed = null } = {}) {
    if (this.closed) return;
    this.closed = true;
    this.reportUsage('incomplete', consumed);
    if (!this.res.writableEnded) this.res.end();
  }
}

export function usageObject({ input = 0, cached = 0, output = 0, total } = {}) {
  return {
    input_tokens: input,
    input_tokens_details: { cached_tokens: cached },
    output_tokens: output,
    output_tokens_details: { reasoning_tokens: 0 },
    total_tokens: total ?? input + output,
  };
}
