import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { codexToolCatalog } from '../src/codexTools.js';
import { codexCodeMode } from './fixtures/codex-delegation.js';

// Failure modes: a sandboxed launch fails, a compound command runs with elevated
// privileges, a failed save still opens a stale file, or a legacy client breaks.
const mac = { skip: process.platform !== 'darwin' };
const executor = {
  ...codexCodeMode,
  description: codexCodeMode.description.replace('workdir?: string', `workdir?: string;
    // User-facing approval question.
    justification?: string;
    // Per-command sandbox override.
    sandbox_permissions?: string`),
};
const alias = codexToolCatalog([executor]).get('exec_command');
const file = '/private/tmp/discord-report-mockup/mockup.html';
const save = `mkdir -p /private/tmp/discord-report-mockup && cat > ${file} <<'EOF'
<html>Preview</html>
EOF`;
const open = `open ${file} && echo ok`;

async function commands(args, exitCode = 0, entry = alias) {
  const calls = [];
  const { input } = entry.prepareArgs(args);
  await vm.runInNewContext(`(async () => { ${input} })()`, {
    ALL_TOOLS: [{ name: 'exec_command' }],
    tools: { exec_command: async request => {
      calls.push(JSON.parse(JSON.stringify(request)));
      return { exit_code: exitCode };
    } },
    text: () => {},
  });
  return calls;
}

test('standalone local open asks Codex for permission outside the sandbox', mac, async () => {
  for (const cmd of [open, 'open -a "Google Chrome" "/private/tmp/test preview.html"', "/usr/bin/open -a Safari '/tmp/a.html'"]) {
    const [request] = await commands({ cmd });

    assert.equal(request.cmd, cmd);
    assert.equal(request.sandbox_permissions, 'require_escalated');
    assert.match(request.justification, /open .*\.html/i);
    assert.equal(request.workdir, '/private/tmp');
    assert.ok(!('prefix_rule' in request));
  }
});

test('the mockup save stays sandboxed and only the successful launch step requests approval', mac, async () => {
  const args = { cmd: save + '\n' + open };

  const [write, launch] = await commands(args);

  assert.deepEqual(write, { cmd: save, workdir: '/private/tmp' });
  assert.equal(launch.cmd, open);
  assert.equal(launch.sandbox_permissions, 'require_escalated');
  assert.deepEqual(await commands(args, 1), [write]);
});

test('explicit workdir is preserved and escalation only applies to the launch after a save', mac, async () => {
  const request = { cmd: save + '\n' + open, workdir: '/tmp/specific', sandbox_permissions: 'require_escalated', justification: 'Open this file?' };

  const [write, launch] = await commands(request);

  assert.deepEqual(write, { cmd: save, workdir: request.workdir });
  assert.deepEqual(launch, { ...request, cmd: open });
});

test('shell expressions and compound scripts never request automatic escalation', mac, async () => {
  for (const cmd of ['open /tmp/a; ls', 'open "$(pwd)/a"', 'open /tmp/a\npwd', 'open /tmp/a && echo ok; pwd',
    'open -a Terminal /tmp/script.sh', 'open /tmp/$(date)', 'open /tmp/a > /tmp/output', 'open /tmp/a*',
    save + '\nopen /tmp/different', save + '\npwd\n' + open, save + '\n' + open + '\n' + open,
    save.replace("<<'EOF'", '<<EOF') + '\n' + open, save.replace('mkdir -p /private/tmp', 'mkdir -p /tmp') + '\n' + open,
    save + '\npwd\nEOF\n' + open, 'open /tmp/../Users/file.html', 'open /tmp/f && echo ok\nls']) {
    assert.deepEqual(await commands({ cmd }), [{ cmd }]);
  }
});

test('explicit approval requires client support and a reason, never a persistent prefix', async () => {
  const request = { cmd: 'pwd', workdir: '/tmp', sandbox_permissions: 'require_escalated', justification: 'Allow this command?' };
  const legacy = codexToolCatalog([codexCodeMode]).get('exec_command');

  assert.deepEqual(await commands(request), [request]);
  assert.equal(alias.prepareArgs({ ...request, justification: ' ' }), null);
  assert.equal(alias.prepareArgs({ ...request, prefix_rule: ['pwd'] }), null);
  assert.equal(alias.prepareArgs({ ...request, sandbox_permissions: 'other' }), null);
  assert.equal(legacy.prepareArgs(request), null);
  assert.deepEqual(await commands({ cmd: open }, 0, legacy), [{ cmd: open }]);
});
