// Failure modes of the usage record:
// - A provider that reports no usage, counted as zero tokens instead of as missing data
// - A paid route without a price, counted as free instead of as an unknown cost
// - A price change that rewrites the cost of turns already run
// - Subscription and free routes counted in the estimated cost
// - Failed or abandoned requests that disappear from the record
// - An unreadable file overwritten, or a crash instead of a fresh record
// - Many turns ending together, with writes that interleave or are lost
// - A failed write that drops the usage, or a shutdown that does not try to save it again
// - Prompts, replies or keys written to the record
// - Token counts sent as text, fractional counts, or costs too small to survive rounding, that add up wrongly
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createUsageStore, consumedFromResponses, localDay, readUsage, turnCost, USAGE_FILE } from '../src/usageStore.js';

const day = new Date(2026, 11, 22, 10, 30);
const metered = { id: 'custom-lab', provider: 'custom', name: 'Lab', method: 'api', billing: 'metered' };
const subscription = { id: 'claude', provider: 'claude', name: 'Claude Code', method: 'cli', billing: 'subscription' };
const free = { id: 'nim-nvidia-nim', provider: 'nim', name: 'NVIDIA NIM', method: 'api', billing: 'free' };
const priced = { slug: 'lab--model', displayName: 'Lab Model', provider: 'custom', connection: 'custom-lab', model: 'vendor/model', pricing: { input: 2, output: 10 } };

function home() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-usage-'));
}

function routeOn(store, slug, date = day) {
  return store.snapshot().days[localDay(date)][slug];
}

test('test_record_pricedRoute_addsTokensAndTheEstimatedCost', async () => {
  const store = createUsageStore(home(), { now: () => day });

  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1000, cacheRead: 500, cacheWrite: 0, output: 200 } });
  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 0 } });

  const route = routeOn(store, 'lab--model');
  assert.equal(route.turns, 2);
  assert.equal(route.input, 2000);
  assert.equal(route.cacheRead, 500);
  assert.equal(route.output, 200);
  assert.equal(route.billing, 'metered');
  assert.equal(route.name, 'Lab Model');
  assert.equal(route.connection, 'custom-lab');
  assert.equal(route.cost, 0.007);
  assert.equal(route.unpriced, 0);
});

test('test_record_reportedCost_isUsedInsteadOfTheEstimate', () => {
  const store = createUsageStore(home(), { now: () => day });

  store.record({ model: priced, connection: { ...metered, billing: 'credits' }, outcome: 'completed', consumed: { input: 1000, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0.0123 } });

  assert.equal(routeOn(store, 'lab--model').cost, 0.0123);
});

test('test_record_paidRouteWithoutPrice_isMarkedUnpriced', () => {
  const store = createUsageStore(home(), { now: () => day });

  store.record({ model: { ...priced, pricing: undefined }, connection: metered, outcome: 'completed', consumed: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } });

  const route = routeOn(store, 'lab--model');
  assert.equal(route.cost, 0);
  assert.equal(route.unpriced, 1);
  assert.equal(route.input, 10);
});

test('test_record_subscriptionAndFreeRoutes_costNothing', () => {
  const store = createUsageStore(home(), { now: () => day });

  store.record({ model: { slug: 'claude-opus', displayName: 'Opus', provider: 'claude', model: 'claude-opus' }, connection: subscription, outcome: 'completed', consumed: { input: 10, cacheRead: 0, cacheWrite: 4, output: 5 } });
  store.record({ model: { ...priced, slug: 'nim--model', connection: 'nim-nvidia-nim', pricing: undefined }, connection: free, outcome: 'completed', consumed: { input: 10, cacheRead: 0, cacheWrite: 0, output: 5 } });

  assert.equal(routeOn(store, 'claude-opus').cost, 0);
  assert.equal(routeOn(store, 'claude-opus').unpriced, 0);
  assert.equal(routeOn(store, 'claude-opus').cacheWrite, 4);
  assert.equal(routeOn(store, 'nim--model').cost, 0);
  assert.equal(routeOn(store, 'nim--model').unpriced, 0);
});

