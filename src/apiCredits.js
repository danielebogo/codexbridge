// Reads what is left of an OpenRouter account's credit, for the Low credit notification and the
// Providers list. Reading it costs nothing.
//
// Failure modes: a refused key (signedOut), a key OpenRouter does not let read the balance
// (notPermitted: its requests can still work, so the balance is only unavailable), an endpoint
// that is down, slow or redirects, and an answer that is not a balance (failed). The key never
// appears in a result.

/** The account's remaining credit in dollars, or why it could not be read. */
export async function readCredits({ connection, apiKey, timeoutMs = 10_000 }) {
  const account = connection.id;
  try {
    const response = await fetch(`${connection.baseUrl}/credits`, {
      headers: { authorization: `Bearer ${apiKey}`, accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (response.status === 401) return { account, problem: 'signedOut' };
    if (response.status === 403) return { account, problem: 'notPermitted' };
    if (!response.ok) return { account, problem: 'failed' };
    const { data } = await response.json();
    const { total_credits: total, total_usage: used } = data ?? {};
    if (![total, used].every((value) => typeof value === 'number' && Number.isFinite(value))) return { account, problem: 'failed' };
    return { account, remaining: Math.round((total - used) * 1_000_000) / 1_000_000 };
  } catch {
    return { account, problem: 'failed' };
  }
}
