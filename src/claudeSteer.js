import { isPromptMessage } from './codexInput.js';

const MAX_RECENT_CHATS = 128;

function knownId(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 128;
}

function stopResponse(response) {
  if (response && !response.writableEnded && !response.destroyed) response.destroy();
}

function promptIndex(input, id) {
  return input.findLastIndex((item) => item?.id === id && isPromptMessage(item));
}

export class ClaudeSteer {
  chats = new Map();

  inspect(threadId, turnId, model, input) {
    if (!knownId(threadId) || !knownId(turnId) || !Array.isArray(input)) return null;
    const index = input.findLastIndex(isPromptMessage);
    const userId = input[index]?.id;
    if (!knownId(userId)) return null;
    const entry = this.chats.get(threadId);
    let replaces = null;
    if (entry?.turnId === turnId && entry.model === model) {
      const anchor = entry.pending?.userId ?? entry.active?.userId ?? entry.delivered?.userId;
      if (knownId(anchor)) {
        const priorIndex = promptIndex(input, anchor);
        if (priorIndex >= 0 && priorIndex < index) replaces = entry;
      }
    }
    return { threadId, turnId, model, userId, replaces };
  }

  claim(info, response, slot) {
    const { threadId, turnId, model, userId, replaces } = info;
    const entry = replaces ?? { turnId, model, pending: null, active: null, delivered: null };
    stopResponse(entry.pending?.response);
    stopResponse(entry.active?.response);
    let resolve;
    const finished = new Promise((done) => { resolve = done; });
    const attempt = {
      userId,
      response,
      slot,
      finished,
      previous: entry.active?.finished,
      start: () => {
        if (response.destroyed || entry.pending !== attempt || this.chats.get(threadId) !== entry) return false;
        entry.pending = null;
        entry.active = attempt;
        return true;
      },
      resumeAfter: (input) => {
        if (!replaces || !entry.delivered) return null;
        const { sid, userId: deliveredId, marker, callIds, agentMessageIds } = entry.delivered;
        const user = promptIndex(input, deliveredId);
        if (user < 0) return null;
        const handoff = marker ? input.findLastIndex((item) => item?.encrypted_content === marker) : -1;
        return { sid, index: Math.max(user, handoff), callIds, agentMessageIds };
      },
      confirm: (sid, agentMessageIds) => {
        entry.delivered = { sid, userId, agentMessageIds: [...agentMessageIds] };
      },
      attach: (nextResponse) => { attempt.response = nextResponse; },
      acknowledge: (result) => {
        if (!entry.delivered) return;
        const { userId: deliveredId } = entry.delivered;
        const agentMessageIds = new Set([...entry.delivered.agentMessageIds, ...result.agentMessageIds]);
        entry.delivered = {
          ...entry.delivered,
          userId: result.userPromptId ?? deliveredId,
          marker: result.handoffMarker,
          callIds: result.callIds,
          agentMessageIds: [...agentMessageIds],
        };
        attempt.userId = entry.delivered.userId;
      },
      finish: () => {
        if (entry.pending === attempt) entry.pending = null;
        if (entry.active === attempt) entry.active = null;
        attempt.response = null;
        attempt.slot = null;
        resolve();
        this.trim();
      },
    };
    entry.pending = attempt;
    this.chats.delete(threadId);
    this.chats.set(threadId, entry);
    this.trim();
    return attempt;
  }

  clear(threadId) {
    this.chats.delete(threadId);
  }

  retireForGpt(threadId, input) {
    const entry = this.chats.get(threadId);
    if (!entry || !Array.isArray(input)) return;
    const promptIds = [entry.pending?.userId, entry.active?.userId, entry.delivered?.userId].filter(knownId);
    if (input.some((item) => promptIds.includes(item?.id) && isPromptMessage(item))) this.clear(threadId);
  }

  trim() {
    if (this.chats.size <= MAX_RECENT_CHATS) return;
    for (const [id, entry] of this.chats) {
      if (!entry.pending && !entry.active) this.chats.delete(id);
      if (this.chats.size <= MAX_RECENT_CHATS) break;
    }
  }
}
