const MAX_REGISTERED_PROJECTS = 3;
const DEFAULT_MAX_FILE_BYTES = 400 * 1024;
const projects = new Map();
const decoder = new TextDecoder('utf-8', { fatal: false });
const encoder = new TextEncoder();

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

export function registerPreparedLocalProject(fingerprint, readers = new Map(), options = {}) {
  if (!fingerprint || !readers?.size) return;
  touch(fingerprint, {
    readers: new Map(readers),
    batchReader: typeof options.batchReader === 'function' ? options.batchReader : null,
    contents: new Map(),
  });
}

export function hasPreparedLocalProject(fingerprint) {
  return Boolean(fingerprint && projects.has(fingerprint));
}

export async function readPreparedLocalFile(fingerprint, filePath, options = {}) {
  const project = projects.get(fingerprint);
  if (!project) return null;
  touch(fingerprint, project);
  const maxFileBytes = options.maxFileBytes || DEFAULT_MAX_FILE_BYTES;
  if (project.contents.has(filePath)) {
    const cached = project.contents.get(filePath);
    return encoder.encode(cached).length <= maxFileBytes ? cached : null;
  }
  const reader = project.readers.get(filePath);
  if (!reader) return null;
  const bytes = await reader();
  if (!(bytes instanceof Uint8Array) || bytes.length > maxFileBytes || looksBinary(bytes)) return null;
  const content = decoder.decode(bytes);
  if (options.cache !== false) project.contents.set(filePath, content);
  return content;
}

export async function readPreparedLocalFiles(fingerprint, paths = [], options = {}) {
  const maxFiles = Math.max(1, options.maxFiles || 1200);
  const maxTotalBytes = Math.max(1, options.maxTotalBytes || 12 * 1024 * 1024);
  const maxFileBytes = Math.max(1, options.maxFileBytes || DEFAULT_MAX_FILE_BYTES);
  const textFiles = [];
  const failedFiles = [];
  let totalBytes = 0;
  let truncated = false;
  const project = projects.get(fingerprint);
  if (!project) {
    return {
      textFiles,
      failedFiles: [...new Set(paths.filter(Boolean))],
      totalBytes,
      truncated: false,
    };
  }
  touch(fingerprint, project);

  const requestedPaths = [...new Set(paths.filter(Boolean))];
  let batchFiles = new Map();
  const batchSkipped = new Set();
  if (project.batchReader) {
    const missingPaths = requestedPaths.filter((filePath) => !project.contents.has(filePath));
    if (missingPaths.length) {
      try {
        const result = await project.batchReader(missingPaths, {
          maxFiles,
          maxFileBytes,
          maxTotalBytes,
        });
        batchFiles = result instanceof Map ? result : result?.files instanceof Map ? result.files : new Map();
        for (const filePath of result?.skippedPaths || []) batchSkipped.add(filePath);
        if (result?.truncated) truncated = true;
      } catch {
        batchFiles = new Map();
      }
    }
  }

  for (const filePath of requestedPaths) {
    if (textFiles.length >= maxFiles) { truncated = true; break; }
    try {
      let content = project.contents.get(filePath);
      if (content != null && encoder.encode(content).length > maxFileBytes) content = null;
      if (content == null && project.batchReader) {
        const bytes = batchFiles.get(filePath);
        if (typeof bytes === 'string') content = bytes;
        else if (bytes instanceof Uint8Array && bytes.length <= maxFileBytes && !looksBinary(bytes)) {
          content = decoder.decode(bytes);
        }
        if (content != null && options.cache !== false) project.contents.set(filePath, content);
      } else if (content == null) {
        content = await readPreparedLocalFile(fingerprint, filePath, { ...options, maxFileBytes });
      }
      if (content == null) {
        if (batchSkipped.has(filePath)) truncated = true;
        else failedFiles.push(filePath);
        continue;
      }
      const size = encoder.encode(content).length;
      if (totalBytes + size > maxTotalBytes) { truncated = true; break; }
      totalBytes += size;
      textFiles.push({ path: filePath, content });
    } catch {
      failedFiles.push(filePath);
    }
  }

  return { textFiles, failedFiles, totalBytes, truncated };
}
