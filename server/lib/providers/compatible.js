import { providerHeaders } from '../modelDiscovery.js';

function buildURL(baseURL) {
  if (!baseURL) throw new Error('当前 AI Provider 需要 Base URL');
  return `${baseURL.replace(/\/$/, '')}/chat/completions`;
}

export function buildCompatibleRequest(messages, options, config, stream) {
  const body = {
    // modelOverride 只影响本次请求；否则使用已保存模型或调用方默认值。
    model: options.modelOverride || config.model || options.model,
    messages,
    temperature: options.temperature ?? config.temperature,
  };
  if (options.maxTokens) body.max_tokens = options.maxTokens;
  if (stream) body.stream = true;
  return body;
}

async function request(messages, options, config, stream) {
  if (!config.apiKey) throw new Error('当前 AI Provider 需要 API Key');
  if (!options.modelOverride && !config.model && !options.model) throw new Error('当前 AI Provider 需要模型名称');

  const response = await fetch(buildURL(config.baseURL), {
    method: 'POST',
    headers: providerHeaders(config),
    body: JSON.stringify(buildCompatibleRequest(messages, options, config, stream)),
    signal: options.signal,
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`AI 服务请求失败 (${response.status}): ${detail.slice(0, 240)}`);
  }
  return response;
}

export async function callCompatible(messages, options, config) {
  return (await request(messages, options, config, false)).json();
}

export function callCompatibleStream(messages, options, config) {
  return request(messages, options, config, true);
}
