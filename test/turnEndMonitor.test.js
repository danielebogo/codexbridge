import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendFile, mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createTurnEndMonitor } from '../src/turnEndMonitor.js';

const ids = { threadId: '018cc251-f400-7111-8000-123456789abc', turnId: '018cc251-f400-7111-8000-123456789abd' };
const event = (type = 'turn_aborted', turn_id = ids.turnId) =>
  JSON.stringify({ timestamp: new Date().toISOString(), type: 'event_msg', payload: { type, turn_id, reason: 'interrupted' } }) + '\n';

async function fixture(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'bridge-monitor-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = 'rollout-2024-01-01T00-00-00-' + ids.threadId + '.jsonl';
  const live = path.join(home, 'sessions', '2024', '01', '01', file);
  const archived = path.join(home, 'archived_sessions', file);
  for (const p of [live, archived]) await mkdir(path.dirname(p), { recursive: true });
  const watch = createTurnEndMonitor({ home, initialMs: 2, intervalMs: 10 });
  let count = 0;
  function start(pair = ids) {
    const stop = watch(pair, () => count++);
    t.after(stop);
    return stop;
  }
  async function expectOne() {
    for (let i = 0; i < 100 && !count; i++) await delay(10);
    await delay(30);
    assert.equal(count, 1);
  }
  return { live, archived, start, expectOne, count: () => count };
}

test('detects a matching interruption after the waiting chat moves to the archive', async t => {
  const f = await fixture(t);
  await writeFile(f.live, event('task_started'));
  f.start();
  await delay(50);
  assert.equal(f.count(), 0);
  await rename(f.live, f.archived);
  await appendFile(f.archived, event());
  await f.expectOne();
});

test('only accepts complete terminal event records for this thread and turn', async t => {
  const f = await fixture(t);
  f.start();
  await writeFile(f.live, event('turn_aborted', ids.threadId) + event().replace('event_msg', 'response_item') + '{bad}\n' + event('task_complete').trim());
  await delay(50);
  assert.equal(f.count(), 0);
  await appendFile(f.live, '\n');
  await f.expectOne();
});

test('a resumed wait, another thread, a symlink or a malformed identifier cannot cancel a turn', async t => {
  const f = await fixture(t);
  f.start();
  await writeFile(f.archived + '.other', event());
  await symlink(f.archived + '.other', f.archived);
  await delay(45);
  assert.equal(f.count(), 0);
  f.start({ ...ids, threadId: ids.turnId });
  f.start({ ...ids, threadId: '../' + ids.threadId });
  f.start()();
  await writeFile(f.live, event());
  await delay(45);
  assert.equal(f.count(), 1); // Only the original watch can see the new regular file.
});

test('a newer start for the same turn supersedes an old abort, even in a large rollout', async t => {
  const f = await fixture(t);
  f.start();
  await writeFile(f.live, 'x'.repeat(300000) + '\n' + event() + event('task_started'));
  await delay(45);
  assert.equal(f.count(), 0);
  await appendFile(f.live, event());
  await f.expectOne();
});

test('an interruption on the exact read boundary is a complete record', async t => {
  const f = await fixture(t);
  f.start();
  const terminal = event();
  await writeFile(f.live, 'older\n' + terminal + ' '.repeat(128 * 1024 - terminal.length));
  await f.expectOne();
});

test('a stale terminal record predating this wait cannot stop a reused WebSocket turn', async t => {
  const f = await fixture(t);
  const stale = { ...JSON.parse(event()), timestamp: '2024-01-01T00:00:00.000Z' };
  await writeFile(f.live, JSON.stringify(stale) + '\n');
  f.start();
  await delay(60);
  assert.equal(f.count(), 0);
  await appendFile(f.live, JSON.stringify({ ...stale, timestamp: new Date().toISOString() }) + '\n');
  await f.expectOne();
});