test('test_record_priceChange_keepsEarlierCosts', () => {
  const store = createUsageStore(home(), { now: () => day });
  const consumed = { input: 1_000_000, cacheRead: 0, cacheWrite: 0, output: 0 };

  store.record({ model: priced, connection: metered, outcome: 'completed', consumed });
  store.record({ model: { ...priced, pricing: { input: 4, output: 10 } }, connection: metered, outcome: 'completed', consumed });

  assert.equal(routeOn(store, 'lab--model').cost, 6);
});

test('test_record_tokenCountsAsText_areAddedAsNumbers', () => {
  const store = createUsageStore(home(), { now: () => day });

  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: '10', cacheRead: 'many', cacheWrite: -3, output: '5' } });

  const route = routeOn(store, 'lab--model');
  assert.equal(route.input, 10);
  assert.equal(route.cacheRead, 0);
  assert.equal(route.cacheWrite, 0);
  assert.equal(route.output, 5);
});

test('test_record_fractionalTokenCounts_areNotCounted', () => {
  const store = createUsageStore(home(), { now: () => day });

  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 2.5, cacheRead: '0.2', cacheWrite: 0.9, output: 7 } });

  const route = routeOn(store, 'lab--model');
  assert.deepEqual([route.input, route.cacheRead, route.cacheWrite, route.output], [0, 0, 0, 7]);
});

test('test_record_tinyCosts_addUpInsteadOfRoundingAway', () => {
  const store = createUsageStore(home(), { now: () => day });

  for (let turn = 0; turn < 10; turn += 1) {
    store.record({ model: priced, connection: { ...metered, billing: 'credits' }, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 0, cost: 0.0000004 } });
  }

  assert.ok(Math.abs(routeOn(store, 'lab--model').cost - 0.000004) < 1e-12);
});

test('test_record_missingUsageAndFailures_areCountedApart', () => {
  const store = createUsageStore(home(), { now: () => day });

  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: null });
  store.record({ model: priced, connection: metered, outcome: 'failed', consumed: null });
  store.record({ model: priced, connection: metered, outcome: 'incomplete', consumed: null });

  const route = routeOn(store, 'lab--model');
  assert.equal(route.turns, 3);
  assert.equal(route.withoutUsage, 1);
  assert.equal(route.failed, 1);
  assert.equal(route.incomplete, 1);
  assert.equal(route.input, 0);
  assert.equal(route.unpriced, 0);
});

test('test_record_manyTurnsAtOnce_areAllSavedWithoutContent', async () => {
  const directory = home();
  const store = createUsageStore(directory, { now: () => day });

  for (let turn = 0; turn < 50; turn++) store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });
  await store.flush();

  const file = path.join(directory, USAGE_FILE);
  const saved = readUsage(file);
  assert.equal(saved.days[localDay(day)]['lab--model'].turns, 50);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /baseUrl|apiKey|configDir/);
});

test('test_createUsageStore_savedRecord_continuesFromIt', async () => {
  const directory = home();
  const first = createUsageStore(directory, { now: () => day });
  first.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });
  await first.flush();

  const second = createUsageStore(directory, { now: () => day });
  second.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });

  assert.equal(routeOn(second, 'lab--model').turns, 2);
});

test('test_createUsageStore_unreadableFile_isKeptAsideAndStartsAgain', async () => {
  const directory = home();
  fs.writeFileSync(path.join(directory, USAGE_FILE), '{not json');
  const errors = [];

  const store = createUsageStore(directory, { now: () => day, log: { error: (message) => errors.push(message) } });
  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });
  await store.flush();

  assert.equal(routeOn(store, 'lab--model').turns, 1);
  assert.equal(fs.readFileSync(path.join(directory, `${USAGE_FILE}.unreadable`), 'utf8'), '{not json');
  assert.match(errors.join('\n'), /usage record could not be read/i);
});

