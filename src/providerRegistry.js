// Static facts about each provider: how it is reached, who bills for it and what it supports.
// Accounts and endpoints belong to connections (connections.js), never to this list.

export const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh', 'max']);
export const BILLING_TYPES = Object.freeze(['subscription', 'metered', 'credits', 'free']);

/**
 * - method: 'cli' runs a signed-in command, 'api' and 'openrouter' call an HTTP endpoint.
 * - baseUrl: the provider's own endpoint. A custom endpoint has none, and each account gives its own.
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
    label: 'Claude Code', method: 'cli', billing: 'subscription', command: 'claude', signIn: Object.freeze(['auth', 'login']),
    accountVariable: 'CLAUDE_CONFIG_DIR', accountDirectory: '.claude',
    // Ambient settings that would silently use another login, endpoint or bill.
    accountOverrides: Object.freeze([
      'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL',
      'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX',
    ]),
    defaultEfforts: EFFORTS, nativeFork: true, inputModalities: Object.freeze(['text', 'image']),
  }),
  grok: Object.freeze({
    label: 'Grok', method: 'cli', billing: 'subscription', command: 'grok', signIn: Object.freeze(['login']),
    accountVariable: 'GROK_HOME', accountDirectory: '.grok',
    accountOverrides: Object.freeze([]), // The ACP adapter already removes XAI_API_KEY.
    defaultEfforts: Object.freeze(EFFORTS.filter((effort) => effort !== 'max')), nativeFork: false,
    inputModalities: Object.freeze(['text', 'image']), contextWindow: 256000,
  }),
  antigravity: Object.freeze({
    label: 'Google Antigravity', method: 'cli', billing: 'subscription', command: 'agy', signIn: Object.freeze(['login']),
    defaultEfforts: Object.freeze([]), nativeFork: true, inputModalities: Object.freeze(['text', 'image']),
  }),
  nim: Object.freeze({
    label: 'NVIDIA NIM', method: 'api', billing: 'free', baseUrl: 'https://integrate.api.nvidia.com/v1',
    defaultEfforts: Object.freeze([]), nativeFork: false, inputModalities: Object.freeze(['text']),
    // NIM lists models it does not serve, so only one seen answering a chat belongs here.
    keyCheckModels: Object.freeze(['nvidia/nemotron-3.5-lightning-30b-a3b']),
  }),
  openrouter: Object.freeze({
    label: 'OpenRouter', method: 'openrouter', billing: 'credits', baseUrl: 'https://openrouter.ai/api/v1',
    defaultEfforts: Object.freeze([]), nativeFork: false, inputModalities: Object.freeze(['text']),
    keyCheckPath: '/key',
  }),
  custom: Object.freeze({
    label: 'Custom endpoint', method: 'api', billing: 'metered',
    defaultEfforts: Object.freeze([]), nativeFork: false, inputModalities: Object.freeze(['text']),
  }),
});

/** The provider a model names. Models without one predate multiple providers and belong to Claude. */
export function providerForModel(model) {
  const provider = model.provider ?? 'claude';
  if (typeof provider !== 'string' || !Object.hasOwn(providerRegistry, provider)) throw new Error(`Unsupported provider: ${provider}.`);
  return provider;
}
