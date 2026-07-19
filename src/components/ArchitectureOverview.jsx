import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  AlertTriangle,
  Box,
  Boxes,
  ChevronRight,
  CircleDot,
  Code2,
  FileCode2,
  FolderTree,
  GitBranch,
  Layers3,
  Loader2,
  Maximize,
  Network,
  Package,
  Search,
  SearchX,
  ShieldCheck,
  Sparkles,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { useAIModelCatalog } from '../hooks/useAIModelCatalog';
import { useResizableDetailPanel } from '../hooks/useResizableDetailPanel';
import { normalizeAnalysisHistory } from '../lib/analysisHistory';
import { deriveModuleGraphPositions, normalizeArchitectureCoverage } from '../lib/architectureView';
import AIAnalysisControls from './AIAnalysisControls';
import { GraphHeader, GraphStatusPill, GraphTraceToggle } from './GraphSurface';
import '../styles/architecture-overview.css';

const NODE_WIDTH = 176;
const NODE_HEIGHT = 68;
const NODE_GAP = 34;
const LAYER_GAP = 96;
const CANVAS_PADDING = 72;
const MIN_ZOOM = 0.28;
const MAX_ZOOM = 1.8;
const MAX_BATCH_MODULES = 20;

const KIND_COLORS = {
  application: '#79b991',
  app: '#79b991',
  'workspace-root': '#6ea883',
  'workspace-package': '#a5ae78',
  service: '#77a9c2',
  ui: '#b69ac9',
  library: '#c2a96f',
  package: '#a5ae78',
  directory: '#92928b',
  tool: '#c18b78',
  infrastructure: '#8795ad',
  config: '#8795ad',
  unknown: '#92928b',
};

const COPY = {
  zh: {
    title: '项目架构',
    mode: '架构模式',
    repository: '项目',
    architecture: '模块架构',
    moduleIndex: '模块索引',
    modulesVisible: '显示 {visible}/{total}',
    search: '搜索模块、路径或职责…',
    allKinds: '全部类型',
    allRelations: '全部关系',
    connected: '有模块关系',
    entry: '入口模块',
    leaf: '基础模块',
    isolated: '孤立模块',
    graph: '模块关系图',
    graphHint: '从上到下分层：使用方 → 依赖方 · 双击模块进入内部',
    direct: '直接关系',
    fullChain: '完整链路',
    clearTrace: '清除追踪',
    traceModule: '追踪：{name}',
    fit: '适应画布',
    zoomIn: '放大',
    zoomOut: '缩小',
    close: '关闭架构总览',
    files: '文件',
    sourceFiles: '源码',
    modules: '模块',
    relations: '关系',
    relationCoverage: '关系图',
    deepReadCoverage: '深度阅读',
    coverageUnknown: '待确认',
    coverageIncomplete: '未完整覆盖',
    coverageCount: '{done}/{total} 个源码文件',
    relationCoverageHint: '静态关系覆盖：综合源码扫描、清单解析、模块归属和依赖映射；不保证动态加载、反射或生成代码',
    deepReadCoverageHint: '深度阅读用于文件、类、函数等详细分析',
    relationScanStage: '源码扫描',
    manifestStage: '清单解析',
    assignmentStage: '模块归属',
    dependencyStage: '依赖映射',
    graphComplete: '静态检查阶段均通过',
    graphIncomplete: '静态检查阶段未全部通过',
    overview: '模块详情',
    edgeDetail: '依赖证据',
    responsibility: '职责',
    noResponsibility: '尚无职责说明。模块边界来自静态项目清单和依赖关系。',
    kind: '类型',
    confidence: '识别置信度',
    roots: '模块边界',
    entrypoints: '入口文件',
    publicApi: '公共 API',
    evidence: '识别依据',
    dependsOn: '依赖模块',
    usedBy: '被这些模块依赖',
    noOutgoing: '没有跨模块下游依赖',
    noIncoming: '没有跨模块上游引用',
    openModule: '进入模块内部',
    openModuleHint: '继续查看这个模块的文件关系',
    edgeDirection: '{from} 依赖 {to}',
    edgeWeight: '{count} 条引用证据',
    edgeKinds: '关系类型',
    edgeEvidence: '关系依据',
    selectFrom: '查看使用方',
    selectTo: '查看依赖方',
    noEvidence: '索引中没有附带可展示的证据。',
    graphPosition: '图中地位',
    roleEntry: '入口',
    roleFoundation: '基础',
    roleHub: '枢纽',
    roleLeaf: '叶子',
    roleIsolated: '孤立',
    roleCycle: '循环成员',
    roleUnknown: '普通模块',
    degreeSummary: '{incoming} 个上游 · {outgoing} 个下游 · {evidence} 条证据',
    aiModuleTitle: 'AI 模块解读',
    aiModuleEmpty: 'AI 会基于真实模块边、入口文件和代表性源码解释这个模块，不会改写静态依赖关系。',
    aiSystemPosition: '系统地位',
    aiInputs: '输入与上游',
    aiOutputs: '输出与能力',
    aiCapabilities: '公共能力',
    aiDependencyInsights: '依赖关系解读',
    aiRisks: '架构风险',
    aiEvidenceFiles: '源码依据',
    analyzeVisible: '分析可见模块',
    analyzingVisible: 'AI {completed}/{total}',
    batchComplete: '本批已完成 {count} 个模块的 AI 解读',
    batchPartial: '本批生成 {completed} 个解读，{failed} 个失败',
    batchFailed: '本批 {count} 个模块均未生成 AI 解读',
    analyzingModule: '正在解读模块 {name}',
    batchHint: '当前筛选每批最多分析 20 个模块，最多并发 2 个',
    aiReady: 'AI 已解析',
    details: '模块详情',
    collapseDetails: '收起详情',
    expandDetails: '展开详情',
    resizeDetails: '拖动调整详情宽度',
    noResults: '没有匹配的模块',
    noResultsHint: '调整搜索词或关系筛选后重试。',
    empty: '尚未生成模块架构',
    emptyHint: '架构索引完成后，模块和它们之间的关系会显示在这里。',
    selectHint: '选择一个模块或依赖关系，查看图中地位、静态证据与 AI 解读。',
    relationIncomplete: '静态关系图检查未通过；模块图可能缺失关系。',
    deepReadPartial: '深度阅读 {percent} · 不影响当前静态关系覆盖',
    inferred: '推断',
    high: '高',
    medium: '中',
    low: '低',
    pathCount: '{count} 个可下钻文件',
    relationLabel: '{from} 到 {to} 的依赖关系',
    moduleLabel: '模块 {name}，{files} 个文件，{relations} 条跨模块关系',
    consumerSide: '使用方',
    providerSide: '依赖方',
    unknown: '未分类',
    application: '应用',
    app: '应用',
    'workspace-root': '工作区根',
    'workspace-package': '工作区包',
    service: '服务',
    ui: '界面',
    library: '库',
    package: '包',
    directory: '目录模块',
    tool: '工具',
    infrastructure: '基础设施',
    config: '配置',
  },
  en: {
    title: 'Project architecture',
    mode: 'Architecture mode',
    repository: 'Repository',
    architecture: 'Module architecture',
    moduleIndex: 'Module index',
    modulesVisible: 'Showing {visible}/{total}',
    search: 'Search modules, paths, or roles…',
    allKinds: 'All types',
    allRelations: 'All relations',
    connected: 'Connected modules',
    entry: 'Entry modules',
    leaf: 'Foundation modules',
    isolated: 'Isolated modules',
    graph: 'Module dependency map',
    graphHint: 'Layered top to bottom: consumers → dependencies · Double-click to drill in',
    direct: 'Direct',
    fullChain: 'Full chain',
    clearTrace: 'Clear trace',
    traceModule: 'Tracing: {name}',
    fit: 'Fit canvas',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    close: 'Close architecture overview',
    files: 'Files',
    sourceFiles: 'Sources',
    modules: 'Modules',
    relations: 'Relations',
    relationCoverage: 'Relation map',
    deepReadCoverage: 'Deep read',
    coverageUnknown: 'Pending',
    coverageIncomplete: 'Incomplete',
    coverageCount: '{done}/{total} source files',
    relationCoverageHint: 'Static relation coverage across source scanning, manifests, ownership, and edge mapping; dynamic loading, reflection, and generated code are not guaranteed',
    deepReadCoverageHint: 'Deep reading powers detailed file, class, and function analysis',
    relationScanStage: 'Source scan',
    manifestStage: 'Manifests',
    assignmentStage: 'Module ownership',
    dependencyStage: 'Edge mapping',
    graphComplete: 'All static-analysis stages passed',
    graphIncomplete: 'Some static-analysis stages failed',
    overview: 'Module details',
    edgeDetail: 'Dependency evidence',
    responsibility: 'Responsibility',
    noResponsibility: 'No role summary yet. This boundary comes from manifests and static dependencies.',
    kind: 'Type',
    confidence: 'Boundary confidence',
    roots: 'Module boundary',
    entrypoints: 'Entry points',
    publicApi: 'Public API',
    evidence: 'Boundary evidence',
    dependsOn: 'Depends on',
    usedBy: 'Used by',
    noOutgoing: 'No cross-module dependencies',
    noIncoming: 'No cross-module consumers',
    openModule: 'Explore module',
    openModuleHint: 'Continue into this module’s file map',
    edgeDirection: '{from} depends on {to}',
    edgeWeight: '{count} reference signals',
    edgeKinds: 'Relation types',
    edgeEvidence: 'Evidence',
    selectFrom: 'View consumer',
    selectTo: 'View dependency',
    noEvidence: 'The index contains no displayable evidence for this item.',
    graphPosition: 'Graph position',
    roleEntry: 'Entry',
    roleFoundation: 'Foundation',
    roleHub: 'Hub',
    roleLeaf: 'Leaf',
    roleIsolated: 'Isolated',
    roleCycle: 'Cycle member',
    roleUnknown: 'Regular module',
    degreeSummary: '{incoming} upstream · {outgoing} downstream · {evidence} evidence signals',
    aiModuleTitle: 'AI module overview',
    aiModuleEmpty: 'AI explains this module from real edges, entrypoints, and representative source. Static dependencies remain authoritative.',
    aiSystemPosition: 'System position',
    aiInputs: 'Inputs and upstream',
    aiOutputs: 'Outputs and capabilities',
    aiCapabilities: 'Public capabilities',
    aiDependencyInsights: 'Dependency insights',
    aiRisks: 'Architecture risks',
    aiEvidenceFiles: 'Source evidence',
    analyzeVisible: 'Analyze visible modules',
    analyzingVisible: 'AI {completed}/{total}',
    batchComplete: 'Finished AI analysis for {count} modules in this batch',
    batchPartial: 'Generated {completed} analyses; {failed} failed',
    batchFailed: 'No AI analysis was generated for the {count} modules in this batch',
    analyzingModule: 'Analyzing module {name}',
    batchHint: 'Explicit action: up to 20 filtered modules per batch, at most 2 concurrent',
    aiReady: 'AI ready',
    details: 'Module details',
    collapseDetails: 'Collapse details',
    expandDetails: 'Expand details',
    resizeDetails: 'Drag to resize details',
    noResults: 'No modules match',
    noResultsHint: 'Try another search or relation filter.',
    empty: 'No module architecture yet',
    emptyHint: 'Modules and their relationships appear here after architecture indexing.',
    selectHint: 'Select a module or dependency to inspect its graph position, static evidence, and AI overview.',
    relationIncomplete: 'Static relation-map checks failed; the module map may be missing relations.',
    deepReadPartial: 'Deep read {percent} · current static relation coverage is unaffected',
    inferred: 'Inferred',
    high: 'High',
    medium: 'Medium',
    low: 'Low',
    pathCount: '{count} drill-down files',
    relationLabel: 'Dependency from {from} to {to}',
    moduleLabel: 'Module {name}, {files} files, {relations} cross-module relations',
    consumerSide: 'Consumer',
    providerSide: 'Dependency',
    unknown: 'Unknown',
    application: 'Application',
    app: 'Application',
    'workspace-root': 'Workspace root',
    'workspace-package': 'Workspace package',
    service: 'Service',
    ui: 'UI',
    library: 'Library',
    package: 'Package',
    directory: 'Directory module',
    tool: 'Tool',
    infrastructure: 'Infrastructure',
    config: 'Config',
  },
};

