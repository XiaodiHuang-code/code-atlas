import { getCache, setCache } from './cache.js';
import { requestAIResponse, extractContent, extractJSON, JSON_OUTPUT_RULES, STRICT_JSON_SYSTEM } from './aiResponse.js';
import { getAIConfig } from './config.js';

export const SYMBOL_OVERVIEW_SCHEMA_VERSION = 4;

function cachePart(value) {
  return encodeURIComponent(String(value || 'default')).slice(0, 240);
}

function cachePath(filePath, kind, className, symbolName, startLine, provider, model) {
  return `${filePath}#${kind}:${className ? `${className}.` : ''}${symbolName}@${startLine || 0}:v4-project-symbol:${cachePart(provider)}:${cachePart(model)}`;
}

function normalizeStrings(value, limit = 12) {
  if (!Array.isArray(value)) return [];
  return value.filter(Boolean).map((item) => String(item).slice(0, 500)).slice(0, limit);
}

function normalizeCollaborators(value) {
  if (!Array.isArray(value)) return [];
  return value.filter(Boolean).slice(0, 10).map((item) => ({
    symbol: String(item?.symbol || '').slice(0, 160),
    intent: String(item?.intent || '').slice(0, 500),
  })).filter((item) => item.symbol || item.intent);
}

function normalizeContracts(value, fields) {
  if (!Array.isArray(value)) return [];
  return value.filter(Boolean).slice(0, 12).map((item) => {
    if (typeof item === 'string') return { item: item.slice(0, 500) };
    return Object.fromEntries(fields.map((field) => [field, String(item?.[field] || '').slice(0, 500)]));
  }).filter((item) => Object.values(item).some(Boolean));
}

function normalize(value = {}, subject) {
  return {
    schemaVersion: SYMBOL_OVERVIEW_SCHEMA_VERSION,
    subject,
    kind: subject.kind,
    role: String(value.role || '').slice(0, 160),
    projectPosition: String(value.projectPosition || '').slice(0, 1000),
    summary: String(value.summary || '').slice(0, 1200),
    responsibilities: normalizeStrings(value.responsibilities),
    boundaries: normalizeStrings(value.boundaries),
    relationshipSummary: String(value.relationshipSummary || '').slice(0, 1000),
    flow: Array.isArray(value.flow) ? value.flow.filter(Boolean).map(String).slice(0, 8) : [],
    callIntent: String(value.callIntent || '').slice(0, 900),
    collaborators: normalizeCollaborators(value.collaborators),
    inputs: normalizeContracts(value.inputs, ['item', 'source', 'meaning']),
    outputs: normalizeContracts(value.outputs, ['item', 'destination', 'meaning']),
    upstream: normalizeContracts(value.upstream, ['symbol', 'provides', 'reason']),
    downstream: normalizeContracts(value.downstream, ['symbol', 'receives', 'purpose']),
    dependencies: normalizeContracts(value.dependencies, ['symbol', 'relation', 'direction', 'intent']),
    state: normalizeStrings(value.state, 10),
    evidence: String(value.evidence || '').slice(0, 700),
  };
}

export function validateSymbolOverview(data, { symbolName, symbolKind, expectedRelations = 0 }) {
  if (!data?.summary) return '符号解读内容为空';
  const focusText = [data.role, data.summary, data.projectPosition, data.relationshipSummary].filter(Boolean).join(' ');
  if (/(?:该|此|这个|本)文件|文件(?:实现|负责|提供|包含)|\bthe file\b|\bthis file\b|\bfile (?:implements|provides|contains)\b/i.test(focusText)) {
    return '模型返回了文件级摘要，未完成类/函数符号分析，请重试';
  }
  if (!focusText.toLocaleLowerCase().includes(String(symbolName).toLocaleLowerCase())) {
    return `模型没有围绕符号 ${symbolName} 作答，请重试`;
  }
  if (!data.projectPosition) return '模型没有说明该符号在项目调用链中的位置，请重试';
  if (!data.relationshipSummary) return '模型没有说明该符号的上下游关系，请重试';
  if (!data.responsibilities?.length) return '模型没有给出该符号的具体职责，请重试';
  if (symbolKind === 'class' && !data.boundaries?.length) return '模型没有说明该类的职责边界，请重试';
  if (expectedRelations > 0 && !data.dependencies?.length) return '模型遗漏了已提供的继承、包含或调用关系，请重试';
  return '';
}

