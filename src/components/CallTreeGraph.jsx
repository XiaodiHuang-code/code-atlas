import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown, ChevronRight, Database, FileCode2, GitBranch, Network, RotateCcw, X,
} from 'lucide-react';
import { buildCallGraph, normalizeCallGraphData, selectCallGraphScope } from '../lib/callGraph';
import { buildDataFlowGraph } from '../lib/dataFlowGraph';
import { isCurrentSymbolAnalysis } from '../lib/symbolAnalysis';
import { useI18n } from '../i18n';
import { getFunctionOverview } from '../api';
import GraphSearchBox from './GraphSearchBox';
import AIAnalysisControls from './AIAnalysisControls';
import { rankGraphItems, searchText } from '../lib/graphSearch';
import { createAnalysisRecord, normalizeAnalysisHistory } from '../lib/analysisHistory';
import { useAIModelCatalog } from '../hooks/useAIModelCatalog';
import { useResizableDetailPanel } from '../hooks/useResizableDetailPanel';

const CALL_RELATION_KINDS = new Set(['calls', 'constructs']);
const MAX_PROJECT_NODES = 260;
const MAX_FILE_NODES = 320;

function kindLabel(t, kind) {
  if (kind === 'class') return t('symbolClass');
  if (kind === 'method') return t('symbolMethod');
  return t('symbolFunction');
}

function folderOf(file) {
  return file.includes('/') ? file.split('/')[0] : '(root)';
}

function uniqueNodes(nodes) {
  const seen = new Set();
  return nodes.filter((node) => {
    if (!node || seen.has(node.id)) return false;
    seen.add(node.id);
    return true;
  });
}