function interpolate(template, params = {}) {
  return String(template || '').replace(/\{(\w+)\}/g, (_, key) => params[key] ?? '');
}

function compactNumber(value) {
  const number = Number(value) || 0;
  if (number < 1000) return String(number);
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(number);
}

function unique(values = []) {
  return [...new Set(values.filter((value) => value !== undefined && value !== null && value !== ''))];
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value === undefined || value === null || value === '') return [];
  return [value];
}

function itemText(item) {
  if (typeof item === 'string' || typeof item === 'number') return String(item);
  if (!item || typeof item !== 'object') return '';
  return item.label || item.path || item.name || item.detail || item.description || item.source || item.type || '';
}

function evidenceText(item) {
  if (typeof item === 'string' || typeof item === 'number') return String(item);
  if (!item || typeof item !== 'object') return '';
  if (item.kind === 'file-dependency' && item.fromFile && item.toFile) return `${item.fromFile} → ${item.toFile}`;
  if (item.kind === 'workspace-import' && item.fromFile && item.specifier) return `${item.fromFile} → ${item.specifier}`;
  if (item.kind === 'manifest-dependency') {
    const dependency = [item.dependencyName, item.requestedVersion].filter(Boolean).join('@');
    return [item.manifestPath, item.section, dependency].filter(Boolean).join(' · ');
  }
  const primary = item.label || item.detail || item.description || item.path || item.source || item.manifestPath || item.type || item.kind || '';
  const secondary = item.path && item.path !== primary ? item.path : (item.source && item.source !== primary ? item.source : '');
  return [primary, secondary].filter(Boolean).join(' · ');
}

function entrypointText(item) {
  if (typeof item === 'string' || typeof item === 'number') return String(item);
  if (!item || typeof item !== 'object') return '';
  const targets = asArray(item.targets || item.target || item.path).map(itemText).filter(Boolean);
  const name = item.name || item.kind || item.label || '';
  return targets.length ? `${name || 'entry'} → ${targets.join(', ')}` : name;
}

function publicApiItems(value) {
  if (Array.isArray(value)) return value.map(entrypointText).filter(Boolean);
  if (!value || typeof value !== 'object') return asArray(value).map(itemText).filter(Boolean);
  return [
    ...asArray(value.exports).map((item) => entrypointText(item)),
    ...asArray(value.bins).map((item) => {
      if (typeof item === 'string') return item;
      if (!item || typeof item !== 'object') return '';
      return [item.name, item.path].filter(Boolean).join(' → ');
    }),
  ].filter(Boolean);
}

function normalizeConfidence(value) {
  if (typeof value === 'string') {
    const normalized = value.toLowerCase();
    if (['high', 'medium', 'low'].includes(normalized)) return { level: normalized, percent: null };
    const parsed = Number(value.replace('%', ''));
    if (Number.isFinite(parsed)) value = parsed;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const percent = Math.round(value <= 1 ? value * 100 : value);
    return { level: percent >= 80 ? 'high' : percent >= 55 ? 'medium' : 'low', percent: Math.max(0, Math.min(100, percent)) };
  }
  return { level: 'medium', percent: null };
}

function moduleColor(kind = '') {
  return KIND_COLORS[String(kind).toLowerCase()] || KIND_COLORS.unknown;
}

