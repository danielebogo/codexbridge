// Failure modes of the providers' latest problems:
// - A problem of a removed account that is still reported, and crowds out current ones
// - A late outcome of a turn that started before the removal, which brings the problem back
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { noteProviderOutcome, providerProblems } from '../src/providerHealth.js';

test('test_providerProblems_removedConnection_isForgottenEvenAfterALateOutcome', () => {
  const isCurrent = (id) => id === 'custom-lab';
  noteProviderOutcome('custom-gone', 'auth', 1);
  noteProviderOutcome('custom-lab', 'credits', 2);

  const current = providerProblems(isCurrent);
  noteProviderOutcome('custom-gone', 'auth', 3);
  const later = providerProblems(isCurrent);
  const everything = providerProblems();

  assert.deepEqual(current.map(({ connection }) => connection), ['custom-lab']);
  assert.deepEqual(later.map(({ connection }) => connection), ['custom-lab']);
  assert.deepEqual(everything.map(({ connection }) => connection), ['custom-lab']);
});
