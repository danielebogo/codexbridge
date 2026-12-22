// Remembers the last problem each API connection had during a turn: a refused key, exhausted
// credit or an outage. The next answered turn clears it. Kept in memory only: a restart forgets
// problems, and the next turn finds them again.

/** The problems the app can explain, in the order of how much the user must do. */
export const PROBLEM_KINDS = Object.freeze(['auth', 'credits', 'unavailable']);

const problems = new Map(); // connection id -> { kind, since }

/** Records how a turn on a connection ended: a problem kind, or null when the provider answered. */
export function noteProviderOutcome(connection, kind, now = Date.now()) {
  if (!kind) { problems.delete(connection); return; }
  if (!PROBLEM_KINDS.includes(kind)) return;
  if (problems.get(connection)?.kind !== kind) problems.set(connection, { kind, since: now });
}

/**
 * The current problems, oldest first. Only identifiers and kinds: never provider messages, which can quote account details.
 * Problems of connections that `isCurrent` rejects, such as removed accounts, are forgotten, including ones a turn
 * that started before the removal reported late.
 */
export function providerProblems(isCurrent = () => true) {
  for (const connection of problems.keys()) if (!isCurrent(connection)) problems.delete(connection);
  return [...problems].map(([connection, { kind, since }]) => ({ connection, kind, since })).sort((a, b) => a.since - b.since);
}
