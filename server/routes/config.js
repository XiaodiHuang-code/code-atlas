import { Router } from 'express';
import { getAIConfig, saveAIConfig, getAIConfigPublic } from '../lib/config.js';
import { discoverCodexModels, discoverRemoteModels } from '../lib/modelDiscovery.js';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createRequire } from 'module';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const PROVIDERS = new Set(['codex', 'openai', 'compatible']);
const API_PROTOCOLS = new Set(['responses', 'chat-completions']);

const router = Router();

// GET /api/config/ai — 获取当前 AI 配置（脱敏）
router.get('/ai', (_req, res) => {
  try {
    res.json({ config: getAIConfigPublic() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// POST /api/config/ai — 保存 AI 配置
router.post('/ai', (req, res) => {
  try {
    const {
      provider, baseURL, apiKey, model, apiProtocol, modelsPath, apiKeyHeader,
      apiKeyPrefix, temperature, reasoningEffort, autoFileOverview, aiCoreSelection, githubToken,
    } = req.body;
    if (provider && !PROVIDERS.has(provider)) return res.status(400).json({ error: '不支持的 AI Provider' });
    if (apiProtocol && !API_PROTOCOLS.has(apiProtocol)) return res.status(400).json({ error: '不支持的 API 协议' });
    saveAIConfig({
      provider, baseURL, apiKey, model, apiProtocol, modelsPath, apiKeyHeader,
      apiKeyPrefix, temperature, reasoningEffort, autoFileOverview, aiCoreSelection, githubToken,
    });
    res.json({ success: true, config: getAIConfigPublic() });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

function configForDiscovery(body = {}) {
  const saved = getAIConfig();
  const provider = body.provider || saved.provider;
  if (!PROVIDERS.has(provider)) throw new Error('不支持的 AI Provider');
  return {
    ...saved,
    provider,
    baseURL: body.baseURL !== undefined ? String(body.baseURL).trim() : saved.baseURL,
    apiKey: typeof body.apiKey === 'string' && body.apiKey.trim() ? body.apiKey.trim() : saved.apiKey,
    modelsPath: body.modelsPath !== undefined ? body.modelsPath : saved.modelsPath,
    apiKeyHeader: body.apiKeyHeader !== undefined ? body.apiKeyHeader : saved.apiKeyHeader,
    apiKeyPrefix: body.apiKeyPrefix !== undefined ? body.apiKeyPrefix : saved.apiKeyPrefix,
  };
}

async function handleModels(req, res) {
  try {
    const config = configForDiscovery(req.body || {});
    const models = config.provider === 'codex'
      ? await discoverCodexModels()
      : await discoverRemoteModels(config);
    res.json({ models, source: config.provider === 'codex' ? 'codex-account' : 'provider-api' });
  } catch (error) {
    console.error('[models] error:', error.message);
    res.status(502).json({ models: [], error: error.message || '读取模型列表失败' });
  }
}

// GET 使用已保存配置；POST 可用尚未保存的连接信息测试并发现模型。
router.get('/models', handleModels);
router.post('/models', handleModels);

// GET /api/config/status — 检查当前 Provider 是否可用，不返回任何凭据。
router.get('/status', async (_req, res) => {
  const config = getAIConfig();
  if (config.provider !== 'codex') {
    const complete = Boolean(config.baseURL && config.apiKey && config.model);
    return res.json({
      provider: config.provider,
      ready: complete,
      message: complete ? 'API 配置完整' : '请配置 Base URL、API Key 和模型',
    });
  }

  try {
    const launcher = require.resolve('@openai/codex/bin/codex.js');
    const { stdout, stderr } = await execFileAsync(process.execPath, [launcher, 'login', 'status'], {
      timeout: 8000,
      env: process.env,
    });
    const output = `${stdout || ''}\n${stderr || ''}`.trim();
    const ready = /logged in|chatgpt|api key/i.test(output) && !/not logged in/i.test(output);
    return res.json({
      provider: 'codex',
      ready,
      message: ready ? output.split('\n')[0] : '尚未登录，请在本机终端运行 codex login',
    });
  } catch (error) {
    const detail = `${error.stdout || ''}\n${error.stderr || ''}`.trim();
    return res.json({
      provider: 'codex',
      ready: false,
      message: detail.split('\n')[0] || '无法读取 Codex 登录状态，请运行 codex login',
    });
  }
});

export default router;
