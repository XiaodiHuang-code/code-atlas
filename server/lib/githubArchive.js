import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import * as tar from 'tar';
import { githubRawFetch } from './github.js';

function archiveUrl(owner, repo, ref) {
  return `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/${encodeURIComponent(ref)}`;
}

/**
 * 从 GitHub codeload tarball 中只提取指定文本文件。整个归档以流方式处理，
 * 不落盘，也不会把未选中的图片、模型权重等内容放进内存。
 */
export async function fetchArchiveFiles({ owner, repo, ref, filePaths, maxFileBytes = 2 * 1024 * 1024 }) {
  const orderedPaths = [...new Set(filePaths || [])];
  const wanted = new Set(orderedPaths);
  const result = new Map();
  const response = await githubRawFetch(archiveUrl(owner, repo, ref), {
    signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok || !response.body) throw new Error(`仓库归档下载失败 (${response.status})`);

  const parser = tar.t({
    strict: true,
    onReadEntry(entry) {
      // GitHub tarball 的第一层目录为动态生成的仓库名+提交号。
      const separator = entry.path.indexOf('/');
      const filePath = separator === -1 ? '' : entry.path.slice(separator + 1);
      if (entry.type !== 'File' || !wanted.has(filePath) || entry.size > maxFileBytes) {
        entry.resume();
        return;
      }

      const chunks = [];
      let bytes = 0;
      entry.on('data', (chunk) => {
        bytes += chunk.length;
        if (bytes <= maxFileBytes) chunks.push(Buffer.from(chunk));
      });
      entry.on('end', () => {
        if (bytes <= maxFileBytes) {
          result.set(filePath, { path: filePath, content: Buffer.concat(chunks).toString('utf-8') });
        }
      });
    },
  });

  await pipeline(Readable.fromWeb(response.body), parser);
  return orderedPaths.map((filePath) => result.get(filePath)).filter(Boolean);
}
