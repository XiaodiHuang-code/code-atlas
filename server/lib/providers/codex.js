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
    workingDirectory: options.codexWorkingDirectory || config.codexWorkingDirectory,
    skipGitRepoCheck: true,
    modelReasoningEffort: config.reasoningEffort || 'low',
    webSearchMode: 'disabled',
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

export function buildCodexClientOptions(config, options = {}) {
  const result = config.codexTransport === 'websocket' ? {} : {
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
  if (!options.dataOnly) return result;
  result.config = {
    ...(result.config || {}),
    features: {
      shell_tool: false,
      unified_exec: false,
      apps: false,
      browser_use: false,
      computer_use: false,
    },
    mcp_servers: {},
  };
  return result;
}

function codexClient(config, options) {
  // 不传 API Key：SDK 复用 `codex login` 保存的本机 ChatGPT/Codex 登录态。
  return new Codex(buildCodexClientOptions(config, options));
}

function timeoutSignal(config, signal) {
  const timeout = AbortSignal.timeout(config.codexTimeoutMs || 180_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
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
    const thread = codexClient(config, options).startThread(buildCodexThreadOptions(options, config));
    const result = await thread.run(transcript(messages), { signal: timeoutSignal(config, options.signal) });
    if (options.dataOnly) {
      const toolItem = result.items?.find((item) => !['agent_message', 'reasoning'].includes(item.type));
      if (toolItem) throw new Error(`数据解读会话不允许调用工具: ${toolItem.type}`);
    }
    return normalizedResult(result.finalResponse, result.usage);
  } catch (error) {
    throw codexError(error, config);
  }
}

export function codexStreamResponse(events, config, options = {}) {
  const encoder = new TextEncoder();

  const body = new ReadableStream({
    async start(controller) {
      let emitted = '';
      let completed = false;
      try {
        for await (const event of events) {
          if (options.dataOnly
            && event.type?.startsWith('item.')
            && event.item
            && !['agent_message', 'reasoning'].includes(event.item.type)) {
            throw new Error(`数据解读会话不允许调用工具: ${event.item.type}`);
          }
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
  const signal = timeoutSignal(config, options.signal);
  const thread = codexClient(config, options).startThread(buildCodexThreadOptions(options, config));
  let events;
  try {
    ({ events } = await thread.runStreamed(transcript(messages), { signal }));
  } catch (error) {
    throw codexError(error, config);
  }
  return codexStreamResponse(events, config, options);
}
