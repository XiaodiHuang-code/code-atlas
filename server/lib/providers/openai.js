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
  const result = await clientFor(config).responses.create(
    buildOpenAIRequest(messages, options, config),
    options.signal ? { signal: options.signal } : undefined,
  );
  return normalize(result);
}

function openAIEventError(event) {
  return event?.response?.error?.message
    || event?.response?.incomplete_details?.reason
    || event?.error?.message
    || event?.message
    || '未知错误';
}

export function openAIStreamResponse(stream) {
  const encoder = new TextEncoder();

  const body = new ReadableStream({
    async start(controller) {
      let completed = false;
      try {
        for await (const event of stream) {
          if (event.type === 'response.output_text.delta' && event.delta) {
            const payload = { choices: [{ delta: { content: event.delta } }] };
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          } else if (event.type === 'response.completed') {
            completed = true;
            const normalized = normalize(event.response);
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {} }], usage: normalized.usage })}\n\n`));
          } else if (event.type === 'response.incomplete') {
            throw new Error(`OpenAI 响应未完整完成：${openAIEventError(event)}`);
          } else if (event.type === 'response.failed' || event.type === 'error') {
            throw new Error(`OpenAI 响应失败：${openAIEventError(event)}`);
          }
        }
        if (!completed) throw new Error('OpenAI 响应流结束前未收到完成事件');
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });

  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

export async function callOpenAIStream(messages, options, config) {
  const stream = await clientFor(config).responses.create(
    buildOpenAIRequest(messages, options, config, true),
    options.signal ? { signal: options.signal } : undefined,
  );
  return openAIStreamResponse(stream);
}
