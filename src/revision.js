import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const source = ['src', 'scripts', 'package.json', 'package-lock.json'];

/** Reads the checkout identity without refreshing Git's index or invoking hooks. */
export function checkoutRevision(checkout) {
  const git = (...args) => execFileSync('git', ['-c', 'core.fsmonitor=false', ...args], {
    cwd: checkout,
    // Do not let shell Git directory/index overrides describe a different tree.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: '0' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 1000,
  }).trim();

  try {
    if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== fs.realpathSync(checkout)) return null;
    const revision = git('rev-parse', '--verify', 'HEAD');
    const dirty = Boolean(git('status', '--porcelain', '--', ...source));
    return { revision, dirty };
  } catch {
    return null;
  }
}
