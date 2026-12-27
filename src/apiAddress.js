// Turns the address a user gives for an API account into the base URL the bridge calls.
// Failure modes: a key sent in the clear, a key sent to a look-alike of a provider's host, an
// address that carries credentials, and an address saved in one form and refused in the next read.
// Every function accepts its own result, because config.json is validated with the same rules.

const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

/** Reads an address that must be a complete URL without credentials, over https unless it is on this Mac. */
function parse(address) {
  let url;
  try { url = new URL(address); } catch { throw new Error('baseUrl must be a complete URL'); }
  if (url.username || url.password || url.search || url.hash) throw new Error('baseUrl cannot contain credentials, a query or a fragment');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) throw new Error('baseUrl must use https unless it is on this Mac');
  return url;
}

/** An OpenAI-compatible API at any address, used as given. */
export function customAddress(address) {
  return parse(address).href.replace(/\/+$/, '');
}

/** A gateway the user runs. Its address alone stands for the usual /v1 below it. */
export function gatewayAddress(address) {
  const url = parse(address);
  if (url.pathname === '/') url.pathname = '/v1';
  return customAddress(url.href);
}

/** An Azure resource, given as its endpoint or its host. Its v1 API needs no API version. */
export function azureAddress(address) {
  const url = parse(/^[a-z]+:\/\//i.test(address) ? address : `https://${address}`);
  if (!/^[a-z0-9][a-z0-9-]*\.(openai|services\.ai)\.azure\.com$/.test(url.hostname) || url.port) throw new Error('the endpoint must look like https://my-resource.openai.azure.com');
  return `https://${url.hostname}/openai/v1`;
}

/** What a GitHub host looks like, ignoring case. The app checks it too, before it opens a sign-in. */
export const GITHUB_HOST = '^(?:https://)?((?:[a-z0-9][a-z0-9-]*\\.ghe|github)\\.com)/?$';

/** GitHub.com or a company on GitHub Enterprise Cloud, given by its host or its address. */
export function gitHubAddress(address) {
  const host = new RegExp(GITHUB_HOST, 'i').exec(String(address).trim())?.[1];
  if (!host) throw new Error('the GitHub host must be github.com or look like company.ghe.com');
  return `https://${host.toLowerCase()}`;
}

/** An AWS region, given by its name or as the address made from it. */
export function bedrockAddress(address) {
  const region = /^(?:https:\/\/bedrock-runtime\.)?([a-z]{2}(?:-[a-z]+)+-\d)(?:\.amazonaws\.com\/openai\/v1)?$/.exec(String(address).trim())?.[1];
  if (!region) throw new Error('the region must look like us-east-1');
  return `https://bedrock-runtime.${region}.amazonaws.com/openai/v1`;
}