function normalizeArchitecture(index = {}) {
  const rawModules = Array.isArray(index.modules) ? index.modules : [];
  const fileToModule = index.fileToModule && typeof index.fileToModule === 'object' ? index.fileToModule : {};
  const filesByModule = new Map();
  for (const [path, moduleId] of Object.entries(fileToModule)) {
    const key = typeof moduleId === 'object' ? (moduleId.id || moduleId.name) : moduleId;
    if (!key) continue;
    if (!filesByModule.has(String(key))) filesByModule.set(String(key), []);
    filesByModule.get(String(key)).push(path);
  }

  const modules = rawModules.map((module, indexNumber) => {
    const id = String(module.id || module.name || `module-${indexNumber + 1}`);
    const name = String(module.name || module.label || id);
    const rootPaths = unique([
      ...asArray(module.rootPaths),
      ...asArray(module.rootPath),
      ...asArray(module.root),
      ...asArray(module.path),
    ].map(itemText));
    const explicitFiles = unique([
      ...asArray(module.filePaths),
      ...asArray(module.files),
      ...(filesByModule.get(id) || []),
      ...(filesByModule.get(name) || []),
    ].map(itemText));
    return {
      ...module,
      id,
      name,
      kind: String(module.kind || module.type || 'unknown').toLowerCase(),
      rootPaths,
      filePaths: explicitFiles,
      fileCount: Number(module.fileCount ?? module.stats?.fileCount ?? explicitFiles.length) || 0,
      sourceFileCount: Number(module.sourceFileCount ?? module.codeFileCount ?? module.stats?.sourceFileCount ?? explicitFiles.length) || 0,
      entrypoints: unique(asArray(module.entrypoints || module.entryPoints).map(entrypointText)),
      publicApi: unique(publicApiItems(module.publicApi || module.publicAPI || module.exports)),
      evidence: unique(asArray(module.evidence || module.boundary?.evidence).map(evidenceText)),
      responsibility: module.responsibility || module.summary || module.description || '',
      confidence: normalizeConfidence(module.confidence ?? module.boundary?.confidence),
    };
  });

  const aliasToId = new Map();
  for (const module of modules) {
    [module.id, module.name, ...module.rootPaths].forEach((alias) => alias && aliasToId.set(String(alias), module.id));
  }
  const resolveId = (value) => {
    const key = typeof value === 'object' && value ? (value.id || value.name || value.path) : value;
    return key === undefined || key === null ? '' : (aliasToId.get(String(key)) || String(key));
  };

  const moduleIds = new Set(modules.map((module) => module.id));
  const mergedEdges = new Map();
  const rawEdges = Array.isArray(index.edges) && index.edges.length
    ? index.edges
    : (Array.isArray(index.moduleEdges) ? index.moduleEdges : []);
  for (const rawEdge of rawEdges) {
    const from = resolveId(rawEdge.from ?? rawEdge.source);
    const to = resolveId(rawEdge.to ?? rawEdge.target);
    if (!moduleIds.has(from) || !moduleIds.has(to) || from === to) continue;
    const key = `${from}\u0000${to}`;
    const kinds = unique([
      ...asArray(rawEdge.kinds),
      ...asArray(rawEdge.types),
      ...asArray(rawEdge.kind || rawEdge.type),
    ].map(itemText));
    const evidence = unique(asArray(rawEdge.evidence || rawEdge.samples || rawEdge.sampleFiles).map(evidenceText));
    if (!mergedEdges.has(key)) {
      mergedEdges.set(key, {
        id: key,
        from,
        to,
        weight: 0,
        kinds: [],
        evidence: [],
        confidence: normalizeConfidence(rawEdge.confidence),
      });
    }
    const edge = mergedEdges.get(key);
    edge.weight += Math.max(1, Number(rawEdge.weight ?? rawEdge.count ?? evidence.length) || 1);
    edge.kinds = unique([...edge.kinds, ...kinds]);
    edge.evidence = unique([...edge.evidence, ...evidence]);
  }

  const edges = [...mergedEdges.values()];
  const fallbackPositions = deriveModuleGraphPositions(modules, edges);
  return {
    modules: modules.map((module) => ({
      ...module,
      position: { ...fallbackPositions[module.id], ...(module.position || {}) },
    })),
    edges,
    profile: index.profile || {},
    coverage: index.coverage || {},
  };
}

function computeGraphStats(modules, edges) {
  const stats = new Map(modules.map((module) => [module.id, { incoming: [], outgoing: [], degree: 0 }]));
  for (const edge of edges) {
    stats.get(edge.from)?.outgoing.push(edge);
    stats.get(edge.to)?.incoming.push(edge);
  }
  for (const value of stats.values()) value.degree = value.incoming.length + value.outgoing.length;
  return stats;
}

function traceDirection(startId, stats, direction, transitive) {
  const visited = new Set();
  const queue = [startId];
  while (queue.length) {
    const current = queue.shift();
    const relations = stats.get(current)?.[direction] || [];
    for (const edge of relations) {
      const next = direction === 'outgoing' ? edge.to : edge.from;
      if (next === startId || visited.has(next)) continue;
      visited.add(next);
      if (transitive) queue.push(next);
    }
    if (!transitive) break;
  }
  return visited;
}

function roleLabel(role, copy) {
  const key = `role${String(role || 'unknown').replace(/^./, (character) => character.toUpperCase())}`;
  return copy[key] || copy.roleUnknown;
}

// SCC condensation keeps cyclic workspaces in one band while preserving a stable left-to-right dependency flow.
function stronglyConnectedComponents(ids, edges) {
  const adjacency = new Map(ids.map((id) => [id, []]));
  edges.forEach((edge) => adjacency.get(edge.from)?.push(edge.to));
  const stack = [];
  const onStack = new Set();
  const indexById = new Map();
  const lowLink = new Map();
  const components = [];
  let cursor = 0;

  function visit(id) {
    indexById.set(id, cursor);
    lowLink.set(id, cursor);
    cursor += 1;
    stack.push(id);
    onStack.add(id);
    for (const target of adjacency.get(id) || []) {
      if (!indexById.has(target)) {
        visit(target);
        lowLink.set(id, Math.min(lowLink.get(id), lowLink.get(target)));
      } else if (onStack.has(target)) {
        lowLink.set(id, Math.min(lowLink.get(id), indexById.get(target)));
      }
    }
    if (lowLink.get(id) !== indexById.get(id)) return;
    const component = [];
    let member;
    do {
      member = stack.pop();
      onStack.delete(member);
      component.push(member);
    } while (member !== id);
    components.push(component);
  }

  ids.forEach((id) => { if (!indexById.has(id)) visit(id); });
  return components;
}

function layoutGraph(modules, edges) {
  if (!modules.length) return { positions: {}, width: 800, height: 520, layers: [] };
  const ids = modules.map((module) => module.id);
  const moduleById = new Map(modules.map((module) => [module.id, module]));
  const graphStats = computeGraphStats(modules, edges);
  const components = stronglyConnectedComponents(ids, edges);
  const componentById = new Map();
  components.forEach((members, componentIndex) => members.forEach((id) => componentById.set(id, componentIndex)));
  const componentEdges = new Map(components.map((_, index) => [index, new Set()]));
  const indegree = new Map(components.map((_, index) => [index, 0]));
  for (const edge of edges) {
    const from = componentById.get(edge.from);
    const to = componentById.get(edge.to);
    if (from === to || componentEdges.get(from).has(to)) continue;
    componentEdges.get(from).add(to);
    indegree.set(to, indegree.get(to) + 1);
  }

  const rank = new Map(components.map((_, index) => [index, 0]));
  const queue = [...indegree.entries()].filter(([, value]) => value === 0).map(([id]) => id);
  let queueCursor = 0;
  while (queueCursor < queue.length) {
    const current = queue[queueCursor++];
    for (const target of componentEdges.get(current)) {
      rank.set(target, Math.max(rank.get(target), rank.get(current) + 1));
      indegree.set(target, indegree.get(target) - 1);
      if (indegree.get(target) === 0) queue.push(target);
    }
  }

  const grouped = new Map();
  components.forEach((members, componentIndex) => {
    const layer = rank.get(componentIndex) || 0;
    if (!grouped.has(layer)) grouped.set(layer, []);
    grouped.get(layer).push(...members);
  });
  const layers = [...grouped.entries()].sort(([a], [b]) => a - b).map(([rankNumber, members]) => ({
    rank: rankNumber,
    members: members.sort((a, b) => {
      const degreeDifference = (graphStats.get(b)?.degree || 0) - (graphStats.get(a)?.degree || 0);
      return degreeDifference || moduleById.get(a).name.localeCompare(moduleById.get(b).name);
    }),
  }));

  // Match the existing dependency graph: every dependency depth gets one
  // horizontal row. A few barycentric sweeps keep adjacent rows aligned and
  // reduce crossings without inventing extra visual levels.
  const rankById = new Map();
  layers.forEach((layer) => layer.members.forEach((id) => rankById.set(id, layer.rank)));
  const incoming = new Map(ids.map((id) => [id, []]));
  const outgoing = new Map(ids.map((id) => [id, []]));
  edges.forEach((edge) => {
    incoming.get(edge.to)?.push(edge.from);
    outgoing.get(edge.from)?.push(edge.to);
  });

  const normalizedOrder = () => {
    const order = new Map();
    layers.forEach((layer) => {
      const denominator = Math.max(1, layer.members.length - 1);
      layer.members.forEach((id, index) => order.set(id, index / denominator));
    });
    return order;
  };
  const reorder = (layer, neighbors, order, direction) => {
    const previous = new Map(layer.members.map((id, index) => [id, index]));
    layer.members.sort((a, b) => {
      const score = (id) => {
        const relevant = (neighbors.get(id) || []).filter((neighbor) => direction * ((rankById.get(id) || 0) - (rankById.get(neighbor) || 0)) > 0);
        return relevant.length
          ? relevant.reduce((sum, neighbor) => sum + (order.get(neighbor) ?? 0.5), 0) / relevant.length
          : null;
      };
      const aScore = score(a);
      const bScore = score(b);
      if (aScore === null && bScore !== null) return 1;
      if (aScore !== null && bScore === null) return -1;
      if (aScore !== null && bScore !== null && aScore !== bScore) return aScore - bScore;
      return previous.get(a) - previous.get(b);
    });
  };
  for (let pass = 0; pass < 3; pass += 1) {
    let order = normalizedOrder();
    for (let index = 1; index < layers.length; index += 1) {
      reorder(layers[index], incoming, order, 1);
      order = normalizedOrder();
    }
    order = normalizedOrder();
    for (let index = layers.length - 2; index >= 0; index -= 1) {
      reorder(layers[index], outgoing, order, -1);
      order = normalizedOrder();
    }
  }

  const layerWidths = layers.map((layer) => (
    layer.members.length * NODE_WIDTH + Math.max(0, layer.members.length - 1) * NODE_GAP
  ));
  const graphHeight = layers.length * NODE_HEIGHT + Math.max(0, layers.length - 1) * LAYER_GAP;
  const canvasWidth = Math.max(760, Math.max(...layerWidths) + CANVAS_PADDING * 2);
  const canvasHeight = Math.max(480, graphHeight + CANVAS_PADDING * 2);
  const yStart = (canvasHeight - graphHeight) / 2;
  const positions = {};

  layers.forEach((layer, layerIndex) => {
    const layerWidth = layerWidths[layerIndex];
    const xStart = (canvasWidth - layerWidth) / 2;
    layer.members.forEach((id, memberIndex) => {
      positions[id] = {
        x: xStart + memberIndex * (NODE_WIDTH + NODE_GAP),
        y: yStart + layerIndex * (NODE_HEIGHT + LAYER_GAP),
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        rank: layer.rank,
      };
    });
  });
  return { positions, width: canvasWidth, height: canvasHeight, layers };
}

