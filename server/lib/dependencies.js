import { githubFetch, githubRawFetch, getTokenCount } from './github.js';
import { getCache, setCache } from './cache.js';
import { buildDependencyGraph, isDependencySource } from './dependencyGraph.js';
import { fetchArchiveFiles } from './githubArchive.js';
import { generateCallTree } from '../../shared/analysis/symbolGraph.js';

const MANIFESTS = new Set(['go.mod', 'tsconfig.json', 'jsconfig.json', 'package.json', 'pyproject.toml', 'Cargo.toml']);
const MAX_FILE_BYTES = 300 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;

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

async function fetchSource(entry, owner, repo, ref) {
  try {
    const rawResponse = await githubRawFetch(rawUrl(owner, repo, ref, entry.path), {
      signal: AbortSignal.timeout(5_000),
    });
    if (rawResponse.ok) return { path: entry.path, content: await rawResponse.text() };
  } catch {
    // raw.githubusercontent.com 在部分网络中不可达，下面尝试带 Token 的 API。
  }

  if (getTokenCount() === 0) return null;
  try {
    const response = await githubFetch(entry.url);
    if (!response.ok) return null;
    const content = decodeBlob(await response.json());
    return content == null ? null : { path: entry.path, content };
  } catch {
    return null;
  }
}

async function fetchBatch(entries, owner, repo, ref, concurrency = 16) {
  const results = [];
  for (let offset = 0; offset < entries.length; offset += concurrency) {
    const batch = entries.slice(offset, offset + concurrency);
    const settled = await Promise.all(batch.map((entry) => fetchSource(entry, owner, repo, ref)));
    results.push(...settled.filter(Boolean));
  }
  return results;
}

async function collectRepository(owner, repo, ref, maxFiles) {
  const treeResponse = await githubFetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  if (!treeResponse.ok) throw new Error('无法读取仓库文件树');
  const tree = await treeResponse.json();
  const blobs = (tree.tree || []).filter((entry) => entry.type === 'blob');
  const sourceEntries = blobs.filter((entry) => isDependencySource(entry.path));
  const manifests = blobs.filter((entry) => isManifest(entry.path));
  const selected = [];
  let selectedSources = 0;
  let totalBytes = 0;

  for (const entry of [...manifests, ...sourceEntries]) {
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
  let mode = 'archive';
  try {
    codeFiles = await fetchArchiveFiles({
      owner,
      repo,
      ref,
      filePaths: selected.map((entry) => entry.path),
      maxFileBytes: MAX_FILE_BYTES,
    });
  } catch (error) {
    console.warn(`[dependency-graph] archive fallback: ${error.message}`);
    codeFiles = await fetchBatch(selected, owner, repo, ref);
    mode = 'tree+raw';
  }
  const fetchedPaths = new Set(codeFiles.map((entry) => entry.path));
  const failedFiles = selected.filter((entry) => isDependencySource(entry.path) && !fetchedPaths.has(entry.path)).map((entry) => entry.path);
  const analyzedSources = codeFiles.filter((entry) => isDependencySource(entry.path)).length;
  return {
    allFiles: blobs.map((entry) => entry.path),
    codeFiles,
    sourceCount: sourceEntries.length,
    skippedLarge: sourceEntries.filter((entry) => (entry.size || 0) > MAX_FILE_BYTES).length,
    failedFetches: failedFiles.length,
    failedFiles,
    truncated: Boolean(tree.truncated) || analyzedSources < sourceEntries.length,
    mode,
  };
}

export async function handleDependencyGraph(req, res) {
  const { owner, repo, branch } = req.query;
  if (!owner || !repo) return res.status(400).json({ error: '缺少 owner 或 repo' });

  const repoFullName = `${owner}/${repo}`;
  try {
    const repoResponse = await githubFetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`);
    if (!repoResponse.ok) return res.status(repoResponse.status).json({ error: '无法读取仓库信息' });
    const repoInfo = await repoResponse.json();
    const ref = branch || repoInfo.default_branch || 'main';
    const cacheKey = `${ref}:v12-lua-symbol-graph`;
    const cached = getCache('dependency_graph', repoFullName, cacheKey);
    if (cached) return res.json({ ...cached, cached: true });

    const configuredLimit = Number.parseInt(process.env.DEPENDENCY_MAX_FILES || '', 10);
    const maxFiles = Number.isFinite(configuredLimit) && configuredLimit > 0 ? configuredLimit : 1500;
    const collected = await collectRepository(owner, repo, ref, maxFiles);
    const graph = buildDependencyGraph(collected.allFiles, collected.codeFiles, { truncated: collected.truncated });
    const callTreeData = generateCallTree(collected.codeFiles.filter((file) => isDependencySource(file.path)));
    const result = {
      ...graph,
      callTreeData,
      branch: ref,
      coverage: {
        analyzed: graph.stats.analyzedFileCount,
        total: graph.stats.fileCount,
        maxFiles,
        skippedLarge: collected.skippedLarge,
        failedFetches: collected.failedFetches,
        failedFiles: collected.failedFiles.slice(0, 100),
        mode: collected.mode,
      },
    };
    setCache('dependency_graph', repoFullName, cacheKey, result);
    return res.json(result);
  } catch (error) {
    console.error('[dependency-graph]', error);
    return res.status(500).json({ error: error.message || '依赖图分析失败' });
  }
}
