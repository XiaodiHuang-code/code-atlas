import { unzip } from 'fflate';
import { registerPreparedLocalProject } from './localProjectSourceRegistry.js';

export const LOCAL_IMPORT_LIMITS = Object.freeze({
  archiveBytes: 120 * 1024 * 1024,
  fileCount: 20000,
  textFileCount: 2000,
  architectureTextFileCount: 1800,
  textFileBytes: 400 * 1024,
  totalTextBytes: 6 * 1024 * 1024,
  architectureTextBytes: 12 * 1024 * 1024,
  archiveReadableTextBytes: 64 * 1024 * 1024,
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
  totalFiles: 2000,
  sourceFiles: 800,
  declaredModules: 8,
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
  const priority = [];
  const groups = new Map();

  for (const entry of entries) {
    if (isManifestPath(entry.path) || /^readme(?:\.|$)/i.test(baseName(entry.path))) {
      priority.push(entry);
      continue;
    }
    const root = containingManifestRoot(entry.path, roots);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(entry);
  }

  const queues = [...groups.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([, values]) => values.sort((a, b) => Number(isSourcePath(b.path)) - Number(isSourcePath(a.path)) || a.path.localeCompare(b.path)));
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
  return [...priority.sort((a, b) => a.path.localeCompare(b.path)), ...balanced];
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
  const seen = new Set();
  const normalizedEntries = [];
  const readers = new Map();
  let totalTextBytes = 0;
  let skippedIgnored = 0;
  let skippedSensitive = 0;
  let skippedLarge = 0;
  let skippedBinary = 0;
  let skippedBudget = 0;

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
  const fingerprint = await fingerprintProject(allFiles, textFiles, normalizedEntries, fingerprintSeed);
  registerPreparedLocalProject(fingerprint, readers);
  return {
    projectName: safeProjectName(projectName),
    allFiles,
    textFiles,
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
    },
  };
}

async function fingerprintProject(allFiles, textFiles, entries = [], seed = '') {
  const contentMap = new Map(textFiles.map((file) => [file.path, file.content]));
  const metadata = new Map(entries.map((entry) => [entry.path, `${entry.size || 0}:${entry.lastModified || 0}`]));
  const signature = `${seed}\0${[...allFiles].sort().map((filePath) => `${filePath}\0${metadata.get(filePath) || ''}\0${contentMap.get(filePath) || ''}`).join('\0\0')}`;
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

function unzipAsync(bytes, options) {
  return new Promise((resolve, reject) => {
    try {
      unzip(bytes, options, (error, result) => error ? reject(error) : resolve(result || {}));
    } catch (error) {
      reject(error);
    }
  });
}

export async function prepareLocalZip(file, { analysisMode = 'auto' } = {}) {
  if (!file) throw new Error('没有选择 ZIP 文件');
  if (!/\.zip$/i.test(file.name || '')) throw new Error('请选择 .zip 格式的项目压缩包');
  if ((file.size || 0) > LOCAL_IMPORT_LIMITS.archiveBytes) {
    throw new Error(`ZIP 文件超过 ${LOCAL_IMPORT_LIMITS.archiveBytes / 1024 / 1024} MB 限制`);
  }

  const archive = new Uint8Array(await file.arrayBuffer());
  const archivePaths = [];
  const directories = new Set();
  const entrySizes = new Map();
  let readableTextBytes = 0;

  const unzipped = await unzipAsync(archive, {
    filter: (entry) => {
      const normalized = normalizeLocalPath(entry.name.replace(/\/$/, ''));
      if (entry.name.endsWith('/')) { directories.add(`${normalized}/`); return false; }
      if (isIgnoredPath(normalized)) return false;
      archivePaths.push(normalized);
      entrySizes.set(normalized, entry.originalSize);
      enforceCount(archivePaths.length, LOCAL_IMPORT_LIMITS.fileCount, 'ZIP 文件数');
      if (isSensitivePath(normalized) || !isTextPath(normalized)) return false;
      if (entry.originalSize > LOCAL_IMPORT_LIMITS.textFileBytes) return false;
      if (readableTextBytes + entry.originalSize > LOCAL_IMPORT_LIMITS.archiveReadableTextBytes) return false;
      readableTextBytes += entry.originalSize;
      return true;
    },
  });

  const first = archivePaths[0]?.split('/')[0] || '';
  const sharedRoot = first && archivePaths.every((filePath) => filePath.startsWith(`${first}/`));
  const zipBase = safeProjectName(file.name);
  const explicitRoot = directories.has(`${first}/`) || first.toLowerCase() === zipBase.toLowerCase();
  const root = sharedRoot && explicitRoot ? first : '';
  const unzippedByPath = new Map(Object.entries(unzipped).map(([filePath, bytes]) => [normalizeLocalPath(filePath), bytes]));
  const entries = archivePaths.map((filePath) => ({
    path: filePath,
    size: entrySizes.get(filePath) || 0,
    lastModified: file.lastModified || 0,
    available: unzippedByPath.has(filePath),
  }));

  return collectFiles(entries, {
    projectName: root || zipBase,
    root,
    getBytes: async (entry) => unzippedByPath.get(entry.sourcePath || entry.path) ?? null,
    analysisMode,
    fingerprintSeed: `zip:${file.name || ''}:${file.size || 0}:${file.lastModified || 0}`,
  });
}