function edgeGeometry(from, to) {
  if (!from || !to) return { path: '', labelX: 0, labelY: 0 };
  const fromCenterX = from.x + from.width / 2;
  const toCenterX = to.x + to.width / 2;
  const sameLayer = from.rank === to.rank;

  if (sameLayer && from.x === to.x) {
    const right = from.x + from.width;
    const centerY = from.y + from.height / 2;
    const top = from.y;
    return {
      path: `M ${right} ${centerY} C ${right + 44} ${centerY}, ${right + 44} ${top - 30}, ${fromCenterX} ${top}`,
      labelX: right + 42,
      labelY: top - 20,
    };
  }

  if (sameLayer) {
    const leftToRight = from.x < to.x;
    const startX = leftToRight ? from.x + from.width : from.x;
    const endX = leftToRight ? to.x : to.x + to.width;
    const centerY = from.y + from.height / 2;
    const span = Math.abs(endX - startX);
    const arcOffset = 32 + Math.min(44, span * 0.12);
    const arcY = centerY + (leftToRight ? arcOffset : -arcOffset);
    const controlOffset = Math.max(22, Math.min(68, span * 0.3));
    return {
      path: `M ${startX} ${centerY} C ${startX + (leftToRight ? controlOffset : -controlOffset)} ${arcY}, ${endX + (leftToRight ? -controlOffset : controlOffset)} ${arcY}, ${endX} ${centerY}`,
      labelX: (startX + endX) / 2,
      labelY: arcY + (leftToRight ? 8 : -8),
    };
  }

  const downward = to.y > from.y;
  const fromY = downward ? from.y + from.height : from.y;
  const toY = downward ? to.y : to.y + to.height;
  const bend = Math.max(34, Math.abs(toY - fromY) * 0.5);
  return {
    path: `M ${fromCenterX} ${fromY} C ${fromCenterX} ${fromY + (downward ? bend : -bend)}, ${toCenterX} ${toY + (downward ? -bend : bend)}, ${toCenterX} ${toY}`,
    labelX: (fromCenterX + toCenterX) / 2,
    labelY: (fromY + toY) / 2,
  };
}

function confidenceLabel(confidence, copy) {
  const label = copy[confidence.level] || copy.medium;
  return confidence.percent === null ? label : `${label} · ${confidence.percent}%`;
}

function ProfileMetric({ icon: Icon, value, label, title, tone = 'default' }) {
  const accessibleLabel = title || `${label}: ${value}`;
  return (
    <div className={`architecture-profile-metric tone-${tone}`} role="group" title={title} aria-label={accessibleLabel}>
      <Icon size={15} aria-hidden="true" />
      <span><strong>{value}</strong><small>{label}</small></span>
    </div>
  );
}

function DetailList({ title, icon: Icon, items, emptyText, monospace = false }) {
  return (
    <section className="architecture-detail-section">
      <h3><Icon size={14} aria-hidden="true" />{title}</h3>
      {items.length ? (
        <ul className={monospace ? 'architecture-detail-list monospace' : 'architecture-detail-list'}>
          {items.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}
        </ul>
      ) : emptyText ? <p className="architecture-detail-empty">{emptyText}</p> : null}
    </section>
  );
}

function ModuleAIOverview({ analysis, copy, moduleById }) {
  if (!analysis) return <p className="architecture-ai-empty">{copy.aiModuleEmpty}</p>;
  const namedModule = (id) => moduleById.get(id)?.name || id || '';
  const inputs = (analysis.inputs || []).map((item) => [item.description, item.moduleId ? `← ${namedModule(item.moduleId)}` : ''].filter(Boolean).join(' '));
  const outputs = (analysis.outputs || []).map((item) => [item.description, item.moduleId ? `→ ${namedModule(item.moduleId)}` : ''].filter(Boolean).join(' '));
  const capabilities = (analysis.publicCapabilities || []).map((item) => [item.name, item.description].filter(Boolean).join(' — '));
  const insights = (analysis.dependencyInsights || []).map((item) => {
    const edge = item.from && item.to ? `${namedModule(item.from)} → ${namedModule(item.to)}` : '';
    return [edge, item.reason].filter(Boolean).join(' · ');
  });
  const risks = (analysis.risks || []).map((item) => [item.severity ? `[${item.severity}]` : '', item.title, item.description].filter(Boolean).join(' '));
  return (
    <>
      <span className="architecture-ai-role">{analysis.role || copy.roleUnknown}</span>
      <p className="architecture-ai-responsibility">{analysis.responsibility}</p>
      {analysis.systemPosition && <div className="architecture-ai-position"><strong>{copy.aiSystemPosition}</strong><span>{analysis.systemPosition}</span></div>}
      <DetailList title={copy.aiInputs} icon={ArrowUpRight} items={inputs} />
      <DetailList title={copy.aiOutputs} icon={ArrowDownLeft} items={outputs} />
      <DetailList title={copy.aiCapabilities} icon={Package} items={capabilities} />
      <DetailList title={copy.aiDependencyInsights} icon={GitBranch} items={insights} />
      <DetailList title={copy.aiRisks} icon={AlertTriangle} items={risks} />
      <DetailList title={copy.aiEvidenceFiles} icon={FileCode2} items={analysis.evidenceFiles || []} monospace />
    </>
  );
}

