import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { isBroadSearch } from '../src/searchScope.js';

test('structured workspace commands reject common disk, home and volume scans', () => {
  for (const request of [
    { cmd: 'pwd && /usr/bin/find -L "/" -name playwright' },
    { command: ['/bin/zsh', '-lc', 'find /Volumes/ -type f'] },
    { command: ['find', '/Users', '-type', 'd'] },
    { command: 'rg --files "$HOME"' },
    { cmd: 'find . -type f', workdir: os.homedir() },
  ]) assert.equal(isBroadSearch(request), true, JSON.stringify(request));
});

test('targeted searches and non-search commands stay available', () => {
  for (const cmd of ['find . -name package.json', 'find /Users/me/project', 'rg --files ~/src', 'git grep "find /"', 'pwd']) {
    assert.equal(isBroadSearch({ cmd }), false, cmd);
  }
});
