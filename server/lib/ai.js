// Unified AI caller: local Codex subscription, OpenAI Responses API, or compatible API.
import { getAIConfig } from './config.js';
import { callCodex, callCodexStream } from './providers/codex.js';
import { callOpenAI, callOpenAIStream } from './providers/openai.js';
import { callCompatible, callCompatibleStream } from './providers/compatible.js';

function provider(config) {
  if (config.provider === 'codex') return { call: callCodex, stream: callCodexStream };
  if (config.provider === 'openai') return { call: callOpenAI, stream: callOpenAIStream };
  if (config.provider === 'compatible') {
    return config.apiProtocol === 'responses'
      ? { call: callOpenAI, stream: callOpenAIStream }
      : { call: callCompatible, stream: callCompatibleStream };
  }
  throw new Error(`不支持的 AI Provider: ${config.provider}`);
}

// Non-streaming call
export async function callAI(messages, options = {}) {
  const config = getAIConfig();
  return provider(config).call(messages, options, config);
}

// Streaming call, returns Response for caller to read
export async function callAIStream(messages, options = {}) {
  const config = getAIConfig();
  return provider(config).stream(messages, options, config);
}

export function extractContent(result) {
  return result?.choices?.[0]?.message?.content || '';
}

export function extractUsage(result) {
  const usage = result?.usage;
  return {
    tokensIn: usage?.prompt_tokens || 0,
    tokensOut: usage?.completion_tokens || 0,
    tokensTotal: usage?.total_tokens || 0,
  };
}

export function extractJSON(text, type = 'object') {
  const pattern = type === 'array' ? /\[[\s\S]*\]/ : /\{[\s\S]*\}/;
  const match = text.match(pattern);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}
