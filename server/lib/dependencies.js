import { githubFetch, githubRawFetch, getTokenCount } from './github.js';
import { getCache, setCache } from './cache.js';
import {
  buildDependencyGraph,
  buildDependencyGraphFromScans,
  isDependencySource,
} from './dependencyGraph.js';
import {
  createRelationScanBudget,
  fetchArchiveAnalysis,
  GITHUB_RELATION_SCAN_LIMITS,
} from './githubArchive.js';
import { generateCallTree } from '../../shared/analysis/symbolGraph.js';
import {
  DEPENDENCY_SCANNER_VERSION,
  scanDependencyFile,
} from '../../shared/analysis/dependencyScanner.js';
import { buildArchitectureIndex } from './architecture.js';

const MANIFESTS = new Set(['go.mod', 'tsconfig.json', 'jsconfig.json', 'package.json', 'pyproject.toml', 'Cargo.toml']);
const MAX_FILE_BYTES = 300 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
export const MAX_GRAPH_INVENTORY_FILES = 30_000;

function coverageRatio(completed, total) {
  if (!total) return 1;
  return Math.round((completed / total) * 1_000_000) / 1_000_000;
}

export function dependencyGraphCacheKey({
  ref,
  pushedAt,
  scopeKey,
  analysisPreference,
  maxFiles,
}) {
  return `${ref}:${pushedAt || 'unknown'}:${scopeKey}:${analysisPreference}:max-files-${maxFiles}:scanner-${DEPENDENCY_SCANNER_VERSION}:v21-large-project-mode`;
}

export function shouldCacheDependencyResult({ mode, selectedFetchComplete = true }) {
  // Archive results are deterministic for a revision, even when the scanner
  // honestly reports unsupported/oversized files. Re-downloading a 100+ MB
  // archive cannot improve those results. Only the transient raw fallback is
  // excluded so a later request can retry codeload.
  if (mode === 'tree+raw') return false;
  if (mode === 'module+raw') return selectedFetchComplete;
  return true;
}

function isManifest(filePath) {
  return MANIFESTS.has(filePath.split('/').at(-1));
}

function decodeBlob(data) {
  if (!data?.content || data.encoding !== 'base64') return null;
  return Buffer.from(data.content.replace(/\n/g, ''), 'base64').toString('utf-8');
}

function rawUrl(owner, repo, ref, filePath) {
  const encodedPath = filePath.split('/').map(encodeURIComponent).join('/');
  return `https://raw.githubusercontent.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/${encodeURIComponent(ref)}/${encodedPath}`;
}

function withTimeout(signal, milliseconds) {
  const timeout = AbortSignal.timeout(milliseconds);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

async function fetchSource(entry, owner, repo, ref, signal) {
  signal?.throwIfAborted();
  try {
    const rawResponse = await githubRawFetch(rawUrl(owner, repo, ref, entry.path), {
      signal: withTimeout(signal, 5_000),
    });
    if (rawResponse.ok) return { path: entry.path, content: await rawResponse.text() };
  } catch (error) {
    signal?.throwIfAborted();
    // raw.githubusercontent.com 在部分网络中不可达，下面尝试带 Token 的 API。
  }

  if (getTokenCount() === 0) return null;
  signal?.throwIfAborted();
  try {
    const response = await githubFetch(entry.url, { signal });
    if (!response.ok) return null;
    const content = decodeBlob(await response.json());
    return content == null ? null : { path: entry.path, content };
  } catch (error) {
    signal?.throwIfAborted();
    return null;
  }
}

async function fetchBatch(entries, owner, repo, ref, signal, concurrency = 16) {
  const results = [];
  for (let offset = 0; offset < entries.length; offset += concurrency) {
    signal?.throwIfAborted();
    const batch = entries.slice(offset, offset + concurrency);
    const settled = await Promise.all(batch.map((entry) => fetchSource(entry, owner, repo, ref, signal)));
    results.push(...settled.filter(Boolean));
  }
  return results;
}

function scanFetchedSources(codeFiles) {
  const budget = createRelationScanBudget(GITHUB_RELATION_SCAN_LIMITS);
  const scans = [];
  for (const file of codeFiles) {
    if (!isDependencySource(file.path)) continue;
    if (!budget.canScanFile()) {
      budget.stop('files');
      break;
    }
    try {
      const scan = scanDependencyFile(file.path, file.content);
      if (!budget.retain(scan)) break;
      scans.push(scan);
    } catch {
      // An unreadable scan remains absent and therefore lowers relation coverage.
    }
  }
  return { scans, budget: budget.snapshot() };
}

function normalizeModuleRoot(value) {
  const root = String(value || '').replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/$/, '');
  if (!root || root === '.') return '';
  if (root.startsWith('/') || root.split('/').some((part) => part === '..')) throw new Error('模块路径不正确');
  return root;
}

