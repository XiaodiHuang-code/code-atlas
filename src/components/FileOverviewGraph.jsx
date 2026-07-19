import { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import { Loader, Maximize2, Minimize2, ChevronDown, ChevronRight, File, RotateCcw, X, AlertTriangle } from 'lucide-react';
import { useI18n } from '../i18n';
import { getFileOverviewDescriptions } from '../api';
import GraphSearchBox from './GraphSearchBox';
import AIAnalysisControls from './AIAnalysisControls';
import { rankGraphItems, searchText } from '../lib/graphSearch';
import { createAnalysisRecord, normalizeAnalysisHistory } from '../lib/analysisHistory';
import { useAIModelCatalog } from '../hooks/useAIModelCatalog';
import { useResizableDetailPanel } from '../hooks/useResizableDetailPanel';

const LANGUAGE_BY_EXT = {
  py: 'Python', pyi: 'Python', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
  ts: 'TypeScript', tsx: 'TypeScript', mts: 'TypeScript', cts: 'TypeScript', vue: 'Vue', svelte: 'Svelte',
  go: 'Go', rs: 'Rust', java: 'Java', kt: 'Kotlin', kts: 'Kotlin', c: 'C/C++', cc: 'C/C++',
  cpp: 'C/C++', cxx: 'C/C++', h: 'C/C++', hh: 'C/C++', hpp: 'C/C++', css: 'Styles',
  scss: 'Styles', sass: 'Styles', less: 'Styles',
  yaml: 'YAML', yml: 'YAML', sh: 'Shell', bash: 'Shell', zsh: 'Shell', fish: 'Shell', ipynb: 'Notebook',
  lua: 'Lua', rb: 'Ruby', php: 'PHP', swift: 'Swift', cs: 'C#', fs: 'F#', fsx: 'F#',
  dart: 'Dart', scala: 'Scala', ex: 'Elixir', exs: 'Elixir', hs: 'Haskell', clj: 'Clojure',
  cljs: 'ClojureScript', r: 'R', sql: 'SQL', proto: 'Protocol Buffers', sol: 'Solidity',
};

function getLanguage(file) {
  return LANGUAGE_BY_EXT[file.split('.').pop().toLowerCase()] || 'Other';
}

// 分层布局算法

// 拓扑排序 + 分层：调用最多文件的在最上面
function computeLayers(files, deps) {
  const fileSet = new Set(files);
  const revDeps = {};
  for (const f of files) {
    if (!revDeps[f]) revDeps[f] = new Set();
  }
  for (const [f, ds] of Object.entries(deps)) {
    if (!fileSet.has(f)) continue;
    for (const d of ds) {
      if (revDeps[d]) revDeps[d].add(f);
    }
  }

  // 计算每个文件的层级：用最长路径法
  const level = {};
  const computing = new Set(); // 循环依赖保护

  function getLevel(f) {
    if (level[f] !== undefined) return level[f];
    if (computing.has(f)) return 0;
    computing.add(f);
    const myDeps = (deps[f] || []).filter(d => fileSet.has(d));
    if (myDeps.length === 0) {
      level[f] = 0;
    } else {
      let maxChildLevel = 0;
      for (const d of myDeps) {
        maxChildLevel = Math.max(maxChildLevel, getLevel(d) + 1);
      }
      level[f] = maxChildLevel;
    }
    computing.delete(f);
    return level[f];
  }

  for (const f of files) getLevel(f);

  // 按层级分确保所有文件都被分
  const maxLevel = Math.max(0, ...files.map(f => level[f] || 0));
  const layers = [];
  for (let i = maxLevel; i >= 0; i--) {
    const layerFiles = files.filter(f => (level[f] || 0) === i);
    if (layerFiles.length > 0) {
      layerFiles.sort((a, b) => (revDeps[b]?.size || 0) - (revDeps[a]?.size || 0));
      layers.push(layerFiles);
    }
  }

  return { layers, level, revDeps };
}

// 计算节点位置
function layoutNodes(layers, containerWidth) {
  const NODE_W = 164;
  const NODE_H = 48;
  const LAYER_GAP = 90;
  const NODE_GAP = 24;
  const TOP_PADDING = 50;

  const positions = {};
  const widestLayer = Math.max(1, ...layers.map(layer => layer.length));
  const canvasWidth = Math.max(containerWidth, widestLayer * NODE_W + (widestLayer - 1) * NODE_GAP + 100);
  const totalHeight = TOP_PADDING + layers.length * (NODE_H + LAYER_GAP);

  layers.forEach((layer, layerIdx) => {
    const totalWidth = layer.length * NODE_W + (layer.length - 1) * NODE_GAP;
    const startX = (canvasWidth - totalWidth) / 2;
    const y = TOP_PADDING + layerIdx * (NODE_H + LAYER_GAP);

    layer.forEach((file, fileIdx) => {
      positions[file] = {
        x: startX + fileIdx * (NODE_W + NODE_GAP),
        y,
        w: NODE_W,
        h: NODE_H,
        cx: startX + fileIdx * (NODE_W + NODE_GAP) + NODE_W / 2,
        cy: y + NODE_H / 2,
      };
    });
  });

  return { positions, totalHeight, canvasWidth, NODE_W, NODE_H };
}

// 主组件

export default function FileOverviewGraph({
  files = [],
  coreFiles,
  dependencies,
  descriptions,
  analysisHistories = {},
  aiDescriptionStatus,
  aiDescriptionError,
  aiDescriptionModel,
  aiDescriptionProvider,
  aiDescriptionGeneratedAt,
  loading,
  cycles = [],
  externalDependencies = {},
  unresolvedImports = {},
  fileInfos = [],
  stats,
  coverage,
  repoName,
  projectKey,
  scopeName,
  scopeId,
  analysisError,
  fileContents = {},
  codeFiles = [],
  onSaveFileAnalysis,
  onFileClick,
  fullscreen = false,
  onClose,
}) {
  const { t, language } = useI18n();
  const [hoveredFile, setHoveredFile] = useState(null);
  const [selectedFile, setSelectedFile] = useState(null);
  const [traceMode, setTraceMode] = useState('transitive');
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState('all');
  const [languageFilter, setLanguageFilter] = useState('all');
  const [isMaximized, setIsMaximized] = useState(Boolean(fullscreen));
  const [showOrphans, setShowOrphans] = useState(false);
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  const [analysisModel, setAnalysisModel] = useState('');
  const [historySelection, setHistorySelection] = useState({});
  const [fileAnalysisLoading, setFileAnalysisLoading] = useState({});
  const [fileAnalysisErrors, setFileAnalysisErrors] = useState({});
  const [tooltip, setTooltip] = useState(null);
  const containerRef = useRef(null);
  const modelCatalog = useAIModelCatalog(true);
  const { width: detailWidth, separatorProps } = useResizableDetailPanel({
    containerRef,
    onCollapse: () => setDetailsCollapsed(true),
  });
  const svgRef = useRef(null);
  const [containerWidth, setContainerWidth] = useState(900);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const defaultViewportRef = useRef({ pan: { x: 0, y: 0 }, zoom: 1 });
  const [dragging, setDragging] = useState(false);
  const dragStart = useRef({ svgX: 0, svgY: 0, panX: 0, panY: 0, pointerId: null });
  const canvasRef = useRef(null);

  useEffect(() => {
    if (!analysisModel && modelCatalog.defaultModel) {
      setAnalysisModel(modelCatalog.defaultModel);
    }
  }, [analysisModel, modelCatalog.defaultModel]);

  useEffect(() => {
    if (fullscreen) setIsMaximized(true);
  }, [fullscreen]);

  // 全屏时锁body 滚动
  useEffect(() => {
    if (isMaximized) {
      document.body.style.overflow = 'hidden';
    } else {
      document.body.style.overflow = '';
    }
    return () => { document.body.style.overflow = ''; };
  }, [isMaximized]);

  // 描述映射
  const analysisMap = useMemo(() => {
    const map = {};
    const entries = Array.isArray(descriptions)
      ? descriptions.map((item) => [item?.path, item])
      : Object.entries(descriptions || {});
    for (const [path, value] of entries) {
      if (!path) continue;
      const item = typeof value === 'string' ? { path, summary: value } : { path, ...(value || {}) };
      map[path] = {
        ...item,
        summary: item.summary || item.desc || item.description || '',
        inputs: Array.isArray(item.inputs) ? item.inputs : (item.inputs ? [String(item.inputs)] : []),
        outputs: Array.isArray(item.outputs) ? item.outputs : (item.outputs ? [String(item.outputs)] : []),
      };
    }
    return map;
  }, [descriptions]);
  const descMap = useMemo(() => Object.fromEntries(
    Object.entries(analysisMap).map(([path, item]) => [path, item.summary || ''])
  ), [analysisMap]);

  const infoMap = useMemo(() => Object.fromEntries((fileInfos || []).map((info) => [info.path, info])), [fileInfos]);

  const folders = useMemo(() => [...new Set(files.map((file) => file.includes('/') ? file.split('/')[0] : '(root)'))].sort(), [files]);
  const languages = useMemo(() => [...new Set(files.map(getLanguage))].sort(), [files]);

  const searchItems = useMemo(() => files.map((file) => {
    const info = infoMap[file] || {};
    const analysis = analysisMap[file] || {};
    return {
      id: file,
      title: file.split('/').pop(),
      path: file,
      subtitle: file,
      kind: getLanguage(file),
      meta: analysis.role || getLanguage(file),
      searchText: searchText(
        analysis.role, analysis.summary, analysis.inputs, analysis.outputs, analysis.evidence,
        info.mainSymbols, info.classes, info.functions, info.exports, info.imports,
        externalDependencies[file], unresolvedImports[file],
      ),
    };
  }), [files, infoMap, analysisMap, externalDependencies, unresolvedImports]);

  // 规范化依赖：确保所有依赖目标都在文件列表中
  const normalizedDeps = useMemo(() => {
    if (!dependencies) return {};
    const fileSet = new Set(files);
    const result = {};
    for (const [from, deps] of Object.entries(dependencies)) {
      if (!fileSet.has(from)) continue;
      result[from] = deps.filter(d => fileSet.has(d));
    }
    return result;
  }, [dependencies, files]);

  // 反向依赖
  const revDeps = useMemo(() => {
    const rev = {};
    for (const f of files) rev[f] = [];
    for (const [file, deps] of Object.entries(normalizedDeps)) {
      for (const dep of deps) {
        if (rev[dep]) rev[dep].push(file);
      }
    }
    return rev;
  }, [normalizedDeps, files]);

  const cyclicFiles = useMemo(() => new Set(cycles.flat()), [cycles]);
  const cyclicEdges = useMemo(() => {
    const result = new Set();
    for (const cycle of cycles) {
      const cycleSet = new Set(cycle);
      for (const from of cycle) {
        for (const to of normalizedDeps[from] || []) if (cycleSet.has(to)) result.add(`${from}->${to}`);
      }
    }
    return result;
  }, [cycles, normalizedDeps]);

  // 有依赖关系的文件集合
  const filesWithDeps = useMemo(() => {
    const withDeps = new Set();
    for (const [file, deps] of Object.entries(normalizedDeps)) {
      if (deps.length > 0) {
        withDeps.add(file);
        deps.forEach(d => withDeps.add(d));
      }
    }
    return withDeps;
  }, [normalizedDeps]);

  const filterEligibleFiles = useMemo(() => files.filter((file) => {
      const folder = file.includes('/') ? file.split('/')[0] : '(root)';
      return (folderFilter === 'all' || folder === folderFilter)
        && (languageFilter === 'all' || getLanguage(file) === languageFilter);
    }), [files, folderFilter, languageFilter]);

  const searchResults = useMemo(() => {
    const eligible = new Set(filterEligibleFiles);
    return rankGraphItems(searchItems.filter((item) => eligible.has(item.id)), query);
  }, [searchItems, filterEligibleFiles, query]);
  const searchMatchSet = useMemo(() => new Set(searchResults.map((result) => result.id)), [searchResults]);

  const filteredFiles = useMemo(() => {
    const hasQuery = Boolean(query.trim());
    let result = hasQuery ? searchResults.map((item) => item.id) : filterEligibleFiles;
    if (hasQuery && result.length) {
      const expanded = new Set(result);
      for (const file of result) {
        for (const dep of normalizedDeps[file] || []) expanded.add(dep);
        for (const parent of revDeps[file] || []) expanded.add(parent);
      }
      result = files.filter((file) => expanded.has(file));
    }
    return result;
  }, [files, filterEligibleFiles, query, searchResults, normalizedDeps, revDeps]);

  // 默认聚焦存在依赖关系的文件；筛选时保留命中的孤立文件。
  const displayFiles = useMemo(() => {
    const connected = filteredFiles.filter(f => filesWithDeps.has(f));
    const hasFilter = query.trim() || folderFilter !== 'all' || languageFilter !== 'all';
    return hasFilter ? filteredFiles : (connected.length > 0 ? connected : filteredFiles);
  }, [filteredFiles, filesWithDeps, query, folderFilter, languageFilter]);

  // 孤立文件（无任何依赖关系
  const orphanFiles = useMemo(() => {
    return filteredFiles.filter(f => !filesWithDeps.has(f));
  }, [filteredFiles, filesWithDeps]);

  // 分层布局
  const { layers } = useMemo(
    () => computeLayers(displayFiles, normalizedDeps),
    [displayFiles, normalizedDeps]
  );

  const { positions, totalHeight, canvasWidth } = useMemo(
    () => layoutNodes(layers, containerWidth),
    [layers, containerWidth]
  );

  // 连线数据
  const edges = useMemo(() => {
    const displaySet = new Set(displayFiles);
    const result = [];
    for (const [from, deps] of Object.entries(normalizedDeps)) {
      if (!displaySet.has(from)) continue;
      for (const to of deps) {
        if (displaySet.has(to)) {
          result.push({ from, to });
        }
      }
    }
    return result;
  }, [normalizedDeps, displayFiles]);

  // 高亮相关
  const highlighted = useMemo(() => {
    const focusFile = hoveredFile || selectedFile;
    if (!focusFile) return { nodes: new Set(), edges: new Set() };
    const nodes = new Set([focusFile]);
    const edgeKeys = new Set();

    const walk = (start, adjacency, reverse = false) => {
      const queue = [start];
      const visited = new Set([start]);
      while (queue.length) {
        const current = queue.shift();
        for (const next of adjacency[current] || []) {
          nodes.add(next);
          edgeKeys.add(reverse ? `${next}->${current}` : `${current}->${next}`);
          if (traceMode === 'transitive' && !visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
    };
    walk(focusFile, normalizedDeps, false);
    walk(focusFile, revDeps, true);
    return { nodes, edges: edgeKeys };
  }, [hoveredFile, selectedFile, traceMode, normalizedDeps, revDeps]);

  useEffect(() => {
    if (selectedFile && !files.includes(selectedFile)) setSelectedFile(null);
  }, [files, selectedFile]);

  const updateViewport = useCallback((nextPan, nextZoom) => {
    panRef.current = nextPan;
    zoomRef.current = nextZoom;
    setPan(nextPan);
    setZoom(nextZoom);
  }, []);

  const resetViewport = useCallback(() => {
    updateViewport(defaultViewportRef.current.pan, defaultViewportRef.current.zoom);
  }, [updateViewport]);

  const handleSearchSelect = useCallback((result) => {
    setSelectedFile(result.id);
    setDetailsCollapsed(false);
    resetViewport();
  }, [resetViewport]);

  const closeOrRestore = () => {
    if (fullscreen) onClose?.();
    else {
      setIsMaximized(false);
      resetViewport();
    }
  };

  // 容器宽度监听
  useEffect(() => {
    const el = canvasRef.current || containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(entries => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [isMaximized]);

  // 把屏幕坐标换算成 SVG 坐标，避免全屏或超宽 viewBox 下拖拽距离失真。
  const clientToSvgPoint = useCallback((clientX, clientY) => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM?.();
    if (!svg || !matrix) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    return point.matrixTransform(matrix.inverse());
  }, []);

  // 使用 Pointer Capture：拖拽离开画布后仍持续接收事件，大图不会因为指针越界而中断。
  const handlePointerDown = useCallback((e) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    // 节点手势只负责选择，避免轻微位移被误判为画布拖拽并吞掉 click。
    if (e.target.closest?.('.fog-node')) return;
    const point = clientToSvgPoint(e.clientX, e.clientY);
    if (!point) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    setDragging(true);
    dragStart.current = {
      svgX: point.x,
      svgY: point.y,
      panX: panRef.current.x,
      panY: panRef.current.y,
      pointerId: e.pointerId,
    };
  }, [clientToSvgPoint]);

  const handlePointerMove = useCallback((e) => {
    if (!dragging || dragStart.current.pointerId !== e.pointerId) return;
    const point = clientToSvgPoint(e.clientX, e.clientY);
    if (!point) return;
    const dx = point.x - dragStart.current.svgX;
    const dy = point.y - dragStart.current.svgY;
    updateViewport(
      { x: dragStart.current.panX + dx, y: dragStart.current.panY + dy },
      zoomRef.current,
    );
  }, [clientToSvgPoint, dragging, updateViewport]);

  const handlePointerUp = useCallback((e) => {
    if (dragStart.current.pointerId !== e.pointerId) return;
    if (e.currentTarget.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    dragStart.current.pointerId = null;
    setDragging(false);
  }, []);

  const handleLostPointerCapture = useCallback((e) => {
    if (dragStart.current.pointerId !== e.pointerId) return;
    dragStart.current.pointerId = null;
    setDragging(false);
  }, []);

  useEffect(() => {
    const stopDragging = (event) => {
      if (dragStart.current.pointerId !== event.pointerId) return;
      dragStart.current.pointerId = null;
      setDragging(false);
    };
    window.addEventListener('pointerup', stopDragging);
    window.addEventListener('pointercancel', stopDragging);
    return () => {
      window.removeEventListener('pointerup', stopDragging);
      window.removeEventListener('pointercancel', stopDragging);
    };
  }, []);

  // 以指针为锚点缩放，超宽图不会再随着缩放向 SVG 左上角漂移。
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return;
    const handler = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const cursor = clientToSvgPoint(e.clientX, e.clientY);
      if (!cursor) return;

      const oldZoom = zoomRef.current;
      const nextZoom = Math.max(0.3, Math.min(2.5, oldZoom * (e.deltaY > 0 ? 0.92 : 1.08)));
      if (nextZoom === oldZoom) return;

      const oldPan = panRef.current;
      const graphX = (cursor.x - oldPan.x) / oldZoom;
      const graphY = (cursor.y - oldPan.y) / oldZoom;
      updateViewport(
        {
          x: cursor.x - graphX * nextZoom,
          y: cursor.y - graphY * nextZoom,
        },
        nextZoom,
      );
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, [clientToSvgPoint, updateViewport]);

  // Tooltip
  const handleNodeHover = useCallback((file, e) => {
    setHoveredFile(file);
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      setTooltip({
        file,
        x: e.clientX - rect.left,
        y: e.clientY - rect.top - 10,
      });
    }
  }, []);

  const handleNodeLeave = useCallback(() => {
    setHoveredFile(null);
    setTooltip(null);
  }, []);

  const svgHeight = Math.max(450, totalHeight + 60);
  useEffect(() => {
    const visibleWidth = Math.max(1, containerWidth);
    const readableZoom = Math.max(1, Math.min(6, (110 * canvasWidth) / (164 * visibleWidth)));
    const nextViewport = {
      zoom: readableZoom,
      pan: { x: (canvasWidth * (1 - readableZoom)) / 2, y: 0 },
    };
    defaultViewportRef.current = nextViewport;
    updateViewport(nextViewport.pan, nextViewport.zoom);
  }, [canvasWidth, containerWidth, svgHeight, updateViewport]);
  const isCore = (f) => coreFiles?.includes(f);
  const focusFile = hoveredFile || selectedFile;
  const selectedInfo = selectedFile ? infoMap[selectedFile] : null;
  const selectedBaselineAnalysis = selectedFile ? analysisMap[selectedFile] : null;
  const selectedHistory = useMemo(() => selectedFile ? normalizeAnalysisHistory(
    analysisHistories?.[selectedFile],
    selectedBaselineAnalysis,
    selectedBaselineAnalysis ? {
      id: `baseline:${selectedFile}:${aiDescriptionModel || 'default'}:${aiDescriptionGeneratedAt || 'legacy'}`,
      provider: aiDescriptionProvider || 'unknown',
      model: aiDescriptionModel || 'default',
      createdAt: aiDescriptionGeneratedAt || '',
      legacy: true,
    } : {},
  ) : [], [
    selectedFile, analysisHistories, selectedBaselineAnalysis,
    aiDescriptionModel, aiDescriptionProvider, aiDescriptionGeneratedAt,
  ]);
  const selectedHistoryId = selectedFile
    ? historySelection[selectedFile] || selectedHistory[0]?.id || ''
    : '';
  const selectedRecord = selectedHistory.find((record) => record.id === selectedHistoryId)
    || selectedHistory[0];
  const selectedAnalysis = selectedRecord?.analysis || null;
  const selectedAnalysisLoading = Boolean(selectedFile && fileAnalysisLoading[selectedFile]);
  const selectedAnalysisError = selectedFile ? fileAnalysisErrors[selectedFile] : '';

  const explainSelectedFile = async () => {
    if (!selectedFile || fileAnalysisLoading[selectedFile]) return;
    const filePath = selectedFile;
    setFileAnalysisLoading((current) => ({ ...current, [filePath]: true }));
    setFileAnalysisErrors((current) => ({ ...current, [filePath]: '' }));
    try {
      const result = await getFileOverviewDescriptions({
        files,
        fileInfos,
        dependencies: normalizedDeps,
        fileContents,
        codeFiles,
        repoName,
        projectKey,
        language,
        focusPath: filePath,
        modelOverride: analysisModel || undefined,
        force: true,
      });
      const analysis = (result.descriptions || []).find((item) => item.path === filePath);
      if (!analysis) throw new Error(t('fileAnalysisEmpty'));
      const record = createAnalysisRecord(analysis, {
        provider: result.analysisProvider || modelCatalog.provider,
        model: result.analysisModel || analysisModel || modelCatalog.defaultModel || 'default',
        createdAt: result.generatedAt,
        cached: result.cached,
      });
      onSaveFileAnalysis?.(filePath, record, { projectKey, scopeId: scopeId || 'project' });
      setHistorySelection((current) => ({ ...current, [filePath]: record.id }));
    } catch (error) {
      setFileAnalysisErrors((current) => ({
        ...current,
        [filePath]: error.message || t('fileAnalysisFailed'),
      }));
    } finally {
      setFileAnalysisLoading((current) => ({ ...current, [filePath]: false }));
    }
  };

  return (
    <div className={`file-overview-graph ${isMaximized ? 'maximized' : ''}`} ref={containerRef}>
      <div className="fog-header">
        <h3>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/>
            <line x1="12" y1="8" x2="5" y2="16"/><line x1="12" y1="8" x2="19" y2="16"/>
          </svg>
          {scopeName ? t('moduleGraphTitle', { module: scopeName }) : t('graphTitle')}
        </h3>
        <div className="fog-header-actions">
          {loading && (
            <span className="fog-loading-inline">
              <Loader size={13} className="fog-spin" /> {t('staticAnalyzing')}
            </span>
          )}
          {analysisError && (
            <span className="fog-ai-status error" title={analysisError}>{t('moduleAnalysisFailed')}</span>
          )}
          {aiDescriptionStatus === 'loading' && (
            <span className="fog-ai-status loading"><Loader size={13} className="fog-spin" /> {t('aiReadingAll')}</span>
          )}
          {aiDescriptionStatus === 'ready' && <span className="fog-ai-status ready">{t('aiMapReady')}</span>}
          {aiDescriptionStatus === 'error' && <span className="fog-ai-status error" title={aiDescriptionError}>{t('aiMapFailed')}</span>}
          <span className="fog-file-count">{t('analyzedEdges', { done: stats?.analyzedFileCount ?? displayFiles.length, total: stats?.fileCount ?? files.length, edges: stats?.edgeCount ?? edges.length })}</span>
          {stats?.cycleCount > 0 && <span className="fog-cycle-count"><AlertTriangle size={12} /> {t('cyclesCount', { count: stats.cycleCount })}</span>}
          <span className="fog-legend">
            <span className="fog-legend-item"><span className="fog-legend-dot core"></span>{t('core')}</span>
            <span className="fog-legend-item"><span className="fog-legend-dot import"></span>{t('imports')}</span>
            <span className="fog-legend-item"><span className="fog-legend-dot imported-by"></span>{t('importedBy')}</span>
          </span>
          <button className="fog-maximize-btn" onClick={resetViewport} title={t('resetView')}><RotateCcw size={14} /></button>
          <button className="fog-maximize-btn" onClick={() => isMaximized ? closeOrRestore() : (setIsMaximized(true), resetViewport())}>
            {fullscreen ? <X size={14} /> : (isMaximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />)}
          </button>
        </div>
      </div>

      <div className="fog-toolbar">
        <GraphSearchBox
          query={query}
          onQueryChange={setQuery}
          results={searchResults}
          onSelect={handleSearchSelect}
          placeholder={t('searchProjectFiles')}
          noResultsLabel={t('searchNoMatches')}
          resultCountLabel={t('searchResultsCount', { count: searchResults.length })}
        />
        <select value={folderFilter} onChange={(event) => setFolderFilter(event.target.value)}>
          <option value="all">{t('allFolders')}</option>{folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
        </select>
        <select value={languageFilter} onChange={(event) => setLanguageFilter(event.target.value)}>
          <option value="all">{t('allLanguages')}</option>{languages.map((language) => <option key={language} value={language}>{language}</option>)}
        </select>
        <div className="fog-trace-toggle">
          <button className={traceMode === 'direct' ? 'active' : ''} onClick={() => setTraceMode('direct')}>{t('directRelations')}</button>
          <button className={traceMode === 'transitive' ? 'active' : ''} onClick={() => setTraceMode('transitive')}>{t('fullChain')}</button>
        </div>
        {selectedFile && <button className="fog-focus-pill" onClick={() => setSelectedFile(null)} title={t('clearTrace')}>{t('traceFile', { file: selectedFile.split('/').pop() })} ×</button>}
        {coverage && <span className="fog-coverage">{t('coverageLabel', { done: coverage.analyzed, total: coverage.total })}{stats?.truncated ? t('truncated') : ''}</span>}
      </div>

      <div
        className={`fog-workspace ${detailsCollapsed ? 'details-collapsed' : ''}`}
        style={!detailsCollapsed ? { '--fog-detail-width': `${detailWidth}px` } : undefined}
      >
        <div
          className="fog-canvas"
          ref={canvasRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          onLostPointerCapture={handleLostPointerCapture}
          style={{ cursor: dragging ? 'grabbing' : 'grab' }}
        >
        <svg
          ref={svgRef}
          width="100%"
          height={isMaximized ? '100%' : svgHeight}
          viewBox={`0 0 ${canvasWidth} ${svgHeight}`}
          preserveAspectRatio="xMidYMin meet"
          className="fog-svg"
        >
          <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
            {/* 定义渐变和滤*/}
            <defs>
              <filter id="glow">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
              </filter>
              <filter id="glowStrong">
                <feGaussianBlur stdDeviation="6" result="blur" />
                <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
              </filter>
              <linearGradient id="edgeGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}>
                <stop offset="0%" stopColor="#667eea" stopOpacity="0.6" />
                <stop offset="100%" stopColor="#667eea" stopOpacity="0.15" />
              </linearGradient>
              <linearGradient id="edgeGradHighlight" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}>
                <stop offset="0%" stopColor="#00d4ff" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#00d4ff" stopOpacity="0.4" />
              </linearGradient>
              <linearGradient id="edgeGradImport" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}>
                <stop offset="0%" stopColor="#4ec9b0" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#4ec9b0" stopOpacity="0.3" />
              </linearGradient>
              <linearGradient id="edgeGradImportedBy" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}>
                <stop offset="0%" stopColor="#60a5fa" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#60a5fa" stopOpacity="0.3" />
              </linearGradient>
              <linearGradient id="edgeGradCycle" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}>
                <stop offset="0%" stopColor="#fb7185" stopOpacity="0.95" />
                <stop offset="100%" stopColor="#f97316" stopOpacity="0.5" />
              </linearGradient>
              {/* 流动粒子动画 */}
              <circle id="particle" r="2" fill="#00d4ff" filter="url(#glow)" />
            </defs>

            {/* 层级标签 */}
            {layers.map((layer, i) => {
              const firstNode = positions[layer[0]];
              if (!firstNode) return null;
              return (
                <text
                  key={`layer-${i}`}
                  x={14}
                  y={firstNode.y + firstNode.h / 2 + 4}
                  className="fog-layer-label"
                  fill="rgba(255,255,255,0.15)"
                  fontSize="11"
                >
                  L{layers.length - i}
                </text>
              );
            })}

            {/* 连线 */}
            {edges.map(({ from, to }) => {
              const p1 = positions[from];
              const p2 = positions[to];
              if (!p1 || !p2) return null;

              const key = `${from}->${to}`;
              const isHl = highlighted.edges.has(key);
              const isFromHovered = focusFile === from;
              const isToHovered = focusFile === to;
              const isCycle = cyclicEdges.has(key);
              const dimmed = focusFile && !isHl;

              // 连线路径
              const x1 = p1.cx, y1bot = p1.y + p1.h;
              const x2 = p2.cx, y2top = p2.y, y2bot = p2.y + p2.h;

              let path;
              if (Math.abs(p1.y - p2.y) < 10) {
                // 同层 弧线从底部绕
                const arcDrop = 50 + Math.abs(x2 - x1) * 0.15;
                path = `M ${x1} ${y1bot} C ${x1} ${y1bot + arcDrop}, ${x2} ${y2bot + arcDrop}, ${x2} ${y2bot}`;
              } else if (y2top <= y1bot) {
                // 反向 侧面
                const side = x1 < x2 ? -1 : 1;
                path = `M ${x1} ${p1.y} C ${x1 + side * 40} ${p1.y - 40}, ${x2 + side * 40} ${y2bot + 40}, ${x2} ${y2bot}`;
              } else {
                // 正常贝塞
                const midY = (y1bot + y2top) / 2;
                path = `M ${x1} ${y1bot} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2top}`;
              }

              let gradId = isCycle ? 'edgeGradCycle' : 'edgeGrad';
              if (isHl && isFromHovered) gradId = 'edgeGradImport';
              else if (isHl && isToHovered) gradId = 'edgeGradImportedBy';
              else if (isHl) gradId = 'edgeGradHighlight';

              return (
                <g key={key}>
                  <path
                    d={path}
                    fill="none"
                    stroke={`url(#${gradId})`}
                    strokeWidth={isHl ? 2.5 : 1}
                    opacity={dimmed ? 0.08 : 1}
                    className={isHl ? 'fog-edge-hl' : ''}
                  />
                  {/* 流动粒子 */}
                  {isHl && (
                    <circle r="3" fill={isFromHovered ? '#4ec9b0' : '#60a5fa'} filter="url(#glow)">
                      <animateMotion dur="1.5s" repeatCount="indefinite" path={path} />
                    </circle>
                  )}
                  {/* 箭头 */}
                  {!dimmed && (() => {
                    let ax, ay;
                    if (Math.abs(p1.y - p2.y) < 10) {
                      ax = x2; ay = y2bot;
                    } else if (y2top <= y1bot) {
                      ax = x2; ay = y2bot;
                    } else {
                      ax = x2; ay = y2top;
                    }
                    return (
                      <polygon
                        points={`${ax - 4},${ay - 4} ${ax},${ay} ${ax + 4},${ay - 4}`}
                        fill={isHl ? (isFromHovered ? '#4ec9b0' : '#60a5fa') : 'rgba(102,126,234,0.3)'}
                        opacity={isHl ? 1 : 0.5}
                      />
                    );
                  })()}
                </g>
              );
            })}

            {/* 节点 */}
            {displayFiles.map(file => {
              const pos = positions[file];
              if (!pos) return null;

              const isHovered = hoveredFile === file;
              const isSelected = selectedFile === file;
              const isHl = highlighted.nodes.has(file);
              const dimmed = focusFile && !isHl;
              const core = isCore(file);
              const cyclic = cyclicFiles.has(file);
              const fileName = file.split('/').pop();
              const depCount = (normalizedDeps[file] || []).length;
              const byCount = (revDeps[file] || []).length;

              let nodeClass = 'fog-node';
              if (isHovered) nodeClass += ' hovered';
              else if (isHl && focusFile && (normalizedDeps[focusFile] || []).includes(file)) nodeClass += ' is-import';
              else if (isHl && focusFile && (revDeps[focusFile] || []).includes(file)) nodeClass += ' is-imported-by';
              if (core) nodeClass += ' core';
              if (cyclic) nodeClass += ' cyclic';
              if (isSelected) nodeClass += ' selected';
              if (query.trim() && searchMatchSet.has(file)) nodeClass += ' search-match';
              if (dimmed) nodeClass += ' dimmed';

              return (
                <g
                  key={file}
                  className={nodeClass}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  role="button"
                  tabIndex={0}
                  aria-label={`文件节点 ${file}`}
                  onMouseEnter={(e) => handleNodeHover(file, e)}
                  onMouseLeave={handleNodeLeave}
                  onClick={() => {
                    setSelectedFile((current) => current === file ? null : file);
                    setDetailsCollapsed(false);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      setSelectedFile((current) => current === file ? null : file);
                      setDetailsCollapsed(false);
                    }
                  }}
                  onDoubleClick={() => onFileClick?.(file)}
                  style={{ cursor: 'pointer' }}
                >
                  {/* 发光背景 */}
                  {(isHovered || isSelected || core) && (
                    <rect
                      x={-3} y={-3}
                      width={pos.w + 6} height={pos.h + 6}
                      rx={12} ry={12}
                      fill="none"
                      stroke={(isHovered || isSelected) ? '#00d4ff' : (core ? '#fbbf24' : '#667eea')}
                      strokeWidth={1.5}
                      opacity={0.4}
                      filter="url(#glowStrong)"
                    />
                  )}
                  {/* 节点背景 */}
                  <rect
                    width={pos.w} height={pos.h}
                    rx={10} ry={10}
                    className="fog-node-bg"
                  />
                  {/* 文件*/}
                  <text
                    x={pos.w / 2} y={pos.h / 2 - 2}
                    textAnchor="middle"
                    dominantBaseline="middle"
                    className="fog-node-text"
                    fontSize="11"
                  >
                    {fileName.length > 19 ? fileName.slice(0, 18) + '…' : fileName}
                  </text>
                  {/* 依赖数量小标签 */}
                  {(depCount > 0 || byCount > 0) && (
                    <text
                      x={pos.w / 2} y={pos.h / 2 + 12}
                      textAnchor="middle"
                      className="fog-node-meta"
                      fontSize="9"
                    >
                      {getLanguage(file)} · →{depCount} ←{byCount}
                    </text>
                  )}
                  {/* 核心文件星标 */}
                  {core && (
                    <text x={pos.w - 14} y={12} fontSize="10" fill="#fbbf24">⭐</text>
                  )}
                  {cyclic && <text x={10} y={13} fontSize="10" fill="#fb7185">↻</text>}
                </g>
              );
            })}
          </g>
        </svg>

        {/* Tooltip */}
        {tooltip && (
          <div
            className="fog-tooltip"
            style={{
              left: tooltip.x,
              top: tooltip.y,
              transform: 'translate(-50%, -100%)',
            }}
          >
            <div className="fog-tooltip-filename">{tooltip.file.split('/').pop()}</div>
            <div className="fog-tooltip-path">{tooltip.file}</div>
            {descMap[tooltip.file] && (
              <div className="fog-tooltip-desc">{descMap[tooltip.file]}</div>
            )}
            <div className="fog-tooltip-deps">
              {(normalizedDeps[tooltip.file] || []).length > 0 && (
                <span className="fog-tooltip-dep-tag import">
                  {t('importsFiles', { count: (normalizedDeps[tooltip.file]).length })}
                </span>
              )}
              {(revDeps[tooltip.file] || []).length > 0 && (
                <span className="fog-tooltip-dep-tag by">
                  {t('filesImport', { count: revDeps[tooltip.file].length })}
                </span>
              )}
            </div>
            {(externalDependencies[tooltip.file] || []).length > 0 && <div className="fog-tooltip-list">{t('externalPackages')}: {externalDependencies[tooltip.file].join(', ')}</div>}
            {(unresolvedImports[tooltip.file] || []).length > 0 && <div className="fog-tooltip-list warning">{t('unresolved')}{unresolvedImports[tooltip.file].join(', ')}</div>}
            {cyclicFiles.has(tooltip.file) && <div className="fog-tooltip-cycle">{t('cycleDetected')}</div>}
            {isCore(tooltip.file) && <div className="fog-tooltip-core">{t('coreFile')}</div>}
            <div className="fog-tooltip-help">{t('nodeHelp')}</div>
          </div>
        )}
        </div>

        {!detailsCollapsed && (
          <div className="fog-detail-resizer" {...separatorProps} aria-label={t('resizeDetails')} title={t('resizeDetails')} />
        )}
        {detailsCollapsed ? (
          <aside className="fog-detail-panel collapsed">
            <button type="button" className="fog-detail-expand" onClick={() => setDetailsCollapsed(false)} title={t('expandDetails')}>
              <ChevronDown size={16} />
              <span>{t('fileDetails')}</span>
            </button>
          </aside>
        ) : <aside className={`fog-detail-panel ${selectedFile ? 'has-selection' : ''}`}>
          {selectedFile ? (
            <>
              <div className="fog-detail-heading">
                <div>
                  <span>{getLanguage(selectedFile)}</span>
                  <h4>{selectedFile.split('/').pop()}</h4>
                </div>
                <div className="fog-detail-heading-actions">
                  <button type="button" onClick={() => setDetailsCollapsed(true)} title={t('collapseDetails')}><ChevronRight size={15} /></button>
                  <button type="button" onClick={() => setSelectedFile(null)} title={t('clearSelection')}><X size={15} /></button>
                </div>
              </div>
              <code className="fog-detail-path">{selectedFile}</code>

              <section className="fog-detail-section fog-ai-analysis">
                <h5>{t('aiFileRole')}</h5>
                <AIAnalysisControls
                  catalog={modelCatalog}
                  model={analysisModel}
                  onModelChange={setAnalysisModel}
                  history={selectedHistory}
                  selectedHistoryId={selectedHistoryId}
                  onHistoryChange={(recordId) => setHistorySelection((current) => ({
                    ...current,
                    [selectedFile]: recordId,
                  }))}
                  onAnalyze={explainSelectedFile}
                  analyzing={selectedAnalysisLoading}
                  error={selectedAnalysisError}
                />
                {selectedAnalysis ? (
                  <>
                    <span className="fog-ai-role">{selectedAnalysis.role || t('projectModule')}</span>
                    <p>{selectedAnalysis.summary || selectedAnalysis.desc}</p>
                    {(selectedAnalysis.inputs || []).length > 0 && (
                      <div className="fog-ai-flow"><strong>{t('inputsUpstream')}</strong><span>{selectedAnalysis.inputs.join(' · ')}</span></div>
                    )}
                    {(selectedAnalysis.outputs || []).length > 0 && (
                      <div className="fog-ai-flow"><strong>{t('outputsCapability')}</strong><span>{selectedAnalysis.outputs.join(' · ')}</span></div>
                    )}
                    {selectedAnalysis.evidence && <p className="fog-ai-evidence">{t('evidenceLabel')}{selectedAnalysis.evidence}</p>}
                  </>
                ) : aiDescriptionStatus === 'loading' ? (
                  <p className="fog-ai-pending"><Loader size={14} className="fog-spin" /> {t('aiReadingProject')}</p>
                ) : aiDescriptionStatus === 'error' ? (
                  <p className="fog-ai-error">{t('aiMapFailed')}: {aiDescriptionError || t('aiCheckSettings')}</p>
                ) : (
                  <p className="fog-detail-empty">{t('aiWaiting')}</p>
                )}
              </section>

              <section className="fog-detail-section">
                <h5>{t('codeStructure')} <span>{t('staticExtract')}</span></h5>
                {(selectedInfo?.mainSymbols || []).length ? (
                  <div className="fog-symbol-list">
                    {(selectedInfo.mainSymbols || []).map((symbol) => <code key={symbol}>{symbol}</code>)}
                  </div>
                ) : <p className="fog-detail-empty">{t('noSymbols')}</p>}
                {(selectedInfo?.classes || []).length > 0 && <p className="fog-detail-meta">{t('classesInterfaces')}{selectedInfo.classes.join(' · ')}</p>}
                {(selectedInfo?.functions || []).length > 0 && <p className="fog-detail-meta">{t('functionsLabel')}{selectedInfo.functions.join(' · ')}</p>}
              </section>

              <RelationList
                title={t('directUpstream')}
                files={revDeps[selectedFile] || []}
                tone="upstream"
                onSelect={setSelectedFile}
              />
              <RelationList
                title={t('directDownstream')}
                files={normalizedDeps[selectedFile] || []}
                tone="downstream"
                onSelect={setSelectedFile}
              />

              {(externalDependencies[selectedFile] || []).length > 0 && (
                <section className="fog-detail-section">
                  <h5>{t('externalPackages')}</h5>
                  <div className="fog-symbol-list muted">{externalDependencies[selectedFile].map((item) => <code key={item}>{item}</code>)}</div>
                </section>
              )}
              {(unresolvedImports[selectedFile] || []).length > 0 && (
                <section className="fog-detail-section warning">
                  <h5>{t('unresolvedReferences')}</h5>
                  <p>{unresolvedImports[selectedFile].join('、')}</p>
                </section>
              )}

              <button className="fog-open-file" type="button" onClick={() => onFileClick?.(selectedFile)}>{t('openSource')}</button>
            </>
          ) : (
            <>
              <div className="fog-detail-heading fog-detail-heading-empty">
                <span>{t('fileDetails')}</span>
                <div className="fog-detail-heading-actions">
                  <button type="button" onClick={() => setDetailsCollapsed(true)} title={t('collapseDetails')}><ChevronRight size={15} /></button>
                </div>
              </div>
              <div className="fog-detail-placeholder">
                <NetworkIcon />
                <strong>{t('selectFileNode')}</strong>
                <p>{t('selectFileHint')}</p>
              </div>
            </>
          )}
        </aside>}
      </div>

      {/* 孤立文件（无依赖关系）折叠面板 */}
      {orphanFiles.length > 0 && (
        <div className="fog-orphans">
          <div className="fog-orphans-header" onClick={() => setShowOrphans(v => !v)}>
            <span className="fog-orphans-toggle">
              {showOrphans ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </span>
            <File size={12} />
            <span className="fog-orphans-title">{t('noDependencyFiles')}</span>
            <span className="fog-orphans-count">{orphanFiles.length}</span>
          </div>
          {showOrphans && (
            <div className="fog-orphans-list">
              {orphanFiles.map(file => {
                const fileName = file.split('/').pop();
                const core = isCore(file);
                const desc = descMap[file];
                return (
                  <span
                    key={file}
                    className={`fog-orphan-tag ${core ? 'core' : ''}`}
                    title={desc ? `${file}\n${desc}` : file}
                    onClick={() => onFileClick?.(file)}
                  >
                    {core && <span className="fog-orphan-star">⭐</span>}
                    {fileName}
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function RelationList({ title, files, tone, onSelect }) {
  const { t } = useI18n();
  return (
    <section className="fog-detail-section">
      <h5>{title} <span>{files.length}</span></h5>
      {files.length ? (
        <div className={`fog-relation-list ${tone}`}>
          {files.map((file) => (
            <button key={file} type="button" title={file} onClick={() => onSelect(file)}>
              <span>{file.split('/').pop()}</span><small>{file}</small>
            </button>
          ))}
        </div>
      ) : <p className="fog-detail-empty">{t('noDirectRelations')}</p>}
    </section>
  );
}

function NetworkIcon() {
  return (
    <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
      <circle cx="12" cy="5" r="3"/><circle cx="5" cy="19" r="3"/><circle cx="19" cy="19" r="3"/>
      <line x1="12" y1="8" x2="5" y2="16"/><line x1="12" y1="8" x2="19" y2="16"/>
    </svg>
  );
}
