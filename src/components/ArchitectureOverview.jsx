import {
  ArrowDownLeft,
  ArrowRight,
  ArrowUpRight,
  Box,
  Boxes,
  ChevronRight,
  CircleDot,
  Code2,
  FileCode2,
  FolderTree,
  GitBranch,
  Layers3,
  Maximize,
  Network,
  Package,
  Search,
  SearchX,
  ShieldCheck,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import '../styles/architecture-overview.css';

const NODE_WIDTH = 176;
const NODE_HEIGHT = 68;
const ROW_GAP = 30;
const COLUMN_GAP = 94;
const GROUP_COLUMN_GAP = 38;
const CANVAS_PADDING = 72;
const MIN_ZOOM = 0.28;
const MAX_ZOOM = 1.8;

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
    graphHint: '箭头从使用方指向依赖方 · 双击模块进入内部',
    fit: '适应画布',
    zoomIn: '放大',
    zoomOut: '缩小',
    close: '关闭架构总览',
    files: '文件',
    sourceFiles: '源码',
    modules: '模块',
    relations: '关系',
    analysisCoverage: '覆盖率',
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
    noResults: '没有匹配的模块',
    noResultsHint: '调整搜索词或关系筛选后重试。',
    empty: '尚未生成模块架构',
    emptyHint: '架构索引完成后，模块和它们之间的关系会显示在这里。',
    truncated: '当前索引未覆盖全部源码；图中关系只代表已分析范围。',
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
    graphHint: 'Arrows point from consumers to dependencies · Double-click to drill in',
    fit: 'Fit canvas',
    zoomIn: 'Zoom in',
    zoomOut: 'Zoom out',
    close: 'Close architecture overview',
    files: 'Files',
    sourceFiles: 'Sources',
    modules: 'Modules',
    relations: 'Relations',
    analysisCoverage: 'Coverage',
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
    noResults: 'No modules match',
    noResultsHint: 'Try another search or relation filter.',
    empty: 'No module architecture yet',
    emptyHint: 'Modules and their relationships appear here after architecture indexing.',
    truncated: 'The index does not cover every source file. Relationships only represent analyzed code.',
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

  return { modules, edges: [...mergedEdges.values()], profile: index.profile || {}, coverage: index.coverage || {} };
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

  const desiredRows = Math.max(6, Math.min(11, Math.ceil(modules.length / Math.max(4, layers.length))));
  const layerStarts = [];
  let xCursor = CANVAS_PADDING;
  for (const layer of layers) {
    const columns = Math.max(1, Math.ceil(layer.members.length / desiredRows));
    layerStarts.push(xCursor);
    xCursor += columns * NODE_WIDTH + (columns - 1) * GROUP_COLUMN_GAP + COLUMN_GAP;
  }
  const canvasWidth = Math.max(760, xCursor - COLUMN_GAP + CANVAS_PADDING);
  const visibleRows = Math.min(desiredRows, Math.max(...layers.map((layer) => Math.min(desiredRows, layer.members.length))));
  const canvasHeight = Math.max(480, CANVAS_PADDING * 2 + visibleRows * NODE_HEIGHT + Math.max(0, visibleRows - 1) * ROW_GAP);
  const positions = {};

  layers.forEach((layer, layerIndex) => {
    const columnCount = Math.max(1, Math.ceil(layer.members.length / desiredRows));
    const rowsInFullColumn = Math.min(desiredRows, layer.members.length);
    layer.members.forEach((id, memberIndex) => {
      const column = Math.floor(memberIndex / desiredRows);
      const row = memberIndex % desiredRows;
      const membersInColumn = Math.min(desiredRows, layer.members.length - column * desiredRows);
      const columnHeight = membersInColumn * NODE_HEIGHT + Math.max(0, membersInColumn - 1) * ROW_GAP;
      const yStart = (canvasHeight - columnHeight) / 2;
      positions[id] = {
        x: layerStarts[layerIndex] + column * (NODE_WIDTH + GROUP_COLUMN_GAP),
        y: yStart + row * (NODE_HEIGHT + ROW_GAP),
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        rank: layer.rank,
        lastColumn: column === columnCount - 1,
        rowsInFullColumn,
      };
    });
  });
  return { positions, width: canvasWidth, height: canvasHeight, layers };
}