export default function ArchitectureOverview({
  architectureIndex,
  onClose = () => {},
  onModuleOpen,
  onAnalyzeModule,
  onAnalyzeModules,
  moduleAnalyses = {},
  moduleAnalysisLoading = {},
  moduleAnalysisErrors = {},
  repoName = '',
}) {
  const { language } = useI18n();
  const copy = language === 'en' ? COPY.en : COPY.zh;
  const modelCatalog = useAIModelCatalog(true);
  const normalized = useMemo(() => normalizeArchitecture(architectureIndex), [architectureIndex]);
  const { modules, edges, profile, coverage } = normalized;
  const moduleById = useMemo(() => new Map(modules.map((module) => [module.id, module])), [modules]);
  const allStats = useMemo(() => computeGraphStats(modules, edges), [modules, edges]);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [relationFilter, setRelationFilter] = useState('all');
  const [traceMode, setTraceMode] = useState('transitive');
  const [selectedModuleId, setSelectedModuleId] = useState(null);
  const [selectedEdgeId, setSelectedEdgeId] = useState(null);
  const [hoveredModuleId, setHoveredModuleId] = useState(null);
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  const [analysisModel, setAnalysisModel] = useState('');
  const [historySelection, setHistorySelection] = useState({});
  const [batchProgress, setBatchProgress] = useState(null);
  const [batchAnnouncement, setBatchAnnouncement] = useState('');
  const [viewport, setViewport] = useState({ x: 0, y: 0, scale: 1 });
  const overlayRef = useRef(null);
  const dialogRef = useRef(null);
  const canvasRef = useRef(null);
  const searchRef = useRef(null);
  const viewportRef = useRef(viewport);
  const dragRef = useRef(null);
  const onCloseRef = useRef(onClose);
  const previousFocusRef = useRef(null);
  const { width: detailWidth, separatorProps } = useResizableDetailPanel({
    storageKey: 'code-atlas-architecture-detail-width',
    containerRef: dialogRef,
    onCollapse: () => setDetailsCollapsed(true),
  });

  useEffect(() => { viewportRef.current = viewport; }, [viewport]);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!analysisModel && modelCatalog.defaultModel) setAnalysisModel(modelCatalog.defaultModel);
  }, [analysisModel, modelCatalog.defaultModel]);

  useEffect(() => {
    previousFocusRef.current = document.activeElement;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
        return;
      }
      if (event.key !== 'Tab' || !dialogRef.current) return;
      const focusable = [...dialogRef.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]')]
        .filter((element) => element.offsetParent !== null);
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const focusTimer = window.setTimeout(() => searchRef.current?.focus(), 0);
    return () => {
      window.clearTimeout(focusTimer);
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
      if (previousFocusRef.current instanceof HTMLElement) previousFocusRef.current.focus();
    };
  }, []);

  const kinds = useMemo(() => unique(modules.map((module) => module.kind)).sort(), [modules]);
  const filteredModules = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return modules.filter((module) => {
      const stats = allStats.get(module.id) || { incoming: [], outgoing: [] };
      const matchesKind = kindFilter === 'all' || module.kind === kindFilter;
      const matchesRelation = relationFilter === 'all'
        || (relationFilter === 'connected' && (stats.incoming.length || stats.outgoing.length))
        || (relationFilter === 'entry' && (module.position?.primaryRole === 'entry' || (!stats.incoming.length && stats.outgoing.length)))
        || (relationFilter === 'leaf' && (module.position?.primaryRole === 'foundation' || (stats.incoming.length && !stats.outgoing.length)))
        || (relationFilter === 'isolated' && (module.position?.primaryRole === 'isolated' || (!stats.incoming.length && !stats.outgoing.length)));
      const haystack = [
        module.name,
        module.kind,
        module.responsibility,
        ...module.rootPaths,
        ...module.entrypoints,
        ...module.publicApi,
        ...module.evidence,
        ...(module.position?.roles || []),
      ].join(' ').toLocaleLowerCase();
      return matchesKind && matchesRelation && (!term || haystack.includes(term));
    });
  }, [modules, allStats, query, kindFilter, relationFilter]);
  const filteredIds = useMemo(() => new Set(filteredModules.map((module) => module.id)), [filteredModules]);
  const filteredEdges = useMemo(() => edges.filter((edge) => filteredIds.has(edge.from) && filteredIds.has(edge.to)), [edges, filteredIds]);
  const graphStats = useMemo(() => computeGraphStats(filteredModules, filteredEdges), [filteredModules, filteredEdges]);
  const layout = useMemo(() => layoutGraph(filteredModules, filteredEdges), [filteredModules, filteredEdges]);
  const selectedModule = selectedModuleId ? moduleById.get(selectedModuleId) : null;
  const selectedEdge = selectedEdgeId ? edges.find((edge) => edge.id === selectedEdgeId) : null;
  const activeModuleId = hoveredModuleId || selectedModuleId;
  const upstreamIds = useMemo(() => activeModuleId
    ? traceDirection(activeModuleId, graphStats, 'incoming', traceMode === 'transitive')
    : new Set(), [activeModuleId, graphStats, traceMode]);
  const downstreamIds = useMemo(() => activeModuleId
    ? traceDirection(activeModuleId, graphStats, 'outgoing', traceMode === 'transitive')
    : new Set(), [activeModuleId, graphStats, traceMode]);
  const selectedHistory = useMemo(() => selectedModuleId
    ? normalizeAnalysisHistory(moduleAnalyses[selectedModuleId])
    : [], [selectedModuleId, moduleAnalyses]);
  const requestedHistoryId = selectedModuleId ? historySelection[selectedModuleId] : '';
  const selectedHistoryId = selectedModuleId
    ? (selectedHistory.some((record) => record.id === requestedHistoryId) ? requestedHistoryId : selectedHistory[0]?.id || '')
    : '';
  const selectedAnalysisRecord = selectedHistory.find((record) => record.id === selectedHistoryId) || selectedHistory[0];
  const selectedAnalysis = selectedAnalysisRecord?.analysis || null;
  const activeAnalysisCount = Object.values(moduleAnalysisLoading).filter(Boolean).length;

  useEffect(() => {
    if (selectedEdgeId && !filteredEdges.some((edge) => edge.id === selectedEdgeId)) setSelectedEdgeId(null);
    if (selectedModuleId && !filteredIds.has(selectedModuleId)) {
      setSelectedModuleId(null);
      setSelectedEdgeId(null);
    }
  }, [filteredIds, filteredEdges, selectedModuleId, selectedEdgeId]);

  const fitGraph = useCallback(() => {
    const element = canvasRef.current;
    if (!element) return;
    const width = element.clientWidth;
    const height = element.clientHeight;
    const scale = Math.max(MIN_ZOOM, Math.min(1, (width - 42) / layout.width, (height - 42) / layout.height));
    setViewport({
      x: (width - layout.width * scale) / 2,
      y: (height - layout.height * scale) / 2,
      scale,
    });
  }, [layout.width, layout.height]);

  useEffect(() => {
    const frame = requestAnimationFrame(fitGraph);
    return () => cancelAnimationFrame(frame);
  }, [fitGraph]);

  useEffect(() => {
    const element = canvasRef.current;
    if (!element || !window.ResizeObserver) return undefined;
    let timer;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(fitGraph, 80);
    });
    observer.observe(element);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, [fitGraph]);

  const selectModule = useCallback((id) => {
    setSelectedModuleId(id);
    setSelectedEdgeId(null);
  }, []);

  const selectEdge = useCallback((edge) => {
    setSelectedEdgeId(edge.id);
    setSelectedModuleId(null);
  }, []);

  const openModule = useCallback((module) => {
    if (!module || !onModuleOpen) return;
    onModuleOpen(module.filePaths, module);
  }, [onModuleOpen]);

  const analyzeSelectedModule = useCallback(async () => {
    if (!selectedModule || !onAnalyzeModule) return;
    const record = await onAnalyzeModule(selectedModule, {
      modelOverride: analysisModel || undefined,
      provider: modelCatalog.provider,
      defaultModel: modelCatalog.defaultModel,
      force: selectedHistory.length > 0,
    });
    if (record) setHistorySelection((current) => ({ ...current, [selectedModule.id]: record.id }));
  }, [selectedModule, selectedHistory.length, onAnalyzeModule, analysisModel, modelCatalog.provider, modelCatalog.defaultModel]);

  const analyzeVisibleModules = useCallback(async () => {
    if (!onAnalyzeModules || batchProgress || Object.values(moduleAnalysisLoading).some(Boolean)) return;
    const withoutAnalysis = filteredModules.filter((module) => !(moduleAnalyses[module.id] || []).length);
    const candidates = (withoutAnalysis.length ? withoutAnalysis : filteredModules)
      .filter((module) => !moduleAnalysisLoading[module.id]);
    const targets = candidates.slice(0, MAX_BATCH_MODULES);
    if (!targets.length) return;
    setBatchProgress({ completed: 0, total: targets.length });
    setBatchAnnouncement(interpolate(copy.analyzingVisible, { completed: 0, total: targets.length }));
    let results = [];
    try {
      results = await onAnalyzeModules(targets, {
        modelOverride: analysisModel || undefined,
        provider: modelCatalog.provider,
        defaultModel: modelCatalog.defaultModel,
        force: withoutAnalysis.length === 0,
        onProgress: (progress) => {
          setBatchProgress(progress);
          setBatchAnnouncement(interpolate(copy.analyzingVisible, progress));
        },
      });
    } finally {
      setBatchProgress(null);
      const completed = (results || []).filter((item) => item?.record).length;
      const failed = Math.max(0, targets.length - completed);
      setBatchAnnouncement(interpolate(
        failed === 0 ? copy.batchComplete : completed > 0 ? copy.batchPartial : copy.batchFailed,
        { count: targets.length, completed, failed },
      ));
    }
  }, [onAnalyzeModules, batchProgress, filteredModules, moduleAnalyses, moduleAnalysisLoading, analysisModel, modelCatalog.provider, modelCatalog.defaultModel, copy]);

  const changeZoom = useCallback((factor, center) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const current = viewportRef.current;
    const nextScale = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, current.scale * factor));
    const anchorX = center?.x ?? canvas.clientWidth / 2;
    const anchorY = center?.y ?? canvas.clientHeight / 2;
    const graphX = (anchorX - current.x) / current.scale;
    const graphY = (anchorY - current.y) / current.scale;
    setViewport({ x: anchorX - graphX * nextScale, y: anchorY - graphY * nextScale, scale: nextScale });
  }, []);

  const handleWheel = useCallback((event) => {
    event.preventDefault();
    const rect = canvasRef.current.getBoundingClientRect();
    changeZoom(event.deltaY < 0 ? 1.1 : 0.9, { x: event.clientX - rect.left, y: event.clientY - rect.top });
  }, [changeZoom]);

  const handlePointerDown = useCallback((event) => {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const current = viewportRef.current;
    dragRef.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, startX: current.x, startY: current.y };
    canvasRef.current?.classList.add('is-panning');
  }, []);

  const handlePointerMove = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setViewport((current) => ({ ...current, x: drag.startX + event.clientX - drag.x, y: drag.startY + event.clientY - drag.y }));
  }, []);

  const endPointer = useCallback((event) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    canvasRef.current?.classList.remove('is-panning');
  }, []);

  const profileFiles = Number(profile.fileCount ?? profile.totalFiles ?? modules.reduce((sum, module) => sum + module.fileCount, 0)) || 0;
  const profileSources = Number(profile.sourceFileCount ?? profile.sourceFiles ?? modules.reduce((sum, module) => sum + module.sourceFileCount, 0)) || 0;
  const coverageSummary = useMemo(() => normalizeArchitectureCoverage(coverage, profile), [coverage, profile]);
  const graphCoverage = coverageSummary.graph;
  const deepReadCoverage = coverageSummary.deepRead;
  const relationCoverageValue = graphCoverage.incomplete && graphCoverage.percent === 100
    ? '<100%'
    : graphCoverage.percent === null ? (graphCoverage.incomplete ? '<100%' : '—') : `${graphCoverage.percent}%`;
  const deepReadCoverageValue = deepReadCoverage.percent === null ? '—' : `${deepReadCoverage.percent}%`;
  const exactNumber = (value) => new Intl.NumberFormat(language === 'en' ? 'en-US' : 'zh-CN').format(value);
  const coverageStageTitle = (label, metric) => {
    if (!metric.known) return '';
    if (metric.completed !== null && metric.total !== null) {
      return `${label} ${exactNumber(metric.completed)}/${exactNumber(metric.total)}`;
    }
    return `${label} ${metric.percent}%`;
  };
  const graphCoverageTitle = [
    copy.relationCoverageHint,
    coverageStageTitle(copy.relationScanStage, graphCoverage.stages.relations),
    coverageStageTitle(copy.manifestStage, graphCoverage.stages.manifests),
    coverageStageTitle(copy.assignmentStage, graphCoverage.stages.assignments),
    coverageStageTitle(copy.dependencyStage, graphCoverage.stages.dependencies),
    graphCoverage.incomplete ? copy.graphIncomplete : graphCoverage.complete ? copy.graphComplete : copy.coverageUnknown,
  ].filter(Boolean).join(' · ');
  const coverageMetricTitle = (label, metric, hint) => {
    const countText = metric.completed !== null && metric.total !== null
      ? interpolate(copy.coverageCount, { done: exactNumber(metric.completed), total: exactNumber(metric.total) })
      : copy.coverageUnknown;
    return `${label}: ${countText} · ${hint}`;
  };
  const breadcrumbTail = selectedEdge
    ? `${moduleById.get(selectedEdge.from)?.name || selectedEdge.from} → ${moduleById.get(selectedEdge.to)?.name || selectedEdge.to}`
    : selectedModule?.name;

  return (
    <div ref={overlayRef} className="architecture-overview-overlay" onMouseDown={(event) => { if (event.target === overlayRef.current) onClose(); }}>
      <section ref={dialogRef} className="architecture-overview graph-surface" role="dialog" aria-modal="true" aria-labelledby="architecture-overview-title">
        <GraphHeader
          className="architecture-overview-header"
          icon={<Layers3 size={18} />}
          subtitle={copy.mode}
          title={repoName || copy.title}
          titleId="architecture-overview-title"
          actions={<>
            <div className="architecture-profile-metrics" aria-label={copy.title}>
              <ProfileMetric icon={FolderTree} value={compactNumber(profileFiles)} label={copy.files} />
              <ProfileMetric icon={FileCode2} value={compactNumber(profileSources)} label={copy.sourceFiles} />
              <ProfileMetric icon={Boxes} value={compactNumber(modules.length)} label={copy.modules} />
              <ProfileMetric icon={GitBranch} value={compactNumber(edges.length)} label={copy.relations} />
              <ProfileMetric
                icon={ShieldCheck}
                value={relationCoverageValue}
                label={copy.relationCoverage}
                title={`${copy.relationCoverage}: ${graphCoverageTitle}`}
                tone={coverageSummary.relationIncomplete ? 'warning' : graphCoverage.complete ? 'complete' : 'neutral'}
              />
              <ProfileMetric
                icon={Code2}
                value={deepReadCoverageValue}
                label={copy.deepReadCoverage}
                title={coverageMetricTitle(copy.deepReadCoverage, deepReadCoverage, copy.deepReadCoverageHint)}
                tone="neutral"
              />
            </div>
            {coverageSummary.relationIncomplete && (
              <GraphStatusPill tone="warning" title={copy.relationIncomplete}>
                <AlertTriangle size={13} />{copy.relationCoverage}
              </GraphStatusPill>
            )}
            <button
              className="architecture-batch-analyze"
              type="button"
              onClick={analyzeVisibleModules}
              disabled={!onAnalyzeModules || Boolean(batchProgress) || activeAnalysisCount > 0 || !filteredModules.length}
              title={copy.batchHint}
            >
              {batchProgress ? <Loader2 size={14} className="fog-spin" /> : <Sparkles size={14} />}
              <span>{batchProgress ? interpolate(copy.analyzingVisible, batchProgress) : copy.analyzeVisible}</span>
            </button>
            <button className="architecture-icon-button architecture-close" type="button" onClick={onClose} aria-label={copy.close} title={copy.close}>
              <X size={18} aria-hidden="true" />
            </button>
          </>}
        />
        <span className="architecture-visually-hidden" role="status" aria-live="polite">
          {batchAnnouncement}
        </span>
        <span className="architecture-visually-hidden" role="status" aria-live="polite">
          {selectedModule && moduleAnalysisLoading[selectedModule.id]
            ? interpolate(copy.analyzingModule, { name: selectedModule.name })
            : selectedModule && selectedAnalysis ? `${copy.aiReady}: ${selectedModule.name}` : ''}
        </span>

        <div className="architecture-overview-context">
          <nav className="architecture-breadcrumb" aria-label="Breadcrumb">
            <span>{repoName || copy.repository}</span><ChevronRight size={13} aria-hidden="true" />
            <span>{copy.architecture}</span>
            {breadcrumbTail && <><ChevronRight size={13} aria-hidden="true" /><strong>{breadcrumbTail}</strong></>}
          </nav>
          {coverageSummary.relationIncomplete ? (
            <p className="architecture-coverage-message is-warning"><CircleDot size={13} aria-hidden="true" />{copy.relationIncomplete}</p>
          ) : coverageSummary.deepReadIncomplete ? (
            <p className="architecture-coverage-message is-neutral">
              <Code2 size={13} aria-hidden="true" />
              {interpolate(copy.deepReadPartial, {
                percent: deepReadCoverage.percent === null ? copy.coverageIncomplete : `${deepReadCoverage.percent}%`,
              })}
            </p>
          ) : null}
        </div>

        <div className="architecture-toolbar">
          <label className="architecture-search">
            <Search size={15} aria-hidden="true" />
            <span className="architecture-visually-hidden">{copy.search}</span>
            <input ref={searchRef} value={query} onChange={(event) => setQuery(event.target.value)} placeholder={copy.search} type="search" />
            {query && <button type="button" onClick={() => setQuery('')} aria-label={copy.search}><X size={14} aria-hidden="true" /></button>}
          </label>
          <label className="architecture-select-wrap">
            <span className="architecture-visually-hidden">{copy.kind}</span>
            <select value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}>
              <option value="all">{copy.allKinds}</option>
              {kinds.map((kind) => <option key={kind} value={kind}>{copy[kind] || kind}</option>)}
            </select>
          </label>
          <label className="architecture-select-wrap">
            <span className="architecture-visually-hidden">{copy.relations}</span>
            <select value={relationFilter} onChange={(event) => setRelationFilter(event.target.value)}>
              <option value="all">{copy.allRelations}</option>
              <option value="connected">{copy.connected}</option>
              <option value="entry">{copy.entry}</option>
              <option value="leaf">{copy.leaf}</option>
              <option value="isolated">{copy.isolated}</option>
            </select>
          </label>
          <GraphTraceToggle
            value={traceMode}
            onChange={setTraceMode}
            directLabel={copy.direct}
            transitiveLabel={copy.fullChain}
          />
          {selectedModule && (
            <button className="architecture-focus-pill" type="button" onClick={() => setSelectedModuleId(null)} title={copy.clearTrace}>
              {interpolate(copy.traceModule, { name: selectedModule.name })} ×
            </button>
          )}
          <span className="architecture-toolbar-count">{interpolate(copy.modulesVisible, { visible: filteredModules.length, total: modules.length })}</span>
        </div>

        <div
          className={`architecture-workspace ${detailsCollapsed ? 'details-collapsed' : ''}`}
          style={!detailsCollapsed ? { '--architecture-detail-width': `${detailWidth}px` } : undefined}
        >
          <aside className="architecture-module-index" aria-label={copy.moduleIndex}>
            <header><div><span>{copy.moduleIndex}</span><small>{filteredModules.length}</small></div><Package size={15} aria-hidden="true" /></header>
            <div className="architecture-module-list">
              {filteredModules.map((module) => {
                const stats = graphStats.get(module.id) || { incoming: [], outgoing: [] };
                return (
                  <button
                    key={module.id}
                    type="button"
                    className={selectedModuleId === module.id ? 'active' : ''}
                    onClick={() => selectModule(module.id)}
                    onDoubleClick={() => openModule(module)}
                    aria-pressed={selectedModuleId === module.id}
                  >
                    <i style={{ '--module-color': moduleColor(module.kind) }} />
                    <span>
                      <strong>{module.name}{(moduleAnalyses[module.id] || []).length > 0 && <i className="architecture-list-ai" title={copy.aiReady}>AI</i>}</strong>
                      <small>{roleLabel(module.position?.primaryRole, copy)} · {module.fileCount} {copy.files}</small>
                    </span>
                    <em>{stats.incoming.length + stats.outgoing.length}</em>
                  </button>
                );
              })}
              {!filteredModules.length && <div className="architecture-index-empty"><SearchX size={18} aria-hidden="true" /><span>{copy.noResults}</span></div>}
            </div>
          </aside>

          <main className="architecture-graph-region">
            <header className="architecture-graph-header">
              <div><strong>{copy.graph}</strong><span>{copy.graphHint}</span></div>
              <div className="architecture-canvas-controls">
                <button type="button" onClick={() => changeZoom(1.16)} aria-label={copy.zoomIn} title={copy.zoomIn}><ZoomIn size={15} aria-hidden="true" /></button>
                <span aria-live="polite">{Math.round(viewport.scale * 100)}%</span>
                <button type="button" onClick={() => changeZoom(0.86)} aria-label={copy.zoomOut} title={copy.zoomOut}><ZoomOut size={15} aria-hidden="true" /></button>
                <button type="button" onClick={fitGraph} aria-label={copy.fit} title={copy.fit}><Maximize size={14} aria-hidden="true" /></button>
              </div>
            </header>
            <div
              ref={canvasRef}
              className="architecture-canvas"
              onWheel={handleWheel}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={endPointer}
              onPointerCancel={endPointer}
              onDoubleClick={(event) => { if (event.target === event.currentTarget) fitGraph(); }}
            >
              {filteredModules.length ? (
                <svg width="100%" height="100%" role="group" aria-label={copy.graph}>
                  <defs>
                    <marker id="architecture-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" markerUnits="userSpaceOnUse" orient="auto">
                      <path d="M 0.5 0.8 L 7 4 L 0.5 7.2 z" />
                    </marker>
                    <marker id="architecture-arrow-active" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5.5" markerHeight="5.5" markerUnits="userSpaceOnUse" orient="auto">
                      <path d="M 0.5 0.8 L 7 4 L 0.5 7.2 z" />
                    </marker>
                  </defs>
                  <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.scale})`}>
                    {layout.layers.map((layer) => {
                      const memberPositions = layer.members.map((id) => layout.positions[id]).filter(Boolean);
                      const minY = Math.min(...memberPositions.map((position) => position.y));
                      return <text key={`layer-${layer.rank}`} className="architecture-layer-label" x={22} y={minY + NODE_HEIGHT / 2 + 4}>L{layer.rank}</text>;
                    })}
                    <g className="architecture-edges">
                      {filteredEdges.map((edge) => {
                        const fromPosition = layout.positions[edge.from];
                        const toPosition = layout.positions[edge.to];
                        const tracedDownstream = Boolean(activeModuleId)
                          && (traceMode === 'transitive' ? (edge.from === activeModuleId || downstreamIds.has(edge.from)) : edge.from === activeModuleId)
                          && downstreamIds.has(edge.to);
                        const tracedUpstream = Boolean(activeModuleId)
                          && upstreamIds.has(edge.from)
                          && (traceMode === 'transitive' ? (edge.to === activeModuleId || upstreamIds.has(edge.to)) : edge.to === activeModuleId);
                        const active = edge.id === selectedEdgeId || tracedDownstream || tracedUpstream;
                        const dimmed = Boolean(activeModuleId || selectedEdgeId) && !active;
                        const geometry = edgeGeometry(fromPosition, toPosition);
                        const path = geometry.path;
                        const fromName = moduleById.get(edge.from)?.name || edge.from;
                        const toName = moduleById.get(edge.to)?.name || edge.to;
                        return (
                          <g key={edge.id} className={`architecture-edge ${active ? 'active' : ''} ${dimmed ? 'dimmed' : ''}`}>
                            <path className="architecture-edge-line" d={path} markerEnd={`url(#${active ? 'architecture-arrow-active' : 'architecture-arrow'})`} />
                            <path
                              className="architecture-edge-hit"
                              d={path}
                              role="button"
                              tabIndex="0"
                              aria-label={interpolate(copy.relationLabel, { from: fromName, to: toName })}
                              onPointerDown={(event) => event.stopPropagation()}
                              onClick={(event) => { event.stopPropagation(); selectEdge(edge); }}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter' || event.key === ' ') {
                                  event.preventDefault();
                                  selectEdge(edge);
                                }
                              }}
                            />
                            {active && fromPosition && toPosition && (
                              <g className="architecture-edge-count" transform={`translate(${geometry.labelX} ${geometry.labelY})`}>
                                <rect x="-13" y="-10" width="26" height="20" rx="10" />
                                <text textAnchor="middle" dominantBaseline="central">{compactNumber(edge.weight)}</text>
                              </g>
                            )}
                          </g>
                        );
                      })}
                    </g>
                    <g className="architecture-nodes">
                      {filteredModules.map((module) => {
                        const position = layout.positions[module.id];
                        const stats = graphStats.get(module.id) || { incoming: [], outgoing: [] };
                        const selected = selectedModuleId === module.id;
                        const related = selectedEdge && (selectedEdge.from === module.id || selectedEdge.to === module.id);
                        const upstream = upstreamIds.has(module.id);
                        const downstream = downstreamIds.has(module.id);
                        const dimmed = Boolean(selectedModuleId || selectedEdgeId || hoveredModuleId)
                          && !selected && !related && hoveredModuleId !== module.id
                          && !upstream && !downstream;
                        return (
                          <g
                            key={module.id}
                            className={`architecture-node ${selected ? 'selected' : ''} ${related ? 'related' : ''} ${upstream ? 'upstream' : ''} ${downstream ? 'downstream' : ''} ${dimmed ? 'dimmed' : ''}`}
                            transform={`translate(${position.x} ${position.y})`}
                            style={{ '--module-color': moduleColor(module.kind) }}
                            role="button"
                            tabIndex="0"
                            aria-label={interpolate(copy.moduleLabel, { name: module.name, files: module.fileCount, relations: stats.incoming.length + stats.outgoing.length })}
                            aria-pressed={selected}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={() => selectModule(module.id)}
                            onDoubleClick={() => openModule(module)}
                            onMouseEnter={() => setHoveredModuleId(module.id)}
                            onMouseLeave={() => setHoveredModuleId(null)}
                            onFocus={() => setHoveredModuleId(module.id)}
                            onBlur={() => setHoveredModuleId(null)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter' || event.key === ' ') {
                                event.preventDefault();
                                selectModule(module.id);
                              }
                            }}
                          >
                            <rect className="architecture-node-surface" width={NODE_WIDTH} height={NODE_HEIGHT} rx="11" />
                            <rect className="architecture-node-accent" width="4" height={NODE_HEIGHT - 18} x="0" y="9" rx="2" />
                            <circle className="architecture-node-kind" cx="18" cy="19" r="4" />
                            <text className="architecture-node-name" x="30" y="23">{module.name.length > 21 ? `${module.name.slice(0, 20)}…` : module.name}</text>
                            <text className="architecture-node-meta" x="16" y="48">{roleLabel(module.position?.primaryRole, copy)} · {stats.incoming.length} ↑ · {stats.outgoing.length} ↓</text>
                            {(moduleAnalyses[module.id] || []).length > 0 && <circle className="architecture-node-ai" cx={NODE_WIDTH - 15} cy="18" r="5"><title>{copy.aiReady}</title></circle>}
                            {module.confidence.level === 'low' && <text className="architecture-node-inferred" x={NODE_WIDTH - 13} y="49" textAnchor="end">{copy.inferred}</text>}
                          </g>
                        );
                      })}
                    </g>
                  </g>
                </svg>
              ) : (
                <div className="architecture-graph-empty">
                  <SearchX size={28} aria-hidden="true" />
                  <strong>{modules.length ? copy.noResults : copy.empty}</strong>
                  <p>{modules.length ? copy.noResultsHint : copy.emptyHint}</p>
                </div>
              )}
            </div>
          </main>

          {!detailsCollapsed && <div className="architecture-detail-resizer" {...separatorProps} aria-label={copy.resizeDetails} title={copy.resizeDetails} />}
          {detailsCollapsed ? (
            <aside className="architecture-detail-panel collapsed">
              <button type="button" className="architecture-detail-expand" onClick={() => setDetailsCollapsed(false)} title={copy.expandDetails}>
                <ChevronRight size={16} aria-hidden="true" />
                <span>{copy.details}</span>
              </button>
            </aside>
          ) : (
          <aside className="architecture-detail-panel">
            {selectedEdge ? (() => {
              const from = moduleById.get(selectedEdge.from);
              const to = moduleById.get(selectedEdge.to);
              return (
                <>
                  <header className="architecture-detail-header">
                    <span>{copy.edgeDetail}</span>
                    <button className="architecture-collapse-details" type="button" onClick={() => setDetailsCollapsed(true)} title={copy.collapseDetails}><ChevronRight size={15} /></button>
                    <h2>{from?.name || selectedEdge.from}<ArrowRight size={16} aria-hidden="true" />{to?.name || selectedEdge.to}</h2>
                    <p>{interpolate(copy.edgeDirection, { from: from?.name || selectedEdge.from, to: to?.name || selectedEdge.to })}</p>
                  </header>
                  <div className="architecture-edge-summary">
                    <GitBranch size={16} aria-hidden="true" />
                    <span><strong>{selectedEdge.weight}</strong><small>{interpolate(copy.edgeWeight, { count: selectedEdge.weight })}</small></span>
                  </div>
                  <DetailList title={copy.edgeKinds} icon={Network} items={selectedEdge.kinds.length ? selectedEdge.kinds : [copy.unknown]} />
                  <DetailList title={copy.edgeEvidence} icon={ShieldCheck} items={selectedEdge.evidence} emptyText={copy.noEvidence} monospace />
                  <div className="architecture-edge-actions">
                    <button type="button" onClick={() => selectModule(selectedEdge.from)}><ArrowUpRight size={14} aria-hidden="true" /><span><small>{copy.consumerSide}</small>{from?.name || selectedEdge.from}</span></button>
                    <button type="button" onClick={() => selectModule(selectedEdge.to)}><ArrowDownLeft size={14} aria-hidden="true" /><span><small>{copy.providerSide}</small>{to?.name || selectedEdge.to}</span></button>
                  </div>
                </>
              );
            })() : selectedModule ? (() => {
              const stats = allStats.get(selectedModule.id) || { incoming: [], outgoing: [] };
              const position = selectedModule.position || {
                primaryRole: !stats.incoming.length && !stats.outgoing.length
                  ? 'isolated'
                  : !stats.incoming.length ? 'entry' : !stats.outgoing.length ? 'foundation' : 'hub',
                roles: [],
                totalEvidenceCount: stats.incoming.reduce((sum, edge) => sum + edge.weight, 0)
                  + stats.outgoing.reduce((sum, edge) => sum + edge.weight, 0),
              };
              return (
                <>
                  <header className="architecture-detail-header module">
                    <div className="architecture-kind-badge" style={{ '--module-color': moduleColor(selectedModule.kind) }}><Box size={13} aria-hidden="true" />{copy[selectedModule.kind] || selectedModule.kind}</div>
                    <button className="architecture-collapse-details" type="button" onClick={() => setDetailsCollapsed(true)} title={copy.collapseDetails}><ChevronRight size={15} /></button>
                    <h2>{selectedModule.name}</h2>
                    <p>{selectedModule.rootPaths[0] || selectedModule.id}</p>
                  </header>
                  <div className="architecture-module-facts">
                    <span><strong>{selectedModule.fileCount}</strong><small>{copy.files}</small></span>
                    <span><strong>{selectedModule.sourceFileCount}</strong><small>{copy.sourceFiles}</small></span>
                    <span><strong>{stats.incoming.length}</strong><small>{copy.usedBy}</small></span>
                    <span><strong>{stats.outgoing.length}</strong><small>{copy.dependsOn}</small></span>
                  </div>
                  <section className="architecture-detail-section architecture-position">
                    <h3><Network size={14} aria-hidden="true" />{copy.graphPosition}</h3>
                    <div className="architecture-role-chips">
                      {[position.primaryRole, ...(position.roles || []).filter((role) => role !== position.primaryRole)].map((role) => (
                        <span key={role} className={role}>{roleLabel(role, copy)}</span>
                      ))}
                    </div>
                    <p>{interpolate(copy.degreeSummary, {
                      incoming: position.inDegree ?? stats.incoming.length,
                      outgoing: position.outDegree ?? stats.outgoing.length,
                      evidence: position.totalEvidenceCount ?? 0,
                    })}</p>
                  </section>
                  <section className="architecture-detail-section architecture-module-ai">
                    <h3><Sparkles size={14} aria-hidden="true" />{copy.aiModuleTitle}</h3>
                    <AIAnalysisControls
                      catalog={modelCatalog}
                      model={analysisModel}
                      onModelChange={setAnalysisModel}
                      history={selectedHistory}
                      selectedHistoryId={selectedHistoryId}
                      onHistoryChange={(recordId) => setHistorySelection((current) => ({
                        ...current,
                        [selectedModule.id]: recordId,
                      }))}
                      onAnalyze={analyzeSelectedModule}
                      analyzing={Boolean(moduleAnalysisLoading[selectedModule.id])}
                      disabled={Boolean(batchProgress) || activeAnalysisCount >= 2}
                      error={moduleAnalysisErrors[selectedModule.id] || ''}
                    />
                    <ModuleAIOverview analysis={selectedAnalysis} copy={copy} moduleById={moduleById} />
                  </section>
                  <section className="architecture-detail-section architecture-responsibility">
                    <h3><Code2 size={14} aria-hidden="true" />{copy.responsibility}</h3>
                    <p>{selectedModule.responsibility || copy.noResponsibility}</p>
                  </section>
                  <section className="architecture-confidence">
                    <span>{copy.confidence}</span>
                    <strong className={selectedModule.confidence.level}>{confidenceLabel(selectedModule.confidence, copy)}</strong>
                  </section>
                  <DetailList title={copy.roots} icon={FolderTree} items={selectedModule.rootPaths} monospace />
                  <DetailList title={copy.entrypoints} icon={CircleDot} items={selectedModule.entrypoints} monospace />
                  <DetailList title={copy.publicApi} icon={Package} items={selectedModule.publicApi} monospace />
                  <DetailList title={copy.evidence} icon={ShieldCheck} items={selectedModule.evidence} emptyText={copy.noEvidence} />
                  <section className="architecture-detail-section architecture-relations">
                    <h3><ArrowDownLeft size={14} aria-hidden="true" />{copy.dependsOn}</h3>
                    {stats.outgoing.length ? stats.outgoing.map((edge) => (
                      <button key={edge.id} type="button" onClick={() => selectEdge(edge)}>
                        <span>{moduleById.get(edge.to)?.name || edge.to}</span><em>{edge.weight}</em><ChevronRight size={13} aria-hidden="true" />
                      </button>
                    )) : <p className="architecture-detail-empty">{copy.noOutgoing}</p>}
                  </section>
                  <section className="architecture-detail-section architecture-relations">
                    <h3><ArrowUpRight size={14} aria-hidden="true" />{copy.usedBy}</h3>
                    {stats.incoming.length ? stats.incoming.map((edge) => (
                      <button key={edge.id} type="button" onClick={() => selectEdge(edge)}>
                        <span>{moduleById.get(edge.from)?.name || edge.from}</span><em>{edge.weight}</em><ChevronRight size={13} aria-hidden="true" />
                      </button>
                    )) : <p className="architecture-detail-empty">{copy.noIncoming}</p>}
                  </section>
                  <button className="architecture-open-module" type="button" onClick={() => openModule(selectedModule)} disabled={!onModuleOpen}>
                    <span><strong>{copy.openModule}</strong><small>{selectedModule.filePaths.length ? interpolate(copy.pathCount, { count: selectedModule.filePaths.length }) : copy.openModuleHint}</small></span>
                    <ArrowRight size={16} aria-hidden="true" />
                  </button>
                </>
              );
            })() : (
              <div className="architecture-detail-placeholder">
                <button className="architecture-collapse-details" type="button" onClick={() => setDetailsCollapsed(true)} title={copy.collapseDetails}>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
                <Network size={26} aria-hidden="true" />
                <p>{copy.selectHint}</p>
              </div>
            )}
          </aside>
          )}
        </div>
      </section>
    </div>
  );
}
