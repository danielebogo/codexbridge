// Failure modes of the providers' latest problems:
// - A problem of a removed account that is still reported, and crowds out current ones
// - A late outcome of a turn that started before the removal, which brings the problem back
// - The outcome of a turn that used a replaced key, blamed on the new key or clearing its problem
// - A failure after the key was replaced that looks as old as the first one, so the app takes it for the old key's
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteProviderOutcome, providerProblems } from '../src/providerHealth.js';

test('test_providerProblems_removedConnection_isForgottenEvenAfterALateOutcome', () => {
  const isCurrent = (id) => id === 'custom-lab';
  noteProviderOutcome('custom-gone', 'auth', { now: 1 });
  noteProviderOutcome('custom-lab', 'credits', { now: 2 });

  const current = providerProblems(isCurrent);
  noteProviderOutcome('custom-gone', 'auth', { now: 3 });
  const later = providerProblems(isCurrent);
  const everything = providerProblems();

  assert.deepEqual(current.map(({ connection }) => connection), ['custom-lab']);
  assert.deepEqual(later.map(({ connection }) => connection), ['custom-lab']);
  assert.deepEqual(everything.map(({ connection }) => connection), ['custom-lab']);
});

test('test_providerProblems_sameProblemAgain_keepsItsStartAndSaysWhenItLastHappened', () => {
  noteProviderOutcome('custom-again', 'auth', { now: 10 });
  noteProviderOutcome('custom-again', 'auth', { now: 20 });

  const [problem] = providerProblems((id) => id === 'custom-again');

  assert.deepEqual(problem, { connection: 'custom-again', kind: 'auth', since: 10, lastAt: 20 });
});

test('test_noteProviderOutcome_replacedKey_neitherReportsNorClearsAnything', () => {
  let key = 'old';
  const isCurrent = (id) => id === 'custom-key';
  const outcomeWith = (used, kind) => noteProviderOutcome('custom-key', kind, { isCurrent: () => key === used });
  const kinds = () => providerProblems(isCurrent).map(({ kind }) => kind);
  outcomeWith('old', 'auth');
  assert.deepEqual(kinds(), ['auth']);

  key = 'new';
  assert.deepEqual(kinds(), [], 'the refusal belonged to the old key');
  outcomeWith('old', 'auth');
  assert.deepEqual(kinds(), [], 'so does one that arrives late');
  outcomeWith('new', 'credits');
  outcomeWith('old', null);

  assert.deepEqual(kinds(), ['credits']);
});

test('test_noteProviderOutcome_sameProblemWithAnotherKey_startsAgain', () => {
  let key = 'old';
  const failWith = (used, now) => noteProviderOutcome('custom-swap', 'auth', { now, isCurrent: () => key === used });
  failWith('old', 100);
  key = 'new';

  failWith('new', 200);

  const [problem] = providerProblems((id) => id === 'custom-swap');
  assert.deepEqual(problem, { connection: 'custom-swap', kind: 'auth', since: 200, lastAt: 200 });
});
