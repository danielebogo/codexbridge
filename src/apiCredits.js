// Reads what is left on an API account, for the Low credit notification and the Providers list.
// Reading it costs nothing. Only hosts whose balance API CodexBar documents are read, each with the
// account's own key and in the way CodexBar reads it (github.com/steipete/CodexBar).
//
// Failure modes: a refused key (signedOut), a key the provider does not let read the balance
// (notPermitted: its requests can still work, so the balance is only unavailable), an endpoint
// that is down, slow or redirects, and an answer that is not a balance (failed). The key never
// appears in a result. An OpenRouter key's spending cap is read on its own, so either survives the
// other's failure, and a cap that could not be read is reported as `keyProblem`.

/** Custom endpoints whose balance can be read, by host. */
const KNOWN_HOSTS = {
  'api.deepseek.com': { kind: 'deepseek' },
  'api.moonshot.ai': { kind: 'moonshot', currency: 'USD' },
  'api.moonshot.cn': { kind: 'moonshot', currency: 'CNY' },
  'api.siliconflow.com': { kind: 'siliconflow', currency: 'USD' },
  'api.siliconflow.cn': { kind: 'siliconflow', currency: 'CNY' },
  'api.abliteration.ai': { kind: 'abliteration' },
  'api.atlascloud.ai': { kind: 'atlascloud' },
  'ai-gateway.vercel.sh': { kind: 'vercel' },
};

/** The balance request of each kind of host, relative to its origin. */
const PATHS = {
  deepseek: '/user/balance',
  moonshot: '/v1/users/me/balance',
  siliconflow: '/v1/user/info',
  abliteration: '/v1/credits',
  atlascloud: '/public/v1/balance',
  vercel: '/v1/credits',
};

/** Turns each kind of answer into the dollars, or yuan, left. Throws on anything else. */
const READERS = {
  deepseek(data) {
    const infos = Array.isArray(data?.balance_infos) ? data.balance_infos : [];
    const total = (info) => amount(info.total_balance);
    const pick = infos.find((info) => info.currency === 'USD' && total(info) > 0)
      ?? infos.find((info) => total(info) > 0)
      ?? infos.find((info) => info.currency === 'USD')
      ?? infos[0];
    if (!pick || !['USD', 'CNY'].includes(pick.currency)) throw new Error('failed');
    return { remaining: total(pick), currency: pick.currency };
  },
  moonshot(data) {
    if (data?.code !== 0 || data.status !== true) throw new Error('failed');
    return { remaining: amount(data.data?.available_balance) };
  },
  siliconflow(data) {
    if (data?.code !== 20000 || data.status !== true) throw new Error('failed');
    return { remaining: amount(data.data?.totalBalance) };
  },
  abliteration(data) {
    return totals(data?.data);
  },
  atlascloud(data) {
    if (data?.object !== 'balance' || data.scope !== 'account' || data.available?.currency !== 'usd') throw new Error('failed');
    return { remaining: amount(data.available.value) };
  },
  vercel(data) {
    return { remaining: amount(data?.balance) };
  },
};

/**
 * Where an account's balance can be read, or null when its provider offers no balance an API key
 * may read. NVIDIA NIM has no credit any more, only rate limits.
 */
export function creditSource(connection) {
  if (connection.provider === 'openrouter') return { kind: 'openrouter', origin: connection.baseUrl };
  if (connection.provider !== 'custom') return null;
  let url;
  try { url = new URL(connection.baseUrl); } catch { return null; }
  const known = url.protocol === 'https:' ? KNOWN_HOSTS[url.hostname] : undefined;
  return known ? { ...known, origin: url.origin } : null;
}

/** The account's remaining credit, or why it could not be read. */
export async function readCredits({ connection, apiKey, source = creditSource(connection), timeoutMs = 10_000 }) {
  const account = connection.id;
  const currency = source?.currency ?? 'USD';
  if (!source) return { account, currency, problem: 'failed' };
  const get = (url) => getJson(url, apiKey, timeoutMs);
  if (source.kind === 'openrouter') {
    const [balance, cap] = await Promise.all([
      get(`${source.origin}/credits`).then((data) => totals(data?.data)).catch((error) => ({ problem: problemOf(error) })),
      // A key without a cap gives nothing; a cap that could not be read says why, so the two stay apart.
      get(`${source.origin}/key`).then((data) => keyCap(data?.data)).catch((error) => ({ keyProblem: problemOf(error) })),
    ]);
    return { account, currency, ...balance, ...cap };
  }
  try {
    const reading = READERS[source.kind](await get(`${source.origin}${PATHS[source.kind]}`));
    return { account, currency: reading.currency ?? currency, remaining: reading.remaining };
  } catch (error) {
    return { account, currency, problem: problemOf(error) };
  }
}

/** Credit bought minus credit used, as OpenRouter and abliteration report them. */
function totals(data) {
  const total = amount(data?.total_credits);
  const used = amount(data?.total_usage);
  return { remaining: round(Math.max(0, total - used)) };
}

/**
 * An OpenRouter key's spending cap and what is left of it, or nothing when the key has none.
 * It is not the account balance: a key can have cap left on an empty account, and the reverse.
 * A cap that says neither what is left nor what was used gives the cap and `keyProblem`, and an
 * answer without the limit gives only `keyProblem`: only `limit: null` means that the key has no cap.
 */
function keyCap(data) {
  if (!data || typeof data !== 'object' || !Object.hasOwn(data, 'limit')) return { keyProblem: 'failed' };
  if (data.limit === null) return null;
  const limit = optionalAmount(data.limit);
  if (limit < 0) return { keyProblem: 'failed' };
  const left = optionalAmount(data.limit_remaining);
  const used = optionalAmount(data.usage);
  if (left === null && used === null) return { keyLimit: limit, keyProblem: 'failed' };
  const remaining = left ?? limit - used;
  return { keyLimit: limit, keyRemaining: round(Math.min(limit, Math.max(0, remaining))) };
}

/** GETs JSON with the key, refusing redirects so the key cannot follow one elsewhere. */
async function getJson(url, apiKey, timeoutMs) {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
    redirect: 'manual',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.status === 401) throw new Error('signedOut');
  if (response.status === 403) throw new Error('notPermitted');
  if (!response.ok) throw new Error('failed');
  return response.json();
}

/** The problem a failed read stands for. Network errors and unexpected answers are `failed`. */
function problemOf(error) {
  return ['signedOut', 'notPermitted'].includes(error?.message) ? error.message : 'failed';
}

/** A finite amount from a number or a numeric string. Throws on anything else. */
function amount(value) {
  const number = optionalAmount(value);
  if (number === null) throw new Error('failed');
  return number;
}

/** A finite amount, null when absent. Throws on a value that is not an amount. */
function optionalAmount(value) {
  if (value === null || value === undefined) return null;
  const number = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof number !== 'number' || !Number.isFinite(number)) throw new Error('failed');
  return number;
}

/** Rounds to a millionth, so subtraction leaves no binary noise. */
function round(value) {
  return Math.round(value * 1_000_000) / 1_000_000;
}