function fallbackSymbolSource(content, symbolName, kind) {
  const lines = String(content).split('\n');
  const escaped = symbolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = kind === 'class'
    ? new RegExp(`^\\s*class\\s+${escaped}\\b`)
    : new RegExp(`^\\s*(?:(?:export|public|private|protected|static|async|pub|final|override)\\s+)*(?:(?:def|function|fn|func)\\s+)?${escaped}\\s*\\(`);
  const start = lines.findIndex((line) => pattern.test(line));
  if (start < 0) return String(content).slice(0, 18000);
  return lines.slice(start, Math.min(lines.length, start + (kind === 'class' ? 260 : 140))).join('\n').slice(0, 18000);
}

function extractSymbolSource(content, symbolName, kind, startLine, endLine) {
  const lines = String(content).split('\n');
  const start = Number(startLine);
  const end = Number(endLine);
  if (Number.isInteger(start) && start > 0 && start <= lines.length) {
    const safeEnd = Number.isInteger(end) && end >= start ? Math.min(lines.length, end) : Math.min(lines.length, start + 180);
    return lines.slice(start - 1, safeEnd).join('\n').slice(0, 18000);
  }
  return fallbackSymbolSource(content, symbolName, kind);
}

export function buildSymbolOverviewPrompt({
  repoName, filePath, symbol, symbolName, symbolKind, kindLabel, source,
  startLine, endLine, params, calls, upstream, downstream, members,
  bases, structuralRelations, projectContext,
}) {
  const kindRequirements = symbolKind === 'class'
    ? `类分析强制要求：
- 解释 ${symbolName} 为什么存在，它相对于基类是复用、约束、配置特化还是领域抽象，不能把同文件其他类的能力算到它身上。
- 说明谁实例化、继承或通过其方法使用它；如果静态图没有找到使用方，明确写“静态调用图未识别到直接使用方”，不能自行补造。
- 从类体源码识别类属性、实例状态、配置字段、不变量和生命周期；无实例状态时也要明确说明。
- 结合类内方法及这些方法的外部调用，说明该类向项目提供什么能力、依赖哪些协作者。
- 明确 ${symbolName} 在整个项目中的层次和地位：入口/编排/领域能力/配置模型/基础设施/适配器/叶子数据结构等，并用给出的项目关系数据说明依据。`
    : `函数或方法分析强制要求：
- 回答谁调用 ${symbolName}、调用时机和上游提供的数据。
- 解释参数、状态或上下文如何进入，内部按什么顺序处理，为何调用每个下游。
- 说明返回值、异常或副作用交给谁，以及它在项目主流程中是入口、编排、转换、校验、持久化还是叶子能力。`;

  return `你是一名严谨的软件架构师，也是一名代码阅读教练。你只能分析一个明确的代码符号，不能总结它所在的文件。

唯一分析对象：${kindLabel} ${symbol}

硬性限制：
1. role、summary、projectPosition、relationshipSummary 必须以“${symbol}”或“${symbolName}”为分析主体。禁止出现“该文件、此文件、这个文件、本文件、The file、This file”等文件级主语。
2. 不得把文件内其他类、函数或全文件功能合并到 ${symbolName} 的职责中；只允许使用所选源码范围和明确给出的项目关系。
3. 每个结论必须来自源码、继承/包含关系或静态调用关系；证据不足时写“静态源码无法确认”。静态边只代表可能关系，不能写成运行时必然。
4. projectPosition 必须解释当前符号位于整个项目哪一层、连接哪些模块、缺失它会影响什么；不能写成文件用途或目录介绍。
5. relationshipSummary 必须分别概括上游如何到达当前符号、当前符号如何影响下游。没有关系时必须明确说明静态图未识别到，而不是省略。
6. dependencies 必须覆盖给出的继承、包含、构造和调用关系，并逐项说明方向及意图。
7. responsibilities 写当前符号明确负责的事项；boundaries 写它不负责什么以及与相邻符号的分工。
8. flow 只写当前符号内部的真实执行顺序，或类内方法间的协作顺序；不要复述 import、目录或项目介绍。

${kindRequirements}

项目：${repoName || '本地项目'}
文件位置（仅用于定位源码，不是分析对象）：${filePath}
源码行：${startLine || '?'}-${endLine || '?'}
项目统计与图位置：${JSON.stringify(projectContext || {})}
参数：${JSON.stringify(params || [])}
基类：${JSON.stringify(bases || [])}
静态识别的原始调用：${JSON.stringify(calls || [])}
直接或聚合上游：${JSON.stringify(upstream || [])}
直接或聚合下游：${JSON.stringify(downstream || [])}
类内方法：${JSON.stringify(members || [])}
继承、包含、构造与调用关系：${JSON.stringify(structuralRelations || [])}

仅属于 ${kindLabel} ${symbol} 的源码：
\`\`\`
${source}
\`\`\`

${JSON_OUTPUT_RULES}

JSON 结构：
{
  "role": "一句话说明 ${symbolName} 在调用链中的角色，必须出现符号名",
  "projectPosition": "说明 ${symbolName} 在整个项目的层次、连接对象、重要性及判断依据",
  "summary": "以 ${symbolName} 为主语，2-4 句说明具体作用和设计目的，不得描述文件",
  "responsibilities": ["该符号明确负责的具体事项"],
  "boundaries": ["该符号不负责什么，以及与相邻类/函数的分工"],
  "relationshipSummary": "分别概括上游来源、下游去向；没有静态关系也必须明确说明",
  "flow": ["当前符号内部的执行步骤，或类内方法协作步骤"],
  "callIntent": "为何需要这些下游；没有下游时说明其叶子职责",
  "collaborators": [{"symbol": "协作符号", "intent": "协作对当前符号的目的"}],
  "upstream": [{"symbol": "调用、构造、继承或使用当前符号的上游", "provides": "提供的数据或时机", "reason": "使用当前符号的原因"}],
  "inputs": [{"item": "参数/字段/状态/上下文", "source": "来源", "meaning": "在当前符号中的用途"}],
  "outputs": [{"item": "返回值/异常/副作用/公开能力", "destination": "去向", "meaning": "输出语义"}],
  "downstream": [{"symbol": "当前符号依赖或影响的下游", "receives": "接收的数据或状态", "purpose": "下游协作目的"}],
  "dependencies": [{"symbol": "关系另一端符号", "relation": "calls/constructs/extends/contains/used-by", "direction": "upstream/downstream/internal", "intent": "该关系对当前符号的意义"}],
  "state": ["类字段、实例状态、不变量，或函数依赖的关键上下文；无状态时明确写明"],
  "evidence": "列出关键源码行、字段、基类、方法或调用边作为证据"
}`;
}

