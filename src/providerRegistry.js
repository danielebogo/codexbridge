// Static facts about each provider: how it is reached, who bills for it and what it supports.
// Accounts and endpoints belong to connections (connections.js), never to this list. The providers
// reached with an API key are in apiProviders.js.
import { apiProviders } from './apiProviders.js';

export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const BILLING_TYPES = Object.freeze(['subscription', 'metered', 'credits', 'free']);

/**
 * - method: 'cli' runs a signed-in command, 'api' calls an HTTP endpoint with a key.
 * - company: who receives the prompts and bills for them, when it is not the label, or null when only
 *   the user knows whose server it is.
 * - baseUrl: the provider's own endpoint, or the first of its `endpoints`.
 * - endpoints: the addresses an account can choose from, each with its own `billing` when it differs.
 * - address: what an account gives instead, when the provider has no endpoint of its own. `resolve`
 *   turns it into the base URL.
 * - keyUrl: where the user gets a key.
 * - note: what the user should know before sending prompts.
 * - modelNames: the field for models each account names itself.
 * - listsModels: false when the API cannot list its models, so a chat proves the key.
 * - apiKey: how a CLI provider also takes a key instead of a sign-in: the `accountName` to suggest, the
 *   `variable` that passes the key, the `baseUrl` it is bound to, its `billing` and its `keyUrl`.
 * - signIn: arguments that open the CLI's own interactive sign-in.
 * - accountVariable: environment variable that points the CLI at a separate login directory.
 * - defaultEfforts: levels offered when the model's own list is unknown.
 * - nativeFork: whether the CLI can branch a session without changing its parent.
 * - keyCheckPath: a free endpoint that refuses a wrong key, where the model list answers anyone.
 * - keyCheckModels: chat models, in order of preference, that prove a key with a one-token chat when
 *   the provider has no such endpoint.
 */
export const providerRegistry = Object.freeze({
  claude: Object.freeze({
    label: 'Claude Code', company: 'Anthropic', method: 'cli', billing: 'subscription', command: 'claude', signIn: Object.freeze(['auth', 'login']),
    accountVariable: 'CLAUDE_CONFIG_DIR', accountDirectory: '.claude',
    // Ambient settings that would silently use another login, endpoint or bill.
    accountOverrides: Object.freeze([
      'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
    ]),
    apiKey: Object.freeze({
      accountName: 'Claude API', variable: 'ANTHROPIC_API_KEY', baseUrl: 'https://api.anthropic.com', billing: 'metered',
      keyUrl: 'https://platform.claude.com/docs/en/get-api-key',
    }),
    defaultEfforts: EFFORTS, nativeFork: true, inputModalities: Object.freeze(['text', 'image']),
  }),
  grok: Object.freeze({
    label: 'Grok', company: 'xAI', method: 'cli', billing: 'subscription', command: 'grok', signIn: Object.freeze(['login']),
    accountVariable: 'GROK_HOME', accountDirectory: '.grok',
    accountOverrides: Object.freeze([]), // The ACP adapter already removes XAI_API_KEY.
    defaultEfforts: Object.freeze(EFFORTS.filter((effort) => effort !== 'max')), nativeFork: false,
    inputModalities: Object.freeze(['text', 'image']), contextWindow: 256000,
  }),
  antigravity: Object.freeze({
    label: 'Google Antigravity', company: 'Google', method: 'cli', billing: 'subscription', command: 'agy', signIn: Object.freeze(['login']),
    defaultEfforts: Object.freeze([]), nativeFork: true, inputModalities: Object.freeze(['text', 'image']),
  }),
  ...apiProviders,
});

/** The provider a model names. Models without one predate multiple providers and belong to Claude. */
export function providerForModel(model) {
  const provider = model.provider ?? 'claude';
  if (typeof provider !== 'string' || !Object.hasOwn(providerRegistry, provider)) throw new Error(`Unsupported provider: ${provider}.`);
  return provider;
}
