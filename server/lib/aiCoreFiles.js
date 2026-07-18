import { requestAIResponse, extractContent, extractJSON, STRICT_JSON_SYSTEM } from './aiResponse.js';
import { selectCoreFiles, validateCoreFiles } from './coreFiles.js';

const ENTRY_FILE = /(^|\/)(main|index|app|server|client|cli|run|start|bootstrap|train|program)\.[^.]+$/i;

function compact(values, limit = 18) {
  return [...new Set((Array.isArray(values) ? values : []).filter((value) => typeof value === 'string' && value.trim()))].slice(0, limit);
}

function candidateEvidence({ codeFiles, dependencies = {}, fileInfos = [], contents = [] }) {
  const available = new Set(codeFiles);
  const incoming = Object.fromEntries(codeFiles.map((file) => [file, 0]));
  for (const targets of Object.values(dependencies || {})) {
    for (const target of targets || []) if (incoming[target] !== undefined) incoming[target] += 1;
  }
  const infoMap = new Map((fileInfos || []).map((item) => [item?.path, item]));
  const contentMap = new Map((contents || []).map((item) => [item?.path, item?.content]));
  const staticCore = new Set(selectCoreFiles(codeFiles, 18));
  const ranked = codeFiles.map((file) => ({
    file,
    score: (staticCore.has(file) ? 40 : 0)
      + (ENTRY_FILE.test(file) ? 35 : 0)
      + Math.min(20, (dependencies[file]?.length || 0) * 3)
      + Math.min(20, incoming[file] || 0),
  })).sort((a, b) => b.score - a.score || a.file.localeCompare(b.file));

  return ranked.slice(0, Math.min(100, codeFiles.length)).filter(({ file }) => available.has(file)).map(({ file }, index) => {
    const info = infoMap.get(file) || {};
    const content = contentMap.get(file);
    return {
      path: file,
      outgoing: compact(dependencies[file], 24),
      incomingCount: incoming[file] || 0,
      symbols: compact(info.mainSymbols || [...(info.classes || []), ...(info.functions || []), ...(info.exports || [])]),
      excerpt: index < 18 && typeof content === 'string' ? content.slice(0, 1800) : undefined,
    };
  });
}

export async function selectCoreFilesWithAI({
  projectName = '项目',
  readme = '',
  codeFiles = [],
  dependencies = {},
  fileInfos = [],
  contents = [],
}) {
  const files = [...new Set(codeFiles.filter((file) => typeof file === 'string' && file.trim()))];
  if (!files.length) return [];
  if (files.length <= 5) return files;
  const evidence = candidateEvidence({ codeFiles: files, dependencies, fileInfos, contents });
  const fileList = files.slice(0, 1500).join('\n');
  const prompt = `你是一位负责代码库入门路径的资深架构师。请校验项目的核心文件集合。核心文件不是“名字重要”的文件，而是能覆盖入口、主要控制流、核心领域能力、关键数据边界和外部适配边界的最小文件集合。

项目：${projectName}
README：
${String(readme || '').slice(0, 5000) || '(无)'}

源文件路径：
${fileList}

高关联候选及静态证据：
${JSON.stringify(evidence)}

选择 5-12 个文件，并满足：
- 路径必须来自源文件路径，不得臆造
- 优先覆盖一条可追踪的主流程，而不是只挑同一目录的文件
- 包含真实入口、编排层、核心实现和关键边界
- 排除测试、示例、生成文件、纯类型/常量/聚合导出，除非它确实定义架构契约
- 按首次阅读顺序排列

严格只输出 JSON 字符串数组，例如 ["src/main.ts","src/core/service.ts"]。`;

  const result = await requestAIResponse([
    { role: 'system', content: STRICT_JSON_SYSTEM },
    { role: 'user', content: prompt },
  ], { temperature: 0.1, maxTokens: 2200 });
  const selected = validateCoreFiles(extractJSON(extractContent(result), 'array'), files);
  if (selected.length < Math.min(5, files.length)) throw new Error('AI 返回的有效核心文件不足');
  return selected;
}

export { candidateEvidence };
