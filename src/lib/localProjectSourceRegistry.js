const MAX_REGISTERED_PROJECTS = 3;
const DEFAULT_MAX_FILE_BYTES = 400 * 1024;
const projects = new Map();
const decoder = new TextDecoder('utf-8', { fatal: false });

function looksBinary(bytes) {
  const sample = bytes.subarray(0, Math.min(bytes.length, 8192));
  for (const byte of sample) if (byte === 0) return true;
  return false;
}

function touch(fingerprint, project) {
  projects.delete(fingerprint);
  projects.set(fingerprint, project);
  while (projects.size > MAX_REGISTERED_PROJECTS) projects.delete(projects.keys().next().value);
}

export function registerPreparedLocalProject(fingerprint, readers = new Map()) {
  if (!fingerprint || !readers?.size) return;
  touch(fingerprint, { readers: new Map(readers), contents: new Map() });
}

export function hasPreparedLocalProject(fingerprint) {
  return Boolean(fingerprint && projects.has(fingerprint));
}

export async function readPreparedLocalFile(fingerprint, filePath, options = {}) {
  const project = projects.get(fingerprint);
  if (!project) return null;
  touch(fingerprint, project);
  if (project.contents.has(filePath)) return project.contents.get(filePath);
  const reader = project.readers.get(filePath);
  if (!reader) return null;
  const bytes = await reader();
  const maxFileBytes = options.maxFileBytes || DEFAULT_MAX_FILE_BYTES;
  if (!(bytes instanceof Uint8Array) || bytes.length > maxFileBytes || looksBinary(bytes)) return null;
  const content = decoder.decode(bytes);
  if (options.cache !== false) project.contents.set(filePath, content);
  return content;
}

export async function readPreparedLocalFiles(fingerprint, paths = [], options = {}) {
  const maxFiles = Math.max(1, options.maxFiles || 1200);
  const maxTotalBytes = Math.max(1, options.maxTotalBytes || 12 * 1024 * 1024);
  const textFiles = [];
  const failedFiles = [];
  let totalBytes = 0;
  let truncated = false;

  for (const filePath of [...new Set(paths.filter(Boolean))]) {
    if (textFiles.length >= maxFiles) { truncated = true; break; }
    try {
      const content = await readPreparedLocalFile(fingerprint, filePath, options);
      if (content == null) { failedFiles.push(filePath); continue; }
      const size = new TextEncoder().encode(content).length;
      if (totalBytes + size > maxTotalBytes) { truncated = true; break; }
      totalBytes += size;
      textFiles.push({ path: filePath, content });
    } catch {
      failedFiles.push(filePath);
    }
  }

  return { textFiles, failedFiles, totalBytes, truncated };
}
