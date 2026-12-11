// Preloaded into a discovery process: delivers a signal before the first spawn call returns.
import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const { spawn } = childProcess;
childProcess.spawn = (...args) => {
  const child = spawn(...args);
  fs.appendFileSync(process.env.SPAWN_RECORD, `${child.pid}\n`);
  process.kill(process.pid, process.env.SPAWN_SIGNAL);
  return child;
};
syncBuiltinESMExports();
