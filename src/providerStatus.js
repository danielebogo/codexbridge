import fs from 'node:fs';
import path from 'node:path';
import { protectedPath } from './providerPrivacy.js';
import { isModelSelectable, providerCommands, providerLabels } from './modelConfig.js';

export { providerLabels };

function hasDirectory(name, platform) {
  return name.includes('/') || (platform === 'win32' && /[\\:]/.test(name));
}

function isWindowsBatch(name, platform) {
  return platform === 'win32' && /\.(?:bat|cmd)$/i.test(name);
}

/** Resolves an executable without invoking it. Relative paths depend on the chat's working directory. */
export function findOnPath(name, searchPath, platform = process.platform) {
  if (typeof name !== 'string' || !name) return undefined;
  const windows = platform === 'win32';
  if (isWindowsBatch(name, platform)) return undefined; // Provider spawns do not use a shell.
  const directories = (searchPath || '').split(windows ? ';' : path.delimiter).filter(Boolean);
  const bare = !hasDirectory(name, platform);
  const bases = path.isAbsolute(name) ? [name] : bare ?
    directories.map((directory) => path.join(directory, name)) : [];
  // Node spawns native Windows files by trying the literal name with an
  // extension and the .com/.exe suffixes, without consulting PATHEXT.
  const candidates = windows ? bases.flatMap((file) => [
    ...(path.extname(file) ? [file] : []), file + '.com', file + '.exe',
  ]) : bases;
  return candidates.find((file) => {
    if (protectedPath(file)) return false;
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return fs.statSync(file).isFile();
    } catch { return false; }
  });
}

function providerExecutable(name, searchPath, platform) {
  if (typeof name !== 'string' || !name || isWindowsBatch(name, platform)) return false;
  if (path.isAbsolute(name)) return Boolean(findOnPath(name, undefined, platform));
  if (hasDirectory(name, platform)) return null;

  // Provider subprocesses run in the chat directory, which doctor cannot
  // assume is the checkout or service directory. Empty POSIX PATH components
  // also refer to the working directory; Windows searches it by default.
  const delimiter = platform === 'win32' ? ';' : path.delimiter;
  const directories = searchPath === undefined ? [] : searchPath.split(delimiter);
  const absolute = directories.filter((directory) => path.isAbsolute(directory));
  if (findOnPath(name, absolute.join(delimiter), platform)) return true;
  if (absolute.length !== directories.length || platform === 'win32') return null;
  return false;
}

function executableFromService(name, searchPath, platform, cwd) {
  if (hasDirectory(name, platform)) return findOnPath(path.resolve(cwd, name), undefined, platform);

  const windows = platform === 'win32';
  const delimiter = windows ? ';' : path.delimiter;
  const directories = searchPath === undefined ? [] : searchPath.split(delimiter);
  if (windows) directories.unshift(cwd);
  return findOnPath(name, directories.map((directory) => path.resolve(cwd, directory)).join(delimiter), platform);
}

function environmentPath(env, platform) {
  // Node sorts and deduplicates environment keys case-insensitively on Windows.
  const key = platform === 'win32' ? Object.keys(env).sort().find((name) => name.toUpperCase() === 'PATH') : 'PATH';
  const value = env[key];
  if (value !== undefined) return String(value);
  return platform === 'win32' ? undefined : '/usr/bin:/bin';
}

// The catalog controls the picker. The live route map additionally keeps
// hidden and retired slugs available to existing chats.
export function providerStatus(config, env, routes = config.models, { platform = process.platform, cwd } = {}) {
  const servicePath = environmentPath(env, platform);
  // Claude applies this override to requests and compaction. Grok replaces
  // nativeEnvironment with its own executable setting and keeps the service PATH.
  const claudePath = environmentPath({ ...env, ...config.nativeEnvironment }, platform);
  const statuses = Object.fromEntries(Object.keys(providerLabels).map((provider) => {
    const command = providerCommands[provider];
    const name = config[`${command}Path`] ?? command;
    const turnPath = provider === 'claude' ? claudePath : servicePath;
    const executable = providerExecutable(name, turnPath, platform);
    // The Claude capability probe uses the service PATH and working directory.
    const preflight = turnPath === servicePath ? executable : providerExecutable(name, servicePath, platform);
    const missingPreflight = executable !== false && provider === 'claude' && (
      preflight === false || (preflight === null && cwd && !executableFromService(name, servicePath, platform, cwd))
    );
    const status = { executable: missingPreflight ? false : executable, models: 0, selectable: 0 };
    if (missingPreflight) status.missingPreflight = true;
    return [provider, status];
  }));
  // API connections have no executable to report.
  const usesCli = (model) => Object.hasOwn(statuses, model.provider ?? 'claude');
  for (const model of [...routes].filter(usesCli)) statuses[model.provider ?? 'claude'].models++;
  for (const model of config.models.filter(usesCli)) {
    if (isModelSelectable(config, model)) statuses[model.provider ?? 'claude'].selectable++;
  }
  return statuses;
}
