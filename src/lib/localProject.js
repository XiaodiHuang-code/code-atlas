import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import {
  DEPENDENCY_SCANNER_VERSION,
  isDependencySourcePath,
  scanDependencyFile,
} from '../../shared/analysis/dependencyScanner.js';
import { AUTO_ARCHITECTURE_THRESHOLDS } from '../../shared/analysis/projectScale.js';
import { registerPreparedLocalProject } from './localProjectSourceRegistry.js';

export const LOCAL_IMPORT_LIMITS = Object.freeze({
  archiveBytes: 120 * 1024 * 1024,
  fileCount: 20000,
  textFileCount: 2000,
  architectureTextFileCount: 1800,
  textFileBytes: 400 * 1024,
  architectureRelationFileBytes: 2 * 1024 * 1024,
  architectureRelationImports: 180000,
  architectureRelationScanBytes: 6 * 1024 * 1024,
  totalTextBytes: 6 * 1024 * 1024,
  architectureTextBytes: 12 * 1024 * 1024,
  architectureRelationBytes: 96 * 1024 * 1024,
});

const TEXT_EXTENSIONS = new Set([
  '.py', '.pyi', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts',
  '.vue', '.svelte', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.cc', '.cpp',
  '.cxx', '.h', '.hh', '.hpp', '.css', '.scss', '.sass', '.less', '.html', '.htm',
  '.md', '.mdx', '.txt', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini',
  '.cfg', '.conf', '.xml', '.sh', '.bash', '.zsh', '.fish', '.ps1', '.bat', '.cmd',
  '.sql', '.graphql', '.gql', '.proto', '.ipynb', '.gradle', '.properties',
  '.lua', '.rb', '.php', '.swift', '.cs', '.fs', '.fsx', '.dart', '.scala', '.ex',
  '.exs', '.hs', '.clj', '.cljs', '.r', '.sol',
]);

const TEXT_FILENAMES = new Set([
  'dockerfile', 'makefile', 'cmakelists.txt', 'license', 'copying', 'notice',
  'go.mod', 'go.sum', 'cargo.toml', 'cargo.lock', 'package.json', 'tsconfig.json',
  'jsconfig.json', 'pyproject.toml', 'requirements.txt', '.gitignore', '.dockerignore',
]);

const MANIFEST_FILENAMES = new Set([
  'package.json', 'pnpm-workspace.yaml', 'turbo.json', 'nx.json', 'lerna.json',
  'cargo.toml', 'go.work', 'go.mod', 'pyproject.toml', 'pom.xml',
  'settings.gradle', 'settings.gradle.kts', 'build.gradle', 'build.gradle.kts',
  'workspace', 'module.bazel', 'docker-compose.yml', 'docker-compose.yaml',
]);

const SOURCE_EXTENSIONS = new Set([
  '.py', '.pyi', '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts',
  '.vue', '.svelte', '.go', '.rs', '.java', '.kt', '.kts', '.c', '.cc', '.cpp',
  '.cxx', '.h', '.hh', '.hpp', '.css', '.scss', '.sass', '.less', '.sh', '.bash',
  '.zsh', '.fish', '.lua', '.rb', '.php', '.swift', '.cs', '.fs', '.fsx', '.dart',
  '.scala', '.ex', '.exs', '.hs', '.clj', '.cljs', '.r', '.sql', '.proto', '.sol', '.ipynb',
]);

const ARCHITECTURE_THRESHOLDS = Object.freeze({
  totalFiles: AUTO_ARCHITECTURE_THRESHOLDS.totalFiles,
  sourceFiles: AUTO_ARCHITECTURE_THRESHOLDS.sourceFiles,
  declaredModules: AUTO_ARCHITECTURE_THRESHOLDS.modules,
});

const IGNORED_SEGMENTS = new Set([
  '.git', 'node_modules', 'vendor', 'vendors', 'dist', 'build', 'coverage', '.next',
  '.nuxt', '.venv', 'venv', '__pycache__', 'target', 'out', '.idea', '.vscode',
]);

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

function baseName(filePath) {
  return filePath.split('/').at(-1) || '';
}

