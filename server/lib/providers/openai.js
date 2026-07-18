import OpenAI from 'openai';
import { providerHeaders } from '../modelDiscovery.js';

function clientFor(config) {
  if (!config.apiKey) throw new Error('OpenAI API 模式需要 API Key；ChatGPT 订阅不能替代 API Key');
  if (!config.baseURL) throw new Error('API 模式需要 Base URL');
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    defaultHeaders: providerHeaders(config),
  });
}

export function buildOpenAIRequest(messages, options, config, stream = false) {
  // The configured provider model takes precedence over per-feature defaults.
  const model = options.modelOverride || config.model || options.model;
  if (!model) throw new Error('OpenAI API 模式需要模型名称');
  const body = { model, input: messages, stream };
  if (options.maxTokens) body.max_output_tokens = options.maxTokens;
  if (config.reasoningEffort) body.reasoning = { effort: config.reasoningEffort };
  return body;
}

function normalize(result) {
  const input = result.usage?.input_tokens || 0;
  const output = result.usage?.output_tokens || 0;
  return {
    choices: [{ message: { role: 'assistant', content: result.output_text || '' } }],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: result.usage?.total_tokens || input + output,
    },
    provider: 'openai',
    raw: result,
  };
}

export async function callOpenAI(messages, options, config) {
  const result = await clientFor(config).responses.create(buildOpenAIRequest(messages, options, config));
  return normalize(result);
}

export async function callOpenAIStream(messages, options, config) {
  const stream = await clientFor(config).responses.create(buildOpenAIRequest(messages, options, config, true));
  const encoder = new TextEncoder();

  const body = new ReadableStream({
    async start(controller) {
      try {
        for await (const event of stream) {
          if (event.type === 'response.output_text.delta' && event.delta) {
            const payload = { choices: [{ delta: { content: event.delta } }] };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          } else if (event.type === 'response.completed') {
            const normalized = normalize(event.response);
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {} }], usage: normalized.usage })}\n\n`));
          }
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });

  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}