export async function handleFunctionOverview(req, res) {
  const body = req.body || {};
  const {
    repoName, filePath, content, className, params = [], calls = [],
    upstream = [], downstream = [], members = [], bases = [], structuralRelations = [],
    projectContext = {}, startLine, endLine, modelOverride, force = false,
  } = body;
  const symbolName = body.symbolName || body.functionName;
  const symbolKind = ['class', 'method', 'function'].includes(body.symbolKind)
    ? body.symbolKind
    : className ? 'method' : 'function';
  if (!filePath || !content || !symbolName) return res.status(400).json({ error: '缺少符号分析所需参数' });
  if (modelOverride && (typeof modelOverride !== 'string' || modelOverride.length > 240)) return res.status(400).json({ error: '模型名称无效' });

  const aiConfig = getAIConfig();
  const analysisProvider = aiConfig.provider;
  const analysisModel = String(modelOverride || (analysisProvider === 'codex' ? aiConfig.codexModel : aiConfig.model) || 'default');
  const key = cachePath(filePath, symbolKind, className, symbolName, startLine, analysisProvider, analysisModel);
  const cached = getCache('function-overview', repoName || '', key);
  if (cached && !force) return res.json({ ...cached, cached: true });

  const symbol = `${className ? `${className}.` : ''}${symbolName}`;
  const source = extractSymbolSource(content, symbolName, symbolKind, startLine, endLine);
  const kindLabel = symbolKind === 'class' ? '类' : symbolKind === 'method' ? '方法' : '函数';
  const prompt = buildSymbolOverviewPrompt({
    repoName, filePath, symbol, symbolName, symbolKind, kindLabel, source,
    startLine, endLine, params, calls, upstream, downstream, members,
    bases, structuralRelations, projectContext,
  });

  try {
    const result = await requestAIResponse([
      { role: 'system', content: STRICT_JSON_SYSTEM },
      { role: 'user', content: prompt },
    ], { temperature: 0.15, maxTokens: 1900, modelOverride: modelOverride || undefined });
    const parsed = extractJSON(extractContent(result));
    if (!parsed) return res.status(500).json({ error: '无法解析符号解读结果' });
    const subject = { name: symbolName, qualifiedName: symbol, kind: symbolKind, className: className || null, file: filePath, line: startLine || null };
    const data = {
      ...normalize(parsed, subject),
      analysisProvider,
      analysisModel,
      generatedAt: new Date().toISOString(),
    };
    const validationError = validateSymbolOverview(data, {
      symbolName,
      symbolKind,
      expectedRelations: structuralRelations.length,
    });
    if (validationError) return res.status(500).json({ error: validationError });
    setCache('function-overview', repoName || '', key, data);
    return res.json(data);
  } catch (error) {
    console.error('Symbol overview error:', error);
    return res.status(500).json({ error: error.message });
  }
}
