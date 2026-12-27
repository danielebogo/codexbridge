// Counts tokens and estimated costs per local day and route, for the app's Usage page. Only counts
// are kept: never prompts, replies, keys, addresses or file names.
//
// Failure modes: providers that report no usage (counted as missing, never as zero), paid routes
// without a price (counted as unpriced, never as free), price changes (each turn keeps the price it
// ran at), failed or abandoned requests, an unreadable file (kept aside, never overwritten) and many
// turns ending together (writes are coalesced and run one at a time).
import fs from 'node:fs';
import path from 'node:path';

export const USAGE_FILE = 'usage.json';

/** Days kept, so a year can be compared with the one before without the file growing forever. */
const RETAIN_DAYS = 400;

/** Billing types whose turns cost money, so a turn without a price is an unknown cost. */
const PAID = new Set(['metered', 'credits']);

/** The local calendar day of a moment, such as `2026-12-22`. */
export function localDay(date) {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Tokens a Responses usage object reports, or null when the provider reported none. */
export function consumedFromResponses(usage) {
  const total = usage?.input_tokens ?? 0;
  const cacheRead = usage?.input_tokens_details?.cached_tokens ?? 0;
  const output = usage?.output_tokens ?? 0;
  if (!total && !output) return null;
  return { input: Math.max(0, total - cacheRead), cacheRead, cacheWrite: 0, output };
}

/** Dollars a turn cost: the provider's own figure when it gives one, otherwise an estimate from the route's price, or null. */
export function turnCost(consumed, pricing) {
  if (Number.isFinite(consumed.cost) && consumed.cost >= 0) return consumed.cost;
  if (!pricing) return null;
  // Cached tokens are priced as input, so the estimate errs high rather than low.
  const input = consumed.input + consumed.cacheRead + consumed.cacheWrite;
  return (input * pricing.input + consumed.output * pricing.output) / 1_000_000;
}

/** Reads a saved record. Throws when the file exists but is not a usage record. */
export function readUsage(file) {
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error.code === 'ENOENT') return { version: 1, days: {} };
    throw error;
  }
  const saved = JSON.parse(text);
  if (saved?.version !== 1 || !saved.days || typeof saved.days !== 'object' || Array.isArray(saved.days)) throw new Error('not a usage record');
  return saved;
}

/** A token count as a number: text is read, and fractional, negative or missing values count as zero. */
function tokenCount(value) {
  const count = typeof value === 'number' || (typeof value === 'string' && value.trim()) ? Number(value) : NaN;
  return Number.isSafeInteger(count) && count >= 0 ? count : 0; // The app reads whole counts it can hold.
}

/** The counts of one route on one day, before any turn. */
function emptyRoute(model, connection) {
  return {
    provider: connection.provider, connection: connection.id, model: model.model ?? model.claudeModel ?? model.slug,
    name: model.alias ?? model.displayName ?? model.slug, billing: connection.billing,
    turns: 0, failed: 0, incomplete: 0, withoutUsage: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0,
  };
}

/**
 * Keeps the usage record of the bridge in `home`, in memory and on disk. The file is read at the
 * first turn, so a bridge that never runs one never touches it. `record` never throws, so counting
 * can never break a turn.
 */
export function createUsageStore(home, { log, now = () => new Date() } = {}) {
  const file = path.join(home, USAGE_FILE);
  let usage = null;

  function load() {
    try { return readUsage(file); } catch (error) {
      // Keep the old file for inspection rather than replacing what the user may want back.
      try { fs.renameSync(file, `${file}.unreadable`); } catch {}
      log?.error(`The usage record could not be read (${error.message}). It was kept as ${USAGE_FILE}.unreadable and a new one started.`);
      return { version: 1, days: {} };
    }
  }
  let writing = null;
  let dirty = false;

  function prune(today) {
    const oldest = new Date(today);
    oldest.setDate(oldest.getDate() - RETAIN_DAYS);
    const cutoff = localDay(oldest);
    for (const day of Object.keys(usage.days)) if (day < cutoff) delete usage.days[day];
  }

  /** Writes until nothing is pending. A failed write keeps the usage pending for the next write or `flush`. */
  async function save() {
    while (dirty) {
      dirty = false;
      const temporary = `${file}.${process.pid}.tmp`;
      try {
        await fs.promises.writeFile(temporary, JSON.stringify(usage), { mode: 0o600 });
        await fs.promises.rename(temporary, file);
      } catch (error) {
        dirty = true;
        log?.error(`The usage record could not be saved: ${error.message}`);
        break;
      }
    }
    writing = null;
  }

  /** Waits for the pending write, then tries once more if it failed, so a passing error at shutdown loses nothing. */
  async function flush() {
    while (writing) await writing;
    if (!dirty) return;
    writing = save();
    await writing;
    if (dirty) log?.error(`The usage of the latest turns is not saved yet. Check that ${home} can be written; the bridge tries again at the next turn.`);
  }

  /**
   * Counts one request that ended. `outcome` is `completed`, `failed` or `incomplete`, and
   * `consumed` the tokens it used, or null when the provider did not say. It can hold only a cost.
   */
  function record({ model, connection, outcome, consumed }) {
    try {
      usage ??= load();
      const today = now();
      const day = localDay(today);
      if (!usage.days[day]) { usage.days[day] = {}; prune(today); }
      const route = usage.days[day][model.slug] ??= emptyRoute(model, connection);
      // The latest name and billing describe the route; earlier days keep theirs.
      route.name = model.alias ?? model.displayName ?? route.name;
      route.billing = connection.billing;
      route.turns += 1;
      if (outcome === 'failed') route.failed += 1;
      else if (outcome === 'incomplete') route.incomplete += 1;
      else if (consumed?.input === undefined) route.withoutUsage += 1;
      if (consumed) {
        const tokens = { cost: consumed.cost };
        for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
          tokens[key] = tokenCount(consumed[key]);
          route[key] += tokens[key];
        }
        if (PAID.has(connection.billing)) {
          const cost = turnCost(tokens, model.pricing);
          if (cost === null) route.unpriced += 1;
          // Rounded far below a cent only to drop floating-point noise, so tiny costs still add up.
          else route.cost = Math.round((route.cost + cost) * 1e12) / 1e12;
        }
      }
      dirty = true;
      writing ??= save();
    } catch (error) {
      log?.error(`A turn's usage could not be counted: ${error.message}`);
    }
  }

  return {
    record,
    /** Waits until everything counted so far is on disk, or logs that it could not be saved. Never rejects. */
    flush,
    /** The record as it stands, for tests and diagnostics. */
    snapshot: () => (usage ??= load()),
  };
}
