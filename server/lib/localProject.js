import path from 'path';
import { buildDependencyGraph, isDependencySource } from './dependencyGraph.js';
import { selectCoreFiles } from './coreFiles.js';
import { generateCallTree } from '../../shared/analysis/symbolGraph.js';
import { getAIConfig } from './config.js';
import { selectCoreFilesWithAI } from './aiCoreFiles.js';
import { buildArchitectureIndex } from './architecture.js';

const MAX_FILES = 20000;
const MAX_TEXT_FILES = 2000;
const MAX_DEPENDENCY_SCANS = 20000;
const MAX_IMPORTS_PER_SCAN = 320;
const MAX_TOTAL_IMPORTS = 200000;
const MAX_FILE_BYTES = 400 * 1024;
const MAX_TOTAL_BYTES = 12 * 1024 * 1024;
const IGNORED_SEGMENTS = new Set([
  '.git', 'node_modules', 'vendor', 'vendors', 'dist', 'build', 'coverage', '.next',
  '.nuxt', '.venv', 'venv', '__pycache__', 'target', 'out', '.idea', '.vscode',
]);

function normalizePath(rawPath) {
  if (typeof rawPath !== 'string') throw new Error('项目文件路径格式不正确');
  const value = String(rawPath || '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!value || value.length > 500 || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:\//.test(value)) {
    throw new Error(`项目包含不安全路径：${rawPath || '(空路径)'}`);
  }
  const parts = value.split('/').filter((part) => part && part !== '.');
  if (parts.some((part) => part === '..')) throw new Error(`项目包含路径穿越：${rawPath}`);
  if (parts.some((part) => IGNORED_SEGMENTS.has(part.toLowerCase()))) return null;
  return parts.join('/');
}

function projectName(value) {
  const clean = String(value || '').replace(/[\u0000-\u001f/\\:*?"<>|]/g, '-').replace(/\s+/g, ' ').trim();
  return clean.slice(0, 80) || '本地项目';
}

function byteLength(value) {
  return Buffer.byteLength(value, 'utf8');
}

function isSensitivePath(filePath) {
  const name = path.posix.basename(filePath).toLowerCase();
  if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) return true;
  return /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)$/.test(name) || /\.(?:pem|p12|pfx|key)$/i.test(name);
}

function normalizeDependencyScans(rawScans, allSet) {
  if (rawScans == null) return [];
  if (!Array.isArray(rawScans) || rawScans.length > MAX_DEPENDENCY_SCANS) {
    throw new Error('本地项目关系扫描数量超过限制');
  }
  const scans = [];
  const seen = new Set();
  let totalImports = 0;
  for (const rawScan of rawScans) {
    if (!rawScan || !Array.isArray(rawScan.imports)) throw new Error('本地项目关系扫描格式不正确');
    const filePath = normalizePath(rawScan.path);
    if (!filePath || seen.has(filePath)) throw new Error(`本地项目关系扫描路径重复或不可用：${rawScan.path || '(空路径)'}`);
    if (!allSet.has(filePath)) throw new Error(`关系扫描文件不在项目树中：${filePath}`);
    if (!isDependencySource(filePath) || isSensitivePath(filePath)) throw new Error(`关系扫描文件不是可分析源码：${filePath}`);
    if (rawScan.imports.length > MAX_IMPORTS_PER_SCAN) throw new Error(`单文件依赖声明过多：${filePath}`);
    totalImports += rawScan.imports.length;
    if (totalImports > MAX_TOTAL_IMPORTS) throw new Error('本地项目依赖声明总数超过限制');
    const imports = rawScan.imports.map((item) => {
      if (!item || typeof item.kind !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(item.kind)) {
        throw new Error(`依赖声明类型不正确：${filePath}`);
      }
      if (typeof item.specifier !== 'string'
        || (!item.specifier.trim() && item.kind !== 'python-relative')
        || item.specifier.length > 500
        || /[\u0000-\u001f]/.test(item.specifier)) {
        throw new Error(`依赖声明路径不正确：${filePath}`);
      }
      const imported = { kind: item.kind, specifier: item.specifier.trim() };
      if (item.level != null) {
        if (!Number.isInteger(item.level) || item.level < 0 || item.level > 20) throw new Error(`相对依赖层级不正确：${filePath}`);
        imported.level = item.level;
      }
      if (item.names != null) {
        if (!Array.isArray(item.names) || item.names.length > 80
          || item.names.some((name) => typeof name !== 'string' || !name || name.length > 200 || /[\u0000-\u001f]/.test(name))) {
          throw new Error(`依赖导入名称不正确：${filePath}`);
        }
        imported.names = [...new Set(item.names)];
      }
      return imported;
    });
    seen.add(filePath);
    scans.push({ path: filePath, imports, truncated: rawScan.truncated === true });
  }
  return scans;
}

