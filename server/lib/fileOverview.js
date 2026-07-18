// 项目级文件职责分析：让当前选中的 AI 统一阅读文件内容与依赖上下文。
import { deleteCacheGroup, getCache, setCache } from './cache.js';
import { requestAIResponse, extractContent, extractJSON, JSON_OUTPUT_RULES, STRICT_JSON_SYSTEM, RETRY_NOTICE } from './aiResponse.js';
import { getAIConfig } from './config.js';

const MAX_FILES = 1500;
const MAX_CONTENT_CHARS = 6000;
const MAX_BATCH_CHARS = 72_000;
const MAX_BATCH_FILES = 40;
const CACHE_VERSION = 'ai-file-map-v3';

function cachePart(value) {
  return encodeURIComponent(String(value || 'default')).slice(0, 300);
}

function compactStrings(value, limit = 20) {
  return [...new Set((Array.isArray(value) ? value : []).filter((item) => typeof item === 'string' && item.trim()))]
    .slice(0, limit);
}

export function normalizeOverviewFiles(files = []) {
  return files.slice(0, MAX_FILES).flatMap((file) => {
    if (!file || typeof file.path !== 'string' || !file.path.trim()) return [];
    return [{
      path: file.path.slice(0, 500),
      imports: compactStrings(file.imports),
      functions: compactStrings(file.functions),
      classes: compactStrings(file.classes),
      exports: compactStrings(file.exports || file.mainSymbols),
      upstream: compactStrings(file.upstream, 30),
      downstream: compactStrings(file.downstream, 30),
      content: typeof file.content === 'string' ? file.content.slice(0, MAX_CONTENT_CHARS) : '',
    }];
  });
}

function serializedLength(file) {
  return JSON.stringify(file).length;
}

export function buildOverviewBatches(files = []) {
  const batches = [];
  let current = [];
  let chars = 0;
  for (const file of files) {
    const nextChars = serializedLength(file);
    if (current.length && (current.length >= MAX_BATCH_FILES || chars + nextChars > MAX_BATCH_CHARS)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(file);
    chars += nextChars;
  }
  if (current.length) batches.push(current);
  return batches;
}

function buildPrompt({ repoName, allPaths, batch, batchIndex, batchCount, strict, language }) {
  if (language === 'en') return `You are a senior software architect. Read each source file in this batch and determine its actual responsibility using the full project file list, imports, upstream/downstream relationships, and source code.
${strict ? RETRY_NOTICE : ''}
Project: ${repoName}
Batch: ${batchIndex + 1}/${batchCount}

All source files:
${allPaths.join('\n')}

Batch data (content is real source code, capped at ${MAX_CONTENT_CHARS} characters):
${JSON.stringify(batch)}

Requirements:
- Return exactly one item for every path in this batch.
- summary: 1–3 concise English sentences explaining what the file does and where it sits in the main flow.
- role: a short architectural role, such as Entry & assembly, Domain service, Data access, UI component, Configuration, or Test.
- inputs: important data, calls, or upstream modules it consumes; outputs: exported modules, capabilities, or side effects it provides.
- evidence: functions, classes, exports, or call chains supporting the conclusion. If source is insufficient, explicitly say the conclusion is based on symbols and dependency relationships.
- Do not invent behavior or use generic filename-based boilerplate.

${JSON_OUTPUT_RULES}

Return a JSON array with path, summary, role, inputs, outputs, and evidence.`;
  return `你是一位资深软件架构师。请逐个阅读下面这批源文件，并结合整个项目的文件清单、导入关系、上下游关系和实际源码，判断每个文件在项目中真正承担的职责。
${strict ? RETRY_NOTICE : ''}
项目：${repoName}
批次：${batchIndex + 1}/${batchCount}

整个项目的源文件：
${allPaths.join('\n')}

本批文件数据（content 是实际源码，可能只保留前 ${MAX_CONTENT_CHARS} 字符）：
${JSON.stringify(batch)}

要求：
- 必须为本批每一个 path 返回且只返回一条结果，不得漏文件
- summary 用 1-3 句中文说明它具体在做什么，以及它在主流程中的位置；不要只复述文件名
- role 是简短的架构角色，例如“入口与装配”“领域服务”“数据访问”“UI 组件”“配置”“测试”
- inputs 写它消费的关键数据、调用或上游模块；outputs 写它对外提供的模块、导出或副作用
- evidence 写出判断所依据的函数、类、导出或调用链；没有足够源码时必须明确说“依据符号与依赖关系判断”
- 不要生成静态规则式套话，不要臆造代码中不存在的能力

${JSON_OUTPUT_RULES}

返回 JSON 数组：
[
  {
    "path": "原始文件路径",
    "summary": "AI 阅读后的职责说明",
    "role": "架构角色",
    "inputs": ["关键输入或上游"],
    "outputs": ["主要输出或对外能力"],
    "evidence": "判断依据"
  }
]`;
}

function normalizeResult(items, batch) {
  const expected = new Set(batch.map((file) => file.path));
  const byPath = new Map();
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || !expected.has(item.path) || byPath.has(item.path)) continue;
    const summary = String(item.summary || item.desc || '').trim();
    if (!summary) continue;
    byPath.set(item.path, {
      path: item.path,
      desc: summary,
      summary,
      role: String(item.role || '项目模块').trim(),
      inputs: compactStrings(item.inputs, 8),
      outputs: compactStrings(item.outputs, 8),
      evidence: String(item.evidence || '').trim(),
    });
  }
  return batch.map((file) => byPath.get(file.path)).filter(Boolean);
}