function edgePath(from, to) {
  if (!from || !to) return '';
  const fromX = from.x + from.width;
  const fromY = from.y + from.height / 2;
  const toX = to.x;
  const toY = to.y + to.height / 2;
  const distance = Math.max(42, Math.abs(toX - fromX) * 0.45);
  if (toX >= fromX) return `M ${fromX} ${fromY} C ${fromX + distance} ${fromY}, ${toX - distance} ${toY}, ${toX} ${toY}`;
  const loopOffset = 34 + Math.min(80, Math.abs(toY - fromY) * 0.25);
  return `M ${fromX} ${fromY} C ${fromX + loopOffset} ${fromY - loopOffset}, ${toX - loopOffset} ${toY - loopOffset}, ${toX} ${toY}`;
}

function confidenceLabel(confidence, copy) {
  const label = copy[confidence.level] || copy.medium;
  return confidence.percent === null ? label : `${label} · ${confidence.percent}%`;
}

function ProfileMetric({ icon: Icon, value, label }) {
  return (
    <div className="architecture-profile-metric">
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

export default function ArchitectureOverview({
  architectureIndex,
  onClose = () => {},
  onModuleOpen,
  repoName = '',
}) {
  const { language } = useI18n();
  const copy = language === 'en' ? COPY.en : COPY.zh;
  const normalized = useMemo(() => normalizeArchitecture(architectureIndex), [architectureIndex]);
  const { modules, edges, profile, coverage } = normalized;
  const moduleById = useMemo(() => new Map(modules.map((module) => [module.id, module])), [modules]);
  const allStats = useMemo(() => computeGraphStats(modules, edges), [modules, edges]);
  const [query, setQuery] = useState('');
  const [kindFilter, setKindFilter] = useState('all');
  const [relationFilter, setRelationFilter] = useState('all');
  const [selectedModuleId, setSelectedModuleId] = useState(modules[0]?.id || null);
  const [selectedEdgeId, setSelectedEdgeId] = useState(null);
  const [hoveredModuleId, setHoveredModuleId] = useState(null);
  const [viewport, setViewport] = useState({ x: 0, y: 0, scale: 1 });
  const overlayRef = useRef(null);
  const dialogRef = useRef(null);
  const canvasRef = useRef(null);
  const searchRef = useRef(null);
  const viewportRef = useRef(viewport);
  const dragRef = useRef(null);

  useEffect(() => { viewportRef.current = viewport; }, [viewport]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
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
    };
  }, [onClose]);

  const kinds = useMemo(() => unique(modules.map((module) => module.kind)).sort(), [modules]);
  const filteredModules = useMemo(() => {
    const term = query.trim().toLocaleLowerCase();
    return modules.filter((module) => {
      const stats = allStats.get(module.id) || { incoming: [], outgoing: [] };
      const matchesKind = kindFilter === 'all' || module.kind === kindFilter;
      const matchesRelation = relationFilter === 'all'
        || (relationFilter === 'connected' && (stats.incoming.length || stats.outgoing.length))
        || (relationFilter === 'entry' && !stats.incoming.length && stats.outgoing.length)
        || (relationFilter === 'leaf' && stats.incoming.length && !stats.outgoing.length)
        || (relationFilter === 'isolated' && !stats.incoming.length && !stats.outgoing.length);
      const haystack = [
        module.name,
        module.kind,
        module.responsibility,
        ...module.rootPaths,
        ...module.entrypoints,
        ...module.publicApi,
        ...module.evidence,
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

  useEffect(() => {
    if (selectedEdgeId && !filteredEdges.some((edge) => edge.id === selectedEdgeId)) setSelectedEdgeId(null);
    if (selectedModuleId && filteredIds.has(selectedModuleId)) return;
    setSelectedModuleId(filteredModules[0]?.id || null);
    setSelectedEdgeId(null);
  }, [filteredIds, filteredModules, filteredEdges, selectedModuleId, selectedEdgeId]);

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
  const coverageValue = profile.coverage?.percent
    ?? profile.coverage
    ?? profile.analysisCoverage
    ?? coverage.source?.ratio;
  const normalizedCoverage = typeof coverageValue === 'number'
    ? Math.round(coverageValue <= 1 ? coverageValue * 100 : coverageValue)
    : null;
  const isTruncated = Boolean(profile.truncated || profile.partial || coverage.source?.truncated || coverage.complete === false || (normalizedCoverage !== null && normalizedCoverage < 100));
  const activeModuleId = hoveredModuleId || selectedModuleId;

  const breadcrumbTail = selectedEdge
    ? `${moduleById.get(selectedEdge.from)?.name || selectedEdge.from} → ${moduleById.get(selectedEdge.to)?.name || selectedEdge.to}`
    : selectedModule?.name;

  return (
    <div ref={overlayRef} className="architecture-overview-overlay" onMouseDown={(event) => { if (event.target === overlayRef.current) onClose(); }}>
      <section ref={dialogRef} className="architecture-overview" role="dialog" aria-modal="true" aria-labelledby="architecture-overview-title">
        <header className="architecture-overview-header">
          <div className="architecture-overview-brand">
            <span className="architecture-overview-brand-icon"><Layers3 size={18} aria-hidden="true" /></span>
            <div>
              <span>{copy.mode}</span>
              <h1 id="architecture-overview-title">{repoName || copy.title}</h1>
            </div>
          </div>
          <div className="architecture-profile-metrics" aria-label={copy.title}>
            <ProfileMetric icon={FolderTree} value={compactNumber(profileFiles)} label={copy.files} />
            <ProfileMetric icon={FileCode2} value={compactNumber(profileSources)} label={copy.sourceFiles} />
            <ProfileMetric icon={Boxes} value={compactNumber(modules.length)} label={copy.modules} />
            <ProfileMetric icon={GitBranch} value={compactNumber(edges.length)} label={copy.relations} />
            {normalizedCoverage !== null && <ProfileMetric icon={ShieldCheck} value={`${normalizedCoverage}%`} label={copy.analysisCoverage} />}
          </div>
          <button className="architecture-icon-button architecture-close" type="button" onClick={onClose} aria-label={copy.close} title={copy.close}>
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="architecture-overview-context">
          <nav className="architecture-breadcrumb" aria-label="Breadcrumb">
            <span>{repoName || copy.repository}</span><ChevronRight size={13} aria-hidden="true" />
            <span>{copy.architecture}</span>
            {breadcrumbTail && <><ChevronRight size={13} aria-hidden="true" /><strong>{breadcrumbTail}</strong></>}
          </nav>
          {isTruncated && <p className="architecture-coverage-warning"><CircleDot size={13} aria-hidden="true" />{copy.truncated}</p>}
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
          <span className="architecture-toolbar-count">{interpolate(copy.modulesVisible, { visible: filteredModules.length, total: modules.length })}</span>
        </div>

        <div className="architecture-workspace">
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
                    aria-current={selectedModuleId === module.id ? 'true' : undefined}
                  >
                    <i style={{ '--module-color': moduleColor(module.kind) }} />
                    <span><strong>{module.name}</strong><small>{copy[module.kind] || module.kind} · {module.fileCount} {copy.files}</small></span>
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
                <svg width="100%" height="100%" aria-label={copy.graph}>
                  <defs>
                    <marker id="architecture-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M 0 0 L 8 4 L 0 8 z" />
                    </marker>
                    <marker id="architecture-arrow-active" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
                      <path d="M 0 0 L 8 4 L 0 8 z" />
                    </marker>
                  </defs>
                  <g transform={`translate(${viewport.x} ${viewport.y}) scale(${viewport.scale})`}>
                    {layout.layers.map((layer) => {
                      const memberPositions = layer.members.map((id) => layout.positions[id]).filter(Boolean);
                      const minX = Math.min(...memberPositions.map((position) => position.x));
                      return <text key={`layer-${layer.rank}`} className="architecture-layer-label" x={minX} y={34}>L{layer.rank}</text>;
                    })}
                    <g className="architecture-edges">
                      {filteredEdges.map((edge) => {
                        const fromPosition = layout.positions[edge.from];
                        const toPosition = layout.positions[edge.to];
                        const active = edge.id === selectedEdgeId || activeModuleId === edge.from || activeModuleId === edge.to;
                        const dimmed = Boolean(activeModuleId || selectedEdgeId) && !active;
                        const path = edgePath(fromPosition, toPosition);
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
                              <g className="architecture-edge-count" transform={`translate(${(fromPosition.x + fromPosition.width + toPosition.x) / 2} ${(fromPosition.y + toPosition.y) / 2 + NODE_HEIGHT / 2})`}>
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
                        const dimmed = Boolean(selectedModuleId || selectedEdgeId || hoveredModuleId)
                          && !selected && !related && hoveredModuleId !== module.id
                          && activeModuleId !== module.id
                          && !(activeModuleId && (graphStats.get(activeModuleId)?.incoming.some((edge) => edge.from === module.id)
                            || graphStats.get(activeModuleId)?.outgoing.some((edge) => edge.to === module.id)));
                        return (
                          <g
                            key={module.id}
                            className={`architecture-node ${selected ? 'selected' : ''} ${related ? 'related' : ''} ${dimmed ? 'dimmed' : ''}`}
                            transform={`translate(${position.x} ${position.y})`}
                            style={{ '--module-color': moduleColor(module.kind) }}
                            role="button"
                            tabIndex="0"
                            aria-label={interpolate(copy.moduleLabel, { name: module.name, files: module.fileCount, relations: stats.incoming.length + stats.outgoing.length })}
                            onPointerDown={(event) => event.stopPropagation()}
                            onClick={() => selectModule(module.id)}
                            onDoubleClick={() => openModule(module)}
                            onMouseEnter={() => setHoveredModuleId(module.id)}
                            onMouseLeave={() => setHoveredModuleId(null)}
                            onFocus={() => setHoveredModuleId(module.id)}
                            onBlur={() => setHoveredModuleId(null)}
                            onKeyDown={(event) => {
                              if (event.key === 'Enter') selectModule(module.id);
                              if (event.key === ' ') {
                                event.preventDefault();
                                openModule(module);
                              }
                            }}
                          >
                            <rect className="architecture-node-surface" width={NODE_WIDTH} height={NODE_HEIGHT} rx="11" />
                            <rect className="architecture-node-accent" width="4" height={NODE_HEIGHT - 18} x="0" y="9" rx="2" />
                            <circle className="architecture-node-kind" cx="18" cy="19" r="4" />
                            <text className="architecture-node-name" x="30" y="23">{module.name.length > 21 ? `${module.name.slice(0, 20)}…` : module.name}</text>
                            <text className="architecture-node-meta" x="16" y="48">{module.fileCount} {copy.files} · {stats.incoming.length} ↑ · {stats.outgoing.length} ↓</text>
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

          <aside className="architecture-detail-panel" aria-live="polite">
            {selectedEdge ? (() => {
              const from = moduleById.get(selectedEdge.from);
              const to = moduleById.get(selectedEdge.to);
              return (
                <>
                  <header className="architecture-detail-header">
                    <span>{copy.edgeDetail}</span>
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
              return (
                <>
                  <header className="architecture-detail-header module">
                    <div className="architecture-kind-badge" style={{ '--module-color': moduleColor(selectedModule.kind) }}><Box size={13} aria-hidden="true" />{copy[selectedModule.kind] || selectedModule.kind}</div>
                    <h2>{selectedModule.name}</h2>
                    <p>{selectedModule.rootPaths[0] || selectedModule.id}</p>
                  </header>
                  <div className="architecture-module-facts">
                    <span><strong>{selectedModule.fileCount}</strong><small>{copy.files}</small></span>
                    <span><strong>{selectedModule.sourceFileCount}</strong><small>{copy.sourceFiles}</small></span>
                    <span><strong>{stats.incoming.length}</strong><small>{copy.usedBy}</small></span>
                    <span><strong>{stats.outgoing.length}</strong><small>{copy.dependsOn}</small></span>
                  </div>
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
              <div className="architecture-detail-placeholder"><Network size={26} aria-hidden="true" /><p>{copy.emptyHint}</p></div>
            )}
          </aside>
        </div>
      </section>
    </div>
  );
}
