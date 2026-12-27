// The providers reached with an API key, in the OpenAI Chat Completions format. The list follows
// CodexBar's (github.com/steipete/CodexBar) as far as a provider offers chat models to API keys.
//
// An address here receives the user's key, so it comes from the provider's own documentation or
// from models.dev, never from a guess. Most have not been tried with a real key.
import { azureAddress, bedrockAddress, customAddress, gatewayAddress } from './apiAddress.js';

const CHINA = 'China';
const GLOBAL = 'Global';

/** An API provider with the defaults most of them share. See providerRegistry.js for the fields. */
function api(label, { billing = 'metered', endpoints, ...facts }) {
  const choices = endpoints?.map(([name, baseUrl, billing]) => Object.freeze({ name, baseUrl, billing }));
  return Object.freeze({
    label, method: 'api', billing,
    ...(choices ? { endpoints: Object.freeze(choices), baseUrl: choices[0].baseUrl } : {}),
    defaultEfforts: Object.freeze([]), nativeFork: false, inputModalities: Object.freeze(['text']),
    ...facts,
  });
}

/** A gateway the user runs, which has only the address they give. */
function gateway(label, example) {
  return api(label, {
    company: null,
    address: Object.freeze({ label: 'Base URL', example, hint: 'The address of your own gateway. Use https unless it runs on this Mac.', resolve: gatewayAddress }),
  });
}

/** The field for providers that do not list the models a key can use. */
const MODEL_IDS = Object.freeze({
  label: 'Models', example: 'model-one, model-two',
  hint: 'The model IDs from the provider’s documentation, separated by commas. Test Connection sends one word to the first.',
});