export default function CallTreeGraph({
  data,
  codeFiles = [],
  repoName,
  scope = { type: 'project', filePath: null },
  onLoadSource,
  onSaveNodeAnalysis,
  onClose,
  onFileClick,
}) {
  const { t } = useI18n();
  const [hoveredId, setHoveredId] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [flowView, setFlowView] = useState('calls');
  const [traceMode, setTraceMode] = useState('transitive');
  const [includeProjectContext, setIncludeProjectContext] = useState(false);
  const [query, setQuery] = useState('');
  const [folderFilter, setFolderFilter] = useState('all');
  const [kindFilter, setKindFilter] = useState('all');
  const [showOrphans, setShowOrphans] = useState(false);
  const [detailsCollapsed, setDetailsCollapsed] = useState(false);
  const [analysisModel, setAnalysisModel] = useState('');
  const [historySelection, setHistorySelection] = useState({});
  const [tooltip, setTooltip] = useState(null);
  const [loadingNodeIds, setLoadingNodeIds] = useState({});
  const [analysisErrors, setAnalysisErrors] = useState({});
  const [containerWidth, setContainerWidth] = useState(900);
  const [viewportHeight, setViewportHeight] = useState(450);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [zoom, setZoom] = useState(1);
  const [dragging, setDragging] = useState(false);
  const containerRef = useRef(null);
  const modelCatalog = useAIModelCatalog(true);
  const { width: detailWidth, separatorProps } = useResizableDetailPanel({
    containerRef,
    onCollapse: () => setDetailsCollapsed(true),
  });
  const canvasRef = useRef(null);
  const svgRef = useRef(null);
  const panRef = useRef(pan);
  const zoomRef = useRef(zoom);
  const dragStart = useRef({ svgX: 0, svgY: 0, panX: 0, panY: 0, pointerId: null });
  const centeredContextKeyRef = useRef('');
  const filePath = scope.type === 'file' ? scope.filePath : null;

  useEffect(() => {
    if (!analysisModel && modelCatalog.defaultModel) {
      setAnalysisModel(modelCatalog.defaultModel);
    }
  }, [analysisModel, modelCatalog.defaultModel]);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);

  const projectModel = useMemo(() => normalizeCallGraphData(data), [data]);
  const scopeModel = useMemo(() => selectCallGraphScope(data, {
    filePath,
    includeProjectContext: Boolean(filePath && includeProjectContext),
  }), [data, filePath, includeProjectContext]);

  const projectNodeMap = useMemo(
    () => Object.fromEntries(projectModel.nodes.map((node) => [node.id, node])),
    [projectModel.nodes],
  );

  const scopeNodeMap = useMemo(
    () => Object.fromEntries(scopeModel.nodes.map((node) => [node.id, node])),
    [scopeModel.nodes],
  );

  const adjacency = useMemo(() => {
    const downSets = Object.fromEntries(scopeModel.nodes.map((node) => [node.id, new Set()]));
    const upSets = Object.fromEntries(scopeModel.nodes.map((node) => [node.id, new Set()]));
    for (const edge of scopeModel.edges) {
      downSets[edge.from]?.add(edge.to);
      upSets[edge.to]?.add(edge.from);
    }
    return {
      down: Object.fromEntries(Object.entries(downSets).map(([id, values]) => [id, [...values]])),
      up: Object.fromEntries(Object.entries(upSets).map(([id, values]) => [id, [...values]])),
    };
  }, [scopeModel]);

  const connectedIds = useMemo(() => {
    const ids = new Set();
    for (const edge of scopeModel.edges) {
      ids.add(edge.from);
      ids.add(edge.to);
    }
    return ids;
  }, [scopeModel.edges]);

  const folders = useMemo(
    () => [...new Set(scopeModel.nodes.map((node) => folderOf(node.file)))].sort(),
    [scopeModel.nodes],
  );
  const kinds = useMemo(
    () => ['class', 'function', 'method'].filter((kind) => scopeModel.nodes.some((node) => node.kind === kind)),
    [scopeModel.nodes],
  );

  const searchItems = useMemo(() => scopeModel.nodes.map((node) => {
    const analysis = data?.functionAnalyses?.[node.id] || {};
    return {
      id: node.id,
      title: node.label || node.name,
      path: node.file,
      subtitle: `${node.file}${node.line ? `:${node.line}` : ''}`,
      kind: node.kind,
      meta: kindLabel(t, node.kind),
      searchText: searchText(
        node.name, node.label, node.className, node.params, node.calls, node.bases,
        analysis,
      ),
    };
  }), [scopeModel.nodes, data?.functionAnalyses, t]);

  const filterEligibleNodes = useMemo(() => scopeModel.nodes.filter((node) => (
      (folderFilter === 'all' || folderOf(node.file) === folderFilter)
      && (kindFilter === 'all' || node.kind === kindFilter)
    )), [scopeModel.nodes, folderFilter, kindFilter]);

  const searchResults = useMemo(() => {
    const eligible = new Set(filterEligibleNodes.map((node) => node.id));
    return rankGraphItems(searchItems.filter((item) => eligible.has(item.id)), query);
  }, [searchItems, filterEligibleNodes, query]);
  const searchMatchSet = useMemo(() => new Set(searchResults.map((result) => result.id)), [searchResults]);

  const filteredNodes = useMemo(() => {
    const hasQuery = Boolean(query.trim());
    let result = hasQuery
      ? searchResults.map((item) => scopeNodeMap[item.id]).filter(Boolean)
      : filterEligibleNodes;

    // Match the dependency graph: a search result brings its direct context with it.
    if (hasQuery && result.length) {
      const expanded = new Set(result.map((node) => node.id));
      for (const node of result) {
        for (const targetId of adjacency.down[node.id] || []) expanded.add(targetId);
        for (const sourceId of adjacency.up[node.id] || []) expanded.add(sourceId);
      }
      result = scopeModel.nodes.filter((node) => expanded.has(node.id));
    }
    return result;
  }, [scopeModel.nodes, scopeNodeMap, filterEligibleNodes, query, searchResults, adjacency]);

  const hasFilter = Boolean(query.trim() || folderFilter !== 'all' || kindFilter !== 'all');
  const displayCandidates = useMemo(() => {
    const connected = filteredNodes.filter((node) => connectedIds.has(node.id));
    return hasFilter ? filteredNodes : (connected.length ? connected : filteredNodes);
  }, [filteredNodes, connectedIds, hasFilter]);
  const orphanNodes = useMemo(
    () => filteredNodes.filter((node) => !connectedIds.has(node.id)),
    [filteredNodes, connectedIds],
  );

  const graph = useMemo(() => buildCallGraph({
    symbols: displayCandidates,
    relations: scopeModel.edges,
  }, {
    focusId: selectedId,
    maxNodes: filePath ? MAX_FILE_NODES : MAX_PROJECT_NODES,
    containerWidth,
  }), [displayCandidates, scopeModel.edges, selectedId, filePath, containerWidth]);

  const renderedNodeMap = useMemo(
    () => Object.fromEntries(graph.nodes.map((node) => [node.id, node])),
    [graph.nodes],
  );
  const selected = selectedId ? scopeNodeMap[selectedId] : null;
  const dataGraph = useMemo(() => buildDataFlowGraph(selected?.dataFlow, {
    containerWidth,
  }), [selected?.dataFlow, containerWidth]);

  useEffect(() => {
    if (selectedId && !scopeNodeMap[selectedId]) setSelectedId(null);
  }, [scopeNodeMap, selectedId]);

  const directIncoming = useMemo(() => selected ? uniqueNodes(
    scopeModel.edges
      .filter((edge) => edge.to === selected.id && CALL_RELATION_KINDS.has(edge.kind || 'calls'))
      .map((edge) => scopeNodeMap[edge.from]),
  ) : [], [selected, scopeModel.edges, scopeNodeMap]);
  const directOutgoing = useMemo(() => selected ? uniqueNodes(
    scopeModel.edges
      .filter((edge) => edge.from === selected.id && CALL_RELATION_KINDS.has(edge.kind || 'calls'))
      .map((edge) => scopeNodeMap[edge.to]),
  ) : [], [selected, scopeModel.edges, scopeNodeMap]);
  const members = useMemo(() => selected?.kind === 'class' ? uniqueNodes(
    scopeModel.edges
      .filter((edge) => edge.from === selected.id && edge.kind === 'contains')
      .map((edge) => scopeNodeMap[edge.to]),
  ) : [], [selected, scopeModel.edges, scopeNodeMap]);

  const projectMembers = useMemo(() => selected?.kind === 'class' ? uniqueNodes(
    projectModel.edges
      .filter((edge) => edge.from === selected.id && edge.kind === 'contains')
      .map((edge) => projectNodeMap[edge.to]),
  ) : [], [selected, projectModel.edges, projectNodeMap]);

  const analysisContext = useMemo(() => {
    if (!selected) return { upstream: [], downstream: [], structuralRelations: [], projectContext: {} };
    const memberIds = new Set(projectMembers.map((node) => node.id));
    const relevantEdges = projectModel.edges.filter((edge) => (
      edge.from === selected.id
      || edge.to === selected.id
      || (selected.kind === 'class' && CALL_RELATION_KINDS.has(edge.kind) && (memberIds.has(edge.from) || memberIds.has(edge.to)))
    ));
    const seen = new Set();
    const structuralRelations = relevantEdges.filter((edge) => {
      const key = edge.id || `${edge.kind}:${edge.from}->${edge.to}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }).map((edge) => {
      const fromMember = memberIds.has(edge.from);
      const toMember = memberIds.has(edge.to);
      let direction = 'downstream';
      if (edge.kind === 'contains' && edge.from === selected.id) direction = 'internal';
      else if (edge.to === selected.id) direction = 'upstream';
      else if (fromMember && toMember) direction = 'internal';
      else if (toMember && !fromMember) direction = 'upstream';
      const otherId = direction === 'upstream' ? edge.from : edge.to;
      const other = projectNodeMap[otherId];
      const viaId = edge.from === selected.id || edge.to === selected.id
        ? null
        : fromMember ? edge.from : toMember ? edge.to : null;
      const via = viaId ? projectNodeMap[viaId] : null;
      return {
        symbol: other?.label || other?.name || edge.raw || otherId,
        kind: other?.kind || '',
        file: other?.file || '',
        relation: edge.kind || 'calls',
        direction,
        via: via?.label || via?.name || '',
      };
    });

    const relationPayload = (direction) => structuralRelations
      .filter((relation) => relation.direction === direction)
      .slice(0, 20)
      .map((relation) => ({
        symbol: relation.symbol,
        kind: relation.kind,
        file: relation.file,
        relation: relation.relation,
        via: relation.via,
      }));

    const allDown = Object.fromEntries(projectModel.nodes.map((node) => [node.id, []]));
    const allUp = Object.fromEntries(projectModel.nodes.map((node) => [node.id, []]));
    for (const edge of projectModel.edges) {
      allDown[edge.from]?.push(edge.to);
      allUp[edge.to]?.push(edge.from);
    }
    const transitiveCount = (links) => {
      const starts = [selected.id, ...memberIds];
      const visited = new Set(starts);
      const queue = [...starts];
      while (queue.length) {
        const current = queue.shift();
        for (const next of links[current] || []) {
          if (visited.has(next)) continue;
          visited.add(next);
          queue.push(next);
        }
      }
      return Math.max(0, visited.size - starts.length);
    };
    const projectContext = {
      files: new Set(projectModel.nodes.map((node) => node.file)).size,
      symbols: projectModel.nodes.length,
      classes: projectModel.nodes.filter((node) => node.kind === 'class').length,
      functions: projectModel.nodes.filter((node) => node.kind === 'function').length,
      methods: projectModel.nodes.filter((node) => node.kind === 'method').length,
      relations: projectModel.edges.length,
      directUpstream: structuralRelations.filter((relation) => relation.direction === 'upstream').length,
      directDownstream: structuralRelations.filter((relation) => relation.direction === 'downstream').length,
      internalRelations: structuralRelations.filter((relation) => relation.direction === 'internal').length,
      transitiveUpstream: transitiveCount(allUp),
      transitiveDownstream: transitiveCount(allDown),
      sameFileSymbols: projectModel.nodes
        .filter((node) => node.file === selected.file && node.id !== selected.id)
        .map((node) => node.label)
        .slice(0, 20),
    };
    return {
      upstream: relationPayload('upstream'),
      downstream: relationPayload('downstream'),
      structuralRelations: structuralRelations.slice(0, 30),
      projectContext,
    };
  }, [selected, projectMembers, projectModel, projectNodeMap]);

  const scopeStats = useMemo(() => ({
    classes: scopeModel.nodes.filter((node) => node.kind === 'class').length,
    functions: scopeModel.nodes.filter((node) => node.kind !== 'class').length,
    calls: scopeModel.edges.filter((edge) => CALL_RELATION_KINDS.has(edge.kind || 'calls')).length,
    files: new Set(scopeModel.nodes.map((node) => node.file)).size,
  }), [scopeModel]);

  const focusId = hoveredId || selectedId;
  const highlighted = useMemo(() => {
    if (!focusId) return { nodes: new Set(), edges: new Set() };
    const nodes = new Set([focusId]);
    const edgeKeys = new Set();
    const walk = (start, links, reverse = false) => {
      const queue = [start];
      const visited = new Set([start]);
      while (queue.length) {
        const current = queue.shift();
        for (const next of links[current] || []) {
          nodes.add(next);
          edgeKeys.add(reverse ? `${next}->${current}` : `${current}->${next}`);
          if (traceMode === 'transitive' && !visited.has(next)) {
            visited.add(next);
            queue.push(next);
          }
        }
      }
    };
    walk(focusId, adjacency.down, false);
    walk(focusId, adjacency.up, true);
    return { nodes, edges: edgeKeys };
  }, [focusId, traceMode, adjacency]);

  const storedSelectedAnalysis = selected ? data?.functionAnalyses?.[selected.id] : null;
  const selectedHistory = useMemo(() => selected ? normalizeAnalysisHistory(
    data?.functionAnalysisHistories?.[selected.id],
    storedSelectedAnalysis,
    storedSelectedAnalysis ? {
      id: `legacy:${selected.id}:${storedSelectedAnalysis.analysisModel || 'default'}:${storedSelectedAnalysis.generatedAt || 'legacy'}`,
      provider: storedSelectedAnalysis.analysisProvider || 'unknown',
      model: storedSelectedAnalysis.analysisModel || 'default',
      createdAt: storedSelectedAnalysis.generatedAt || '',
      legacy: true,
    } : {},
  ).filter((record) => isCurrentSymbolAnalysis(record.analysis, selected)) : [], [
    selected, data?.functionAnalysisHistories, storedSelectedAnalysis,
  ]);
  const selectedHistoryId = selected
    ? historySelection[selected.id] || selectedHistory[0]?.id || ''
    : '';
  const selectedRecord = selectedHistory.find((record) => record.id === selectedHistoryId)
    || selectedHistory[0];
  const selectedAnalysis = selectedRecord?.analysis || null;
  const selectedAnalysisStale = Boolean(storedSelectedAnalysis && !selectedHistory.length);
  const selectedLoading = Boolean(selected && loadingNodeIds[selected.id]);
  const selectedError = selected ? analysisErrors[selected.id] : '';

  const explainSelected = async () => {
    if (!selected || loadingNodeIds[selected.id]) return;
    setLoadingNodeIds((current) => ({ ...current, [selected.id]: true }));
    setAnalysisErrors((current) => ({ ...current, [selected.id]: '' }));
    try {
      let content = codeFiles.find((file) => file.path === selected.file)?.content;
      if (!content && onLoadSource) content = await onLoadSource(selected.file);
      if (!content) throw new Error(t('functionSourceMissing'));
      const analysis = await getFunctionOverview({
        repoName,
        filePath: selected.file,
        content,
        symbolName: selected.name,
        symbolKind: selected.kind,
        className: selected.className,
        params: selected.params,
        calls: selected.calls?.length ? selected.calls : analysisContext.downstream.map((node) => node.symbol),
        upstream: analysisContext.upstream,
        downstream: analysisContext.downstream,
        members: projectMembers.map((node) => ({
          symbol: node.label, kind: node.kind, params: node.params || [], calls: node.calls || [],
        })),
        bases: selected.bases || [],
        structuralRelations: analysisContext.structuralRelations,
        projectContext: analysisContext.projectContext,
        startLine: selected.line,
        endLine: selected.endLine,
        modelOverride: analysisModel || undefined,
        force: true,
      });
      const record = createAnalysisRecord(analysis, {
        provider: analysis.analysisProvider || modelCatalog.provider,
        model: analysis.analysisModel || analysisModel || modelCatalog.defaultModel || 'default',
        createdAt: analysis.generatedAt,
        cached: analysis.cached,
      });
      onSaveNodeAnalysis?.(selected.id, record);
      setHistorySelection((current) => ({ ...current, [selected.id]: record.id }));
    } catch (error) {
      setAnalysisErrors((current) => ({
        ...current,
        [selected.id]: error.message || t('functionAnalysisFailed'),
      }));
    } finally {
      setLoadingNodeIds((current) => ({ ...current, [selected.id]: false }));
    }
  };

  const updateViewport = useCallback((nextPan, nextZoom) => {
    panRef.current = nextPan;
    zoomRef.current = nextZoom;
    setPan(nextPan);
    setZoom(nextZoom);
  }, []);

  const resetViewport = useCallback(() => {
    updateViewport({ x: 0, y: 0 }, 1);
  }, [updateViewport]);

  const toggleProjectContext = useCallback(() => {
    setIncludeProjectContext((value) => !value);
    setSelectedId(null);
    setHoveredId(null);
    setFolderFilter('all');
    setDetailsCollapsed(false);
    resetViewport();
  }, [resetViewport]);

  useEffect(() => {
    const key = `${filePath || 'project'}:${includeProjectContext ? 'context' : 'local'}`;
    if (!filePath || !includeProjectContext) {
      centeredContextKeyRef.current = key;
      return;
    }
    if (centeredContextKeyRef.current === key) return;
    const localNodes = graph.nodes.filter((node) => node.file === filePath);
    if (!localNodes.length) return;
    const minX = Math.min(...localNodes.map((node) => node.x));
    const maxX = Math.max(...localNodes.map((node) => node.x + node.width));
    const centerX = (minX + maxX) / 2;
    const canvasWidth = canvasRef.current?.clientWidth || containerWidth;
    centeredContextKeyRef.current = key;
    updateViewport({ x: canvasWidth / 2 - centerX, y: 0 }, 1);
  }, [filePath, includeProjectContext, graph.nodes, containerWidth, updateViewport]);

  const handleSearchSelect = useCallback((result) => {
    setSelectedId(result.id);
    setDetailsCollapsed(false);
    resetViewport();
  }, [resetViewport]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const canvasObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        setContainerWidth(entry.contentRect.width);
        setViewportHeight(Math.max(450, entry.contentRect.height));
      }
    });
    canvasObserver.observe(canvas);
    return () => canvasObserver.disconnect();
  }, []);

  const clientToSvgPoint = useCallback((clientX, clientY) => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM?.();
    if (!svg || !matrix) return null;
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    return point.matrixTransform(matrix.inverse());
  }, []);

  const handlePointerDown = useCallback((event) => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (event.target.closest?.('.fog-node')) return;
    const point = clientToSvgPoint(event.clientX, event.clientY);
    if (!point) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDragging(true);
    dragStart.current = {
      svgX: point.x,
      svgY: point.y,
      panX: panRef.current.x,
      panY: panRef.current.y,
      pointerId: event.pointerId,
    };
  }, [clientToSvgPoint]);

  const handlePointerMove = useCallback((event) => {
    if (!dragging || dragStart.current.pointerId !== event.pointerId) return;
    const point = clientToSvgPoint(event.clientX, event.clientY);
    if (!point) return;
    updateViewport({
      x: dragStart.current.panX + point.x - dragStart.current.svgX,
      y: dragStart.current.panY + point.y - dragStart.current.svgY,
    }, zoomRef.current);
  }, [clientToSvgPoint, dragging, updateViewport]);

  const handlePointerUp = useCallback((event) => {
    if (dragStart.current.pointerId !== event.pointerId) return;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    dragStart.current.pointerId = null;
    setDragging(false);
  }, []);

  const handleLostPointerCapture = useCallback((event) => {
    if (dragStart.current.pointerId !== event.pointerId) return;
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

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return undefined;
    const handler = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const cursor = clientToSvgPoint(event.clientX, event.clientY);
      if (!cursor) return;
      const oldZoom = zoomRef.current;
      const nextZoom = Math.max(0.3, Math.min(2.5, oldZoom * (event.deltaY > 0 ? 0.92 : 1.08)));
      if (nextZoom === oldZoom) return;
      const oldPan = panRef.current;
      const graphX = (cursor.x - oldPan.x) / oldZoom;
      const graphY = (cursor.y - oldPan.y) / oldZoom;
      updateViewport({
        x: cursor.x - graphX * nextZoom,
        y: cursor.y - graphY * nextZoom,
      }, nextZoom);
    };
    element.addEventListener('wheel', handler, { passive: false });
    return () => element.removeEventListener('wheel', handler);
  }, [clientToSvgPoint, updateViewport]);

  const handleNodeHover = useCallback((nodeId, event) => {
    setHoveredId(nodeId);
    const rect = containerRef.current?.getBoundingClientRect();
    if (rect) {
      setTooltip({ nodeId, x: event.clientX - rect.left, y: event.clientY - rect.top - 10 });
    }
  }, []);

  const handleNodeLeave = useCallback(() => {
    setHoveredId(null);
    setTooltip(null);
  }, []);

  const scopeTitle = filePath
    ? t(includeProjectContext ? 'fileCallGraphContextTitle' : 'fileCallGraphTitle')
    : t('projectCallGraphTitle');
  const scopeSubtitle = filePath
    ? t(includeProjectContext ? 'fileCallGraphContextSubtitle' : 'fileCallGraphSubtitle', { file: filePath })
    : t('projectCallGraphSubtitle', { files: scopeStats.files || data?.stats?.files || 0 });
  const svgHeight = Math.max(450, graph.height || 450);
  const layerRows = [...new Set(graph.nodes.map((node) => node.layerIndex))]
    .sort((a, b) => a - b)
    .map((layerIndex) => graph.nodes.find((node) => node.layerIndex === layerIndex))
    .filter(Boolean);
  const tooltipNode = tooltip ? scopeNodeMap[tooltip.nodeId] : null;

  return (
    <div className="file-overview-graph call-flow-graph maximized" ref={containerRef}>
      <div className="fog-header">
        <h3 title={scopeSubtitle}><GraphIcon />{scopeTitle}</h3>
        <div className="fog-header-actions">
          <span className="fog-file-count">
            {t('classesCount', { count: scopeStats.classes })} · {t('functionsCount', { count: scopeStats.functions })} · {t('relationsCount', { count: scopeStats.calls })}
          </span>
          <span className="fog-legend">
            <span className="fog-legend-item"><span className="fog-legend-dot core" />{t('symbolClass')}</span>
            <span className="fog-legend-item"><span className="fog-legend-dot import" />{t('callees')}</span>
            <span className="fog-legend-item"><span className="fog-legend-dot imported-by" />{t('callers')}</span>
          </span>
          <button type="button" className="fog-maximize-btn" onClick={resetViewport} title={t('resetView')}><RotateCcw size={14} /></button>
          <button type="button" className="fog-maximize-btn" onClick={onClose} title={t('closeGraph')}><X size={14} /></button>
        </div>
      </div>

      <div className="fog-toolbar">
        <div className="call-flow-view-toggle" aria-label={t('flowViewMode')}>
          <button type="button" className={flowView === 'calls' ? 'active' : ''} onClick={() => setFlowView('calls')}>
            <GitBranch size={13} />{t('callFlowView')}
          </button>
          <button type="button" className={flowView === 'data' ? 'active' : ''} onClick={() => setFlowView('data')}>
            <Database size={13} />{t('dataFlowView')}
          </button>
        </div>
        <GraphSearchBox
          query={query}
          onQueryChange={setQuery}
          results={searchResults}
          onSelect={handleSearchSelect}
          placeholder={t('searchSymbolsRich')}
          noResultsLabel={t('searchNoMatches')}
          resultCountLabel={t('searchResultsCount', { count: searchResults.length })}
        />
        <select value={folderFilter} onChange={(event) => setFolderFilter(event.target.value)}>
          <option value="all">{t('allFolders')}</option>
          {folders.map((folder) => <option key={folder} value={folder}>{folder}</option>)}
        </select>
        <select value={kindFilter} onChange={(event) => setKindFilter(event.target.value)}>
          <option value="all">{t('allSymbolKinds')}</option>
          {kinds.map((kind) => <option key={kind} value={kind}>{kindLabel(t, kind)}</option>)}
        </select>
        {filePath && (
          <button
            type="button"
            className={`call-project-context-toggle ${includeProjectContext ? 'active' : ''}`}
            aria-pressed={includeProjectContext}
            disabled={!scopeModel.hasProjectContext}
            title={scopeModel.hasProjectContext ? t('crossFileCallsHint') : t('noCrossFileCalls')}
            onClick={toggleProjectContext}
          >
            <GitBranch size={13} />
            <span>{t('crossFileCalls')}</span>
            {scopeModel.hasProjectContext && <b>{scopeModel.externalNodeCount}</b>}
          </button>
        )}
        <div className="fog-trace-toggle">
          <button type="button" className={traceMode === 'direct' ? 'active' : ''} onClick={() => setTraceMode('direct')}>{t('directRelations')}</button>
          <button type="button" className={traceMode === 'transitive' ? 'active' : ''} onClick={() => setTraceMode('transitive')}>{t('fullChain')}</button>
        </div>
        {selected && (
          <button type="button" className="fog-focus-pill" onClick={() => setSelectedId(null)} title={t('clearTrace')}>
            {t('traceSymbol', { symbol: selected.label })} ×
          </button>
        )}
        <span className="fog-coverage">
          {flowView === 'calls'
            ? `${t('callGraphCoverage', { shown: graph.nodes.length, total: scopeModel.nodes.length })}${graph.truncated ? t('truncated') : ''}`
            : t('dataFlowCoverage', { nodes: dataGraph.nodes.length, edges: dataGraph.edges.length })}
        </span>
        <span className="call-flow-direction">{t(flowView === 'calls' ? 'callGraphDirection' : 'dataFlowDirection')}</span>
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
          {flowView === 'data' ? (
            <DataFlowCanvas
              graph={dataGraph}
              symbol={selected}
              viewportHeight={viewportHeight}
              onOpenLine={(line) => onFileClick?.(selected.file, {
                name: selected.name,
                className: selected.className,
                kind: selected.kind,
                line,
              })}
              t={t}
            />
          ) : <>
          <svg
            ref={svgRef}
            width={graph.width || containerWidth}
            height="100%"
            viewBox={`0 0 ${graph.width || containerWidth} ${viewportHeight}`}
            className="fog-svg"
            aria-label={scopeTitle}
          >
            <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
              <defs>
                <filter id="callGlow"><feGaussianBlur stdDeviation="3" result="blur" /><feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
                <filter id="callGlowStrong"><feGaussianBlur stdDeviation="6" result="blur" /><feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge></filter>
                <linearGradient id="callEdgeGrad" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}><stop offset="0%" stopColor="#667eea" stopOpacity="0.6" /><stop offset="100%" stopColor="#667eea" stopOpacity="0.15" /></linearGradient>
                <linearGradient id="callEdgeHighlight" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}><stop offset="0%" stopColor="#00d4ff" stopOpacity="0.9" /><stop offset="100%" stopColor="#00d4ff" stopOpacity="0.4" /></linearGradient>
                <linearGradient id="callEdgeDownstream" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}><stop offset="0%" stopColor="#4ec9b0" stopOpacity="0.9" /><stop offset="100%" stopColor="#4ec9b0" stopOpacity="0.3" /></linearGradient>
                <linearGradient id="callEdgeUpstream" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="0" y2={svgHeight}><stop offset="0%" stopColor="#60a5fa" stopOpacity="0.9" /><stop offset="100%" stopColor="#60a5fa" stopOpacity="0.3" /></linearGradient>
              </defs>

              {layerRows.map((firstNode, index) => {
                const isFirst = index === 0;
                const isLast = index === layerRows.length - 1 && layerRows.length > 1;
                const label = isFirst
                  ? t('callGraphUpstreamLayer', { level: firstNode.level + 1 })
                  : isLast
                    ? t('callGraphDownstreamLayer', { level: firstNode.level + 1 })
                    : `L${firstNode.level + 1}`;
                return <text key={firstNode.layerIndex} x={14} y={firstNode.y + firstNode.height / 2 + 4} className="fog-layer-label call-flow-layer-label" fontSize="11">{label}</text>;
              })}

              {graph.edges.map((edge, index) => {
                const from = renderedNodeMap[edge.from];
                const to = renderedNodeMap[edge.to];
                if (!from || !to) return null;
                const key = `${edge.from}->${edge.to}`;
                const isHighlighted = highlighted.edges.has(key);
                const fromFocus = focusId === edge.from;
                const toFocus = focusId === edge.to;
                const dimmed = focusId && !isHighlighted;
                const x1 = from.cx;
                const y1Bottom = from.y + from.height;
                const x2 = to.cx;
                const y2Top = to.y;
                const y2Bottom = to.y + to.height;
                let path;
                if (Math.abs(from.y - to.y) < 10) {
                  const arcDrop = 50 + Math.abs(x2 - x1) * 0.15;
                  path = `M ${x1} ${y1Bottom} C ${x1} ${y1Bottom + arcDrop}, ${x2} ${y2Bottom + arcDrop}, ${x2} ${y2Bottom}`;
                } else if (y2Top <= y1Bottom) {
                  const side = x1 < x2 ? -1 : 1;
                  path = `M ${x1} ${from.y} C ${x1 + side * 40} ${from.y - 40}, ${x2 + side * 40} ${y2Bottom + 40}, ${x2} ${y2Bottom}`;
                } else {
                  const midY = (y1Bottom + y2Top) / 2;
                  path = `M ${x1} ${y1Bottom} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2Top}`;
                }
                let gradientId = 'callEdgeGrad';
                if (isHighlighted && fromFocus) gradientId = 'callEdgeDownstream';
                else if (isHighlighted && toFocus) gradientId = 'callEdgeUpstream';
                else if (isHighlighted) gradientId = 'callEdgeHighlight';
                const arrowY = Math.abs(from.y - to.y) < 10 || y2Top <= y1Bottom ? y2Bottom : y2Top;
                return (
                  <g key={`${edge.id || key}-${index}`}>
                    <path
                      d={path}
                      fill="none"
                      stroke={`url(#${gradientId})`}
                      strokeWidth={isHighlighted ? 2.5 : 1}
                      strokeDasharray={edge.kind === 'contains' ? '3 4' : edge.kind === 'extends' ? '9 4 2 4' : undefined}
                      opacity={dimmed ? 0.08 : 1}
                      className={isHighlighted ? 'fog-edge-hl' : ''}
                    />
                    {isHighlighted && <circle r="3" fill={fromFocus ? '#4ec9b0' : '#60a5fa'} filter="url(#callGlow)"><animateMotion dur="1.5s" repeatCount="indefinite" path={path} /></circle>}
                    {!dimmed && (
                      <polygon
                        points={`${x2 - 4},${arrowY - 4} ${x2},${arrowY} ${x2 + 4},${arrowY - 4}`}
                        fill={isHighlighted ? (fromFocus ? '#4ec9b0' : '#60a5fa') : 'rgba(102,126,234,0.3)'}
                        opacity={isHighlighted ? 1 : 0.5}
                      />
                    )}
                  </g>
                );
              })}

              {graph.nodes.map((node) => {
                const isHovered = hoveredId === node.id;
                const isSelected = selectedId === node.id;
                const isHighlighted = highlighted.nodes.has(node.id);
                const dimmed = focusId && !isHighlighted;
                const downstream = focusId && (adjacency.down[focusId] || []).includes(node.id);
                const upstream = focusId && (adjacency.up[focusId] || []).includes(node.id);
                let nodeClass = `fog-node symbol-${node.kind}`;
                if (isHovered) nodeClass += ' hovered';
                else if (isHighlighted && downstream) nodeClass += ' is-import';
                else if (isHighlighted && upstream) nodeClass += ' is-imported-by';
                if (node.kind === 'class') nodeClass += ' core';
                if (filePath && node.file === filePath) nodeClass += ' current-file-context';
                if (filePath && includeProjectContext && node.file !== filePath) nodeClass += ' external-context';
                if (isSelected) nodeClass += ' selected';
                if (query.trim() && searchMatchSet.has(node.id)) nodeClass += ' search-match';
                if (dimmed) nodeClass += ' dimmed';
                const outgoingCount = (adjacency.down[node.id] || []).length;
                const incomingCount = (adjacency.up[node.id] || []).length;
                const nodeFileName = node.file.split('/').pop() || node.file;
                const nodeFlowLabel = t('callNodeFlow', { up: incomingCount, down: outgoingCount });
                return (
                  <g
                    key={node.id}
                    className={nodeClass}
                    transform={`translate(${node.x}, ${node.y})`}
                    role="button"
                    tabIndex={0}
                    aria-label={`${kindLabel(t, node.kind)} ${node.label} · ${node.file} · ${nodeFlowLabel}`}
                    onMouseEnter={(event) => handleNodeHover(node.id, event)}
                    onMouseLeave={handleNodeLeave}
                    onClick={() => { setSelectedId((current) => current === node.id ? null : node.id); setDetailsCollapsed(false); }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        setSelectedId((current) => current === node.id ? null : node.id);
                        setDetailsCollapsed(false);
                      }
                    }}
                    onDoubleClick={() => onFileClick?.(node.file, node)}
                    style={{ cursor: 'pointer' }}
                  >
                    {(isHovered || isSelected || node.kind === 'class') && (
                      <rect x={-3} y={-3} width={node.width + 6} height={node.height + 6} rx={12} ry={12} fill="none" stroke={(isHovered || isSelected) ? '#00d4ff' : '#fbbf24'} strokeWidth={1.5} opacity={0.4} filter="url(#callGlowStrong)" />
                    )}
                    <rect width={node.width} height={node.height} rx={10} ry={10} className="fog-node-bg" />
                    <text x={node.width / 2} y={22} textAnchor="middle" dominantBaseline="middle" className="fog-node-text" fontSize="11">
                      {node.label.length > 23 ? `${node.label.slice(0, 22)}…` : node.label}
                    </text>
                    <text x={node.width / 2} y={41} textAnchor="middle" className="fog-node-file call-flow-node-file" fontSize="9">
                      {nodeFileName.length > 25 ? `${nodeFileName.slice(0, 24)}…` : nodeFileName}
                    </text>
                    <text x={node.width / 2} y={56} textAnchor="middle" className="fog-node-meta" fontSize="8.5">
                      {kindLabel(t, node.kind)} · {nodeFlowLabel}
                    </text>
                    {node.kind === 'class' && <text x={node.width - 14} y={12} fontSize="10" fill="#fbbf24">◇</text>}
                  </g>
                );
              })}
            </g>
          </svg>

          {!graph.nodes.length && <div className="call-flow-empty"><GitBranch size={28} /><strong>{t('noCallRelations')}</strong></div>}
          {tooltipNode && (
            <div className="fog-tooltip" style={{ left: tooltip.x, top: tooltip.y, transform: 'translate(-50%, -100%)' }}>
              <div className="fog-tooltip-filename">{tooltipNode.label}</div>
              <div className="fog-tooltip-path">{tooltipNode.file} · L{tooltipNode.line || '?'}–{tooltipNode.endLine || '?'}</div>
              <div className="fog-tooltip-desc">{kindLabel(t, tooltipNode.kind)}{tooltipNode.params?.length ? ` (${tooltipNode.params.join(', ')})` : ''}</div>
              <div className="fog-tooltip-deps">
                {(adjacency.down[tooltipNode.id] || []).length > 0 && <span className="fog-tooltip-dep-tag import">{t('calleesCount', { count: adjacency.down[tooltipNode.id].length })}</span>}
                {(adjacency.up[tooltipNode.id] || []).length > 0 && <span className="fog-tooltip-dep-tag by">{t('callersCount', { count: adjacency.up[tooltipNode.id].length })}</span>}
              </div>
              <div className="fog-tooltip-help">{t('symbolNodeHelp')}</div>
            </div>
          )}
          </>}
        </div>

        {!detailsCollapsed && (
          <div className="fog-detail-resizer" {...separatorProps} aria-label={t('resizeDetails')} title={t('resizeDetails')} />
        )}
        {detailsCollapsed ? (
          <aside className="fog-detail-panel collapsed">
            <button type="button" className="fog-detail-expand" onClick={() => setDetailsCollapsed(false)} title={t('expandSymbolDetails')}>
              <ChevronDown size={16} /><span>{t('symbolDetails')}</span>
            </button>
          </aside>
        ) : (
          <aside className={`fog-detail-panel ${selected ? 'has-selection' : ''}`}>
            {selected ? (
              <>
                <div className="fog-detail-heading">
                  <div><span>{kindLabel(t, selected.kind)}</span><h4>{selected.label}</h4></div>
                  <div className="fog-detail-heading-actions">
                    <button type="button" onClick={() => setDetailsCollapsed(true)} title={t('collapseDetails')}><ChevronRight size={15} /></button>
                    <button type="button" onClick={() => setSelectedId(null)} title={t('clearSelection')}><X size={15} /></button>
                  </div>
                </div>
                <code className="fog-detail-path">{selected.file} · L{selected.line || '?'}–{selected.endLine || '?'}</code>

                <section className="fog-detail-section">
                  <h5>{t('symbolStaticStructure')} <span>{t('staticExtract')}</span></h5>
                  <p className="fog-detail-meta">
                    {selected.kind === 'class'
                      ? t('classStaticDetail', { methods: members.length, bases: selected.bases?.length || 0 })
                      : t('functionStaticFlowDetail', { calls: directOutgoing.length, calledBy: directIncoming.length })}
                  </p>
                  {selected.params?.length > 0 && <div className="fog-symbol-list"><code>{t('parameters')}: {selected.params.join(', ')}</code></div>}
                  {selected.bases?.length > 0 && <div className="fog-symbol-list muted"><code>{t('inherits')}: {selected.bases.join(', ')}</code></div>}
                </section>

                <DataFlowSummary dataFlow={selected.dataFlow} t={t} onShow={() => setFlowView('data')} />

                <section className="fog-detail-section fog-ai-analysis call-graph-analysis">
                  <h5>{t('symbolResponsibility')}</h5>
                  <AIAnalysisControls
                    catalog={modelCatalog}
                    model={analysisModel}
                    onModelChange={setAnalysisModel}
                    history={selectedHistory}
                    selectedHistoryId={selectedHistoryId}
                    onHistoryChange={(recordId) => setHistorySelection((current) => ({
                      ...current,
                      [selected.id]: recordId,
                    }))}
                    onAnalyze={explainSelected}
                    analyzing={selectedLoading}
                    error={selectedError}
                  />
                  {selectedAnalysis
                    ? <Analysis analysis={selectedAnalysis} t={t} />
                    : <p>{selectedAnalysisStale ? t('staleSymbolAnalysis') : t('symbolIntentHint', { kind: kindLabel(t, selected.kind) })}</p>}
                </section>

                {selected.kind === 'class' && <SymbolRelationList title={t('classMethods')} nodes={members} tone="downstream" onSelect={setSelectedId} t={t} />}
                <SymbolRelationList title={t('callers')} nodes={directIncoming} tone="upstream" onSelect={setSelectedId} t={t} />
                <SymbolRelationList title={t('callees')} nodes={directOutgoing} tone="downstream" onSelect={setSelectedId} t={t} />
                <button className="fog-open-file" type="button" onClick={() => onFileClick?.(selected.file, {
                  name: selected.name,
                  className: selected.className,
                  kind: selected.kind,
                  line: selected.line,
                })}>{t('openSymbol')}</button>
              </>
            ) : (
              <>
                <div className="fog-detail-heading fog-detail-heading-empty">
                  <span>{t('symbolDetails')}</span>
                  <div className="fog-detail-heading-actions"><button type="button" onClick={() => setDetailsCollapsed(true)} title={t('collapseDetails')}><ChevronRight size={15} /></button></div>
                </div>
                <div className="fog-detail-placeholder"><GraphIcon size={36} /><strong>{t('selectSymbolNode')}</strong><p>{t('selectSymbolHint')}</p></div>
              </>
            )}
          </aside>
        )}
      </div>

      {orphanNodes.length > 0 && (
        <div className="fog-orphans">
          <div className="fog-orphans-header" onClick={() => setShowOrphans((value) => !value)}>
            <span className="fog-orphans-toggle">{showOrphans ? <ChevronDown size={12} /> : <ChevronRight size={12} />}</span>
            <FileCode2 size={12} /><span className="fog-orphans-title">{t('noRelationSymbols')}</span><span className="fog-orphans-count">{orphanNodes.length}</span>
          </div>
          {showOrphans && (
            <div className="fog-orphans-list">
              {orphanNodes.map((node) => (
                <span key={node.id} className={`fog-orphan-tag symbol-${node.kind}`} title={`${node.file}\n${kindLabel(t, node.kind)}`} onClick={() => { setSelectedId(node.id); setDetailsCollapsed(false); }}>
                  {node.label}
                </span>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const DATA_FLOW_KINDS = ['input', 'transform', 'state', 'effect', 'output'];

function dataKindLabel(t, kind) {
  return t(`dataFlowKind${kind.charAt(0).toUpperCase()}${kind.slice(1)}`);
}

function DataFlowCanvas({ graph, symbol, viewportHeight, onOpenLine, t }) {
  if (!symbol) {
    return <div className="call-flow-empty data-flow-empty"><Database size={30} /><strong>{t('selectSymbolForDataFlow')}</strong><span>{t('selectSymbolForDataFlowHint')}</span></div>;
  }
  if (!graph.nodes.length) {
    return <div className="call-flow-empty data-flow-empty"><Database size={30} /><strong>{t('noDataFlow')}</strong><span>{t('noDataFlowHint')}</span></div>;
  }
  const nodeMap = Object.fromEntries(graph.nodes.map((node) => [node.id, node]));
  const height = Math.max(viewportHeight, graph.height);
  return (
    <div className="data-flow-stage">
      <svg width={graph.width} height={height} viewBox={`0 0 ${graph.width} ${height}`} className="fog-svg data-flow-svg" aria-label={t('dataFlowForSymbol', { symbol: symbol.label })}>
        <defs>
          <marker id="dataFlowArrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
            <path d="M 0 0 L 8 4 L 0 8 z" fill="#6ca47d" />
          </marker>
        </defs>
        {graph.edges.map((edge) => {
          const from = nodeMap[edge.from];
          const to = nodeMap[edge.to];
          if (!from || !to) return null;
          const startY = from.y + from.height;
          const endY = to.y;
          const midY = (startY + endY) / 2;
          const path = `M ${from.cx} ${startY} C ${from.cx} ${midY}, ${to.cx} ${midY}, ${to.cx} ${endY}`;
          return (
            <g key={edge.id} className={`data-flow-edge edge-${edge.kind}`}>
              <path d={path} markerEnd="url(#dataFlowArrow)" />
              {edge.label && <text x={(from.cx + to.cx) / 2} y={midY - 5} textAnchor="middle">{edge.label}</text>}
            </g>
          );
        })}
        {graph.nodes.map((node) => (
          <g
            key={node.id}
            className={`data-flow-node kind-${node.kind}`}
            transform={`translate(${node.x}, ${node.y})`}
            role="button"
            tabIndex={0}
            aria-label={`${dataKindLabel(t, node.kind)} ${node.label} · L${node.line || '?'}`}
            onDoubleClick={() => onOpenLine(node.line)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') onOpenLine(node.line);
            }}
          >
            <rect width={node.width} height={node.height} rx="10" />
            <text x="13" y="20" className="data-flow-node-kind">{dataKindLabel(t, node.kind)}</text>
            <text x="13" y="42" className="data-flow-node-label">{node.label.length > 22 ? `${node.label.slice(0, 21)}…` : node.label}</text>
            <text x="13" y="60" className="data-flow-node-operation">{node.operation?.length > 25 ? `${node.operation.slice(0, 24)}…` : node.operation || node.evidence}</text>
            <text x={node.width - 12} y="20" textAnchor="end" className="data-flow-node-line">L{node.line || '?'}</text>
          </g>
        ))}
      </svg>
      <div className="data-flow-legend">
        {DATA_FLOW_KINDS.map((kind) => <span key={kind} className={`kind-${kind}`}><i />{dataKindLabel(t, kind)}</span>)}
        <small>{t('dataFlowNodeHelp')}</small>
      </div>
    </div>
  );
}

function DataFlowSummary({ dataFlow, t, onShow }) {
  const nodes = dataFlow?.nodes || [];
  const edges = dataFlow?.edges || [];
  const counts = Object.fromEntries(DATA_FLOW_KINDS.map((kind) => [kind, nodes.filter((node) => node.kind === kind).length]));
  return (
    <section className="fog-detail-section data-flow-summary">
      <h5>{t('dataFlowTitle')} <span>{t('staticExtract')}</span></h5>
      {nodes.length ? (
        <>
          <p className="fog-detail-meta">{t('dataFlowSummary', { nodes: nodes.length, edges: edges.length })}</p>
          <div className="data-flow-counts">
            {DATA_FLOW_KINDS.filter((kind) => counts[kind]).map((kind) => <span key={kind} className={`kind-${kind}`}><i />{dataKindLabel(t, kind)} {counts[kind]}</span>)}
          </div>
          <button type="button" className="data-flow-open" onClick={onShow}><Network size={13} />{t('openDataFlow')}</button>
        </>
      ) : <p className="fog-detail-empty">{t('noDataFlowHint')}</p>}
    </section>
  );
}

function Analysis({ analysis, t }) {
  return (
    <>
      {analysis.role && <em>{analysis.role}</em>}
      {analysis.projectPosition && <div className="call-graph-analysis-group call-graph-project-position"><b>{t('projectPosition')}</b><p>{analysis.projectPosition}</p></div>}
      <p>{analysis.summary}</p>
      {analysis.responsibilities?.length > 0 && <ListGroup title={t('symbolResponsibilities')} items={analysis.responsibilities} />}
      {analysis.boundaries?.length > 0 && <ListGroup title={t('responsibilityBoundaries')} items={analysis.boundaries} />}
      {analysis.relationshipSummary && <div className="call-graph-analysis-group"><b>{t('relationshipOverview')}</b><p>{analysis.relationshipSummary}</p></div>}
      {analysis.flow?.length > 0 && <div className="call-graph-analysis-group"><b>{t('executionLogic')}</b><ol>{analysis.flow.map((step, index) => <li key={index}>{step}</li>)}</ol></div>}
      <ContractGroup title={t('upstreamContract')} items={analysis.upstream} primary="symbol" details={['provides', 'reason']} />
      <ContractGroup title={t('inputContract')} items={analysis.inputs} primary="item" details={['source', 'meaning']} />
      <ContractGroup title={t('outputContract')} items={analysis.outputs} primary="item" details={['destination', 'meaning']} />
      <ContractGroup title={t('downstreamContract')} items={analysis.downstream} primary="symbol" details={['receives', 'purpose']} />
      <ContractGroup title={t('structuralDependencies')} items={analysis.dependencies} primary="symbol" details={['relation', 'direction', 'intent']} />
      {!analysis.downstream?.length && analysis.collaborators?.length > 0
        ? <div className="call-graph-analysis-group"><b>{t('collaborationIntent')}</b>{analysis.collaborators.map((item, index) => <p key={`${item.symbol}-${index}`}><code>{item.symbol || '?'}</code>{item.intent}</p>)}</div>
        : !analysis.downstream?.length && analysis.callIntent && <p><b>{t('functionCallWhy')}</b>{analysis.callIntent}</p>}
      {analysis.state?.length > 0 && <p><b>{t('ownedState')}</b>{analysis.state.join(' · ')}</p>}
      {analysis.evidence && <small>{t('evidenceLabel')}{analysis.evidence}</small>}
    </>
  );
}

function ListGroup({ title, items }) {
  return <div className="call-graph-analysis-group"><b>{title}</b><ul>{items.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul></div>;
}

function ContractGroup({ title, items, primary, details }) {
  if (!items?.length) return null;
  return (
    <div className="call-graph-analysis-group">
      <b>{title}</b>
      {items.map((item, index) => {
        const value = typeof item === 'string' ? { [primary]: item } : item;
        const explanation = details.map((field) => value?.[field]).filter(Boolean).join(' · ');
        return <p key={`${value?.[primary] || title}-${index}`}><code>{value?.[primary] || '?'}</code>{explanation && <span>{explanation}</span>}</p>;
      })}
    </div>
  );
}

function SymbolRelationList({ title, nodes, tone, onSelect, t }) {
  return (
    <section className="fog-detail-section">
      <h5>{title} <span>{nodes.length}</span></h5>
      {nodes.length ? (
        <div className={`fog-relation-list ${tone}`}>
          {nodes.map((node) => (
            <button key={node.id} type="button" title={`${node.label}\n${node.file}`} onClick={() => onSelect(node.id)}>
              <span>{node.label}</span><small>{node.file}</small>
            </button>
          ))}
        </div>
      ) : <p className="fog-detail-empty">{t('noDirectRelations')}</p>}
    </section>
  );
}

function GraphIcon({ size = 16 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="5" r="3" /><circle cx="5" cy="19" r="3" /><circle cx="19" cy="19" r="3" />
      <line x1="12" y1="8" x2="5" y2="16" /><line x1="12" y1="8" x2="19" y2="16" />
    </svg>
  );
}
