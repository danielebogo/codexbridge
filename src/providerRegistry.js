// Static facts about each provider: how it is reached, who bills for it and what it supports.
// Accounts and endpoints belong to connections (connections.js), never to this list. The providers
// reached with an API key are in apiProviders.js.
import { GITHUB_HOST, gitHubAddress } from './apiAddress.js';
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
 *   `variable` that passes the key, the `baseUrl` it is bound to, its `billing` and its `keyUrl`. Optional:
 *   other `environment` it needs, what the form calls it (`label`, `choice` beside `signInChoice`, `hint`), and a `refusedPrefix`
 *   with the `refusal` to show for a kind of key the CLI never accepts.
 * - host: another server of the same provider that the CLI can use. `resolve` checks it, `pattern` and `refusal`
 *   let the form check it first, `variable` passes it
 *   with a key and `option` with a sign-in.
 * - codexToolsOnly: the CLI's own tools stay off, so it acts only through Codex and its approvals.
 * - isolatesLogin: its own login also ignores `accountOverrides` found in the environment.
 * - reportsConversation: its adapter tells the size of the conversation apart from what the whole turn used.
 * - assistant: what its models are called in the notes for them, when it is not Claude.
 * - warning: what the CLI could still do outside Codex's approvals, shown before connecting it.
 * - bridgeLogin: the bridge keeps its login, apart from the one the user's own copy of the CLI has.
 * - signInHint: what to type when the sign-in is a command inside the CLI.
 * - resellsModels: it offers other companies' models, so its routes and their names say whose they are.
 * - signIn: arguments that open the CLI's own interactive sign-in.
 * - accountVariable: environment variable that points the CLI at a separate login directory.
 * - defaultEfforts: levels offered when the model's own list is unknown.
 * - nativeFork: whether the CLI can branch a session without changing its parent.
 * - keyCheckPath: a free endpoint that refuses a wrong key, where the model list answers anyone.
 * - keyCheckModels: chat models, in order of preference, that prove a key with a one-token chat when
 *   the provider has no such endpoint.
 */
