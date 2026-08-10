import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DATA_DIR = path.resolve(process.env.CODE_ATLAS_DATA_DIR || path.resolve(__dirname, '../../data'));
const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

// 不在应用内猜测账号可用模型。Codex 和 API 模型都由对应服务动态发现；
// 留空时 Codex SDK 会使用当前订阅的默认模型。
export const DEFAULT_MODEL = '';

function booleanValue(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  if (typeof value === 'boolean') return value;
  return String(value).toLowerCase() === 'true';
}

function protocolValue(value, provider) {
  if (value === 'chat-completions' || value === 'responses') return value;
  return provider === 'compatible' ? 'chat-completions' : 'responses';
}

function loadFileConfig() {
  if (!fs.existsSync(CONFIG_FILE)) return {};
  try {
    return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf-8'));
  } catch {
    return {};
  }
}

function saveFileConfig(config) {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(config, null, 2));
}

// 获取 AI 配置：文件配置 > 环境变量 > 默认值
export function getAIConfig() {
  const fileConfig = loadFileConfig();
  const provider = fileConfig.provider || process.env.AI_PROVIDER || 'codex';
  const configuredEffort = fileConfig.reasoningEffort || process.env.CODEX_REASONING_EFFORT || 'low';
  const reasoningEffort = configuredEffort === 'minimal' ? 'low' : configuredEffort;
  const defaultBaseURL = provider === 'openai' ? 'https://api.openai.com/v1' : '';
  const model = fileConfig.model ?? process.env.AI_MODEL ?? '';
  return {
    provider,
    baseURL: fileConfig.baseURL || process.env.AI_BASE_URL || defaultBaseURL,
    apiKey: fileConfig.apiKey || process.env.AI_API_KEY || '',
    model,
    apiProtocol: protocolValue(fileConfig.apiProtocol || process.env.AI_API_PROTOCOL, provider),
    modelsPath: fileConfig.modelsPath || process.env.AI_MODELS_PATH || '/models',
    apiKeyHeader: fileConfig.apiKeyHeader || process.env.AI_KEY_HEADER || 'Authorization',
    apiKeyPrefix: fileConfig.apiKeyPrefix ?? process.env.AI_KEY_PREFIX ?? 'Bearer',
    temperature: fileConfig.temperature !== undefined ? fileConfig.temperature : (parseFloat(process.env.AI_TEMPERATURE) || 0.7),
    reasoningEffort,
    autoFileOverview: booleanValue(fileConfig.autoFileOverview, booleanValue(process.env.AI_AUTO_FILE_OVERVIEW, true)),
    aiCoreSelection: booleanValue(fileConfig.aiCoreSelection, booleanValue(process.env.AI_CORE_SELECTION, false)),
    codexModel: provider === 'codex' ? (model || process.env.CODEX_MODEL || DEFAULT_MODEL) : (process.env.CODEX_MODEL || ''),
    codexTransport: process.env.CODEX_TRANSPORT === 'websocket' ? 'websocket' : 'http',
    codexWorkingDirectory: path.resolve(process.env.CODEX_WORKSPACE_ROOT || process.cwd()),
    codexTimeoutMs: Math.max(10_000, Number.parseInt(process.env.CODEX_TIMEOUT_MS || '180000', 10) || 180_000),
    githubToken: fileConfig.githubToken || process.env.GITHUB_TOKEN || '',
  };
}

// 保存 AI 配置到文件
export function saveAIConfig({
  provider,
  baseURL,
  apiKey,
  model,
  apiProtocol,
  modelsPath,
  apiKeyHeader,
  apiKeyPrefix,
  temperature,
  reasoningEffort,
  autoFileOverview,
  aiCoreSelection,
  githubToken,
}) {
  const existing = loadFileConfig();
  const updated = { ...existing };
  if (provider !== undefined) updated.provider = provider;
  if (baseURL !== undefined) updated.baseURL = baseURL;
  // 空字符串表示“保留已保存的密钥”，避免只改温度时意外清空密钥。
  if (typeof apiKey === 'string' && apiKey.trim()) updated.apiKey = apiKey.trim();
  if (model !== undefined) updated.model = model;
  if (apiProtocol !== undefined) updated.apiProtocol = protocolValue(apiProtocol, provider || updated.provider);
  if (modelsPath !== undefined) updated.modelsPath = String(modelsPath || '/models').trim() || '/models';
  if (apiKeyHeader !== undefined) updated.apiKeyHeader = String(apiKeyHeader || 'Authorization').trim() || 'Authorization';
  if (apiKeyPrefix !== undefined) updated.apiKeyPrefix = String(apiKeyPrefix).trim();
  if (temperature !== undefined) updated.temperature = temperature;
  if (reasoningEffort !== undefined) updated.reasoningEffort = reasoningEffort;
  if (autoFileOverview !== undefined) updated.autoFileOverview = Boolean(autoFileOverview);
  if (aiCoreSelection !== undefined) updated.aiCoreSelection = Boolean(aiCoreSelection);
  if (typeof githubToken === 'string' && githubToken.trim()) updated.githubToken = githubToken.trim();
  saveFileConfig(updated);
  return updated;
}

// 获取当前配置（脱敏，用于前端展示）
export function getAIConfigPublic() {
  const cfg = getAIConfig();
  return {
    provider: cfg.provider,
    baseURL: cfg.baseURL,
    apiKey: '',
    hasApiKey: Boolean(cfg.apiKey),
    model: cfg.model,
    apiProtocol: cfg.apiProtocol,
    modelsPath: cfg.modelsPath,
    apiKeyHeader: cfg.apiKeyHeader,
    apiKeyPrefix: cfg.apiKeyPrefix,
    temperature: cfg.temperature,
    reasoningEffort: cfg.reasoningEffort,
    autoFileOverview: cfg.autoFileOverview,
    aiCoreSelection: cfg.aiCoreSelection,
    githubToken: '',
    hasGithubToken: Boolean(cfg.githubToken),
  };
}
