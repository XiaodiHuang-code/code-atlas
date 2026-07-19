import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';
import { githubRawFetch } from './github.js';

export const GITHUB_RELATION_SCAN_LIMITS = Object.freeze({
  files: 20_000,
  imports: 200_000,
  bytes: 8 * 1024 * 1024,
});
export const GITHUB_ARCHIVE_LIMITS = Object.freeze({
  timeoutMs: 300_000,
  downloadBytes: 512 * 1024 * 1024,
});

function archiveUrl(owner, repo, ref) {
  return `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/${encodeURIComponent(ref)}`;
}

function uniquePaths(values) {
  return [...new Set((values || []).filter((value) => typeof value === 'string' && value))];
}

function positiveLimit(value, fallback) {
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function createRelationScanBudget(options = {}) {
  const limits = {
    files: positiveLimit(options.files, GITHUB_RELATION_SCAN_LIMITS.files),
    imports: positiveLimit(options.imports, GITHUB_RELATION_SCAN_LIMITS.imports),
    bytes: positiveLimit(options.bytes, GITHUB_RELATION_SCAN_LIMITS.bytes),
  };
  let files = 0;
  let imports = 0;
  let bytes = 0;
  let exceeded = false;
  let reason = null;

  const stop = (nextReason) => {
    exceeded = true;
    reason ||= nextReason;
  };

  return {
    canScanFile() {
      return !exceeded && files < limits.files;
    },
    stop,
    retain(scan) {
      if (exceeded) return false;
      if (files >= limits.files) {
        stop('files');
        return false;
      }
      const importCount = Array.isArray(scan?.imports) ? scan.imports.length : 0;
      if (imports + importCount > limits.imports) {
        stop('imports');
        return false;
      }
      const scanBytes = Buffer.byteLength(JSON.stringify(scan), 'utf8');
      if (bytes + scanBytes > limits.bytes) {
        stop('bytes');
        return false;
      }
      files += 1;
      imports += importCount;
      bytes += scanBytes;
      return true;
    },
    snapshot() {
      return { exceeded, reason, files, imports, bytes, limits };
    },
  };
}

export function createArchiveByteLimitStream(maxBytes = GITHUB_ARCHIVE_LIMITS.downloadBytes) {
  const limit = positiveLimit(maxBytes, GITHUB_ARCHIVE_LIMITS.downloadBytes);
  let bytes = 0;
  return new Transform({
    transform(chunk, _encoding, callback) {
      bytes += chunk.length;
      if (bytes > limit) {
        callback(new Error(`仓库归档下载超过 ${Math.round(limit / 1024 / 1024)} MB 限制`));
        return;
      }
      callback(null, chunk);
    },
  });
}

async function readArchive({
  owner,
  repo,
  ref,
  filePaths,
  relationFilePaths,
  maxFileBytes,
  maxRelationFileBytes,
  relationScanLimits,
  scanFile,
  signal,
}) {
  const orderedPaths = uniquePaths(filePaths);
  const orderedRelationPaths = uniquePaths(relationFilePaths);
  const wanted = new Set(orderedPaths);
  const wantedRelations = new Set(orderedRelationPaths);
  const result = new Map();
  const relationScans = new Map();
  const relationBudget = createRelationScanBudget(relationScanLimits);
  signal?.throwIfAborted();
  const archiveSignal = signal
    ? AbortSignal.any([signal, AbortSignal.timeout(GITHUB_ARCHIVE_LIMITS.timeoutMs)])
    : AbortSignal.timeout(GITHUB_ARCHIVE_LIMITS.timeoutMs);
  const response = await githubRawFetch(archiveUrl(owner, repo, ref), {
    signal: archiveSignal,
  });
  if (!response.ok || !response.body) throw new Error(`仓库归档下载失败 (${response.status})`);

  const parser = tar.t({
    strict: true,
    onReadEntry(entry) {
      // GitHub tarball 的第一层目录为动态生成的仓库名+提交号。
      const separator = entry.path.indexOf('/');
      const filePath = separator === -1 ? '' : entry.path.slice(separator + 1);
      const keepFile = entry.type === 'File' && wanted.has(filePath) && entry.size <= maxFileBytes;
      const relationCandidate = entry.type === 'File'
        && wantedRelations.has(filePath)
        && entry.size <= maxRelationFileBytes;
      if (relationCandidate && !relationBudget.canScanFile()) relationBudget.stop('files');
      const scanRelation = relationCandidate && relationBudget.canScanFile();
      if (!keepFile && !scanRelation) {
        entry.resume();
        return;
      }

      // A relation-only entry is released immediately after its compact import
      // summary is produced. Therefore repository source bytes never accumulate in
      // memory; only the explicitly selected deep-read files remain resident.
      const chunks = [];
      let bytes = 0;
      const entryLimit = Math.max(keepFile ? maxFileBytes : 0, scanRelation ? maxRelationFileBytes : 0);
      entry.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes <= entryLimit) chunks.push(Buffer.from(chunk));
      });
      entry.on('end', () => {
        if (bytes > entryLimit) return;
        const content = Buffer.concat(chunks).toString('utf-8');
        if (keepFile) result.set(filePath, { path: filePath, content });
        if (scanRelation && !content.includes('\0')) {
          try {
            const scan = scanFile(filePath, content);
            const normalizedScan = Array.isArray(scan)
              ? { path: filePath, imports: scan }
              : { ...scan, path: filePath };
            if (!Array.isArray(normalizedScan.imports)) throw new TypeError('invalid dependency scan');
            if (relationBudget.retain(normalizedScan)) relationScans.set(filePath, normalizedScan);
          } catch {
            // The caller reports absent scan paths as incomplete relationship
            // coverage. One malformed file must not discard the remaining archive.
          }
        }
      });
    },
  });

  // codeload serves a .tar.gz payload. Count downloaded bytes before tar
  // decompresses it so an unexpectedly large transfer has a hard upper bound.
  await pipeline(
    Readable.fromWeb(response.body),
    createArchiveByteLimitStream(GITHUB_ARCHIVE_LIMITS.downloadBytes),
    parser,
    { signal: archiveSignal },
  );
  return {
    files: orderedPaths.map((filePath) => result.get(filePath)).filter(Boolean),
    relationScans: orderedRelationPaths.map((filePath) => relationScans.get(filePath)).filter(Boolean),
    relationBudget: relationBudget.snapshot(),
  };
}

