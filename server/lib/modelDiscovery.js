import { spawn } from 'child_process';
import { createRequire } from 'module';
import readline from 'readline';

const require = createRequire(import.meta.url);

function stringValue(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function uniqueById(models) {
  const seen = new Set();
  return models.filter((model) => {
    if (!model.id || seen.has(model.id)) return false;
    seen.add(model.id);
    return true;
  });
}

export function normalizeRemoteModels(payload) {
  const source = Array.isArray(payload)
    ? payload
    : (Array.isArray(payload?.data) ? payload.data
      : (Array.isArray(payload?.models) ? payload.models
        : (Array.isArray(payload?.items) ? payload.items : [])));

  return uniqueById(source.flatMap((item) => {
    if (typeof item === 'string') return [{ id: item, label: item }];
    if (!item || typeof item !== 'object') return [];
    const id = stringValue(item.id || item.model || item.name);
    if (!id) return [];
    return [{
      id,
      label: stringValue(item.display_name || item.displayName || item.label || item.name) || id,
      description: stringValue(item.description),
      ownedBy: stringValue(item.owned_by || item.ownedBy),
      created: Number.isFinite(item.created) ? item.created : undefined,
    }];
  }));
}

export function normalizeCodexModels(payload) {
  const source = Array.isArray(payload) ? payload : (Array.isArray(payload?.data) ? payload.data : []);
  return uniqueById(source.flatMap((item) => {
    if (!item || typeof item !== 'object') return [];
    const id = stringValue(item.model || item.id || item.name);
    if (!id) return [];
    const reasoning = Array.isArray(item.supportedReasoningEfforts)
      ? item.supportedReasoningEfforts.map((effort) => (
        typeof effort === 'string' ? effort : effort?.reasoningEffort || effort?.effort
      )).filter(Boolean)
      : [];
    return [{
      id,
      label: stringValue(item.displayName || item.display_name || item.label) || id,
      description: stringValue(item.description),
      isDefault: Boolean(item.isDefault || item.is_default),
      hidden: Boolean(item.hidden),
      supportedReasoningEfforts: [...new Set(reasoning)],
      defaultReasoningEffort: stringValue(item.defaultReasoningEffort || item.default_reasoning_effort),
      inputModalities: Array.isArray(item.inputModalities) ? item.inputModalities.filter((value) => typeof value === 'string') : [],
      source: 'codex',
    }];
  }));
}

export function modelEndpoint(baseURL, modelsPath = '/models') {
  const base = stringValue(baseURL);
  if (!base) throw new Error('缺少 API Base URL');
  const parsed = new URL(base);
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Base URL 只支持 HTTP 或 HTTPS');
  const route = stringValue(modelsPath) || '/models';
  if (/^https?:\/\//i.test(route)) return new URL(route).toString();
  return `${base.replace(/\/+$/, '')}/${route.replace(/^\/+/, '')}`;
}

export function providerHeaders(config) {
  const headerName = stringValue(config.apiKeyHeader) || 'Authorization';
  const prefix = stringValue(config.apiKeyPrefix);
  const value = prefix ? `${prefix} ${config.apiKey}` : config.apiKey;
  return {
    [headerName]: value,
    Accept: 'application/json',
    'Content-Type': 'application/json',
  };
}

export async function discoverRemoteModels(config, fetchImpl = fetch) {
  if (!config.apiKey) throw new Error('缺少 API Key');
  const response = await fetchImpl(modelEndpoint(config.baseURL, config.modelsPath), {
    headers: providerHeaders(config),
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => '');
    throw new Error(`模型接口请求失败 (${response.status})${detail ? `：${detail.slice(0, 240)}` : ''}`);
  }
  return normalizeRemoteModels(await response.json());
}

export function discoverCodexModels({ timeoutMs = 12_000 } = {}) {
  return new Promise((resolve, reject) => {
    let launcher;
    try {
      launcher = require.resolve('@openai/codex/bin/codex.js');
    } catch {
      reject(new Error('未找到本机 Codex 运行时'));
      return;
    }

    const child = spawn(process.execPath, [launcher, 'app-server'], {
      env: process.env,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = readline.createInterface({ input: child.stdout });
    let settled = false;
    let stderr = '';

    const finish = (error, models) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      lines.close();
      child.kill();
      if (error) reject(error);
      else resolve(models);
    };
    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    const timer = setTimeout(() => finish(new Error('读取 Codex 模型列表超时')), timeoutMs);

    child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
    child.on('error', (error) => finish(error));
    child.on('exit', (code) => {
      if (!settled) finish(new Error(stderr.trim().split('\n')[0] || `Codex app-server 已退出 (${code})`));
    });
    lines.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === 0) {
        if (message.error) return finish(new Error(message.error.message || 'Codex 初始化失败'));
        send({ method: 'initialized', params: {} });
        send({ id: 1, method: 'model/list', params: { limit: 200, includeHidden: true } });
      } else if (message.id === 1) {
        if (message.error) return finish(new Error(message.error.message || '读取 Codex 模型失败'));
        finish(null, normalizeCodexModels(message.result));
      }
    });

    send({
      id: 0,
      method: 'initialize',
      params: {
        clientInfo: { name: 'code-atlas', title: 'Code Atlas', version: '0.1.0' },
        capabilities: { experimentalApi: true },
      },
    });
  });
}
