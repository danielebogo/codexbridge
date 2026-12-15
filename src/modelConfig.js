// Pure model-data validation shared by the server and installer.
import fs from 'node:fs';

export const providerCommands = Object.freeze({ claude: 'claude', grok: 'grok', antigravity: 'agy' });
export const providerLabels = Object.freeze({ claude: 'Claude Code', grok: 'Grok', antigravity: 'Google Antigravity' });

/** Use the local agy login for both catalog probes and turns, never a shell API key. */
export function antigravityEnvironment({ HOME, PATH, USER, LANG, TMPDIR }) {
  return { HOME, PATH, USER, LANG, TMPDIR };
}

const CLAUDE_FAST_MODELS = new Set(['claude-fable-5-2', 'claude-opus-5-5']);
export const GROK_STANDARD_MODEL = 'grok-4.7';
export const GROK_FAST_MODEL = 'grok-4.7-build-fast';

/** Returns the native model to use for Fast when the route supports the toggle. */
export function fastModelForRoute(models, route) {
  const provider = route.provider ?? 'claude';
  const model = route.model ?? route.claudeModel;
  if (provider === 'claude') return CLAUDE_FAST_MODELS.has(model) ? model : null;
  if (provider === 'grok' && model === GROK_STANDARD_MODEL &&
      models?.some((entry) => entry.provider === 'grok' && entry.model === GROK_FAST_MODEL && !entry.hidden && !entry.discoveryHidden)) {
    return GROK_FAST_MODEL;
  }
  return null;
}

export function modelsFromConfig(user) {
  const models = user.models === undefined ? JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url), 'utf8')) : user.models;
  const slugs = new Set();
  if (!Array.isArray(models)) throw new Error('Expected a model list');
  for (const model of models) {
    const provider = model?.provider ?? 'claude';
    const nativeModel = model?.model ?? (provider === 'claude' ? model?.claudeModel : undefined);
    if (!model || typeof provider !== 'string' || !Object.hasOwn(providerCommands, provider) || ['slug', 'displayName'].some((key) => typeof model[key] !== 'string' || !model[key].trim()) || typeof nativeModel !== 'string' || !nativeModel.trim() || slugs.has(model.slug)) {
      throw new Error('Each model needs a unique slug, displayName, supported provider (claude, grok or antigravity), and native model (model, or legacy claudeModel).');
    }
    if (model.hidden !== undefined && typeof model.hidden !== 'boolean') throw new Error('Model hidden must be a boolean');
    for (const key of ['discovered', 'discoveryHidden']) if (model[key] !== undefined && typeof model[key] !== 'boolean') throw new Error(`Model ${key} must be a boolean`);
    if (model.reasoningEfforts !== undefined && (!Array.isArray(model.reasoningEfforts) || model.reasoningEfforts.some((effort) => !['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)))) throw new Error('Model reasoningEfforts must be a list of supported effort levels');
    if (provider === 'antigravity' && model.reasoningEfforts?.includes('max')) throw new Error('Google Antigravity does not support max effort. Run codexbridge add to discover available levels.');
    slugs.add(model.slug);
  }
  return models;
}

/** Resolves the same provider executables for catalog reload and read-only diagnostics. */
export function modelRoutesFromConfig(user, env) {
  const routes = { models: modelsFromConfig(user) };
  for (const command of Object.values(providerCommands)) {
    const key = `${command}Path`;
    const executable = env[`CODEX_CLAUDE_BRIDGE_${command.toUpperCase()}`] || (user[key] ?? command);
    if (typeof executable !== 'string' || !executable.trim()) throw new Error(`Expected a non-empty ${key}`);
    routes[key] = executable;
  }
  return routes;
}