/** An agent in acpAgents.js, which has one login and keeps it in a folder of the bridge's. */
const agent = (label, settings) => Object.freeze({
  label, method: 'cli', billing: 'subscription', signIn: Object.freeze([]), defaultEfforts: Object.freeze([]), nativeFork: false,
  codexToolsOnly: true, bridgeLogin: true, reportsConversation: true, resellsModels: true, inputModalities: Object.freeze(['text', 'image']), ...settings,
});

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
      environment: Object.freeze({ CLAUDE_CODE_SUBPROCESS_ENV_SCRUB: '1' }), // Keeps the key from the commands, hooks and MCP servers it starts.
    }),
    defaultEfforts: EFFORTS, nativeFork: true, inputModalities: Object.freeze(['text', 'image']),
  }),
  grok: Object.freeze({
    label: 'Grok', assistant: 'Grok', company: 'xAI', method: 'cli', billing: 'subscription', command: 'grok', signIn: Object.freeze(['login']),
    accountVariable: 'GROK_HOME', accountDirectory: '.grok',
    accountOverrides: Object.freeze([]), // The ACP adapter already removes XAI_API_KEY.
    defaultEfforts: Object.freeze(EFFORTS.filter((effort) => effort !== 'max')), nativeFork: false,
    inputModalities: Object.freeze(['text', 'image']), contextWindow: 256000,
  }),
  antigravity: Object.freeze({
    label: 'Google Antigravity', assistant: 'Gemini', company: 'Google', method: 'cli', billing: 'subscription', command: 'agy', signIn: Object.freeze(['login']),
    defaultEfforts: Object.freeze([]), nativeFork: true, codexToolsOnly: true, inputModalities: Object.freeze(['text', 'image']),
  }),
  copilot: Object.freeze({
    label: 'GitHub Copilot', assistant: 'Copilot', company: 'GitHub', method: 'cli', billing: 'subscription', command: 'copilot', signIn: Object.freeze(['login']),
    accountVariable: 'COPILOT_HOME', accountDirectory: '.copilot', isolatesLogin: true,
    // Ambient settings that would use another GitHub account or model provider, or skip approvals.
    accountOverrides: Object.freeze([
      'COPILOT_HOME', 'COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'COPILOT_GH_HOST', 'GH_HOST', 'COPILOT_MODEL',
      'COPILOT_ALLOW_ALL', 'COPILOT_PROVIDER_BASE_URL', 'COPILOT_PROVIDERS_CONFIG', 'COPILOT_OFFLINE',
    ]),
    apiKey: Object.freeze({
      accountName: 'Copilot token', variable: 'COPILOT_GITHUB_TOKEN', baseUrl: 'https://github.com', billing: 'subscription',
      keyUrl: 'https://github.com/settings/personal-access-tokens/new',
      label: 'Token', choice: 'Access token', signInChoice: 'GitHub sign-in', hint: 'A fine-grained token with the “Copilot Requests” permission.',
      refusedPrefix: 'ghp_', refusal: 'This is a classic token, which Copilot does not accept.',
    }),
    host: Object.freeze({
      label: 'GitHub host', example: 'github.com', hint: 'Optional. Only for GitHub Enterprise Cloud on ghe.com.',
      pattern: GITHUB_HOST, refusal: 'Enter github.com or a host like company.ghe.com.',
      variable: 'COPILOT_GH_HOST', option: '--host', resolve: gitHubAddress,
    }),
    defaultEfforts: Object.freeze([]), nativeFork: false, codexToolsOnly: true, reportsConversation: true, resellsModels: true, inputModalities: Object.freeze(['text', 'image']),
  }),
  qoder: agent('Qoder', { assistant: 'Qoder', command: 'qodercli', signIn: Object.freeze(['login']) }),
  junie: agent('JetBrains Junie', {
    assistant: 'Junie', company: 'JetBrains', command: 'junie',
    signInHint: 'Junie opens in Terminal. Type /account to sign in, then close the window.',
  }),
  bob: agent('IBM Bob', {
    assistant: 'Bob', company: 'IBM', command: 'bob',
    signInHint: 'Bob opens in Terminal. Accept its license, type /login if it does not ask you to sign in, then close the window.',
  }),
  droid: agent('Factory Droid', {
    assistant: 'Droid', company: 'Factory', command: 'droid',
    signInHint: 'Droid opens in Terminal. Type /login to sign in, then close the window.',
    warning: 'Droid cannot turn off its own shell and file tools. Codex Bridge refuses them before they run and stops the chat if one gets through, but that tool would already have acted without Codex asking you.',
  }),
  augment: agent('Augment Code', {
    assistant: 'Auggie', command: 'auggie', signIn: Object.freeze(['auth', 'login']),
    warning: 'Augment can add tools you connected to your account, such as Linear or Jira. They run on its servers and Codex Bridge cannot turn them off. It stops the chat when it sees one, but the tool may already have acted without Codex asking you. Disconnect them in Augment if you do not want that.',
  }),
  devin: agent('Devin', {
    assistant: 'Devin', company: 'Cognition', command: 'devin', signIn: Object.freeze(['auth', 'login']),
    warning: 'Codex Bridge turns off Devin’s shell, file and web tools, but could not confirm that no other tool stays on. It stops the chat when it sees one, but the tool may already have acted without Codex asking you.',
  }),
  ...apiProviders,
});

/** The Terminal command that signs in to a provider's own login. */
export function signInCommand(id) {
  const { command, signIn, bridgeLogin } = providerRegistry[id];
  return bridgeLogin ? `codexbridge sign-in ${id}` : [command, ...signIn].join(' ');
}

/** The provider a model names. Models without one predate multiple providers and belong to Claude. */
export function providerForModel(model) {
  const provider = model.provider ?? 'claude';
  if (typeof provider !== 'string' || !Object.hasOwn(providerRegistry, provider)) throw new Error(`Unsupported provider: ${provider}.`);
  return provider;
}
