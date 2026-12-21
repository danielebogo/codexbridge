// A bridge the user starts by hand. launchd still launches it at login, because Codex's
// route would otherwise lead to a bridge that is not running and break GPT models too.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVICE = 'com.codex-claude-bridge';
const ROUTE_SCRIPT = fileURLToPath(new URL('../scripts/configure-route.js', import.meta.url));

/** Left in the bridge directory by the commands that start the service, to tell them from a login. */
export const START_REQUEST = 'start-requested';

/** Whether the saved LaunchAgent leaves starting the bridge to the user. */
export function isOnDemand(env = process.env) {
  return env.CODEX_BRIDGE_ON_DEMAND === '1';
}

/** Whether launchd started an on-demand bridge without a request. Consumes the request in every mode. */
export function startedByLogin(directory, env = process.env) {
  try {
    fs.unlinkSync(path.join(directory, START_REQUEST));
    return false;
  } catch (error) {
    // An unreadable request must not keep a bridge the user may have asked for from starting.
    return error.code === 'ENOENT' && isOnDemand(env);
  }
}

/**
 * Leaves the service as codexbridge stop does, so Start brings it back.
 * Returns false when Codex's route could not be paused and still needs the bridge.
 */
export function standDown({
  home = os.homedir(), run = (command, args) => execFileSync(command, args, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000 }), onError = () => {},
} = {}) {
  try {
    run(process.execPath, [ROUTE_SCRIPT, path.join(home, '.codex/config.toml'), '', 'pause']);
  } catch (error) {
    onError(`could not pause Codex's route, so the bridge keeps running: ${error.message}`);
    return false;
  }
  try {
    run('/bin/launchctl', ['disable', `gui/${process.getuid()}/${SERVICE}`]);
  } catch (error) {
    onError(`could not mark the bridge as stopped: ${error.message}`);
  }
  return true;
}
