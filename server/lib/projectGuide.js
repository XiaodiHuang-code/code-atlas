import { getCache, setCache } from './cache.js';
import { getAIConfig } from './config.js';
import { requestAIResponse, extractContent, extractJSON, RETRY_NOTICE, STRICT_JSON_SYSTEM } from './aiResponse.js';

const CACHE_VERSION = 'ai-project-guide-v1';
const ENTRY_FILE = /(^|\/)(main|index|app|server|client|cli|run|start|bootstrap|train|program)\.[^.]+$/i;
const TEST_FILE = /(^|\/)(__tests__|tests?|specs?|fixtures?|mocks?)(\/|\.)|\.(test|spec)\.[^.]+$/i;
const STRUCTURAL_ROOTS = new Set(['src', 'app', 'server', 'client', 'packages', 'modules', 'lib']);

function compactText(value, max = 500) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function compactList(values, limit = 12) {
  return [...new Set((Array.isArray(values) ? values : []).filter((value) => typeof value === 'string' && value.trim()))].slice(0, limit);
}

export function projectModuleName(filePath = '') {
  const parts = filePath.split('/').filter(Boolean);
  if (parts.length <= 1) return '(root)';
  if (STRUCTURAL_ROOTS.has(parts[0]) && parts.length > 2) return `${parts[0]}/${parts[1]}`;
  return parts[0];
}

export function buildProjectGuideContext(payload = {}) {
  const files = [...new Set((payload.files || payload.allPyFiles || []).filter((file) => typeof file === 'string' && file.trim()))].slice(0, 1500);
  const fileSet = new Set(files);
  const descriptions = new Map((Array.isArray(payload.descriptions) ? payload.descriptions : Object.entries(payload.descriptions || {}).map(([path, value]) => ({ path, ...(typeof value === 'string' ? { summary: value } : value) })))
    .filter((item) => item?.path && fileSet.has(item.path))
    .map((item) => [item.path, item]));
  const infoMap = new Map((payload.fileInfos || []).filter((item) => item?.path).map((item) => [item.path, item]));
  const dependencies = Object.fromEntries(files.map((file) => [
    file,
    compactList(payload.dependencies?.[file], 40).filter((target) => fileSet.has(target) && target !== file),
  ]));
  const incoming = Object.fromEntries(files.map((file) => [file, 0]));
  for (const targets of Object.values(dependencies)) for (const target of targets) incoming[target] += 1;
  const core = new Set((payload.coreFiles || []).filter((file) => fileSet.has(file)));

  const score = (file) => {
    const description = descriptions.get(file) || {};
    const role = `${description.role || ''} ${description.summary || description.desc || ''}`;
    return (core.has(file) ? 28 : 0)
      + (ENTRY_FILE.test(file) ? 35 : 0)
      + (/入口|启动|装配|路由|entry|bootstrap|orchestrat/i.test(role) ? 24 : 0)
      + Math.min(18, dependencies[file].length * 3)
      + Math.min(16, incoming[file] * 2)
      - (TEST_FILE.test(file) ? 45 : 0);
  };
  const ranked = [...files].sort((a, b) => score(b) - score(a) || a.localeCompare(b));
  const candidates = ranked.slice(0, Math.min(140, files.length)).map((file) => {
    const description = descriptions.get(file) || {};
    const info = infoMap.get(file) || {};
    return {
      path: file,
      module: projectModuleName(file),
      currentCore: core.has(file),
      incoming: incoming[file],
      outgoing: dependencies[file].length,
      dependencies: dependencies[file].slice(0, 16),
      role: compactText(description.role, 80),
      summary: compactText(description.summary || description.desc, 360),
      inputs: compactList(description.inputs, 6),
      outputs: compactList(description.outputs, 6),
      evidence: compactText(description.evidence, 260),
      symbols: compactList(info.mainSymbols || [...(info.classes || []), ...(info.functions || []), ...(info.exports || [])], 16),
    };
  });

  const moduleMap = new Map();
  for (const file of files) {
    const name = projectModuleName(file);
    if (!moduleMap.has(name)) moduleMap.set(name, []);
    moduleMap.get(name).push(file);
  }
  const modules = [...moduleMap.entries()].map(([name, moduleFiles]) => ({
    name,
    fileCount: moduleFiles.length,
    coreCount: moduleFiles.filter((file) => core.has(file)).length,
    files: [...moduleFiles].sort((a, b) => score(b) - score(a)).slice(0, 12),
  })).sort((a, b) => b.coreCount - a.coreCount || b.fileCount - a.fileCount).slice(0, 60);

  return { files, fileSet, dependencies, incoming, ranked, candidates, modules };
}