test('test_flush_afterAFailedWrite_triesAgainAndSavesTheUsage', async () => {
  const directory = home();
  const file = path.join(directory, USAGE_FILE);
  const obstacle = `${file}.${process.pid}.tmp`; // A directory where the temporary file goes makes the write fail.
  fs.mkdirSync(obstacle);
  const errors = [];
  const log = { error: (message) => { errors.push(message); fs.rmSync(obstacle, { recursive: true, force: true }); } };
  const store = createUsageStore(directory, { now: () => day, log });

  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });
  await store.flush();

  assert.equal(errors.length, 1);
  assert.match(errors[0], /usage record could not be saved/);
  assert.equal(readUsage(file).days[localDay(day)]['lab--model'].turns, 1);
});

test('test_flush_writeKeepsFailing_givesUpAfterOneMoreTryAndKeepsTheUsageForTheNextWrite', async () => {
  const directory = home();
  const file = path.join(directory, USAGE_FILE);
  const obstacle = `${file}.${process.pid}.tmp`;
  fs.mkdirSync(obstacle);
  const errors = [];
  const store = createUsageStore(directory, { now: () => day, log: { error: (message) => errors.push(message) } });

  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });
  await store.flush();
  const failures = [...errors];
  fs.rmSync(obstacle, { recursive: true, force: true });
  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });
  await store.flush();

  assert.equal(failures.filter((message) => /usage record could not be saved/.test(message)).length, 2);
  assert.match(failures.at(-1), /usage of the latest turns is not saved/);
  assert.equal(fs.existsSync(file) && readUsage(file).days[localDay(day)]['lab--model'].turns, 2);
});

test('test_record_oldDays_areDroppedAfterARetentionPeriod', () => {
  let now = new Date(2025, 0, 1, 12);
  const store = createUsageStore(home(), { now: () => now });
  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: null });

  now = new Date(2026, 11, 22, 12);
  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: null });

  assert.deepEqual(Object.keys(store.snapshot().days), ['2026-12-22']);
});

test('test_consumedFromResponses_noUsage_isNull', () => {
  assert.equal(consumedFromResponses({ input_tokens: 0, input_tokens_details: { cached_tokens: 0 }, output_tokens: 0 }), null);
  assert.equal(consumedFromResponses(undefined), null);
  assert.deepEqual(consumedFromResponses({ input_tokens: 1200, input_tokens_details: { cached_tokens: 200 }, output_tokens: 30 }), { input: 1000, cacheRead: 200, cacheWrite: 0, output: 30 });
});

test('test_turnCost_cachedTokens_arePricedAsInput', () => {
  assert.equal(turnCost({ input: 0, cacheRead: 1_000_000, cacheWrite: 0, output: 0 }, { input: 1, output: 5 }), 1);
  assert.equal(turnCost({ input: 1, cacheRead: 0, cacheWrite: 0, output: 1 }, undefined), null);
});

test('test_appStateUsage_printsTheRecordOrExplainsAnUnreadableOne', async () => {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { fileURLToPath } = await import('node:url');
  const run = promisify(execFile);
  const userHome = home();
  const directory = path.join(userHome, '.codex-claude-bridge');
  const store = createUsageStore(directory, { now: () => day });
  fs.mkdirSync(directory);
  store.record({ model: priced, connection: metered, outcome: 'completed', consumed: { input: 1, cacheRead: 0, cacheWrite: 0, output: 1 } });
  await store.flush();
  const appState = fileURLToPath(new URL('../scripts/app-state.js', import.meta.url));

  const { stdout } = await run(process.execPath, [appState, 'usage'], { env: { HOME: userHome } });
  fs.writeFileSync(path.join(directory, USAGE_FILE), '[]');
  const failure = await run(process.execPath, [appState, 'usage'], { env: { HOME: userHome } }).catch((error) => error);

  assert.equal(JSON.parse(stdout).days[localDay(day)]['lab--model'].turns, 1);
  assert.equal(failure.code, 1);
  assert.match(failure.stderr, /The usage record could not be read/);
  assert.equal(fs.readFileSync(path.join(directory, USAGE_FILE), 'utf8'), '[]');
});
