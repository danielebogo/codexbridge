// A metadata-only provider CLI: no prompts, sessions, credentials or real services.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const provider = path.basename(process.argv[1]);
// agy is deliberately launched without the installer's shell overrides.
if (provider === 'agy') {
  const file = path.join(path.dirname(process.argv[1]), 'agy.json');
  const data = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file)) : {};
  const args = process.argv.slice(2);
  if (data.record) fs.appendFileSync(data.record, JSON.stringify({ args, env: Object.keys(process.env) }) + '\n');
  if (args.join(' ') === 'login --status') {
    process.stdout.write('private-account');
    process.exit(data.loggedIn === false ? 1 : 0);
  }
  if (args.join(' ') !== 'models') process.exit(2);
  process.stdout.write(data.catalog ?? 'gemini-4-hydrogen-high\tGemini 4 Hydrogen (High)\n');
  process.exit(0);
}
const fixture = JSON.parse(process.env.DISCOVERY_FIXTURE || '{}');
// A path configures one of several executables for the same provider.
// An account's login directory selects what that account would answer.
const account = process.env[provider === 'grok' ? 'GROK_HOME' : 'CLAUDE_CONFIG_DIR'];
let data = fixture[account] || fixture[process.argv[1]] || fixture[provider] || {};
// A launch after the release can answer differently from the one that was held.
if (data.release && fs.existsSync(data.release)) data = { ...data, ...data.released };
const hasClaudeOverrides = Object.keys(process.env).some((key) => key.startsWith('ANTHROPIC_') || key.startsWith('CLAUDE_CODE_') || key === 'CLAUDE_CONFIG_DIR');
// An account that signs in with a key answers only when it receives that very key.
const loggedIn = data.loggedIn !== false && (!data.shellOnly || hasClaudeOverrides) && (!data.needsApiKey || process.env.ANTHROPIC_API_KEY === data.needsApiKey);
if (fixture.record) fs.appendFileSync(fixture.record, JSON.stringify({ provider, executable: process.argv[1], pid: process.pid, args: process.argv.slice(2), cwd: process.cwd(), apiKey: !!process.env.XAI_API_KEY, hasClaudeOverrides, ...(account ? { account } : {}) }) + '\n');
if (data.fail) { process.stderr.write('private-token-do-not-print'); process.exit(1); }
// Holds the answer until the test creates this file, to change the configuration during discovery.
if (data.release) while (!fs.existsSync(data.release)) await new Promise((resolve) => setTimeout(resolve, 10));
// Changes another setting on every launch, as a command that overtakes each discovery would.
if (data.overtake) {
  const config = JSON.parse(fs.readFileSync(data.overtake, 'utf8'));
  fs.writeFileSync(data.overtake, JSON.stringify({ ...config, overtaken: (config.overtaken ?? 0) + 1 }));
}
if (process.argv[2] === '--version') { process.stdout.write(data.version ?? ''); process.exit(0); }
if (process.argv[2] === 'login') process.exit(0);
if (data.hang) { setInterval(() => {}, 1000); }
else if (process.argv[2] === 'auth') {
  process.stdout.write(JSON.stringify({ loggedIn, authMethod: 'claude.ai' }));
  process.exit(loggedIn ? 0 : 1);
} else {
  const lines = readline.createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    if (data.malformed) return process.stdout.write('not-json\n');
    if (data.flood) return process.stdout.write('x'.repeat(2 * 1024 * 1024));
    if (provider === 'claude') {
      process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { models: data.models ?? [{ value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5', supportedEffortLevels: ['high', 'max'] }] } } }) + '\n');
    } else {
      const result = message.method === 'initialize'
        ? { protocolVersion: 1, authMethods: data.authMethods ?? [{ id: 'cached_token' }], _meta: { modelState: { availableModels: data.models ?? [{ modelId: 'grok-4.7', name: 'Grok 4.7', _meta: { totalContextTokens: 256000, reasoningEfforts: [{ value: 'low' }, { value: 'high' }] } }] } } }
        : {};
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: message.id, ...(message.method === 'authenticate' && data.loggedIn === false ? { error: { code: -1, message: 'private-token-do-not-print' } } : { result }) }) + '\n');
    }
  });
}