export function normalizeProjectGuide(raw, context) {
  if (!raw || typeof raw !== 'object') throw new Error('AI 未返回有效导览');
  const validPath = (value) => typeof value === 'string' && context.fileSet.has(value);
  const coreFiles = [...new Set((raw.coreFiles || []).filter(validPath))].slice(0, 12);
  const routeSeen = new Set();
  const route = (Array.isArray(raw.route) ? raw.route : []).flatMap((item) => {
    const path = typeof item === 'string' ? item : item?.path;
    if (!validPath(path) || routeSeen.has(path)) return [];
    routeSeen.add(path);
    return [{
      path,
      reason: compactText(item?.reason, 260),
      focus: compactText(item?.focus, 220),
    }];
  }).slice(0, 10);
  const minimum = Math.min(5, context.files.length);
  if (coreFiles.length < minimum || route.length < minimum) throw new Error('AI 返回的核心文件或阅读路线不完整');

  const moduleNames = new Set(context.modules.map((module) => module.name));
  const seenModules = new Set();
  const modules = (Array.isArray(raw.modules) ? raw.modules : []).flatMap((item) => {
    const name = compactText(item?.name, 120);
    if (!moduleNames.has(name) || seenModules.has(name)) return [];
    seenModules.add(name);
    return [{ name, responsibility: compactText(item?.responsibility, 320) }];
  });
  const summary = compactText(raw.summary, 700);
  const architecture = compactText(raw.architecture, 900);
  if (!summary || !architecture) throw new Error('AI 返回的项目摘要不完整');
  return { summary, architecture, coreFiles, route, modules, verifiedAt: new Date().toISOString() };
}

function buildPrompt({ repoName, readme, language, context, strict }) {
  const english = language === 'en';
  const format = `{
  "summary": "项目特有的一段简洁摘要",
  "architecture": "入口、控制流、核心能力和边界之间如何连接",
  "coreFiles": ["真实路径"],
  "route": [{"path":"真实路径","reason":"为什么此时读它","focus":"该文件最应关注的项目特有内容"}],
  "modules": [{"name":"给定模块名","responsibility":"该模块在本项目的实际职责"}]
}`;
  if (english) return `You are validating the first-read route for an unfamiliar codebase. Use the grounded file-role analysis and dependency directions below. Produce the smallest route that reveals the real execution or capability spine, not a generic tutorial.
${strict ? RETRY_NOTICE : ''}
Project: ${repoName}
README: ${String(readme || '').slice(0, 5000) || '(none)'}
Candidate files: ${JSON.stringify(context.candidates)}
Physical modules: ${JSON.stringify(context.modules)}

Select 5–12 core files and a 5–10 stop reading route. Start at a real public/boot entry when one exists, then follow control and data flow into core implementation and important boundaries. Every path and module name must come from the supplied data. Reasons and focus points must be concrete to this project. Do not add beginner tips or generic reading advice.
Return only valid JSON with the same keys as this schema: ${format}`;
  return `你正在校验一个陌生代码库的首次阅读脉络。请依据下面已经由源码与依赖关系得到的文件职责证据，找出真正能解释执行主干或能力主干的最小路线，不要生成通用教程。
${strict ? RETRY_NOTICE : ''}
项目：${repoName}
README：${String(readme || '').slice(0, 5000) || '(无)'}
候选文件及证据：${JSON.stringify(context.candidates)}
物理模块：${JSON.stringify(context.modules)}

要求：
- 选 5-12 个核心文件，并给出 5-10 站阅读路线
- 有真实启动入口或公共 API 时从它开始，再沿控制流与数据流进入核心实现和关键边界
- 所有 path 与模块名必须来自给定数据
- reason、focus 必须针对这个项目和这个文件，不写泛化提示或通用阅读方法
- 摘要与架构说明必须能由给定职责、符号和依赖证据支持，不臆造

严格只输出合法 JSON，结构如下：${format}`;
}

export async function handleProjectGuide(req, res) {
  const payload = req.body || {};
  const config = getAIConfig();
  if (!config.aiCoreSelection) return res.json({ enabled: false, method: 'heuristic' });
  const context = buildProjectGuideContext(payload);
  if (!context.files.length) return res.status(400).json({ error: '缺少项目源码结构' });
  const repoName = compactText(payload.repoName || '本地项目', 160);
  const projectKey = compactText(payload.projectKey || repoName, 300);
  const language = payload.language === 'en' ? 'en' : 'zh';
  const cacheSlot = `${CACHE_VERSION}:${projectKey}:${language}:${config.provider}:${config.model || 'default'}`;
  const cached = getCache('projectGuide', repoName, cacheSlot);
  if (cached?.route?.length) return res.json({ enabled: true, method: 'ai', guide: cached, cached: true });

  try {
    const callOnce = async (strict) => {
      const result = await requestAIResponse([
        { role: 'system', content: STRICT_JSON_SYSTEM },
        { role: 'user', content: buildPrompt({ repoName, readme: payload.readme, language, context, strict }) },
      ], { temperature: strict ? 0.05 : 0.15, maxTokens: 5000 });
      return normalizeProjectGuide(extractJSON(extractContent(result), 'object'), context);
    };
    let guide;
    try { guide = await callOnce(false); }
    catch { guide = await callOnce(true); }
    setCache('projectGuide', repoName, cacheSlot, guide);
    return res.json({ enabled: true, method: 'ai', guide });
  } catch (error) {
    return res.status(500).json({ error: error.message || 'AI 项目导览校验失败' });
  }
}