export function analyzeLocalProject(payload = {}) {
  if (!Array.isArray(payload.allFiles) || !Array.isArray(payload.textFiles)) {
    throw new Error('本地项目数据格式不正确');
  }
  if (payload.allFiles.length > MAX_FILES || payload.textFiles.length > MAX_TEXT_FILES) {
    throw new Error('本地项目文件数量超过限制');
  }

  const allFiles = [];
  const allSet = new Set();
  for (const rawPath of payload.allFiles) {
    const filePath = normalizePath(rawPath);
    if (!filePath || allSet.has(filePath)) continue;
    allSet.add(filePath);
    allFiles.push(filePath);
  }

  const textFiles = [];
  const textSet = new Set();
  let totalBytes = 0;
  for (const file of payload.textFiles) {
    if (!file || typeof file.content !== 'string') throw new Error('本地文本文件格式不正确');
    const filePath = normalizePath(file.path);
    if (!filePath || textSet.has(filePath)) continue;
    if (!allSet.has(filePath)) throw new Error(`文本文件不在项目树中：${filePath}`);
    if (isSensitivePath(filePath)) continue;
    if (file.content.includes('\0')) throw new Error(`文本文件包含二进制内容：${filePath}`);
    const size = byteLength(file.content);
    if (size > MAX_FILE_BYTES) throw new Error(`文本文件过大：${filePath}`);
    totalBytes += size;
    if (totalBytes > MAX_TOTAL_BYTES) throw new Error('本地项目文本总量超过限制');
    textSet.add(filePath);
    textFiles.push({ path: filePath, content: file.content });
  }

  const dependencyScans = normalizeDependencyScans(payload.dependencyScans, allSet);

  const sourceFiles = allFiles.filter(isDependencySource);
  const analyzedSources = textFiles.filter((file) => isDependencySource(file.path));
  if (!sourceFiles.length || !analyzedSources.length) throw new Error('项目中没有找到可分析的源代码文件');

  const analyzedSet = new Set(analyzedSources.map((file) => file.path));
  // Deep-reading a file is not proof that this scanner/resolver pair fully
  // understands its language. Only non-truncated scan facts count toward
  // relationship completeness.
  const relationSet = new Set(
    dependencyScans.filter((scan) => !scan.truncated).map((scan) => scan.path),
  );
  const relationTruncatedFiles = dependencyScans
    .filter((scan) => scan.truncated)
    .map((scan) => scan.path);
  const relationMissingFiles = sourceFiles.filter((filePath) => !relationSet.has(filePath));
  const relationComplete = relationSet.size === sourceFiles.length && relationTruncatedFiles.length === 0;
  const ratio = (done, total) => total ? done / total : 1;
  const relations = {
    scanned: relationSet.size,
    analyzed: relationSet.size,
    total: sourceFiles.length,
    ratio: ratio(relationSet.size, sourceFiles.length),
    complete: relationComplete,
    truncated: !relationComplete,
    failed: relationMissingFiles.length,
    failedFiles: relationMissingFiles.slice(0, 100),
    truncatedFiles: relationTruncatedFiles.slice(0, 100),
  };
  const deepRead = {
    analyzed: analyzedSources.length,
    total: sourceFiles.length,
    ratio: ratio(analyzedSources.length, sourceFiles.length),
    complete: analyzedSources.length === sourceFiles.length,
    truncated: analyzedSources.length < sourceFiles.length,
  };
  const coreFiles = selectCoreFiles(sourceFiles.filter((filePath) => analyzedSet.has(filePath)), 12);
  const contentByPath = new Map(textFiles.map((file) => [file.path, file.content]));
  const coreContents = coreFiles.map((filePath) => ({ path: filePath, content: contentByPath.get(filePath) || '' }));
  const readmePath = textFiles
    .map((file) => file.path)
    .filter((filePath) => /^readme(?:\.|$)/i.test(path.posix.basename(filePath)))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0];
  const relationTruncated = !relationComplete;
  // Keep the interactive file graph bounded to the deeply read sample. The
  // compact whole-project scan is built separately and consumed only while
  // aggregating module relationships; returning its potentially 180k file edges
  // would both blur "deep read" semantics and create an unnecessarily large JSON
  // response for architecture mode.
  const dependencyGraph = buildDependencyGraph(allFiles, textFiles, {
    truncated: deepRead.truncated,
  });
  // Complete compact scans remain authoritative. Retained source bodies are a
  // correctness fallback when a scan is absent or explicitly truncated.
  const relationGraph = buildDependencyGraph(allFiles, textFiles, {
    truncated: relationTruncated,
    dependencyScans,
  });
  const effectiveRelationTruncated = relationTruncated || Boolean(relationGraph.stats?.truncated);
  relations.complete = !effectiveRelationTruncated;
  relations.truncated = effectiveRelationTruncated;
  const architectureIndex = buildArchitectureIndex(allFiles, textFiles, relationGraph, {
    truncated: effectiveRelationTruncated,
    relationScannedFiles: [...relationSet],
    relationScanTruncated: effectiveRelationTruncated,
    deepReadTruncated: deepRead.truncated,
    sourceRevision: payload.fingerprint || null,
  });
  const analysisMode = payload.analysisMode === 'architecture'
    || (payload.analysisMode !== 'standard' && architectureIndex.profile.recommendedMode === 'architecture')
    ? 'architecture'
    : 'standard';
  const callTreeData = analysisMode === 'architecture' ? null : generateCallTree(analyzedSources);

  dependencyGraph.coverage = {
    analyzed: deepRead.analyzed,
    total: deepRead.total,
    maxFiles: MAX_FILES,
    skippedLarge: Math.max(0, sourceFiles.length - analyzedSources.length),
    failedFetches: 0,
    failedFiles: sourceFiles.filter((filePath) => !analyzedSet.has(filePath)).slice(0, 100),
    truncated: deepRead.truncated,
    relations,
    deepRead,
    mode: analysisMode === 'architecture' ? 'local-architecture-sample' : 'local-upload',
  };
  dependencyGraph.stats.deepReadFileCount = analyzedSources.length;
  dependencyGraph.stats.relationScannedFileCount = relationSet.size;

  return {
    source: 'local',
    repoName: projectName(payload.projectName),
    defaultBranch: null,
    allFiles,
    coreFiles,
    coreContents,
    callTreeData,
    readme: readmePath ? contentByPath.get(readmePath) : '',
    dependencyGraph,
    architectureIndex,
    analysisMode,
    analysisPreference: payload.analysisPreference || payload.analysisMode || 'auto',
    localFingerprint: typeof payload.fingerprint === 'string' ? payload.fingerprint : null,
    projectProfile: payload.projectProfile || architectureIndex.profile,
    selectionMethod: 'heuristic',
  };
}

