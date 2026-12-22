import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { diagnostics, diagnosticsSnapshot, formatResourceLine, formatFields, logLifecycle, startResourceMonitor } from '../src/diagnostics.js';

const collector = () => {
  const lines = [];
  return { lines, log: { info: (line) => lines.push(line) } };
};

test('lifecycle fields stay on one bounded line, even for hostile header values', () => {
  const line = formatFields({ thread: 'evil\nresources fake=1', model: 'gpt-6-sol', count: 3.74, empty: '', missing: undefined, long: 'x'.repeat(5000) });
  assert.doesNotMatch(line, /\n/);
  assert.match(line, /^thread="evil\\nresources fake=1" model=gpt-6-sol count=3\.7 long=x+$/);
  assert.ok(line.length < 500, 'long values are truncated');
  const { lines, log } = collector();
  logLifecycle(log, 'spawn', { turn: 'turn_test' });
  assert.match(lines[0], /^lifecycle spawn turn=turn_test running=\d+ waiting=\d+ stopping=\d+ compacting=\d+$/);
});

test('process counters stay correct through waiting, resume, stop and exit', () => {
  const before = diagnosticsSnapshot().claude;
  diagnostics.processStarted({ id: 'turn_counter', threadId: 'thread-counter', pid: 123 });
  diagnostics.processWaiting('turn_counter');
  assert.equal(diagnosticsSnapshot().claude.waiting, before.waiting + 1);
  assert.equal(diagnosticsSnapshot().turns.find((turn) => turn.turn === 'turn_counter').thread, 'thread-counter');
  assert.ok(diagnostics.processResumed('turn_counter') >= 0);
  assert.equal(diagnostics.processResumed('turn_counter'), null, 'a second resume is not double-counted');
  diagnostics.processWaiting('turn_counter');
  assert.ok(diagnostics.processStopping('turn_counter', 'gpt-switch'));
  assert.equal(diagnostics.processStopping('turn_counter', 'new-request'), null, 'the first stop reason wins');
  const ended = diagnostics.processEnded('turn_counter');
  assert.equal(ended.endReason, 'gpt-switch');
  assert.equal(ended.handoffs, 2);
  assert.equal(diagnostics.processEnded('turn_counter'), null, 'exit is recorded once');
  const after = diagnosticsSnapshot().claude;
  assert.deepEqual([after.running, after.waiting, after.stopping], [before.running, before.waiting, before.stopping]);
  assert.equal(after.totals.cancelled, before.totals.cancelled + 1);
  assert.equal(after.totals.exited, before.totals.exited + 1);
});

test('dropping a replay leaves the socket open without counting an empty cache entry', (t) => {
  const socket = new EventEmitter();
  diagnostics.trackSocket(socket, 'client');
  t.after(() => socket.emit('close'));
  diagnostics.setContextBytes(socket, 1000);

  diagnostics.setContextBytes(socket, 0);

  const ws = diagnosticsSnapshot().websockets;
  assert.deepEqual([ws.clients, ws.cachedContexts, ws.cachedContextBytes], [1, 0, 0]);
});

test('unused clients exclude upstreams and leave the count on first message or close', (t) => {
  const [client, idle, upstream] = [new EventEmitter(), new EventEmitter(), new EventEmitter()];
  t.after(() => { client.emit('close'); upstream.emit('close'); });
  diagnostics.trackSocket(client, 'client');
  diagnostics.trackSocket(idle, 'client');
  diagnostics.trackSocket(upstream, 'upstream');
  assert.equal(diagnosticsSnapshot().websockets.unusedClients, 2);

  client.emit('message');
  client.emit('message');
  assert.equal(diagnosticsSnapshot().websockets.unusedClients, 1);
  idle.emit('close');

  const ws = diagnosticsSnapshot().websockets;
  assert.deepEqual([ws.clients, ws.unusedClients], [1, 0]);
});

test('closed sockets and their cached context leave the snapshot', () => {
  const socket = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 4096 });
  diagnostics.trackSocket(socket, 'client');
  diagnostics.setContextBytes(socket, 1000);
  let ws = diagnosticsSnapshot().websockets;
  assert.equal(ws.clients, 1);
  assert.equal(ws.bufferedBytes, 4096);
  assert.equal(ws.cachedContextBytes, 1000);
  socket.emit('close');
  ws = diagnosticsSnapshot().websockets;
  assert.deepEqual([ws.clients, ws.cachedContexts, ws.cachedContextBytes], [0, 0, 0]);
  const aborted = Object.assign(new EventEmitter(), { readyState: 3, bufferedAmount: 0 });
  diagnostics.trackSocket(aborted, 'upstream');
  assert.equal(diagnosticsSnapshot().websockets.upstreams, 0, 'a socket already CLOSED without an event is dropped');
});

