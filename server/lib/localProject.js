import path from 'path';
import { buildDependencyGraph, isDependencySource } from './dependencyGraph.js';
import { selectCoreFiles } from './coreFiles.js';
import { generateCallTree } from '../../shared/analysis/symbolGraph.js';
import { getAIConfig } from './config.js';
import { selectCoreFilesWithAI } from './aiCoreFiles.js';
import { buildArchitectureIndex } from './architecture.js';

const MAX_FILES = 20000;
const MAX_TEXT_FILES = 2000;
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

  const sourceFiles = allFiles.filter(isDependencySource);
  const analyzedSources = textFiles.filter((file) => isDependencySource(file.path));
  if (!sourceFiles.length || !analyzedSources.length) throw new Error('项目中没有找到可分析的源代码文件');

  const analyzedSet = new Set(analyzedSources.map((file) => file.path));
  const coreFiles = selectCoreFiles(sourceFiles.filter((filePath) => analyzedSet.has(filePath)), 12);
  const contentByPath = new Map(textFiles.map((file) => [file.path, file.content]));
  const coreContents = coreFiles.map((filePath) => ({ path: filePath, content: contentByPath.get(filePath) || '' }));
  const readmePath = textFiles
    .map((file) => file.path)
    .filter((filePath) => /^readme(?:\.|$)/i.test(path.posix.basename(filePath)))
    .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b))[0];
  const truncated = analyzedSources.length < sourceFiles.length;
  const dependencyGraph = buildDependencyGraph(allFiles, textFiles, { truncated });
  const architectureIndex = buildArchitectureIndex(allFiles, textFiles, dependencyGraph, {
    truncated,
    sourceRevision: payload.fingerprint || null,
  });
  const analysisMode = payload.analysisMode === 'architecture'
    || (payload.analysisMode !== 'standard' && architectureIndex.profile.recommendedMode === 'architecture')
    ? 'architecture'
    : 'standard';
  const callTreeData = analysisMode === 'architecture' ? null : generateCallTree(analyzedSources);

  dependencyGraph.coverage = {
    analyzed: dependencyGraph.stats.analyzedFileCount,
    total: dependencyGraph.stats.fileCount,
    maxFiles: MAX_FILES,
    skippedLarge: Math.max(0, sourceFiles.length - analyzedSources.length),
    failedFetches: 0,
    failedFiles: sourceFiles.filter((filePath) => !analyzedSet.has(filePath)).slice(0, 100),
    mode: analysisMode === 'architecture' ? 'local-architecture-sample' : 'local-upload',
  };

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
