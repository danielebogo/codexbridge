// Lists the models of an OpenAI-compatible API, for discovery. Kept apart from the turn adapter,
// so that reading a catalog loads nothing that runs turns.
// Failure modes: an endpoint that is down, a refused key, a redirect, and a list that is not
// a catalog. Errors never quote the key.

/**
 * Lists the models an API connection offers, from its OpenAI-compatible `/models`. Reading the
 * list costs nothing. A refused key is marked `signedOut`, so the app can ask for another one.
 */
export async function listApiModels({ connection, apiKey, timeoutMs = 15_000 }) {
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
  const models = new Map();
  for (const entry of entries) {
    if (typeof entry?.id !== 'string' || !entry.id.trim() || models.has(entry.id)) continue;
    const displayName = typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : entry.id;
    const context = entry.context_length;
    // OpenRouter lists what a model accepts. Other APIs say nothing, so their models offer no effort levels.
    const efforts = Array.isArray(entry.supported_parameters) && entry.supported_parameters.includes('reasoning') ? ['low', 'medium', 'high'] : [];
    models.set(entry.id, { slug: entry.id, displayName, provider: connection.provider, model: entry.id, discovered: true, reasoningEfforts: efforts, ...(Number.isSafeInteger(context) && context > 0 ? { contextWindow: context } : {}) });
  }
  if (!models.size) throw new Error(`${name} lists no models.`);
  return [...models.values()];
}