async function analyzeBatch(context, batch, batchIndex, batchCount) {
  const callOnce = async (strict) => {
    const result = await requestAIResponse([
      { role: 'system', content: strict ? STRICT_JSON_SYSTEM : (context.language === 'en' ? 'You are a rigorous software architect. Read real code, return strict JSON, and never invent behavior.' : '你是严谨的软件架构师。阅读实际代码后返回严格 JSON，不臆造。') },
      { role: 'user', content: buildPrompt({ ...context, batch, batchIndex, batchCount, strict }) },
    ], { temperature: strict ? 0.1 : 0.2, maxTokens: 9000, modelOverride: context.modelOverride || undefined });
    return normalizeResult(extractJSON(extractContent(result), 'array'), batch);
  };

  let result = await callOnce(false);
  if (result.length !== batch.length) result = await callOnce(true);
  if (result.length !== batch.length) {
    const missing = batch.filter((file) => !result.some((item) => item.path === file.path)).map((file) => file.path);
    throw new Error(`AI 文件职责分析不完整，缺少 ${missing.length} 个文件：${missing.slice(0, 4).join('、')}`);
  }
  return result;
}

export async function handleFileOverview(req, res) {
  const {
    files, repoName = '本地项目', projectKey = 'default', language = 'zh',
    focusPath = '', modelOverride, force = false,
  } = req.body || {};
  const normalizedFiles = normalizeOverviewFiles(files);
  if (!normalizedFiles.length) return res.status(400).json({ error: '缺少可分析的源文件' });
  if (modelOverride && (typeof modelOverride !== 'string' || modelOverride.length > 240)) return res.status(400).json({ error: '模型名称无效' });

  const locale = language === 'en' ? 'en' : 'zh';
  const targetFiles = focusPath
    ? normalizedFiles.filter((file) => file.path === focusPath)
    : normalizedFiles;
  if (!targetFiles.length) return res.status(400).json({ error: '找不到需要重新解读的文件' });
  const aiConfig = getAIConfig();
  const analysisProvider = aiConfig.provider;
  const analysisModel = String(modelOverride || (analysisProvider === 'codex' ? aiConfig.codexModel : aiConfig.model) || 'default');
  const scopeSlot = focusPath ? `file:${cachePart(focusPath)}` : 'project';
  const cacheSlot = `${CACHE_VERSION}:${projectKey}:${locale}:${cachePart(analysisProvider)}:${cachePart(analysisModel)}:${scopeSlot}`;
  const cached = getCache('fileOverview', repoName, cacheSlot);
  if (!force && cached?.descriptions?.length === targetFiles.length) {
    return res.json({ ...cached, cached: true });
  }

  try {
    const batches = buildOverviewBatches(targetFiles);
    const context = {
      repoName,
      allPaths: normalizedFiles.map((file) => file.path),
      language: locale,
      modelOverride: modelOverride || undefined,
    };
    const descriptions = [];
    for (let index = 0; index < batches.length; index += 1) {
      const batchSlot = `${cacheSlot}:batch:${index}:${batches.length}`;
      const cachedBatch = getCache('fileOverviewBatch', repoName, batchSlot);
      if (!force && Array.isArray(cachedBatch) && cachedBatch.length === batches[index].length) {
        descriptions.push(...cachedBatch);
        continue;
      }
      const analyzedBatch = await analyzeBatch(context, batches[index], index, batches.length);
      setCache('fileOverviewBatch', repoName, batchSlot, analyzedBatch);
      descriptions.push(...analyzedBatch);
    }
    const payload = {
      descriptions,
      analyzedCount: descriptions.length,
      totalCount: targetFiles.length,
      generatedAt: new Date().toISOString(),
      analysisProvider,
      analysisModel,
    };
    setCache('fileOverview', repoName, cacheSlot, payload);
    return res.json(payload);
  } catch (error) {
    return res.status(500).json({ error: error.message || 'AI 文件职责分析失败' });
  }
}

export function handleDeleteFileOverviewCache(req, res) {
  const { repoName, projectKey } = req.body || {};
  if (!repoName || !projectKey) return res.status(400).json({ error: '缺少项目缓存标识' });
  const prefix = `${CACHE_VERSION}:${projectKey}`;
  const deleted = deleteCacheGroup('fileOverview', repoName, prefix)
    + deleteCacheGroup('fileOverviewBatch', repoName, prefix);
  return res.json({ success: true, deleted });
}
