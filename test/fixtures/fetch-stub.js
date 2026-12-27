// Preload that answers NVIDIA NIM and Anthropic in place of the real services and records each request,
// so a test can follow a whole command without reaching the network. Other hosts than this Mac are refused.
import fs from 'node:fs';

const original = globalThis.fetch;
const record = process.env.FETCH_STUB_RECORD;
const catalog = JSON.parse(process.env.FETCH_STUB_CATALOG ?? '{"data":[]}');
const chatStatus = Number(process.env.FETCH_STUB_CHAT_STATUS ?? 200);

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  if (['127.0.0.1', 'localhost'].includes(url.hostname)) return original(input, init);
  if (url.origin === 'https://api.anthropic.com' && url.pathname === '/v1/models') {
    const status = Number(process.env.FETCH_STUB_ANTHROPIC_STATUS ?? 200);
    fs.appendFileSync(record, `${JSON.stringify({ method: init.method ?? 'GET', path: url.pathname, apiKey: init.headers?.['x-api-key'] })}\n`);
    return new Response(JSON.stringify(status === 200 ? { data: [{ id: 'claude-opus-5-5' }] } : { error: { type: 'authentication_error' } }), { status });
  }
  if (url.hostname !== 'integrate.api.nvidia.com') throw new Error(`The test stub refuses a request to ${url.origin}.`);
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(init.body) : undefined;
  fs.appendFileSync(record, `${JSON.stringify({ method, path: url.pathname, model: body?.model, authorization: init.headers?.authorization })}\n`);
  const json = (status, value) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
  if (method === 'GET' && url.pathname === '/v1/models') return json(200, catalog);
  if (method === 'POST' && url.pathname === '/v1/chat/completions') {
    return chatStatus === 200
      ? json(200, { choices: [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'length' }] })
      : json(chatStatus, { status: chatStatus, detail: 'Authorization failed' });
  }
  return json(404, {});
};
