#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { prepareLocalAuth, readLocalAuth } from '../src/localAuth.js';
import { withConfigLock } from './config-lock.js';
import { writeModelConfig } from './discover-models.js';
import { probeBridge } from './health-probe.js';

const [mode, directory, port] = process.argv.slice(2);
try {
  if (mode === 'prepare') {
    prepareLocalAuth(directory, { newInstallation: true });
  } else if (mode === 'installed-port') {
    readLocalAuth(directory);
    let config;
    try { config = JSON.parse(fs.readFileSync(path.join(directory, 'config.json'), 'utf8')); }
    catch { throw new Error('Could not read installed config.json.'); }
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Invalid installed config.json.');
    const port = config.port ?? 18787;
    if (!Number.isSafeInteger(port) || port < 1 || port > 65535) throw new Error('The configured bridge port must be from 1 to 65535.');
    console.log(port);
  } else if (mode === 'save-port') {
    const file = path.join(directory, 'config.json');
    await withConfigLock(file, () => writeModelConfig(file, { ...JSON.parse(fs.readFileSync(file, 'utf8')), port: Number(port) }));
  } else if (mode === 'verify') {
    await probeBridge(readLocalAuth(directory), Number(port));
  } else {
    throw new Error('Use bridge-endpoint.js prepare <bridge-home>, installed-port <bridge-home>, save-port <bridge-home> <port>, or verify <bridge-home> <port>.');
  }
} catch (error) {
  console.error(`Bridge endpoint: ${error.message}`);
  process.exitCode = 1;
}
