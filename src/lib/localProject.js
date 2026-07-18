import { unzip } from 'fflate';

export const LOCAL_IMPORT_LIMITS = Object.freeze({
  archiveBytes: 25 * 1024 * 1024,
  fileCount: 3000,
  textFileCount: 2000,
  textFileBytes: 400 * 1024,
  totalTextBytes: 6 * 1024 * 1024,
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
  return TEXT_EXTENSIONS.has(extension(filePath)) || TEXT_FILENAMES.has(name) || /^readme(?:\.|$)/i.test(name);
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

async function collectFiles(entries, { projectName, root = '', getBytes }) {
  const allFiles = [];
  const textFiles = [];
  const seen = new Set();
  let totalTextBytes = 0;
  let skippedIgnored = 0;
  let skippedSensitive = 0;
  let skippedLarge = 0;
  let skippedBinary = 0;

  for (const entry of entries) {
    const normalized = stripRoot(normalizeLocalPath(entry.path), root);
    if (!normalized || normalized.endsWith('/')) continue;
    if (isIgnoredPath(normalized)) { skippedIgnored += 1; continue; }
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    allFiles.push(normalized);
    enforceCount(allFiles.length, LOCAL_IMPORT_LIMITS.fileCount, '项目文件数');

    if (isSensitivePath(normalized)) { skippedSensitive += 1; continue; }
    if (!isTextPath(normalized)) continue;
    if ((entry.size || 0) > LOCAL_IMPORT_LIMITS.textFileBytes) { skippedLarge += 1; continue; }

    const bytes = await getBytes(entry);
    if (bytes.length > LOCAL_IMPORT_LIMITS.textFileBytes) { skippedLarge += 1; continue; }
    if (looksBinary(bytes)) { skippedBinary += 1; continue; }
    totalTextBytes += bytes.length;
    if (totalTextBytes > LOCAL_IMPORT_LIMITS.totalTextBytes) {
      throw new Error(`可解析文本总量超过 ${LOCAL_IMPORT_LIMITS.totalTextBytes / 1024 / 1024} MB 限制`);
    }
    textFiles.push({ path: normalized, content: decoder.decode(bytes) });
    enforceCount(textFiles.length, LOCAL_IMPORT_LIMITS.textFileCount, '可解析文本文件数');
  }

  if (!allFiles.length) throw new Error('没有找到可导入的项目文件');
  if (!textFiles.length) throw new Error('没有找到可读取的代码或文本文件');
  return {
    projectName: safeProjectName(projectName),
    allFiles,
    textFiles,
    fingerprint: await fingerprintProject(allFiles, textFiles),
    importSummary: { totalFiles: allFiles.length, textFiles: textFiles.length, totalTextBytes, skippedIgnored, skippedSensitive, skippedLarge, skippedBinary },
  };
}

async function fingerprintProject(allFiles, textFiles) {
  const contentMap = new Map(textFiles.map((file) => [file.path, file.content]));
  const signature = [...allFiles].sort().map((filePath) => `${filePath}\0${contentMap.get(filePath) || ''}`).join('\0\0');
  const bytes = encoder.encode(signature);
  if (globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  let hash = 2166136261;
  for (const byte of bytes) hash = Math.imul(hash ^ byte, 16777619);
  return `fnv1a-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export async function prepareLocalDirectory(files) {
  const list = Array.from(files || []);
  if (!list.length) throw new Error('没有选择本地文件夹');
  const rawPaths = list.map((file) => file.webkitRelativePath || file.name);
  const firstRoot = normalizeLocalPath(rawPaths[0]).split('/')[0];
  const hasDirectoryPaths = rawPaths.every((filePath) => normalizeLocalPath(filePath).startsWith(`${firstRoot}/`));
  const entries = list.map((file, index) => ({ file, path: rawPaths[index], size: file.size }));
  return collectFiles(entries, {
    projectName: hasDirectoryPaths ? firstRoot : '本地项目',
    root: hasDirectoryPaths ? firstRoot : '',
    getBytes: async (entry) => new Uint8Array(await entry.file.arrayBuffer()),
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

export async function prepareLocalZip(file) {
  if (!file) throw new Error('没有选择 ZIP 文件');
  if (!/\.zip$/i.test(file.name || '')) throw new Error('请选择 .zip 格式的项目压缩包');
  if ((file.size || 0) > LOCAL_IMPORT_LIMITS.archiveBytes) {
    throw new Error(`ZIP 文件超过 ${LOCAL_IMPORT_LIMITS.archiveBytes / 1024 / 1024} MB 限制`);
  }

  const archive = new Uint8Array(await file.arrayBuffer());
  const archivePaths = [];
  const directories = new Set();
  const entrySizes = new Map();
  let totalTextBytes = 0;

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
      totalTextBytes += entry.originalSize;
      if (totalTextBytes > LOCAL_IMPORT_LIMITS.totalTextBytes) {
        throw new Error(`ZIP 可解析文本总量超过 ${LOCAL_IMPORT_LIMITS.totalTextBytes / 1024 / 1024} MB 限制`);
      }
      return true;
    },
  });

  const first = archivePaths[0]?.split('/')[0] || '';
  const sharedRoot = first && archivePaths.every((filePath) => filePath.startsWith(`${first}/`));
  const zipBase = safeProjectName(file.name);
  const explicitRoot = directories.has(`${first}/`) || first.toLowerCase() === zipBase.toLowerCase();
  const root = sharedRoot && explicitRoot ? first : '';
  const unzippedByPath = new Map(Object.entries(unzipped).map(([filePath, bytes]) => [normalizeLocalPath(filePath), bytes]));
  const entries = archivePaths.map((filePath) => ({ path: filePath, size: entrySizes.get(filePath) || 0 }));

  return collectFiles(entries, {
    projectName: root || zipBase,
    root,
    getBytes: async (entry) => unzippedByPath.get(entry.path) || new Uint8Array(),
  });
}
