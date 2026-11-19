#!/usr/bin/env node
import { prepareLocalAuth, readLocalAuth } from '../src/localAuth.js';
import { probeBridge } from './health-probe.js';

const [mode, directory, port] = process.argv.slice(2);
try {
  if (mode === 'prepare') {
    prepareLocalAuth(directory, { newInstallation: true });
  } else if (mode === 'verify') {
    await probeBridge(readLocalAuth(directory), Number(port));
  } else {
    throw new Error('Use bridge-endpoint.js prepare <bridge-home> or verify <bridge-home> <port>.');
  }
} catch (error) {
  console.error(`Bridge endpoint: ${error.message}`);
  process.exitCode = 1;
}