export function parseModuleScope(query = {}) {
  const requested = Object.prototype.hasOwnProperty.call(query, 'moduleRoot')
    && String(query.moduleRoot ?? '').trim() !== '';
  return {
    requested,
    root: requested ? normalizeModuleRoot(query.moduleRoot) : '',
  };
}

export function filterModuleSymbolFiles(codeFiles = [], architectureIndex = {}, moduleId = null) {
  return codeFiles.filter((file) => isDependencySource(file.path)
    && (!moduleId || architectureIndex.fileToModule?.[file.path] === moduleId));
}

export function buildCollectedDependencyGraphs(collected) {
  const graph = buildDependencyGraph(collected.allFiles, collected.codeFiles, {
    truncated: collected.truncated,
  });
  const relationGraph = buildDependencyGraphFromScans(
    collected.allFiles,
    collected.dependencyScans,
    // Full bodies are a correctness fallback for absent or explicitly truncated
    // compact scans. Complete scans still win inside buildDependencyGraph.
    collected.codeFiles,
    { truncated: collected.relationTruncated },
  );
  return { graph, relationGraph };
}

export function summarizeRelationScans(sourcePaths, dependencyScans, {
  treeTruncated = false,
  relationBudget = null,
  missingSampleLimit = Number.POSITIVE_INFINITY,
} = {}) {
  const completeRelationScans = dependencyScans.filter((scan) => !scan.truncated);
  const relationScannedPaths = new Set(completeRelationScans.map((scan) => scan.path));
  const relationMissingFiles = [];
  let relationMissingCount = 0;
  for (const filePath of sourcePaths) {
    if (relationScannedPaths.has(filePath)) continue;
    relationMissingCount += 1;
    if (relationMissingFiles.length < missingSampleLimit) relationMissingFiles.push(filePath);
  }
  return {
    completeRelationScans,
    relationScannedFiles: completeRelationScans.map((scan) => scan.path),
    relationMissingFiles,
    relationMissingCount,
    relationTruncated: Boolean(treeTruncated)
      || Boolean(relationBudget?.exceeded)
      || relationMissingCount > 0,
  };
}

export function selectGraphInventory({
  blobs,
  dependencyScans,
  codeFiles,
  manifests,
  sourceEntries,
  limit = MAX_GRAPH_INVENTORY_FILES,
}) {
  const selected = [];
  const seen = new Set();
  const retain = (filePath) => {
    if (!filePath || seen.has(filePath) || selected.length >= limit) return;
    seen.add(filePath);
    selected.push(filePath);
  };
  const paths = (items) => items.map((item) => typeof item === 'string' ? item : item.path).sort();

  // Module boundaries are the first-order architecture facts, followed by compact
  // relationship evidence and retained deep-read bodies. Remaining inventory is
  // deterministic context only and may be dropped at the hard ceiling.
  for (const filePath of paths(manifests)) retain(filePath);
  for (const filePath of paths(dependencyScans)) retain(filePath);
  for (const filePath of paths(codeFiles)) retain(filePath);
  for (const filePath of paths(sourceEntries)) retain(filePath);
  for (const filePath of paths(blobs)) retain(filePath);
  return {
    files: selected,
    detectedFileCount: blobs.length,
    truncated: selected.length < blobs.length,
  };
}

