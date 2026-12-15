import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { providerCommand, protectedPath, providerWorkspace } from '../src/providerPrivacy.js';

test('a protected workspace never falls back to home or a substituted temporary directory', { skip: process.platform !== 'darwin' }, t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-isolation-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  t.mock.method(os, 'tmpdir', () => tmp);
  const project = '/Volumes/fixture/project';
  const first = providerWorkspace(project);
  const other = providerWorkspace('/Volumes/fixture/other');
  assert.notEqual(first.cwd, other.cwd);

  fs.rmdirSync(first.cwd);
  fs.symlinkSync(other.cwd, first.cwd);
  const unsafe = providerWorkspace(project);

  assert.ok(unsafe.error);
  assert.equal(unsafe.cwd, undefined);
});

// Failure modes: direct access, inherited access from a helper, symlink traversal,
// path text interpreted as profile syntax, and accidental denial of a normal project.
test('macOS confines the provider and its children while allowing project work', { skip: process.platform !== 'darwin' }, t => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ccb "privacy"-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const project = path.join(home, 'Developer');
  fs.mkdirSync(project);
  const folders = ['Desktop', 'Documents', 'Downloads', 'Music', 'Movies', 'Pictures', 'Library/Mobile Documents', '.codex-claude-bridge/folder-grants'];
  for (const folder of folders) {
    fs.mkdirSync(path.join(home, folder), { recursive: true });
    fs.writeFileSync(path.join(home, folder, 'file'), 'private');
  }
  fs.symlinkSync(path.join(home, 'Pictures'), path.join(project, 'link'));
  const script = `
    const fs = require('node:fs');
    const assert = require('node:assert/strict');
    const { execFileSync } = require('node:child_process');
    fs.writeFileSync('result', 'ok');
    for (const folder of process.argv.slice(1)) {
      assert.throws(() => fs.readdirSync(folder), { code: 'EPERM' });
      assert.throws(() => fs.readFileSync(folder + '/file'), { code: 'EPERM' });
      assert.throws(() => fs.writeFileSync(folder + '/new', 'x'), { code: 'EPERM' });
    }
    execFileSync('/bin/sh', ['-c', 'test ! -r link/file && cat result']);
  `;
  const args = ['-e', script, ...folders.map(folder => path.join(home, folder)), 'link'];

  execFileSync(...providerCommand(process.execPath, args, home), { cwd: project });

  assert.equal(fs.readFileSync(path.join(project, 'result'), 'utf8'), 'ok');
});

test('protected working directories are recognized before a filesystem probe', { skip: process.platform !== 'darwin' }, () => {
  const home = os.userInfo().homedir;
  for (const dir of [home + '/desktop/repo', home + '/Development/../Documents', '/Volumes/server/project', '/Network/share', '/System/Volumes/Data' + home + '/Music']) {
    assert.ok(protectedPath(dir), dir);
  }
  assert.ok(!protectedPath(home + '/DesktopProjects'));
  assert.ok(!protectedPath(home + '/Developer/repo'));
});

test('preflight stops before following an indirect link to a protected location', { skip: process.platform !== 'darwin' }, t => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), 'ccb-links-'));
  t.after(() => fs.rmSync(project, { recursive: true, force: true }));
  fs.symlinkSync('/Volumes/ccb-absent-volume', path.join(project, 'mounted'));
  fs.symlinkSync('mounted/tools', path.join(project, 'bin'));
  fs.symlinkSync('src', path.join(project, 'local'));

  assert.ok(protectedPath(path.join(project, 'bin', 'claude')));
  assert.ok(!protectedPath(path.join(project, 'local', 'index.js')));
});