/**
 * 从 GitHub codeload tarball 中只提取指定文本文件。整个归档以流方式处理，
 * 不落盘，也不会把未选中的图片、模型权重等内容放进内存。
 */
export async function fetchArchiveFiles({ owner, repo, ref, filePaths, maxFileBytes = 2 * 1024 * 1024, signal }) {
  const { files } = await readArchive({
    owner,
    repo,
    ref,
    filePaths,
    relationFilePaths: [],
    maxFileBytes,
    maxRelationFileBytes: maxFileBytes,
    relationScanLimits: GITHUB_RELATION_SCAN_LIMITS,
    scanFile: () => [],
    signal,
  });
  return files;
}

/**
 * Download an archive once while serving two independent budgets:
 * - `filePaths` are retained as full content for expensive symbol/deep analysis;
 * - `relationFilePaths` are reduced to import summaries one entry at a time.
 */
export async function fetchArchiveAnalysis({
  owner,
  repo,
  ref,
  filePaths,
  relationFilePaths,
  scanFile,
  maxFileBytes = 2 * 1024 * 1024,
  maxRelationFileBytes = maxFileBytes,
  relationScanLimits = GITHUB_RELATION_SCAN_LIMITS,
  signal,
}) {
  if (typeof scanFile !== 'function') throw new TypeError('scanFile must be a function');
  return readArchive({
    owner,
    repo,
    ref,
    filePaths,
    relationFilePaths,
    maxFileBytes,
    maxRelationFileBytes,
    relationScanLimits,
    scanFile,
    signal,
  });
}
