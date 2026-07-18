import { Codex } from '@openai/codex-sdk';

function transcript(messages) {
  return messages.map((message) => {
    const role = message.role === 'system' ? 'SYSTEM' : message.role === 'assistant' ? 'ASSISTANT' : 'USER';
    const content = typeof message.content === 'string' ? message.content : JSON.stringify(message.content);
    return `<${role}>\n${content}\n</${role}>`;
  }).join('\n\n');
}

export function buildCodexThreadOptions(options, config) {
  const result = {
    sandboxMode: 'read-only',
    approvalPolicy: 'never',
    networkAccessEnabled: false,
    workingDirectory: config.codexWorkingDirectory,
    skipGitRepoCheck: true,
    modelReasoningEffort: config.reasoningEffort || 'low',
  };
  // 只接受专门的单次解读覆盖；通用 options.model 不改变 Codex 会话配置。
  const model = options.modelOverride || config.codexModel;
  if (model) result.model = model;
  return result;
}

function normalizedResult(content, usage) {
  const input = usage?.input_tokens || 0;
  const output = usage?.output_tokens || 0;
  return {
    choices: [{ message: { role: 'assistant', content } }],
    usage: {
      prompt_tokens: input,
      completion_tokens: output,
      total_tokens: input + output,
    },
    provider: 'codex',
  };
}

export function buildCodexClientOptions(config) {
  if (config.codexTransport === 'websocket') return {};
  // 复用 OpenAI/ChatGPT 登录态，但关闭 Responses WebSocket。
  // 这能避开部分网络环境中 WebSocket 连续重试数分钟后才降级 HTTP 的问题。
  return {
    config: {
      model_provider: 'openai_http',
      model_providers: {
        openai_http: {
          name: 'OpenAI',
          wire_api: 'responses',
          requires_openai_auth: true,
          supports_websockets: false,
        },
      },
    },
  };
}

function codexClient(config) {
  // 不传 API Key：SDK 复用 `codex login` 保存的本机 ChatGPT/Codex 登录态。
  return new Codex(buildCodexClientOptions(config));
}

function timeoutSignal(config) {
  return AbortSignal.timeout(config.codexTimeoutMs || 180_000);
}

function codexError(error, config) {
  const timedOut = error?.name === 'TimeoutError' || /aborted|timeout/i.test(error?.message || '');
  const hint = timedOut
    ? `调用超过 ${Math.round((config.codexTimeoutMs || 180_000) / 1000)} 秒。请检查网络后重试，或调大 CODEX_TIMEOUT_MS。`
    : '请先运行 `npx codex login` 并使用 ChatGPT 登录。';
  return new Error(`Codex 调用失败：${error?.message || '未知错误'}。${hint}`, { cause: error });
}

export async function callCodex(messages, options, config) {
  try {
    const thread = codexClient(config).startThread(buildCodexThreadOptions(options, config));
    const result = await thread.run(transcript(messages), { signal: timeoutSignal(config) });
    return normalizedResult(result.finalResponse, result.usage);
  } catch (error) {
    throw codexError(error, config);
  }
}

export function codexStreamResponse(events, config) {
  const encoder = new TextEncoder();

  const body = new ReadableStream({
    async start(controller) {
      let emitted = '';
      let completed = false;
      try {
        for await (const event of events) {
          if ((event.type === 'item.updated' || event.type === 'item.completed') && event.item?.type === 'agent_message') {
            const text = event.item.text || '';
            const delta = text.startsWith(emitted) ? text.slice(emitted.length) : text;
            if (delta) {
              emitted = text;
              controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`));
            }
          } else if (event.type === 'turn.completed') {
            completed = true;
            const usage = normalizedResult('', event.usage).usage;
            controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: {} }], usage })}\n\n`));
          } else if (event.type === 'turn.failed' || event.type === 'error') {
            throw new Error(event.error?.message || event.message || 'Codex 执行失败');
          }
        }
        if (!completed) throw new Error('Codex 响应流结束前未收到完成事件');
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      } catch (error) {
        controller.error(codexError(error, config));
      }
    },
  });

  return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
}

export async function callCodexStream(messages, options, config) {
  const signal = timeoutSignal(config);
  const thread = codexClient(config).startThread(buildCodexThreadOptions(options, config));
  let events;
  try {
    ({ events } = await thread.runStreamed(transcript(messages), { signal }));
  } catch (error) {
    throw codexError(error, config);
  }
  return codexStreamResponse(events, config);
}