test('the resource monitor logs at start and for long waits, buffered sockets and heartbeats only', async () => {
  const { lines, log } = collector();
  const record = diagnostics.processStarted({ id: 'turn_monitor', threadId: 'thread-monitor', pid: 456 });
  diagnostics.processWaiting('turn_monitor');
  const socket = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0 });
  diagnostics.trackSocket(socket, 'client');
  const state = { stats: () => ({ sessions: 2, catalogKeys: 1, catalogBodies: 1, stateBytes: 10, catalogBytes: 20, writes: 3, bytesWritten: 30, skippedWrites: 1 }) };
  const stop = startResourceMonitor({ log, state, intervalMs: 20, heartbeatMs: 10_000, idleHeartbeatMs: 10_000, rssStepBytes: Number.MAX_SAFE_INTEGER, bufferedWarnBytes: 1000, waitingThresholdsSeconds: [60] });
  try {
    assert.equal(lines.length, 1);
    assert.match(lines[0], /^resources reason=start rssMiB=[\d.]+ .*waiting=\d+ .*sessions=2 .*stateWrites=3 .*waitingTurns="?turn_monitor@thread-monitor:0s/);
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(lines.length, 1, 'nothing changed, so nothing is logged');
    record.waitingSince = Date.now() - 61_000;
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(lines.filter((line) => line.includes('reason=long-wait')).length, 1, 'each threshold is reported once per wait');
    socket.bufferedAmount = 5000;
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(lines.filter((line) => line.includes('ws-buffered')).length, 1, 'buffer growth is reported once until it drains');
  } finally {
    stop();
    diagnostics.processEnded('turn_monitor');
    socket.emit('close');
  }
  const count = lines.length;
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(lines.length, count, 'stop() clears the timer');
});

// Failure modes: concurrent sends in both directions, a slow connection before
// upstream open, repeated threshold crossings, and loss of a closing socket.
const MiB = 1024 * 1024;
function trackedSocket(t, kind, log) {
  const socket = Object.assign(new EventEmitter(), { readyState: 1, bufferedAmount: 0, url: 'private-path' });
  diagnostics.trackSocket(socket, kind, log);
  t.after(() => socket.emit('close'));
  return socket;
}

test('pressure isolates destinations and clocks crossings separately from time until drain', (t) => {
  const { log, lines } = collector();
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const client = trackedSocket(t, 'client', log);
  const upstream = trackedSocket(t, 'upstream', log);
  const another = trackedSocket(t, 'client', log);
  const before = diagnosticsSnapshot().websockets.toClient;
  client.bufferedAmount = 8 * MiB;
  diagnostics.sampleSocket(client);
  now = 100;
  another.bufferedAmount = 3 * MiB;
  upstream.bufferedAmount = 12 * MiB;
  diagnostics.sampleSocket(upstream);
  now = 400;
  client.bufferedAmount = 2 * MiB;
  diagnostics.sampleSocket(client);

  now = 600;
  const snapshot = diagnosticsSnapshot();
  const { toClient, toUpstream } = snapshot.websockets;
  assert.equal(snapshot.websockets.bufferedBytes, 17 * MiB);
  assert.equal(snapshot.websockets.maxBufferedBytes, 12 * MiB);
  assert.equal(toClient.bufferedBytes, 5 * MiB);
  assert.equal(toClient.maxQueuedBytes, 3 * MiB);
  assert.equal(toClient.activeCount, 1);
  assert.equal(toClient.active[0].peakBytes, 8 * MiB);
  assert.equal(toClient.active[0].durationMs, 600);
  assert.equal(toClient.active[0].aboveThresholdMs, 400);
  assert.equal(toUpstream.bufferedBytes, 12 * MiB);
  assert.equal(toUpstream.active[0].aboveThresholdMs, 500);
  assert.notEqual(toClient.active[0].socket, toUpstream.active[0].socket);
  assert.doesNotMatch(JSON.stringify(snapshot.websockets), /private-path/);
  assert.match(formatResourceLine(snapshot), /wsToClientBytes=5242880\b/);
  assert.match(formatResourceLine(snapshot), /wsToUpstreamBytes=12582912\b/);

  now = 800;
  client.bufferedAmount = 10 * MiB;
  diagnostics.sampleSocket(client);
  now = 1700;
  client.bufferedAmount = 0;
  diagnostics.sampleSocket(client);
  diagnostics.sampleSocket(client);
  client.emit('close');
  const after = diagnosticsSnapshot().websockets.toClient;
  assert.equal(after.episodes, before.episodes + 1);
  assert.equal(after.drained, before.drained + 1);
  assert.equal(after.activeCount, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /direction=toClient/);
  assert.match(lines[0], /result=drained/);
  assert.match(lines[0], /peakBytes=10485760/);
  assert.match(lines[0], /durationMs=1700/);
  assert.match(lines[0], /aboveThresholdMs=1300/);
  assert.doesNotMatch(lines[0], /private-path/);
});

