// Failure modes of a shared diagnostics report:
// - API keys, bearer tokens or the bridge's own access token left in log lines
// - The user's name exposed through home-folder paths
// - Prompt or reply text copied from a debug line
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { redactLog } from '../src/redact.js';

const token = 'a'.repeat(64);

test('test_redactLog_secretsAndPaths_areReplaced', () => {
  const log = [
    `GET /${token}/backend-api/codex/responses`,
    'authorization: Bearer sk-or-v1-0123456789abcdef0123456789',
    'key nvapi-ABCDEFGHIJKLMNOPQRSTUVWX and sk-ant-api03-abcdefghijklmnop',
    'refused github_pat_11ABCDEFG0123456789 and gho_ABCDEFGHIJKLMNOP0123',
    '{"apiKey":"secret-value-123","model":"x"}',
    'cwd /Users/someone/Projects/app',
  ].join('\n');

  const redacted = redactLog(log, { home: '/Users/someone', token });

  assert.doesNotMatch(redacted, new RegExp(token));
  assert.doesNotMatch(redacted, /sk-or-v1-0123|nvapi-ABCD|sk-ant-api03|secret-value-123|github_pat_11|gho_ABC|someone/);
  assert.match(redacted, /\/\[token\]\/backend-api/);
  assert.match(redacted, /Bearer \[redacted\]/);
  assert.match(redacted, /cwd ~\/Projects\/app/);
});

test('test_redactLog_ordinaryLines_areKept', () => {
  const line = 'resources reason=start rssMiB=84.2 running=0 waiting=0';

  assert.equal(redactLog(line, { home: '/Users/someone', token }), line);
});
