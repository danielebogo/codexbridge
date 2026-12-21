// Failure modes: a login mistaken for a requested start or the reverse, a request that
// outlives its start, and a route that cannot leave the bridge before it exits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { START_REQUEST, standDown, startedByLogin } from '../src/onDemand.js';

const onDemand = { CODEX_BRIDGE_ON_DEMAND: '1' };

test('test_startedByLogin_requestedStart_isConsumedOnce', (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-on-demand-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const request = path.join(directory, START_REQUEST);

  fs.writeFileSync(request, '');
  assert.equal(startedByLogin(directory, onDemand), false);
  assert.equal(startedByLogin(directory, onDemand), true);

  // A bridge that always runs must not leave a request behind for a later login.
  fs.writeFileSync(request, '');
  assert.equal(startedByLogin(directory, {}), false);
  assert.equal(fs.existsSync(request), false);
  assert.equal(startedByLogin(directory, {}), false);
});

test('test_standDown_routePaused_thenMarksTheServiceStopped', () => {
  const calls = [];

  const result = standDown({ home: '/home/test', run: (command, args) => calls.push([path.basename(command), ...args]) });

  assert.equal(result, true);
  assert.equal(calls.length, 2);
  assert.match(calls[0][1], /scripts\/configure-route\.js$/);
  assert.deepEqual(calls[0].slice(2), ['/home/test/.codex/config.toml', '', 'pause']);
  assert.deepEqual(calls[1], ['launchctl', 'disable', `gui/${process.getuid()}/com.codex-claude-bridge`]);
});

test('test_standDown_routeCannotBePaused_keepsTheBridgeForCodex', () => {
  const calls = [];
  const errors = [];

  const result = standDown({ home: '/home/test', run: (command) => { calls.push(command); throw new Error('unmanaged'); }, onError: (message) => errors.push(message) });

  assert.equal(result, false);
  assert.equal(calls.length, 1);
  assert.match(errors[0], /unmanaged/);
});