function extension(filePath) {
  const name = baseName(filePath);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function safeProjectName(value) {
  const clean = String(value || '')
    .replace(/\.zip$/i, '')
    .replace(/[\u0000-\u001f/\\:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, 80) || '本地项目';
}

export function normalizeLocalPath(rawPath) {
  const value = String(rawPath || '').replaceAll('\\', '/').replace(/^\.\//, '');
  if (!value || value.length > 500 || value.includes('\0') || value.startsWith('/') || /^[A-Za-z]:\//.test(value)) {
    throw new Error(`项目包含不安全路径：${rawPath || '(空路径)'}`);
  }
  const parts = value.split('/').filter((part) => part && part !== '.');
  if (parts.some((part) => part === '..')) throw new Error(`项目包含路径穿越：${rawPath}`);
  return parts.join('/');
}

function isIgnoredPath(filePath) {
  return filePath.split('/').some((part) => IGNORED_SEGMENTS.has(part.toLowerCase()));
}

function isSensitivePath(filePath) {
  const name = baseName(filePath).toLowerCase();
  if (name === '.env' || (name.startsWith('.env.') && name !== '.env.example')) return true;
  return /^(?:id_rsa|id_dsa|id_ecdsa|id_ed25519)$/.test(name) || /\.(?:pem|p12|pfx|key)$/i.test(name);
}

function isTextPath(filePath) {
  const name = baseName(filePath).toLowerCase();
  return TEXT_EXTENSIONS.has(extension(filePath)) || TEXT_FILENAMES.has(name) || MANIFEST_FILENAMES.has(name) || /^readme(?:\.|$)/i.test(name);
}

function isSourcePath(filePath) {
  return SOURCE_EXTENSIONS.has(extension(filePath));
}

function isManifestPath(filePath) {
  return MANIFEST_FILENAMES.has(baseName(filePath).toLowerCase());
}

function directory(filePath) {
  const parts = filePath.split('/');
  parts.pop();
  return parts.join('/');
}

export function profileLocalProject(allFiles = []) {
  const files = [...new Set(allFiles.filter(Boolean))];
  const sourceFiles = files.filter(isSourcePath).length;
  const manifestRoots = new Set(files.filter(isManifestPath).map(directory).filter(Boolean));
  const declaredModules = manifestRoots.size;
  const recommendedMode = files.length >= ARCHITECTURE_THRESHOLDS.totalFiles
    || sourceFiles >= ARCHITECTURE_THRESHOLDS.sourceFiles
    || declaredModules >= ARCHITECTURE_THRESHOLDS.declaredModules
    ? 'architecture'
    : 'standard';
  return {
    totalFiles: files.length,
    sourceFiles,
    declaredModules,
    recommendedMode,
    thresholds: ARCHITECTURE_THRESHOLDS,
  };
}

function effectiveAnalysisMode(preference, profile) {
  if (preference === 'architecture' || preference === 'standard') return preference;
  return profile.recommendedMode;
}

function containingManifestRoot(filePath, roots) {
  return roots.find((root) => filePath === root || filePath.startsWith(`${root}/`)) || '(root)';
}

function orderArchitectureEntries(entries, allFiles) {
  const roots = allFiles
    .filter(isManifestPath)
    .map(directory)
    .filter(Boolean)
    .sort((a, b) => b.length - a.length || a.localeCompare(b));
  const balanceByModule = (values) => {
    const groups = new Map();
    for (const entry of values) {
      const root = containingManifestRoot(entry.path, roots);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(entry);
    }
    const queues = [...groups.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([, groupEntries]) => groupEntries.sort((a, b) => a.path.localeCompare(b.path)));
    const balanced = [];
    let remaining = true;
    while (remaining) {
      remaining = false;
      for (const queue of queues) {
        const next = queue.shift();
        if (!next) continue;
        balanced.push(next);
        remaining = true;
      }
    }
    return balanced;
  };

  const manifests = entries.filter((entry) => isManifestPath(entry.path));
  const sources = entries.filter((entry) => !isManifestPath(entry.path) && isSourcePath(entry.path));
  const readmes = entries.filter((entry) => !isManifestPath(entry.path)
    && !isSourcePath(entry.path)
    && /^readme(?:\.|$)/i.test(baseName(entry.path)));
  const others = entries.filter((entry) => !isManifestPath(entry.path)
    && !isSourcePath(entry.path)
    && !/^readme(?:\.|$)/i.test(baseName(entry.path)));
  return [
    ...manifests.sort((a, b) => a.path.localeCompare(b.path)),
    ...balanceByModule(sources),
    ...readmes.sort((a, b) => a.path.localeCompare(b.path)),
    ...balanceByModule(others),
  ];
}

function looksBinary(bytes) {
  const sample = bytes.subarray(0, Math.min(bytes.length, 8192));
  for (const byte of sample) if (byte === 0) return true;
  return false;
}

function stripRoot(filePath, root) {
  if (!root) return filePath;
  return filePath === root ? '' : filePath.startsWith(`${root}/`) ? filePath.slice(root.length + 1) : filePath;
}

function enforceCount(count, limit, label) {
  if (count > limit) throw new Error(`${label}超过限制（最多 ${limit} 个）`);
}

async function collectFiles(entries, { projectName, root = '', getBytes, analysisMode = 'auto', fingerprintSeed = '' }) {
  const allFiles = [];
  const textFiles = [];
  const dependencyScans = [];
  const seen = new Set();
  const normalizedEntries = [];
  const readers = new Map();
  let totalTextBytes = 0;
  let skippedIgnored = 0;
  let skippedSensitive = 0;
  let skippedLarge = 0;
  let skippedBinary = 0;
  let skippedBudget = 0;
  let relationBytes = 0;
  let relationImportCount = 0;
  let relationScanBytes = 0;
  const relationFailedFiles = [];
  const relationTruncatedFiles = [];

  function retainDependencyScan(rawScan) {
    const remainingImports = Math.max(0, LOCAL_IMPORT_LIMITS.architectureRelationImports - relationImportCount);
    const scan = rawScan.imports.length > remainingImports
      ? { ...rawScan, imports: rawScan.imports.slice(0, remainingImports), truncated: true }
      : rawScan;
    const scanBytes = encoder.encode(JSON.stringify(scan)).length;
    if (relationScanBytes + scanBytes > LOCAL_IMPORT_LIMITS.architectureRelationScanBytes) return null;
    relationImportCount += scan.imports.length;
    relationScanBytes += scanBytes;
    dependencyScans.push(scan);
    return scan;
  }

  for (const entry of entries) {
    const normalized = stripRoot(normalizeLocalPath(entry.path), root);
    if (!normalized || normalized.endsWith('/')) continue;
    if (isIgnoredPath(normalized)) { skippedIgnored += 1; continue; }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    allFiles.push(normalized);
    enforceCount(allFiles.length, LOCAL_IMPORT_LIMITS.fileCount, '项目文件数');
    normalizedEntries.push({ ...entry, sourcePath: entry.path, path: normalized });
  }

  if (!allFiles.length) throw new Error('没有找到可导入的项目文件');
  const profile = profileLocalProject(allFiles);
  const selectedMode = effectiveAnalysisMode(analysisMode, profile);
  const maxTextFiles = selectedMode === 'architecture'
    ? LOCAL_IMPORT_LIMITS.architectureTextFileCount
    : LOCAL_IMPORT_LIMITS.textFileCount;
  const maxTextBytes = selectedMode === 'architecture'
    ? LOCAL_IMPORT_LIMITS.architectureTextBytes
    : LOCAL_IMPORT_LIMITS.totalTextBytes;
  const readableEntries = normalizedEntries.filter((entry) => {
    if (isSensitivePath(entry.path)) { skippedSensitive += 1; return false; }
    if (!isTextPath(entry.path)) return false;
    if ((entry.size || 0) > LOCAL_IMPORT_LIMITS.textFileBytes) { skippedLarge += 1; return false; }
    if (entry.available === false) { skippedBudget += 1; return false; }
    readers.set(entry.path, async () => getBytes(entry));
    return true;
  });
  const orderedEntries = selectedMode === 'architecture'
    ? orderArchitectureEntries(readableEntries, allFiles)
    : readableEntries;

  for (const entry of orderedEntries) {
    if (textFiles.length >= maxTextFiles) {
      if (selectedMode === 'standard') enforceCount(textFiles.length + 1, maxTextFiles, '可解析文本文件数');
      skippedBudget += 1;
      continue;
    }
    const bytes = await getBytes(entry);
    if (!(bytes instanceof Uint8Array)) {
      readers.delete(entry.path);
      skippedBudget += 1;
      continue;
    }
    if (bytes.length > LOCAL_IMPORT_LIMITS.textFileBytes) { skippedLarge += 1; continue; }
    if (looksBinary(bytes)) { skippedBinary += 1; continue; }
    if (totalTextBytes + bytes.length > maxTextBytes) {
      if (selectedMode === 'standard') throw new Error(`可解析文本总量超过 ${maxTextBytes / 1024 / 1024} MB 限制；请改用架构分析`);
      skippedBudget += 1;
      continue;
    }
    totalTextBytes += bytes.length;
    textFiles.push({ path: entry.path, content: decoder.decode(bytes) });
  }

  if (!textFiles.length) throw new Error('没有找到可读取的代码或文本文件');
  const sourceFiles = allFiles.filter(isDependencySourcePath);
  const retainedContents = new Map(textFiles.map((file) => [file.path, file.content]));
  if (selectedMode === 'architecture') {
    const relationEntries = orderArchitectureEntries(
      normalizedEntries.filter((entry) => isDependencySourcePath(entry.path)),
      allFiles,
    );
    for (const entry of relationEntries) {
      let content = retainedContents.get(entry.path);
      if (content == null) {
        if (isSensitivePath(entry.path)
          || entry.available === false
          || (entry.size || 0) > LOCAL_IMPORT_LIMITS.architectureRelationFileBytes
          || ((entry.size || 0) > 0
            && relationBytes + entry.size > LOCAL_IMPORT_LIMITS.architectureRelationBytes)) {
          relationFailedFiles.push(entry.path);
          continue;
        }
        let bytes;
        try {
          bytes = await getBytes(entry);
        } catch {
          relationFailedFiles.push(entry.path);
          continue;
        }
        if (!(bytes instanceof Uint8Array)
          || bytes.length > LOCAL_IMPORT_LIMITS.architectureRelationFileBytes
          || looksBinary(bytes)) {
          relationFailedFiles.push(entry.path);
          continue;
        }
        if (relationBytes + bytes.length > LOCAL_IMPORT_LIMITS.architectureRelationBytes) {
          relationFailedFiles.push(entry.path);
          continue;
        }
        relationBytes += bytes.length;
        content = decoder.decode(bytes);
      } else {
        relationBytes += encoder.encode(content).length;
      }
      const scan = retainDependencyScan(scanDependencyFile(entry.path, content));
      if (!scan) { relationFailedFiles.push(entry.path); continue; }
      if (scan.truncated) relationTruncatedFiles.push(entry.path);
    }
  } else {
    for (const file of textFiles) {
      if (!isDependencySourcePath(file.path)) continue;
      relationBytes += encoder.encode(file.content).length;
      const scan = retainDependencyScan(scanDependencyFile(file.path, file.content));
      if (!scan) { relationFailedFiles.push(file.path); continue; }
      if (scan.truncated) relationTruncatedFiles.push(file.path);
    }
  }
  const relationAnalyzed = dependencyScans.length - relationTruncatedFiles.length;
  const deepReadAnalyzed = textFiles.filter((file) => isDependencySourcePath(file.path)).length;
  const relationComplete = relationAnalyzed === sourceFiles.length
    && relationFailedFiles.length === 0
    && relationTruncatedFiles.length === 0;
  const fingerprint = await fingerprintProject(
    allFiles,
    textFiles,
    dependencyScans,
    normalizedEntries,
    {
      seed: fingerprintSeed,
      analysisMode: selectedMode,
      scannerVersion: DEPENDENCY_SCANNER_VERSION,
    },
  );
  registerPreparedLocalProject(fingerprint, readers);
  return {
    projectName: safeProjectName(projectName),
    allFiles,
    textFiles,
    dependencyScans,
    fingerprint,
    analysisMode: selectedMode,
    analysisPreference: analysisMode,
    projectProfile: profile,
    importSummary: {
      totalFiles: allFiles.length,
      textFiles: textFiles.length,
      totalTextBytes,
      skippedIgnored,
      skippedSensitive,
      skippedLarge,
      skippedBinary,
      skippedBudget,
      analysisMode: selectedMode,
      requestedMode: analysisMode,
      profile,
      relations: {
        scanned: relationAnalyzed,
        analyzed: relationAnalyzed,
        total: sourceFiles.length,
        ratio: sourceFiles.length ? relationAnalyzed / sourceFiles.length : 1,
        complete: relationComplete,
        truncated: !relationComplete,
        failed: relationFailedFiles.length,
        failedFiles: relationFailedFiles.slice(0, 100),
        truncatedFiles: relationTruncatedFiles.slice(0, 100),
        bytes: relationBytes,
        scanPayloadBytes: relationScanBytes,
      },
      deepRead: {
        analyzed: deepReadAnalyzed,
        total: sourceFiles.length,
        ratio: sourceFiles.length ? deepReadAnalyzed / sourceFiles.length : 1,
        complete: deepReadAnalyzed === sourceFiles.length,
        truncated: deepReadAnalyzed < sourceFiles.length,
        bytes: totalTextBytes,
      },
    },
  };
}

function stableDependencyScanSummary(dependencyScans = []) {
  const compareText = (left, right) => left < right ? -1 : left > right ? 1 : 0;
  return JSON.stringify(dependencyScans
    .map((scan) => ({
      path: scan.path,
      truncated: scan.truncated === true,
      imports: (scan.imports || [])
        .map((item) => ({
          kind: item.kind,
          specifier: item.specifier,
          ...(Number.isInteger(item.level) ? { level: item.level } : {}),
          ...(Array.isArray(item.names) && item.names.length ? { names: [...item.names].sort() } : {}),
        }))
        .sort((left, right) => compareText(JSON.stringify(left), JSON.stringify(right))),
    }))
    .sort((left, right) => compareText(left.path, right.path)));
}

async function fingerprintProject(allFiles, textFiles, dependencyScans, entries = [], options = {}) {
  const contentMap = new Map(textFiles.map((file) => [file.path, file.content]));
  const metadata = new Map(entries.map((entry) => [entry.path, `${entry.size || 0}:${entry.lastModified || 0}`]));
  const scanSummary = stableDependencyScanSummary(dependencyScans);
  const signature = [
    options.seed || '',
    `analysis-mode:${options.analysisMode || 'unknown'}`,
    `dependency-scanner:${options.scannerVersion || 'unknown'}`,
    `dependency-scans:${scanSummary}`,
    [...allFiles].sort().map((filePath) => `${filePath}\0${metadata.get(filePath) || ''}\0${contentMap.get(filePath) || ''}`).join('\0\0'),
  ].join('\0');
  const bytes = encoder.encode(signature);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export async function prepareLocalDirectory(files, { analysisMode = 'auto' } = {}) {
  const list = Array.from(files || []);
  if (!list.length) throw new Error('没有选择本地文件夹');
  const rawPaths = list.map((file) => file.webkitRelativePath || file.name);
  const firstRoot = normalizeLocalPath(rawPaths[0]).split('/')[0];
  const hasDirectoryPaths = rawPaths.every((filePath) => normalizeLocalPath(filePath).startsWith(`${firstRoot}/`));
  const entries = list.map((file, index) => ({ file, path: rawPaths[index], size: file.size, lastModified: file.lastModified || 0 }));
  return collectFiles(entries, {
    projectName: hasDirectoryPaths ? firstRoot : '本地项目',
    root: hasDirectoryPaths ? firstRoot : '',
    getBytes: async (entry) => new Uint8Array(await entry.file.arrayBuffer()),
    analysisMode,
    fingerprintSeed: `directory:${hasDirectoryPaths ? firstRoot : 'local'}`,
  });
}

class SkipStoredZipEntry {
  static compression = 0;

  push(_chunk, final) {
    if (final) this.ondata?.(null, new Uint8Array(), true);
  }
}

class SkipDeflatedZipEntry extends SkipStoredZipEntry {
  static compression = 8;
}

function registerZipDecoder(unzipper, compression, capture) {
  if (compression === 0) unzipper.register(capture ? UnzipPassThrough : SkipStoredZipEntry);
  else if (compression === 8) unzipper.register(capture ? UnzipInflate : SkipDeflatedZipEntry);
  else throw new Error(`ZIP 包含不支持的压缩方式：${compression}`);
}

async function streamZipFile(file, onFile, { shouldStop } = {}) {
  if (typeof file?.stream !== 'function') throw new Error('当前浏览器不支持流式读取 ZIP');
  let callbackError = null;
  let unzipper;
  unzipper = new Unzip((entry) => {
    try {
      onFile(entry, unzipper);
    } catch (error) {
      callbackError = error;
      throw error;
    }
  });
  const reader = file.stream().getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array
        ? value
        : new Uint8Array(value.buffer || value, value.byteOffset || 0, value.byteLength);
      unzipper.push(chunk, false);
      if (callbackError) throw callbackError;
      if (shouldStop?.()) {
        await reader.cancel();
        return;
      }
    }
    unzipper.push(new Uint8Array(), true);
    if (callbackError) throw callbackError;
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

function joinByteChunks(chunks, totalBytes) {
  const result = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

async function inspectZipFile(file) {
  const entries = [];
  const directories = new Set();
  let skippedIgnored = 0;
  await streamZipFile(file, (entry, unzipper) => {
    const normalized = normalizeLocalPath(entry.name.replace(/\/$/, ''));
    registerZipDecoder(unzipper, entry.compression, false);
    entry.ondata = (error) => { if (error) throw error; };
    entry.start();
    if (entry.name.endsWith('/')) {
      directories.add(`${normalized}/`);
      return;
    }
    if (isIgnoredPath(normalized)) {
      skippedIgnored += 1;
      return;
    }
    entries.push({
      sourcePath: normalized,
      size: Number.isFinite(entry.originalSize) && entry.originalSize >= 0 ? entry.originalSize : 0,
      sizeKnown: Number.isFinite(entry.originalSize) && entry.originalSize >= 0,
    });
    enforceCount(entries.length, LOCAL_IMPORT_LIMITS.fileCount, 'ZIP 文件数');
  });
  return { entries, directories, skippedIgnored };
}

function orderZipDeepEntries(entries, allFiles) {
  const manifests = entries.filter((entry) => isManifestPath(entry.path));
  const sources = entries.filter((entry) => !isManifestPath(entry.path) && isDependencySourcePath(entry.path));
  const readmes = entries.filter((entry) => !isManifestPath(entry.path)
    && !isDependencySourcePath(entry.path)
    && /^readme(?:\.|$)/i.test(baseName(entry.path)));
  const others = entries.filter((entry) => !isManifestPath(entry.path)
    && !isDependencySourcePath(entry.path)
    && !/^readme(?:\.|$)/i.test(baseName(entry.path)));
  return [
    ...manifests.sort((left, right) => left.path.localeCompare(right.path)),
    ...orderArchitectureEntries(sources, allFiles),
    ...readmes.sort((left, right) => left.path.localeCompare(right.path)),
    ...others.sort((left, right) => left.path.localeCompare(right.path)),
  ];
}

async function readZipEntry(file, targetPath, maxBytes = LOCAL_IMPORT_LIMITS.textFileBytes) {
  let result = null;
  let finished = false;
  await streamZipFile(file, (entry, unzipper) => {
    const entryPath = normalizeLocalPath(entry.name.replace(/\/$/, ''));
    const capture = !entry.name.endsWith('/') && entryPath === targetPath;
    registerZipDecoder(unzipper, entry.compression, capture);
    if (!capture) {
      entry.ondata = (error) => { if (error) throw error; };
      entry.start();
      return;
    }
    const chunks = [];
    let totalBytes = 0;
    let overflow = false;
    entry.ondata = (error, chunk, final) => {
      if (error) throw error;
      if (chunk?.length && !overflow) {
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) {
          overflow = true;
          chunks.length = 0;
        } else {
          chunks.push(new Uint8Array(chunk));
        }
      }
      if (final) {
        result = overflow ? null : joinByteChunks(chunks, totalBytes);
        finished = true;
      }
    };
    entry.start();
  }, { shouldStop: () => finished });
  return result;
}

async function readZipEntries(file, requestedPaths, entriesByPath, options = {}) {
  const maxFiles = Math.max(1, options.maxFiles || requestedPaths.length || 1);
  const maxFileBytes = Math.max(1, options.maxFileBytes || LOCAL_IMPORT_LIMITS.textFileBytes);
  const maxTotalBytes = Math.max(1, options.maxTotalBytes || LOCAL_IMPORT_LIMITS.architectureTextBytes);
  const selectedBySourcePath = new Map();
  const failedFiles = new Set();
  const skippedPaths = new Set();
  let reservedBytes = 0;
  let truncated = false;

  const uniquePaths = [...new Set(requestedPaths.filter(Boolean))];
  for (let index = 0; index < uniquePaths.length; index += 1) {
    const filePath = uniquePaths[index];
    const entry = entriesByPath.get(filePath);
    if (!entry) {
      failedFiles.add(filePath);
      continue;
    }
    if (entry.sizeKnown && entry.size > maxFileBytes) {
      failedFiles.add(filePath);
      continue;
    }
    // Streaming ZIPs may omit originalSize from the local header. Do not assume
    // every such entry consumes the per-file maximum; the actual aggregate is
    // enforced while each selected entry finishes below.
    const reservedFileBytes = entry.sizeKnown ? entry.size : 0;
    if (selectedBySourcePath.size >= maxFiles || reservedBytes + reservedFileBytes > maxTotalBytes) {
      truncated = true;
      for (const remainingPath of uniquePaths.slice(index)) skippedPaths.add(remainingPath);
      break;
    }
    selectedBySourcePath.set(entry.sourcePath, { entry, filePath });
    reservedBytes += reservedFileBytes;
  }

  if (!selectedBySourcePath.size) {
    return {
      files: new Map(),
      failedFiles: [...failedFiles],
      skippedPaths: [...skippedPaths],
      truncated,
    };
  }

  const files = new Map();
  const startedSources = new Set();
  const completedSources = new Set();
  let retainedBytes = 0;
  await streamZipFile(file, (zipEntry, unzipper) => {
    const sourcePath = normalizeLocalPath(zipEntry.name.replace(/\/$/, ''));
    const target = startedSources.has(sourcePath) ? null : selectedBySourcePath.get(sourcePath);
    registerZipDecoder(unzipper, zipEntry.compression, Boolean(target));
    if (!target || zipEntry.name.endsWith('/')) {
      zipEntry.ondata = (error) => { if (error) throw error; };
      zipEntry.start();
      return;
    }

    startedSources.add(sourcePath);
    const chunks = [];
    let totalBytes = 0;
    let overflow = false;
    zipEntry.ondata = (error, chunk, final) => {
      if (error) {
        failedFiles.add(target.filePath);
        completedSources.add(sourcePath);
        return;
      }
      if (chunk?.length && !overflow) {
        totalBytes += chunk.length;
        if (totalBytes > maxFileBytes) {
          overflow = true;
          chunks.length = 0;
        } else {
          chunks.push(new Uint8Array(chunk));
        }
      }
      if (!final) return;
      if (overflow) failedFiles.add(target.filePath);
      else if (retainedBytes + totalBytes > maxTotalBytes) {
        skippedPaths.add(target.filePath);
        truncated = true;
      } else {
        files.set(target.filePath, joinByteChunks(chunks, totalBytes));
        retainedBytes += totalBytes;
      }
      completedSources.add(sourcePath);
    };
    zipEntry.start();
  }, { shouldStop: () => completedSources.size === selectedBySourcePath.size });

  for (const { filePath } of selectedBySourcePath.values()) {
    if (!files.has(filePath) && !failedFiles.has(filePath) && !skippedPaths.has(filePath)) {
      failedFiles.add(filePath);
    }
  }
  return {
    files,
    failedFiles: [...failedFiles],
    skippedPaths: [...skippedPaths],
    truncated,
  };
}

export async function prepareLocalZip(file, { analysisMode = 'auto' } = {}) {
  if (!file) throw new Error('没有选择 ZIP 文件');
  if (!/\.zip$/i.test(file.name || '')) throw new Error('请选择 .zip 格式的项目压缩包');
  if ((file.size || 0) > LOCAL_IMPORT_LIMITS.archiveBytes) {
    throw new Error(`ZIP 文件超过 ${LOCAL_IMPORT_LIMITS.archiveBytes / 1024 / 1024} MB 限制`);
  }

  const inspected = await inspectZipFile(file);
  const archivePaths = inspected.entries.map((entry) => entry.sourcePath);
  const first = archivePaths[0]?.split('/')[0] || '';
  const sharedRoot = first && archivePaths.every((filePath) => filePath.startsWith(`${first}/`));
  const zipBase = safeProjectName(file.name);
  const explicitRoot = inspected.directories.has(`${first}/`) || first.toLowerCase() === zipBase.toLowerCase();
  const root = sharedRoot && explicitRoot ? first : '';
  const normalizedEntries = [];
  const allFiles = [];
  const seen = new Set();
  for (const entry of inspected.entries) {
    const normalized = stripRoot(entry.sourcePath, root);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    allFiles.push(normalized);
    normalizedEntries.push({
      ...entry,
      path: normalized,
      lastModified: file.lastModified || 0,
    });
  }
  if (!allFiles.length) throw new Error('没有找到可导入的项目文件');

  const profile = profileLocalProject(allFiles);
  const selectedMode = effectiveAnalysisMode(analysisMode, profile);
  const maxTextFiles = selectedMode === 'architecture'
    ? LOCAL_IMPORT_LIMITS.architectureTextFileCount
    : LOCAL_IMPORT_LIMITS.textFileCount;
  const maxTextBytes = selectedMode === 'architecture'
    ? LOCAL_IMPORT_LIMITS.architectureTextBytes
    : LOCAL_IMPORT_LIMITS.totalTextBytes;
  const readers = new Map();
  const deepCandidates = [];
  let skippedSensitive = 0;
  let skippedLarge = 0;
  for (const entry of normalizedEntries) {
    if (isSensitivePath(entry.path)) { skippedSensitive += 1; continue; }
    if (!isTextPath(entry.path)) continue;
    if (entry.sizeKnown && entry.size > LOCAL_IMPORT_LIMITS.textFileBytes) {
      skippedLarge += 1;
      continue;
    }
    deepCandidates.push(entry);
    readers.set(entry.path, () => readZipEntry(file, entry.sourcePath));
  }

  const deepOrder = selectedMode === 'architecture'
    ? orderZipDeepEntries(deepCandidates, allFiles)
    : deepCandidates;
  const selectedDeep = new Set();
  let reservedDeepBytes = 0;
  let skippedBudget = 0;
  for (const entry of deepOrder) {
    if (selectedDeep.size >= maxTextFiles) {
      if (selectedMode === 'standard') enforceCount(selectedDeep.size + 1, maxTextFiles, '可解析文本文件数');
      skippedBudget += 1;
      continue;
    }
    if (entry.sizeKnown && reservedDeepBytes + entry.size > maxTextBytes) {
      if (selectedMode === 'standard') throw new Error(`可解析文本总量超过 ${maxTextBytes / 1024 / 1024} MB 限制；请改用架构分析`);
      skippedBudget += 1;
      continue;
    }
    selectedDeep.add(entry.sourcePath);
    if (entry.sizeKnown) reservedDeepBytes += entry.size;
  }

  const sourceFiles = allFiles.filter(isDependencySourcePath);
  const sourceEntries = orderArchitectureEntries(
    normalizedEntries.filter((entry) => isDependencySourcePath(entry.path)),
    allFiles,
  );
  const selectedRelations = new Set();
  const relationFailedFiles = new Set();
  let reservedRelationBytes = 0;
  if (selectedMode === 'architecture') {
    for (const entry of sourceEntries) {
      if (isSensitivePath(entry.path)
        || (entry.sizeKnown && entry.size > LOCAL_IMPORT_LIMITS.architectureRelationFileBytes)
        || (entry.sizeKnown && reservedRelationBytes + entry.size > LOCAL_IMPORT_LIMITS.architectureRelationBytes)) {
        relationFailedFiles.add(entry.path);
        continue;
      }
      selectedRelations.add(entry.sourcePath);
      if (entry.sizeKnown) reservedRelationBytes += entry.size;
    }
  } else {
    for (const entry of sourceEntries) if (selectedDeep.has(entry.sourcePath)) selectedRelations.add(entry.sourcePath);
  }

  const extractionPlans = new Map();
  for (const entry of normalizedEntries) {
    const deep = selectedDeep.has(entry.sourcePath);
    const relation = selectedRelations.has(entry.sourcePath);
    if (deep || relation) extractionPlans.set(entry.sourcePath, { entry, deep, relation });
  }

  const textFiles = [];
  const dependencyScans = [];
  const relationTruncatedFiles = new Set();
  let totalTextBytes = 0;
  let relationBytes = 0;
  let relationImportCount = 0;
  let relationScanBytes = 0;
  let skippedBinary = 0;
  const processedExtractions = new Set();

  function retainZipDependencyScan(rawScan) {
    const remainingImports = Math.max(0, LOCAL_IMPORT_LIMITS.architectureRelationImports - relationImportCount);
    const scan = rawScan.imports.length > remainingImports
      ? { ...rawScan, imports: rawScan.imports.slice(0, remainingImports), truncated: true }
      : rawScan;
    const scanBytes = encoder.encode(JSON.stringify(scan)).length;
    if (relationScanBytes + scanBytes > LOCAL_IMPORT_LIMITS.architectureRelationScanBytes) return null;
    dependencyScans.push(scan);
    relationImportCount += scan.imports.length;
    relationScanBytes += scanBytes;
    return scan;
  }

  await streamZipFile(file, (zipEntry, unzipper) => {
    const sourcePath = normalizeLocalPath(zipEntry.name.replace(/\/$/, ''));
    const plan = processedExtractions.has(sourcePath) ? null : extractionPlans.get(sourcePath);
    if (plan) processedExtractions.add(sourcePath);
    registerZipDecoder(unzipper, zipEntry.compression, Boolean(plan));
    if (!plan || zipEntry.name.endsWith('/')) {
      zipEntry.ondata = (error) => { if (error) throw error; };
      zipEntry.start();
      return;
    }
    const maxBytes = plan.relation
      ? LOCAL_IMPORT_LIMITS.architectureRelationFileBytes
      : LOCAL_IMPORT_LIMITS.textFileBytes;
    const chunks = [];
    let extractedBytes = 0;
    let overflow = false;
    zipEntry.ondata = (error, chunk, final) => {
      if (error) {
        if (plan.relation) relationFailedFiles.add(plan.entry.path);
        return;
      }
      if (chunk?.length && !overflow) {
        extractedBytes += chunk.length;
        if (extractedBytes > maxBytes) {
          overflow = true;
          chunks.length = 0;
        } else {
          chunks.push(new Uint8Array(chunk));
        }
      }
      if (!final) return;
      if (overflow) {
        if (plan.relation) relationFailedFiles.add(plan.entry.path);
        if (plan.deep) skippedLarge += 1;
        return;
      }
      const bytes = joinByteChunks(chunks, extractedBytes);
      if (looksBinary(bytes)) {
        if (plan.relation) relationFailedFiles.add(plan.entry.path);
        if (plan.deep) skippedBinary += 1;
        return;
      }
      const content = decoder.decode(bytes);
      if (plan.relation) {
        if (relationBytes + bytes.length > LOCAL_IMPORT_LIMITS.architectureRelationBytes) {
          relationFailedFiles.add(plan.entry.path);
        } else {
          relationBytes += bytes.length;
          const scan = retainZipDependencyScan(scanDependencyFile(plan.entry.path, content));
          if (!scan) relationFailedFiles.add(plan.entry.path);
          else if (scan.truncated) relationTruncatedFiles.add(plan.entry.path);
        }
      }
      if (plan.deep) {
        if (bytes.length > LOCAL_IMPORT_LIMITS.textFileBytes || totalTextBytes + bytes.length > maxTextBytes) {
          if (selectedMode === 'standard') throw new Error(`可解析文本总量超过 ${maxTextBytes / 1024 / 1024} MB 限制；请改用架构分析`);
          skippedBudget += 1;
        } else if (textFiles.length < maxTextFiles) {
          totalTextBytes += bytes.length;
          textFiles.push({ path: plan.entry.path, content });
        }
      }
    };
    zipEntry.start();
  });

  if (!textFiles.length) throw new Error('没有找到可读取的代码或文本文件');
  const fullyScannedPaths = new Set(dependencyScans.filter((scan) => !scan.truncated).map((scan) => scan.path));
  for (const sourcePath of sourceFiles) if (!fullyScannedPaths.has(sourcePath)) relationFailedFiles.add(sourcePath);
  const relationAnalyzed = fullyScannedPaths.size;
  const deepReadAnalyzed = textFiles.filter((entry) => isDependencySourcePath(entry.path)).length;
  const relationComplete = relationAnalyzed === sourceFiles.length
    && relationFailedFiles.size === 0
    && relationTruncatedFiles.size === 0;
  const fingerprint = await fingerprintProject(
    allFiles,
    textFiles,
    dependencyScans,
    normalizedEntries,
    {
      seed: `zip:${file.name || ''}:${file.size || 0}:${file.lastModified || 0}`,
      analysisMode: selectedMode,
      scannerVersion: DEPENDENCY_SCANNER_VERSION,
    },
  );
  const entriesByPath = new Map(deepCandidates.map((entry) => [entry.path, entry]));
  registerPreparedLocalProject(fingerprint, readers, {
    batchReader: (paths, options) => readZipEntries(file, paths, entriesByPath, options),
  });
  return {
    projectName: safeProjectName(root || zipBase),
    allFiles,
    textFiles,
    dependencyScans,
    fingerprint,
    analysisMode: selectedMode,
    analysisPreference: analysisMode,
    projectProfile: profile,
    importSummary: {
      totalFiles: allFiles.length,
      textFiles: textFiles.length,
      totalTextBytes,
      skippedIgnored: inspected.skippedIgnored,
      skippedSensitive,
      skippedLarge,
      skippedBinary,
      skippedBudget,
      analysisMode: selectedMode,
      requestedMode: analysisMode,
      profile,
      relations: {
        scanned: relationAnalyzed,
        analyzed: relationAnalyzed,
        total: sourceFiles.length,
        ratio: sourceFiles.length ? relationAnalyzed / sourceFiles.length : 1,
        complete: relationComplete,
        truncated: !relationComplete,
        failed: relationFailedFiles.size,
        failedFiles: [...relationFailedFiles].slice(0, 100),
        truncatedFiles: [...relationTruncatedFiles].slice(0, 100),
        bytes: relationBytes,
        scanPayloadBytes: relationScanBytes,
      },
      deepRead: {
        analyzed: deepReadAnalyzed,
        total: sourceFiles.length,
        ratio: sourceFiles.length ? deepReadAnalyzed / sourceFiles.length : 1,
        complete: deepReadAnalyzed === sourceFiles.length,
        truncated: deepReadAnalyzed < sourceFiles.length,
        bytes: totalTextBytes,
      },
    },
  };
}