export const apiProviders = Object.freeze({
  abacus: api('Abacus AI', { baseUrl: 'https://routellm.abacus.ai/v1', keyUrl: 'https://abacus.ai/help/api' }),
  abliteration: api('abliteration.ai', { billing: 'credits', baseUrl: 'https://api.abliteration.ai/v1', keyUrl: 'https://abliteration.ai' }),
  aiand: api('ai&', { baseUrl: 'https://api.aiand.com/v1', keyUrl: 'https://console.aiand.com' }),
  aixy: api('Aixy', { baseUrl: 'https://api.aixy-gateway.com/v1', keyUrl: 'https://dash.aixy-gateway.com' }),
  alibaba: api('Alibaba Qwen', {
    company: 'Alibaba Cloud', keyUrl: 'https://www.alibabacloud.com/help/en/model-studio/get-api-key',
    endpoints: [[GLOBAL, 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'], [CHINA, 'https://dashscope.aliyuncs.com/compatible-mode/v1']],
  }),
  alibabacoding: api('Alibaba Coding Plan', {
    company: 'Alibaba Cloud', billing: 'subscription', keyUrl: 'https://www.alibabacloud.com/help/en/model-studio/coding-plan',
    endpoints: [[GLOBAL, 'https://coding-intl.dashscope.aliyuncs.com/v1'], [CHINA, 'https://coding.dashscope.aliyuncs.com/v1']],
  }),
  alibabatoken: api('Alibaba Token Plan', {
    company: 'Alibaba Cloud', billing: 'subscription', keyUrl: 'https://www.alibabacloud.com/help/en/model-studio/token-plan-overview',
    endpoints: [[GLOBAL, 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1'], [CHINA, 'https://token-plan.maas.qianwenaiapi.com/compatible-mode/v1']],
  }),
  atlascloud: api('Atlas Cloud', { billing: 'credits', baseUrl: 'https://api.atlascloud.ai/v1', keyUrl: 'https://www.atlascloud.ai/console/api-keys' }),
  azure: api('Azure OpenAI', {
    company: 'Microsoft Azure', keyUrl: 'https://ai.azure.com',
    address: Object.freeze({ label: 'Endpoint', example: 'https://my-resource.openai.azure.com', hint: 'Your resource’s address, from Azure AI Foundry.', resolve: azureAddress }),
    modelNames: Object.freeze({ label: 'Deployments', example: 'gpt-main, gpt-small', hint: 'The names you gave your deployments, separated by commas. Each one becomes a model.' }),
  }),
  bedrock: api('Amazon Bedrock', {
    company: 'Amazon Web Services', keyUrl: 'https://console.aws.amazon.com/bedrock',
    address: Object.freeze({ label: 'Region', example: 'us-east-1', hint: 'The AWS region where your models are enabled.', resolve: bedrockAddress }),
    modelNames: MODEL_IDS, listsModels: false,
  }),
  bifrost: gateway('Bifrost', 'http://127.0.0.1:8080/v1'),
  chutes: api('Chutes', { baseUrl: 'https://llm.chutes.ai/v1', keyUrl: 'https://chutes.ai' }),
  clawrouter: api('ClawRouter', { baseUrl: 'https://clawrouter.openclaw.ai/v1', keyUrl: 'https://clawrouter.openclaw.ai/dashboard/access' }),
  clinepass: api('ClinePass', { company: 'Cline', billing: 'subscription', baseUrl: 'https://api.cline.bot/api/v1', keyUrl: 'https://app.cline.bot/dashboard' }),
  commandcode: api('Command Code', { billing: 'subscription', baseUrl: 'https://api.commandcode.ai/provider/v1', keyUrl: 'https://commandcode.ai/studio' }),
  deepinfra: api('DeepInfra', { baseUrl: 'https://api.deepinfra.com/v1/openai', keyUrl: 'https://deepinfra.com/dash/keys', modelNames: MODEL_IDS, listsModels: false }),
  deepseek: api('DeepSeek', { baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys' }),
  devpass: api('DevPass (LLM Gateway)', { company: 'LLM Gateway', baseUrl: 'https://api.llmgateway.io/v1', keyUrl: 'https://devpass.llmgateway.io/dashboard' }),
  doubao: api('Doubao', {
    company: 'Volcengine', keyUrl: 'https://console.volcengine.com/ark',
    endpoints: [['Volcengine Ark', 'https://ark.cn-beijing.volces.com/api/v3'], ['Coding Plan', 'https://ark.cn-beijing.volces.com/api/coding/v3', 'subscription']],
  }),
  fireworks: api('Fireworks AI', { baseUrl: 'https://api.fireworks.ai/inference/v1', keyUrl: 'https://app.fireworks.ai' }),
  gemini: api('Google Gemini API', { company: 'Google', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey' }),
  groq: api('Groq', { baseUrl: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys' }),
  helmcode: api('Helmcode', {
    keyUrl: 'https://cloud.helmcode.com/dashboard',
    endpoints: [['Helmcode Cloud', 'https://api.helmcode.com/v1'], ['NaN Builders', 'https://api.nan.builders/v1']],
  }),
  huggingface: api('Hugging Face', { baseUrl: 'https://router.huggingface.co/v1', keyUrl: 'https://huggingface.co/settings/tokens', note: 'The token needs the “Make calls to Inference Providers” permission.' }),
  hyper: api('Charm Hyper', { company: 'Charm', baseUrl: 'https://hyper.charm.land/v1', keyUrl: 'https://hyper.charm.land' }),
  kilo: api('Kilo', { billing: 'credits', baseUrl: 'https://api.kilo.ai/api/gateway', keyUrl: 'https://app.kilo.ai' }),
  kimi: api('Kimi Code', {
    company: 'Moonshot AI', billing: 'subscription', keyUrl: 'https://www.kimi.com/code/docs/en/',
    endpoints: [['kimi.com', 'https://api.kimi.com/coding/v1'], ['kimi.ai', 'https://api.kimi.ai/coding/v1']],
  }),
  langdock: api('Langdock', {
    keyUrl: 'https://docs.langdock.com/en/developer/overview/api-keys',
    endpoints: [['Europe', 'https://api.langdock.com/openai/eu/v1'], ['United States', 'https://api.langdock.com/openai/us/v1'], ['Switzerland', 'https://api.langdock.com/openai/ch/v1'], [GLOBAL, 'https://api.langdock.com/openai/global/v1']],
  }),
  litellm: gateway('LiteLLM', 'http://127.0.0.1:4000/v1'),
  lithosai: api('LithosAI', { baseUrl: 'https://api.lithosai.cloud/v1', keyUrl: 'https://console.lithosai.cloud' }),
  llmman: gateway('llmman', 'http://127.0.0.1:17434/v1'),
  llmproxy: gateway('LLM Proxy', 'https://proxy.example.com/v1'),
  longcat: api('LongCat', { baseUrl: 'https://api.longcat.chat/openai', keyUrl: 'https://longcat.chat/platform/' }),
  lumo: api('Proton Lumo', { company: 'Proton', billing: 'credits', baseUrl: 'https://lumo-api.proton.me/v1', keyUrl: 'https://proton.me/support/lumo-api-get-started', modelNames: MODEL_IDS, listsModels: false }),
  meta: api('Meta Muse', { company: 'Meta', baseUrl: 'https://api.meta.ai/v1', keyUrl: 'https://dev.meta.ai' }),
  mimo: api('Xiaomi MiMo', {
    company: 'Xiaomi', keyUrl: 'https://platform.xiaomimimo.com',
    endpoints: [
      ['Pay as you go', 'https://api.xiaomimimo.com/v1'],
      ['Token Plan, Europe', 'https://token-plan-ams.xiaomimimo.com/v1', 'subscription'],
      ['Token Plan, Singapore', 'https://token-plan-sgp.xiaomimimo.com/v1', 'subscription'],
      ['Token Plan, China', 'https://token-plan-cn.xiaomimimo.com/v1', 'subscription'],
    ],
  }),
  minimax: api('MiniMax', {
    keyUrl: 'https://platform.minimax.io/user-center/basic-information/interface-key',
    endpoints: [[GLOBAL, 'https://api.minimax.io/v1'], [CHINA, 'https://api.minimax.cn/v1']],
  }),
  mistral: api('Mistral', { baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai' }),
  moonshot: api('Moonshot AI', {
    keyUrl: 'https://platform.moonshot.ai/console/account',
    endpoints: [[GLOBAL, 'https://api.moonshot.ai/v1'], [CHINA, 'https://api.moonshot.cn/v1']],
  }),
  morse: api('Morse', { baseUrl: 'https://inference.trymorse.ai/v1', keyUrl: 'https://console.trymorse.ai/keys', modelNames: MODEL_IDS, listsModels: false }),
  munito: api('Munito', {
    keyUrl: 'https://console.munito.ai/keys',
    endpoints: [[GLOBAL, 'https://api.munito.ai/inference/v1'], ['Europe', 'https://api.eu.munito.ai/inference/v1']],
  }),
  neuralwatt: api('Neuralwatt', { baseUrl: 'https://api.neuralwatt.com/v1', keyUrl: 'https://portal.neuralwatt.com/dashboard' }),
  nim: api('NVIDIA NIM', {
    company: 'NVIDIA', billing: 'free', baseUrl: 'https://integrate.api.nvidia.com/v1', keyUrl: 'https://build.nvidia.com/settings/api-keys',
    note: 'NVIDIA’s trial API may record prompts and responses. Avoid sending confidential code through it.',
    // NIM lists models it does not serve, so only one seen answering a chat belongs here.
    keyCheckModels: Object.freeze(['nvidia/nemotron-3.5-lightning-30b-a3b']),
  }),
  nous: api('Nous Portal', { company: 'Nous Research', baseUrl: 'https://inference-api.nousresearch.com/v1', keyUrl: 'https://portal.nousresearch.com', modelNames: MODEL_IDS, listsModels: false }),
  ollama: api('Ollama Cloud', { company: 'Ollama', billing: 'subscription', baseUrl: 'https://ollama.com/v1', keyUrl: 'https://ollama.com/settings/keys' }),
  openai: api('OpenAI API', { company: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/settings/organization/api-keys' }),
  opencode: api('OpenCode', { baseUrl: 'https://opencode.ai/inference/openai/v1', keyUrl: 'https://opencode.ai/auth' }),
  opencodego: api('OpenCode Go', { company: 'OpenCode', billing: 'subscription', baseUrl: 'https://opencode.ai/inference/go/openai/v1', keyUrl: 'https://opencode.ai/auth' }),
  openrouter: api('OpenRouter', { billing: 'credits', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/settings/keys', keyCheckPath: '/key' }),
  perplexity: api('Perplexity', { baseUrl: 'https://api.perplexity.ai/orchestrator/v1', keyUrl: 'https://console.perplexity.ai/project/keys' }),
  poe: api('Poe', { billing: 'credits', baseUrl: 'https://api.poe.com/v1', keyUrl: 'https://poe.com/api/keys' }),
  sailresearch: api('Sail Research', { baseUrl: 'https://api.sailresearch.com/v1', keyUrl: 'https://app.sailresearch.com' }),
  sakana: api('Sakana AI', { baseUrl: 'https://api.sakana.ai/v1', keyUrl: 'https://console.sakana.ai/api-keys' }),
  siliconflow: api('SiliconFlow', {
    billing: 'credits', keyUrl: 'https://cloud.siliconflow.com',
    endpoints: [[GLOBAL, 'https://api.siliconflow.com/v1'], [CHINA, 'https://api.siliconflow.cn/v1']],
  }),
  stepfun: api('StepFun', {
    keyUrl: 'https://platform.stepfun.ai',
    endpoints: [
      [GLOBAL, 'https://api.stepfun.ai/v1'], [CHINA, 'https://api.stepfun.com/v1'],
      ['Step Plan, Global', 'https://api.stepfun.ai/step_plan/v1', 'subscription'], ['Step Plan, China', 'https://api.stepfun.com/step_plan/v1', 'subscription'],
    ],
  }),
  sub2api: gateway('sub2api', 'http://127.0.0.1:8080/v1'),
  synthetic: api('Synthetic', { billing: 'subscription', baseUrl: 'https://api.synthetic.new/openai/v1', keyUrl: 'https://synthetic.new' }),
  trustedrouter: api('TrustedRouter', { billing: 'credits', baseUrl: 'https://api.trustedrouter.com/v1', keyUrl: 'https://trustedrouter.com/console/api-keys' }),
  venice: api('Venice', { baseUrl: 'https://api.venice.ai/api/v1', keyUrl: 'https://venice.ai/settings/api' }),
  vercel: api('Vercel AI Gateway', { company: 'Vercel', billing: 'credits', baseUrl: 'https://ai-gateway.vercel.sh/v1', keyUrl: 'https://vercel.com/docs/ai-gateway/authentication-and-byok' }),
  wayfinder: gateway('Wayfinder', 'http://127.0.0.1:8088/v1'),
  xai: api('xAI', { baseUrl: 'https://api.grok.com/v1', keyUrl: 'https://console.x.ai/team/default/api-keys' }),
  xkiro: api('xKiro', { baseUrl: 'https://api.xkiro.com/v1', keyUrl: 'https://xkiro.com/dashboard/api/keys' }),
  zai: api('Z.ai', {
    keyUrl: 'https://z.ai/manage-apikey/apikey',
    endpoints: [
      [GLOBAL, 'https://api.z.ai/api/paas/v4'], [CHINA, 'https://open.bigmodel.cn/api/paas/v4'],
      ['Coding Plan, Global', 'https://api.z.ai/api/coding/paas/v4', 'subscription'], ['Coding Plan, China', 'https://open.bigmodel.cn/api/coding/paas/v4', 'subscription'],
    ],
  }),
  zenmux: api('ZenMux', { baseUrl: 'https://zenmux.ai/api/v1', keyUrl: 'https://zenmux.ai/platform/management' }),
  custom: api('Custom provider', {
    company: null,
    address: Object.freeze({ label: 'Base URL', example: 'https://api.example.com/v1', hint: 'The bridge adds /chat/completions and /models. Use https unless the server runs on this Mac.', resolve: customAddress }),
  }),
});
