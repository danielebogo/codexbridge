// Lists the models of an OpenAI-compatible API, for discovery. Kept apart from the turn adapter,
// so that reading a catalog loads nothing that runs turns.
// Failure modes: an endpoint that is down, a refused key, a redirect, a list that is not
// a catalog, and a list that answers anyone, so it cannot prove the key. Errors never quote the key.
import { providerRegistry } from './providerRegistry.js';

/** Dollars per million input and output tokens, from OpenRouter's dollars per token, or null when unknown. */
function pricePerMillion(pricing) {
  const perMillion = (value) => {
    const price = typeof value === 'string' && value.trim() ? Number(value) : NaN;
    return Number.isFinite(price) && price >= 0 ? Math.round(price * 1e10) / 1e4 : null;
  };
  const input = perMillion(pricing?.prompt);
  const output = perMillion(pricing?.completion);
  return input === null || output === null ? null : { input, output };
}

/**
 * Reads every entry of an API connection's OpenAI-compatible `/models`, before any filter. Reading
 * the list costs nothing. A refused key is marked `signedOut`, so the app can ask for another one.
 */
export async function readApiCatalog({ connection, apiKey, timeoutMs = 15_000 }) {
  const { name } = connection;
  let response;
  try {
    response = await fetch(`${connection.baseUrl}/models`, { headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new Error(`Could not reach ${name}. Check the connection and the address saved for it.`);
  }
  if (response.status === 401 || response.status === 403) throw Object.assign(new Error(`${name} refused its API key. Replace the key in Codex Bridge.`), { signedOut: true });
  if (!response.ok) throw new Error(`${name} could not list its models (HTTP ${response.status}). Try again later.`);
  let entries;
  try { entries = (await response.json())?.data; } catch { entries = null; }
  if (!Array.isArray(entries)) throw new Error(`${name} sent a model list the bridge could not read.`);
  return entries;
}

/**
 * Whether an API refuses to list its models without a key, so that a list read with one proves it.
 * Only a refusal counts: an outage, a rate limit or no answer says nothing about the key.
 */
export async function needsKeyToListModels({ connection, timeoutMs = 15_000 }) {
  try {
    const response = await fetch(`${connection.baseUrl}/models`, { headers: { accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    response.body?.cancel().catch(() => {});
    return response.status === 401 || response.status === 403;
  } catch { return false; }
}

/**
 * Proves an Anthropic key by reading the first page of its model list, which starts no message. Claude
 * Code lists its models without asking Anthropic, so its answer says nothing about the key. A refused
 * key is marked `signedOut`.
 */
export async function verifyAnthropicKey({ connection, apiKey, timeoutMs = 15_000 }) {
  const { name } = connection;
  let response;
  try {
    response = await fetch(`${connection.baseUrl}/v1/models`, { headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', accept: 'application/json' }, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new Error(`Could not reach Anthropic for ${name}. Check the connection.`);
  }
  if (!response.ok) response.body?.cancel().catch(() => {});
  if (response.status === 401 || response.status === 403) throw Object.assign(new Error(`${name} refused its API key. Replace the key in Codex Bridge.`), { signedOut: true });
  if (!response.ok) throw new Error(`${name} could not check its API key (HTTP ${response.status}). Try again later.`);
  let reply;
  try { reply = await response.json(); } catch { reply = null; }
  // Anthropic always lists some models; anything else did not come from that endpoint.
  const isList = isObject(reply) && reply.error === undefined && Array.isArray(reply.data) && reply.data.length > 0 && reply.data.every((entry) => typeof entry?.id === 'string');
  if (!isList) throw new Error(`${name} sent a reply the bridge could not read while checking its API key. Try again later.`);
}

/** The catalog entries that can work in Codex, as bridge models. */
export function apiModelsFromCatalog(connection, entries) {
  const { name } = connection;
  const models = new Map();
  for (const entry of entries) {
    if (typeof entry?.id !== 'string' || !entry.id.trim() || models.has(entry.id)) continue;
    const parameters = Array.isArray(entry.supported_parameters) ? entry.supported_parameters : null;
    // Codex works through tool calls, so a model known not to take tools cannot work there.
    if (parameters && !parameters.includes('tools')) continue;
    const displayName = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.id;
    const context = entry.context_length;
    // OpenRouter lists what a model accepts. Other APIs say nothing, so their models offer no effort levels.
    const efforts = parameters?.includes('reasoning') ? ['low', 'medium', 'high'] : [];
    const images = Array.isArray(entry.architecture?.input_modalities) && entry.architecture.input_modalities.includes('image');
    const pricing = pricePerMillion(entry.pricing);
    models.set(entry.id, { slug: entry.id, displayName, provider: connection.provider, model: entry.id, discovered: true, reasoningEfforts: efforts, ...(Number.isSafeInteger(context) && context > 0 ? { contextWindow: context } : {}), ...(images ? { inputModalities: ['text', 'image'] } : {}), ...(pricing ? { pricing } : {}) });
  }
  if (!models.size) throw new Error(`${name} lists no models.`);
  return [...models.values()];
}

/** Whether `value` is a plain JSON object. */
function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Proves an API key works where the model list answers anyone, as NVIDIA NIM's and OpenRouter's do.
 * OpenRouter reads its free key endpoint. NIM has none, so a one-token chat goes to a model the
 * account lists in `listed`, its catalog's IDs before any filter: the trial bills nothing but counts
 * the request. Other endpoints already refused a wrong key while listing, so they are not asked
 * again. A provider that cannot list its models gets the one-token chat too, for the first model the
 * account names. An account paused by the budget sends no chat. A refused key is marked `signedOut`; a reply without the provider's own shape fails.
 *
 * Returns whether the key was proved here.
 */
export async function verifyApiKey({ connection, apiKey, listed, timeoutMs = 15_000 }) {
  const { name } = connection;
  const { keyCheckPath, keyCheckModels, listsModels } = providerRegistry[connection.provider] ?? {};
  let request;
  if (keyCheckPath) {
    // OpenRouter describes the key it was given; anything else did not come from that endpoint.
    request = { method: 'GET', path: keyCheckPath, accepts: (reply) => isObject(reply?.data) && typeof reply.data.label === 'string' && typeof reply.data.usage === 'number' };
  } else if ((keyCheckModels || listsModels === false) && !connection.paused) {
    // An unknown model is refused before the key is, so only a listed one can prove it.
    const model = keyCheckModels ? keyCheckModels.find((candidate) => listed.includes(candidate)) : listed[0];
    if (!model) throw new Error(`Could not check ${name}'s API key: it lists none of the models used for the check. Update Codex Bridge.`);
    request = {
      method: 'POST', path: '/chat/completions',
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1, stream: false }),
      // One token can end the reply before any text, so the message may be empty.
      accepts: (reply) => Array.isArray(reply?.choices) && isObject(reply.choices[0]) && isObject(reply.choices[0].message),
    };
  } else {
    return false;
  }
  let response;
  try {
    response = await fetch(`${connection.baseUrl}${request.path}`, {
      method: request.method,
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json', ...(request.body ? { 'content-type': 'application/json' } : {}) },
      body: request.body, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error(`Could not reach ${name}. Check the connection and the address saved for it.`);
  }
  // The status alone answers a refusal, so its body is neither awaited nor kept.
  if (response.status === 401 || response.status === 403) {
    response.body?.cancel().catch(() => {});
    throw Object.assign(new Error(`${name} refused its API key. Replace the key in Codex Bridge.`), { signedOut: true });
  }
  if (!response.ok) {
    response.body?.cancel().catch(() => {});
    throw new Error(`${name} could not check its API key (HTTP ${response.status}). Try again later.`);
  }
  let reply;
  try { reply = await response.json(); } catch { reply = null; }
  if (!isObject(reply) || reply.error !== undefined || !request.accepts(reply)) throw new Error(`${name} sent a reply the bridge could not read while checking its API key. Try again later.`);
  return true;
}