export function analyzeLocalModule(payload = {}) {
  const scope = new Set((payload.scopeFiles || []).map((filePath) => normalizePath(filePath)).filter(Boolean));
  const textFiles = scope.size
    ? (payload.textFiles || []).filter((file) => {
      try { return scope.has(normalizePath(file?.path)); } catch { return false; }
    })
    : (payload.textFiles || []);
  const result = analyzeLocalProject({
    ...payload,
    textFiles,
    dependencyScans: scope.size
      ? (payload.dependencyScans || []).filter((scan) => {
        try { return scope.has(normalizePath(scan?.path)); } catch { return false; }
      })
      : payload.dependencyScans,
    analysisMode: 'standard',
    analysisPreference: 'standard',
  });
  return {
    ...result.dependencyGraph,
    callTreeData: result.callTreeData,
    scope: {
      type: 'module',
      moduleId: payload.moduleId || null,
      files: [...scope],
    },
    coverage: {
      ...result.dependencyGraph.coverage,
      mode: 'local-module',
      analyzed: textFiles.filter((file) => isDependencySource(file.path)).length,
      total: scope.size || result.dependencyGraph.stats.fileCount,
    },
  };
}

export async function analyzeLocalProjectWithAI(payload = {}) {
  const result = analyzeLocalProject(payload);
  if (result.analysisMode === 'architecture') return result;
  if (!getAIConfig().aiCoreSelection) return result;

  try {
    const contentByPath = new Map();
    for (const file of payload.textFiles || []) {
      try {
        const filePath = normalizePath(file?.path);
        if (filePath && typeof file?.content === 'string') contentByPath.set(filePath, file.content);
      } catch { /* analyzeLocalProject 已负责返回具体的路径错误 */ }
    }
    const sourceFiles = result.dependencyGraph?.files || result.coreFiles;
    const coreFiles = await selectCoreFilesWithAI({
      projectName: result.repoName,
      readme: result.readme,
      codeFiles: sourceFiles,
      dependencies: result.dependencyGraph?.dependencies || {},
      fileInfos: result.dependencyGraph?.fileInfos || [],
      contents: sourceFiles.map((filePath) => ({ path: filePath, content: contentByPath.get(filePath) || '' })),
    });
    return {
      ...result,
      coreFiles,
      coreContents: coreFiles.map((filePath) => ({ path: filePath, content: contentByPath.get(filePath) || '' })),
      selectionMethod: 'ai',
    };
  } catch (error) {
    return {
      ...result,
      analysisWarning: `AI 核心文件识别不可用，已改用静态规则：${error.message || '未知错误'}`,
    };
  }
}
