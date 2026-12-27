// Failure modes of the list of API providers and the addresses their accounts use:
// - A key sent in the clear, or to a host that only looks like the provider's
// - An account saved by an earlier build that no longer loads, or loads with another address
// - A choice between a provider's addresses that is lost, or an address the provider never had
// - An Azure or Bedrock address saved in one form and refused at the next read
// - A provider that cannot list its models offered without a way to name them
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { connectionsFromConfig } from '../src/connections.js';
import { creditSource } from '../src/apiCredits.js';
import { isConnectionId } from '../src/connections.js';
import { BILLING_TYPES, providerRegistry } from '../src/providerRegistry.js';

const apiProviders = Object.entries(providerRegistry).filter(([, provider]) => provider.method === 'api');
const connect = (entry) => connectionsFromConfig({ connections: [{ id: `${entry.provider}-work`, name: 'Work', ...entry }] })[0];

test('test_registry_apiProviders_haveSafeDistinctAddresses', () => {
  const seen = new Map();
  for (const [id, provider] of apiProviders) {
    assert.ok(isConnectionId(id) && id.length <= 19, id); // Leaves room for the account's name in its ID.
    if (provider.keyUrl) assert.equal(new URL(provider.keyUrl).protocol, 'https:', id);
    if (provider.address) {
      assert.equal(provider.baseUrl, undefined, id);
      assert.equal(typeof provider.address.resolve, 'function', id);
      continue;
    }
    const addresses = provider.endpoints?.map(({ baseUrl }) => baseUrl) ?? [provider.baseUrl];
    assert.equal(addresses[0], provider.baseUrl, id);
    for (const address of addresses) {
      const url = new URL(address);
      assert.equal(url.protocol, 'https:', id);
      assert.equal(url.href.replace(/\/$/, ''), address, id);
      assert.equal(seen.get(address), undefined, `${id} and ${seen.get(address)}`);
      seen.set(address, id);
    }
    for (const { billing } of provider.endpoints ?? []) assert.ok(billing === undefined || BILLING_TYPES.includes(billing), id);
  }
});

test('test_registry_labels_areUnique', () => {
  const labels = Object.values(providerRegistry).map(({ label }) => label.toLowerCase());

  assert.equal(new Set(labels).size, labels.length);
});

test('test_registry_providerWithoutAModelList_asksForModelNames', () => {
  for (const [id, provider] of apiProviders) if (provider.listsModels === false) assert.ok(provider.modelNames, id);
});

test('test_connections_accountsOfEarlierBuilds_keepTheirAddressAndBilling', () => {
  const read = (entry) => { const { method, billing, baseUrl } = connect(entry); return [method, billing, baseUrl]; };

  assert.deepEqual(read({ provider: 'nim' }), ['api', 'free', 'https://integrate.api.nvidia.com/v1']);
  assert.deepEqual(read({ provider: 'openrouter' }), ['api', 'credits', 'https://openrouter.ai/api/v1']);
  assert.deepEqual(read({ provider: 'custom', baseUrl: 'https://api.example.com/v1/' }), ['api', 'metered', 'https://api.example.com/v1']);
});

test('test_connections_providerWithSeveralAddresses_keepsTheChosenOne', () => {
  assert.equal(connect({ provider: 'moonshot' }).baseUrl, 'https://api.moonshot.ai/v1');
  assert.equal(connect({ provider: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1' }).baseUrl, 'https://api.moonshot.cn/v1');
  assert.throws(() => connect({ provider: 'moonshot', baseUrl: 'https://api.moonshot.cn.example.net/v1' }), /one of its own addresses/);
});

test('test_connections_planAddress_isBilledAsTheSubscription', () => {
  assert.equal(connect({ provider: 'zai' }).billing, 'metered');
  assert.equal(connect({ provider: 'zai', baseUrl: 'https://api.z.ai/api/coding/paas/v4' }).billing, 'subscription');
});

test('test_connections_azureEndpoint_becomesItsV1Address', () => {
  for (const baseUrl of ['https://my-lab.openai.azure.com', 'my-lab.openai.azure.com/', 'https://My-Lab.openai.azure.com/openai/deployments/x', 'https://my-lab.openai.azure.com/openai/v1']) {
    assert.equal(connect({ provider: 'azure', baseUrl, models: ['gpt'] }).baseUrl, 'https://my-lab.openai.azure.com/openai/v1');
  }
  assert.equal(connect({ provider: 'azure', baseUrl: 'https://lab.services.ai.azure.com', models: ['gpt'] }).baseUrl, 'https://lab.services.ai.azure.com/openai/v1');
});

test('test_connections_lookAlikeOfAzure_isRefused', () => {
  for (const baseUrl of ['https://lab.openai.azure.com.example.net', 'https://example.net/lab.openai.azure.com', 'http://lab.openai.azure.com', 'https://lab.openai.azure.com:8443', 'https://openai.azure.com', '']) {
    assert.throws(() => connect({ provider: 'azure', baseUrl, models: ['gpt'] }), /Connection azure-work/, baseUrl);
  }
});

test('test_connections_bedrockRegion_becomesItsAddress', () => {
  const address = 'https://bedrock-runtime.eu-west-1.amazonaws.com/openai/v1';

  assert.equal(connect({ provider: 'bedrock', baseUrl: 'eu-west-1', models: ['m'] }).baseUrl, address);
  assert.equal(connect({ provider: 'bedrock', baseUrl: address, models: ['m'] }).baseUrl, address);
  for (const baseUrl of ['evil.example.net/', 'us-east-1.example.net', undefined]) assert.throws(() => connect({ provider: 'bedrock', baseUrl, models: ['m'] }), /region/);
});

test('test_connections_gatewayWithoutPath_usesV1', () => {
  assert.equal(connect({ provider: 'litellm', baseUrl: 'http://127.0.0.1:4000' }).baseUrl, 'http://127.0.0.1:4000/v1');
  assert.equal(connect({ provider: 'litellm', baseUrl: 'https://ai.example.com/proxy/' }).baseUrl, 'https://ai.example.com/proxy');
  assert.throws(() => connect({ provider: 'litellm', baseUrl: 'http://ai.example.com' }), /https/);
});

test('test_connections_modelNames_areRequiredOnlyWhereTheProviderNeedsThem', () => {
  const azure = { provider: 'azure', baseUrl: 'https://lab.openai.azure.com' };

  assert.deepEqual(connect({ ...azure, models: ['gpt-main', 'gpt-small'] }).models, ['gpt-main', 'gpt-small']);
  for (const models of [undefined, [], [''], ['a', 'a'], 'gpt', [1]]) assert.throws(() => connect({ ...azure, models }), /models/);
  assert.throws(() => connect({ provider: 'deepseek', models: ['x'] }), /models/);
});

test('test_creditSource_namedProvider_isReadLikeItsAddress', () => {
  assert.equal(creditSource(connect({ provider: 'deepseek' })).kind, 'deepseek');
  assert.equal(creditSource(connect({ provider: 'moonshot', baseUrl: 'https://api.moonshot.cn/v1' })).currency, 'CNY');
  assert.equal(creditSource(connect({ provider: 'groq' })), null);
});