async function collectRepository(
  owner,
  repo,
  ref,
  maxFiles,
  moduleScope = { requested: false, root: '' },
  signal,
) {
  const { requested: moduleRequested, root: moduleRoot } = moduleScope;
  signal?.throwIfAborted();
  const treeResponse = await githubFetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`, { signal });
  if (!treeResponse.ok) throw new Error('无法读取仓库文件树');
  const tree = await treeResponse.json();
  const blobs = (tree.tree || []).filter((entry) => entry.type === 'blob');
  const sourceEntries = blobs.filter((entry) => isDependencySource(entry.path));
  const scopedSourceEntries = moduleRoot
    ? sourceEntries.filter((entry) => entry.path === moduleRoot || entry.path.startsWith(`${moduleRoot}/`))
    : sourceEntries;
  const manifests = blobs.filter((entry) => isManifest(entry.path));
  const selected = [];
  let selectedSources = 0;
  let totalBytes = 0;

  for (const entry of [...manifests, ...scopedSourceEntries]) {
    if (selected.some((item) => item.path === entry.path)) continue;
    const source = isDependencySource(entry.path);
    const size = entry.size || 0;
    if (size > MAX_FILE_BYTES) continue;
    if (source && selectedSources >= maxFiles) continue;
    if (totalBytes + size > MAX_TOTAL_BYTES) continue;
    selected.push(entry);
    totalBytes += size;
    if (source) selectedSources += 1;
  }

  let codeFiles;
  let dependencyScans;
  let relationBudget;
  let mode = moduleRequested ? 'module+raw' : 'archive';
  if (moduleRequested) {
    codeFiles = await fetchBatch(selected, owner, repo, ref, signal);
    const scanned = scanFetchedSources(codeFiles);
    dependencyScans = scanned.scans;
    relationBudget = scanned.budget;
  } else {
    try {
      const archive = await fetchArchiveAnalysis({
        owner,
        repo,
        ref,
        filePaths: selected.map((entry) => entry.path),
        relationFilePaths: scopedSourceEntries.map((entry) => entry.path),
        scanFile: scanDependencyFile,
        maxFileBytes: MAX_FILE_BYTES,
        maxRelationFileBytes: MAX_FILE_BYTES,
        signal,
      });
      codeFiles = archive.files;
      dependencyScans = archive.relationScans;
      relationBudget = archive.relationBudget;
    } catch (error) {
      signal?.throwIfAborted();
      console.warn(`[dependency-graph] archive fallback: ${error.message}`);
      codeFiles = await fetchBatch(selected, owner, repo, ref, signal);
      const scanned = scanFetchedSources(codeFiles);
      dependencyScans = scanned.scans;
      relationBudget = scanned.budget;
      mode = 'tree+raw';
    }
  }
  const fetchedPaths = new Set(codeFiles.map((entry) => entry.path));
  const selectedFetchComplete = selected.every((entry) => fetchedPaths.has(entry.path));
  const failedFiles = selected.filter((entry) => isDependencySource(entry.path) && !fetchedPaths.has(entry.path)).map((entry) => entry.path);
  const analyzedSources = codeFiles.filter((entry) => isDependencySource(entry.path)).length;
  const relationSummary = summarizeRelationScans(
    scopedSourceEntries.map((entry) => entry.path),
    dependencyScans,
    { treeTruncated: tree.truncated, relationBudget, missingSampleLimit: 100 },
  );
  const graphInventory = selectGraphInventory({
    blobs,
    dependencyScans,
    codeFiles,
    manifests,
    sourceEntries,
  });
  return {
    allFiles: graphInventory.files,
    detectedFileCount: graphInventory.detectedFileCount,
    graphInventoryTruncated: graphInventory.truncated,
    codeFiles,
    dependencyScans,
    relationBudget,
    relationScannedFiles: relationSummary.relationScannedFiles,
    relationMissingFiles: relationSummary.relationMissingFiles,
    relationMissingCount: relationSummary.relationMissingCount,
    sourceCount: sourceEntries.length,
    scopedSourceCount: scopedSourceEntries.length,
    skippedLarge: scopedSourceEntries.filter((entry) => (entry.size || 0) > MAX_FILE_BYTES).length,
    failedFetches: failedFiles.length,
    failedFiles,
    truncated: Boolean(tree.truncated) || analyzedSources < scopedSourceEntries.length,
    relationTruncated: relationSummary.relationTruncated || graphInventory.truncated,
    selectedFetchComplete,
    mode,
    treeSha: tree.sha || null,
  };
}

export async function handleDependencyGraph(req, res, { signal } = {}) {
  const { owner, repo, branch } = req.query;
  if (!owner || !repo) return res.status(400).json({ error: '缺少 owner 或 repo' });

  const repoFullName = `${owner}/${repo}`;
  try {
    signal?.throwIfAborted();
    const repoResponse = await githubFetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, { signal });
    if (!repoResponse.ok) return res.status(repoResponse.status).json({ error: '无法读取仓库信息' });
    const repoInfo = await repoResponse.json();
    const ref = branch || repoInfo.default_branch || 'main';
    const moduleScope = parseModuleScope(req.query);
    const analysisPreference = req.query.analysisMode === 'standard' || req.query.analysisMode === 'architecture'
      ? req.query.analysisMode
      : 'auto';
    const scopeKey = moduleScope.requested ? `module:${moduleScope.root || '.'}` : 'project';
    const configuredLimit = Number.parseInt(process.env.DEPENDENCY_MAX_FILES || '', 10);
    const maxFiles = Number.isFinite(configuredLimit) && configuredLimit > 0 ? configuredLimit : 1500;
    const cacheKey = dependencyGraphCacheKey({
      ref,
      pushedAt: repoInfo.pushed_at,
      scopeKey,
      analysisPreference,
      maxFiles,
    });
    const cached = getCache('dependency_graph', repoFullName, cacheKey);
    if (cached) return res.json({ ...cached, cached: true });

    const collected = await collectRepository(owner, repo, ref, maxFiles, moduleScope, signal);
    signal?.throwIfAborted();
    const { graph, relationGraph } = buildCollectedDependencyGraphs(collected);
    const effectiveRelationTruncated = collected.relationTruncated || Boolean(relationGraph.stats?.truncated);
    const architectureIndex = buildArchitectureIndex(collected.allFiles, collected.codeFiles, relationGraph, {
      relationScannedFiles: collected.relationScannedFiles,
      relationScanTruncated: effectiveRelationTruncated || collected.graphInventoryTruncated,
      deepReadTruncated: collected.truncated,
      sourceRevision: collected.treeSha,
    });
    const requestedModuleId = moduleScope.requested ? `module:${moduleScope.root || '.'}` : null;
    const requestedModule = requestedModuleId
      ? architectureIndex.modules.find((module) => module.id === requestedModuleId)
      : null;
    if (moduleScope.requested && !requestedModule) throw new Error('请求的模块不存在');
    const architectureMode = analysisPreference === 'architecture'
      || (analysisPreference !== 'standard' && architectureIndex.profile.recommendedMode === 'architecture');
    const symbolFiles = filterModuleSymbolFiles(collected.codeFiles, architectureIndex, requestedModuleId);
    const callTreeData = moduleScope.requested || !architectureMode
      ? generateCallTree(symbolFiles)
      : null;
    const deepReadAnalyzed = requestedModule?.stats.analyzedSourceFileCount ?? graph.stats.analyzedFileCount;
    const relationScanned = requestedModule?.stats.relationScannedSourceFileCount
      ?? architectureIndex.profile.relationScannedSourceFileCount;
    // The graph inventory is intentionally bounded; coverage denominators always
    // retain the detected source total so the resource ceiling cannot inflate a ratio.
    const coverageTotal = collected.scopedSourceCount;
    const deepReadCoverage = {
      analyzed: deepReadAnalyzed,
      total: coverageTotal,
      ratio: coverageRatio(deepReadAnalyzed, coverageTotal),
      truncated: deepReadAnalyzed < coverageTotal || Boolean(collected.truncated),
    };
    const relationCoverage = {
      scanned: relationScanned,
      total: coverageTotal,
      ratio: coverageRatio(relationScanned, coverageTotal),
      truncated: relationScanned < coverageTotal || effectiveRelationTruncated,
      missingSample: collected.relationMissingFiles.slice(0, 100),
      budget: collected.relationBudget,
    };
    const result = {
      ...graph,
      callTreeData,
      architectureIndex,
      branch: ref,
      sourceRevision: collected.treeSha,
      analysisMode: architectureMode ? 'architecture' : 'standard',
      analysisPreference,
      scope: moduleScope.requested
        ? { type: 'module', id: requestedModuleId, root: moduleScope.root || '.' }
        : { type: 'project' },
      coverage: {
        analyzed: deepReadAnalyzed,
        total: coverageTotal,
        maxFiles,
        skippedLarge: collected.skippedLarge,
        failedFetches: collected.failedFetches,
        failedFiles: collected.failedFiles.slice(0, 100),
        detectedFiles: collected.detectedFileCount,
        detectedSourceFiles: collected.sourceCount,
        detectedScopedSourceFiles: collected.scopedSourceCount,
        graphInventoryFiles: collected.allFiles.length,
        graphInventoryTruncated: collected.graphInventoryTruncated,
        mode: collected.mode,
        relations: relationCoverage,
        deepRead: deepReadCoverage,
      },
    };
    if (shouldCacheDependencyResult({
      mode: collected.mode,
      selectedFetchComplete: collected.selectedFetchComplete,
    })) {
      setCache('dependency_graph', repoFullName, cacheKey, result);
    }
    return res.json(result);
  } catch (error) {
    if (signal?.aborted || res.destroyed || res.writableEnded) return undefined;
    console.error('[dependency-graph]', error);
    return res.status(500).json({ error: error.message || '依赖图分析失败' });
  }
}
