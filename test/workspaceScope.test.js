import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usesProject } from '../src/workspaceScope.js';

// Failure modes: a temporary preview triggers an unrelated project prompt,
// mixed commands lose protection, or the raw JS executor looks like a shell alias.
const project = '/Users/dev/Documents/Codex/usa';
const directory = '/private/tmp/discord-report-mockup';
const file = directory + '/mockup.html';
const shell = (cmd, workdir) => ({ entry: { name: 'exec_command' }, args: { cmd, workdir } });

test('temporary previews avoid the project even when routed through the Codex shell alias', () => {
  const cmd = `mkdir -p ${directory} && cat > ${file} <<'EOF'\n<html>preview</html>\nEOF\nopen ${file} && echo ok`;
  const alias = { entry: { name: 'exec', prepareArgs: () => {} }, args: { input: 'generated' }, rawArgs: { cmd } };

  assert.equal(usesProject(alias, project), false);
  assert.equal(usesProject(shell(cmd.slice(0, cmd.lastIndexOf('\n'))), project), false);
  assert.equal(usesProject(shell(`open -a "Google Chrome" ${file} && echo ok`), project), false);
  assert.equal(usesProject(shell(`cat ${file}`), project), false);
  assert.equal(usesProject(shell(`cat "${directory}/preview 1.html"`), project), false);
  assert.equal(usesProject(shell('pwd', directory), project), false);
  assert.equal(usesProject({ entry: { name: 'read_file' }, args: { file_path: file } }, project), false);
});

test('mixed or unknown commands and general code execution stay scoped to the project', () => {
  const commands = ['ls', 'cat notes.txt', 'cat "$PWD/notes.txt"', 'cat /tmp/file notes.txt', 'cat /tmp/$(pwd)',
    `cat ${file}; cat notes.txt`, `open ${file} && cat notes.txt`, `open ${project}/notes.html`, `cat ${project.toUpperCase()}/notes.txt`,
    `cat /System/Volumes/Data${project}/notes.txt`, `cat /private/tmp/../cache/notes.txt`, 'python script.py'];

  for (const command of commands) assert.equal(usesProject(shell(command), project), true, command);
  assert.equal(usesProject(shell('ls', project + '/subfolder'), project), true);
  assert.equal(usesProject(shell('ls', '/Users/dev/Documents'), project), true);
  assert.equal(usesProject(shell('ls', 'relative'), project), true);
  assert.equal(usesProject({ entry: { name: 'exec' }, rawArgs: { input: 'text(1)', workdir: directory } }, project), true);
});