test('pending handshake bytes transfer to the send buffer without double counting and close only once', (t) => {
  const { log, lines } = collector();
  let now = 30;
  t.mock.method(performance, 'now', () => now);
  const upstream = trackedSocket(t, 'upstream', log);
  const before = diagnosticsSnapshot().websockets.toUpstream;
  upstream.readyState = 0;
  diagnostics.sampleSocket(upstream, 10 * MiB);
  now += 1200;
  const pending = diagnosticsSnapshot();
  assert.equal(pending.websockets.bufferedBytes, 0);
  assert.equal(pending.websockets.toUpstream.pendingBytes, 10 * MiB);
  assert.match(formatResourceLine(pending), /wsToUpstreamPendingBytes=10485760\b/);

  upstream.readyState = 1;
  upstream.bufferedAmount = 6 * MiB;
  diagnostics.sampleSocket(upstream, 4 * MiB);
  diagnostics.sampleSocket(upstream);
  const { toUpstream } = diagnosticsSnapshot().websockets;
  assert.equal(toUpstream.maxQueuedBytes, 10 * MiB);
  assert.equal(toUpstream.active[0].peakBytes, 10 * MiB);
  upstream.bufferedAmount = 10 * MiB;
  diagnostics.sampleSocket(upstream, 0);
  now += 500.4;
  upstream.readyState = 3;
  upstream.bufferedAmount = 0;
  const after = diagnosticsSnapshot().websockets.toUpstream;
  upstream.emit('close');
  diagnostics.sampleSocket(upstream, 42 * MiB);

  assert.equal(after.closed, before.closed + 1);
  assert.equal(after.pendingBytes, 0);
  assert.equal(after.activeCount, 0);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /direction=toUpstream/);
  assert.match(lines[0], /result=closed/);
  assert.match(lines[0], /durationMs=1700 aboveThresholdMs=1700$/);
  assert.match(lines[0], /peakBytes=10485760/);
});

test('short bursts count even when the resource monitor never samples them, with bounded active detail', (t) => {
  const { log, lines } = collector();
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const before = diagnosticsSnapshot().websockets.toClient;
  const sockets = Array.from({ length: 64 }, () => trackedSocket(t, 'client', log));

  for (const socket of sockets) {
    socket.bufferedAmount = 9 * MiB;
    diagnostics.sampleSocket(socket);
  }
  const active = diagnosticsSnapshot().websockets.toClient;
  assert.equal(active.activeCount, 64);
  assert.ok(active.active.length > 0 && active.active.length < 64);
  now += 20;
  for (const socket of sockets) {
    socket.bufferedAmount = 0;
    diagnostics.sampleSocket(socket);
  }

  const after = diagnosticsSnapshot().websockets.toClient;
  assert.equal(after.episodes, before.episodes + 64);
  assert.equal(after.drained, before.drained + 64);
  assert.ok(after.peakBytes >= 9 * MiB);
  assert.equal(after.activeCount, 0);
  assert.equal(lines.length, 0);
});

test('a closing socket discards an outstanding send even if the transport reports zero buffered bytes', (t) => {
  const { log, lines } = collector();
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const client = trackedSocket(t, 'client', log);
  const before = diagnosticsSnapshot().websockets.toClient;
  client.bufferedAmount = 10 * MiB;
  diagnostics.sampleSocket(client);

  now = 1500;
  client.readyState = 2;
  client.bufferedAmount = 0;
  diagnosticsSnapshot();
  client.emit('close');
  const after = diagnosticsSnapshot().websockets.toClient;

  assert.equal(after.closed, before.closed + 1);
  assert.equal(after.drained, before.drained);
  assert.equal(lines.length, 1);
  assert.match(lines[0], /result=closed/);
});

test('test_diagnosticsSnapshot_reportsCpuLimitsAndProviderProblems', () => {
  diagnosticsSnapshot();
  const started = Date.now();
  while (Date.now() - started < 30) Math.sqrt(started);

  const snapshot = diagnosticsSnapshot({ limits: { maxNativeProcesses: 4 }, providers: [{ connection: 'custom-lab', kind: 'credits', since: 1 }] });

  assert.equal(typeof snapshot.cpu.percent, 'number');
  assert.ok(snapshot.cpu.percent >= 0);
  assert.deepEqual(snapshot.limits, { maxNativeProcesses: 4 });
  assert.deepEqual(snapshot.providers, [{ connection: 'custom-lab', kind: 'credits', since: 1 }]);
});

test('test_diagnosticsSnapshot_manyTurnsAndSockets_staysCheap', () => {
  const started = performance.now();

  for (let index = 0; index < 1000; index++) diagnosticsSnapshot();

  // A snapshot is taken when the app looks, never on an idle timer, so even a slow Mac stays far below 1 ms each.
  assert.ok(performance.now() - started < 1000);
});
