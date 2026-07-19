import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCodexClientOptions, buildCodexThreadOptions, codexStreamResponse } from './codex.js';
import { buildOpenAIRequest, openAIStreamResponse } from './openai.js';
import { buildCompatibleRequest } from './compatible.js';

const featureOptions = { model: 'feature-default', temperature: 0.2, maxTokens: 500 };
const messages = [{ role: 'user', content: 'hello' }];

test('Codex uses its configured model instead of a feature default', () => {
  const options = buildCodexThreadOptions(featureOptions, {
    codexModel: 'configured-codex-model',
    codexWorkingDirectory: '/tmp/workspace',
    reasoningEffort: 'low',
  });
  assert.equal(options.model, 'configured-codex-model');
  assert.equal(options.modelReasoningEffort, 'low');
  assert.equal(options.sandboxMode, 'read-only');
  assert.equal(options.networkAccessEnabled, false);
});

test('Codex only accepts its dedicated model configuration', () => {
  const options = buildCodexThreadOptions(featureOptions, {
    codexModel: 'gpt-5.4',
    codexWorkingDirectory: '/tmp/workspace',
    reasoningEffort: 'high',
  });
  assert.equal(options.model, 'gpt-5.4');
  assert.equal(options.modelReasoningEffort, 'high');
});

test('API providers prefer the configured model over a feature default', () => {
  const openai = buildOpenAIRequest(messages, featureOptions, { model: 'configured-openai-model', reasoningEffort: 'low' });
  const compatible = buildCompatibleRequest(messages, featureOptions, { model: 'local-model', temperature: 0.7 }, false);
  assert.equal(openai.model, 'configured-openai-model');
  assert.deepEqual(openai.reasoning, { effort: 'low' });
  assert.equal(compatible.model, 'local-model');
});

test('an explicit per-analysis model override wins without changing provider config', () => {
  const openai = buildOpenAIRequest(messages, { ...featureOptions, modelOverride: 'analysis-large' }, { model: 'saved-small', reasoningEffort: 'low' });
  const compatible = buildCompatibleRequest(messages, { ...featureOptions, modelOverride: 'analysis-large' }, { model: 'saved-small', temperature: 0.7 }, false);
  const codex = buildCodexThreadOptions({ modelOverride: 'analysis-large' }, { codexModel: 'saved-small', reasoningEffort: 'low' });
  assert.equal(openai.model, 'analysis-large');
  assert.equal(compatible.model, 'analysis-large');
  assert.equal(codex.model, 'analysis-large');
});

test('Codex defaults to ChatGPT-authenticated HTTP transport and can opt into websocket', () => {
  const http = buildCodexClientOptions({ codexTransport: 'http' });
  assert.equal(http.config.model_provider, 'openai_http');
  assert.equal(http.config.model_providers.openai_http.requires_openai_auth, true);
  assert.equal(http.config.model_providers.openai_http.supports_websockets, false);
  assert.deepEqual(buildCodexClientOptions({ codexTransport: 'websocket' }), {});
});

test('data-only Codex calls disable local tools and use an isolated working directory', () => {
  const client = buildCodexClientOptions({ codexTransport: 'http' }, { dataOnly: true });
  assert.deepEqual(client.config.features, {
    shell_tool: false,
    unified_exec: false,
    apps: false,
    browser_use: false,
    computer_use: false,
  });
  assert.deepEqual(client.config.mcp_servers, {});
  const thread = buildCodexThreadOptions({ dataOnly: true, codexWorkingDirectory: '/tmp/isolated-analysis' }, {
    codexWorkingDirectory: '/real/workspace',
    reasoningEffort: 'low',
  });
  assert.equal(thread.workingDirectory, '/tmp/isolated-analysis');
  assert.equal(thread.webSearchMode, 'disabled');
});

async function* streamEvents(...events) {
  for (const event of events) yield event;
}

test('OpenAI stream only emits DONE after a completed response', async () => {
  const complete = openAIStreamResponse(streamEvents(
    { type: 'response.output_text.delta', delta: 'ok' },
    { type: 'response.completed', response: { usage: { input_tokens: 2, output_tokens: 1 } } },
  ));
  assert.match(await complete.text(), /data: \[DONE\]/);

  const incomplete = openAIStreamResponse(streamEvents({
    type: 'response.incomplete',
    response: { incomplete_details: { reason: 'max_output_tokens' } },
  }));
  await assert.rejects(incomplete.text(), /max_output_tokens/);
});

test('Codex stream requires turn.completed before DONE', async () => {
  const complete = codexStreamResponse(streamEvents(
    { type: 'item.completed', item: { type: 'agent_message', text: 'ok' } },
    { type: 'turn.completed', usage: { input_tokens: 2, output_tokens: 1 } },
  ), { codexTimeoutMs: 1000 });
  assert.match(await complete.text(), /data: \[DONE\]/);

  const interrupted = codexStreamResponse(streamEvents(
    { type: 'item.completed', item: { type: 'agent_message', text: 'partial' } },
  ), { codexTimeoutMs: 1000 });
  await assert.rejects(interrupted.text(), /未收到完成事件/);
});

test('data-only Codex streams reject tool activity as soon as an item starts', async () => {
  const response = codexStreamResponse(streamEvents(
    { type: 'item.started', item: { type: 'command_execution', command: 'pwd' } },
    { type: 'turn.completed', usage: { input_tokens: 2, output_tokens: 1 } },
  ), { codexTimeoutMs: 1000 }, { dataOnly: true });
  await assert.rejects(response.text(), /不允许调用工具: command_execution/);
});
