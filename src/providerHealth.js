// Remembers the last problem each API connection had during a turn: a refused key, exhausted
// credit or an outage. The next answered turn clears it. Kept in memory only: a restart forgets
// problems, and the next turn finds them again.

/** The problems the app can explain, in the order of how much the user must do. */
export const PROBLEM_KINDS = Object.freeze(['auth', 'credits', 'unavailable']);

const problems = new Map(); // connection id -> { kind, since, lastAt, isCurrent }

/**
 * Records how a turn on a connection ended: a problem kind, or null when the provider answered.
 * `isCurrent` tells whether the connection still uses the key the turn started with. The outcome of
 * another key says nothing about this one, so it is ignored, and its problem ends when the key changes.
 */
export function noteProviderOutcome(connection, kind, { now = Date.now(), isCurrent = () => true } = {}) {
  if (!isCurrent()) return;
  if (!kind) { problems.delete(connection); return; }
  if (!PROBLEM_KINDS.includes(kind)) return;
  const previous = problems.get(connection);
  // The app compares the last failure with the moment a key was replaced or proved.
  problems.set(connection, { kind, since: previous?.kind === kind && previous.isCurrent() ? previous.since : now, lastAt: now, isCurrent });
}

/**
 * The current problems, oldest first. Only identifiers and kinds: never provider messages, which can quote account details.
 * Problems of connections that `isCurrent` rejects, such as removed accounts, are forgotten, including ones a turn
 * that started before the removal reported late. So are problems of a key that was replaced.
 */
export function providerProblems(isCurrent = () => true) {
  for (const [connection, problem] of problems) if (!isCurrent(connection) || !problem.isCurrent()) problems.delete(connection);
  return [...problems].map(([connection, { kind, since, lastAt }]) => ({ connection, kind, since, lastAt })).sort((a, b) => a.since - b.since);
}
