// 仓库代码获取 & AI 核心文件识别
import { fetchFileContent, githubFetch } from './github.js';
import { getCache, setCache } from './cache.js';
import { isDependencySource } from './dependencyGraph.js';
import { selectCoreFiles } from './coreFiles.js';
import { fetchArchiveFiles } from './githubArchive.js';
import { getAIConfig } from './config.js';
import { selectCoreFilesWithAI } from './aiCoreFiles.js';

// 从 GitHub base64 响应解出 UTF-8 文本（atob 会把中文按字节输出，导致乱码）
function decodeGithubBase64(b64) {
  if (!b64) return null;
  try {
    return Buffer.from(b64, 'base64').toString('utf-8');
  } catch {
    return null;
  }
}

export async function handleRepoCode(req, res) {
  const { owner, repo } = req.query;
  if (!owner || !repo) {
    return res.status(400).json({ error: '缺少 owner 或 repo' });
  }

  const repoFullName = `${owner}/${repo}`;

  try {
    // Reuse the cached core-file selection for an unchanged repository.
    // 注意：文件内容仍会实时从 GitHub 拉取（保证最新），只缓存 AI 识别出的 coreFiles 路径
    const aiConfig = getAIConfig();
    const aiCoreSelectionEnabled = aiConfig.aiCoreSelection;
    const selectionVersion = aiCoreSelectionEnabled
      ? `v6-ai:${aiConfig.provider}:${aiConfig.model || 'default'}`
      : 'v6-static';
    const cached = getCache('repo_core_files', repoFullName, selectionVersion);

    // 获取仓库信息
    const repoRes = await githubFetch(`https://api.github.com/repos/${owner}/${repo}`);
    if (!repoRes.ok) {
      const errData = await repoRes.json().catch(() => ({}));
      return res.status(repoRes.status).json({
        error: `GitHub API 错误: ${errData.message || repoRes.statusText}`,
        status: repoRes.status
      });
    }
    const repoInfo = await repoRes.json();
    const defaultBranch = repoInfo.default_branch || 'main';

    // 获取文件树
    const treeRes = await githubFetch(`https://api.github.com/repos/${owner}/${repo}/git/trees/${defaultBranch}?recursive=1`);
    if (!treeRes.ok) {
      const errData = await treeRes.json().catch(() => ({}));
      return res.status(treeRes.status).json({
        error: `获取文件树失败: ${errData.message || treeRes.statusText}`
      });
    }
    const treeData = await treeRes.json();
    const allFiles = (treeData.tree || []).filter(f => f.type === 'blob').map(f => f.path);
    const codeFiles = allFiles.filter((file) => isDependencySource(file) || file.endsWith('.ipynb'));

    // 获取 README（两条路径都需要返回给前端）
    let readme = '';
    try {
      const readmeRes = await githubFetch(`https://api.github.com/repos/${owner}/${repo}/readme`);
      const readmeData = await readmeRes.json();
      if (readmeData.content) readme = decodeGithubBase64(readmeData.content) || '';
    } catch (e) {}

    // 缓存命中时复用核心文件选择结果，避免重复调用模型。
    if (cached?.coreFiles) {
      const cachedCorePaths = cached.coreFiles.filter(p => allFiles.includes(p));
      const coreFilePaths = cachedCorePaths.length > 0 ? cachedCorePaths : selectCoreFiles(codeFiles);
      const coreContents = await fetchCoreContents(owner, repo, coreFilePaths, defaultBranch);
      return res.json({
        allFiles,
        coreFiles: coreFilePaths,
        coreContents: coreContents.filter(Boolean),
        defaultBranch,
        readme,
        cached: true,
        selectionMethod: cached.selectionMethod || 'cache',
        analysisWarning: cached.analysisWarning || '',
      });
    }

    let coreFilePaths = selectCoreFiles(codeFiles);
    let selectionMethod = 'heuristic';
    let analysisWarning = '';
    if (aiCoreSelectionEnabled) {
      try {
        coreFilePaths = await selectCoreFilesWithAI({ projectName: repoFullName, readme, codeFiles });
        selectionMethod = 'ai';
      } catch (e) {
        analysisWarning = `AI 核心文件识别不可用，已改用静态规则：${e.message || '未知错误'}`;
        console.warn('[repo-core-files]', analysisWarning);
      }
    }

    // 写入长期本地缓存，只有用户手动删除缓存时才重新分析。
    setCache('repo_core_files', repoFullName, selectionVersion, { coreFiles: coreFilePaths, selectionMethod, analysisWarning });

    const coreContents = await fetchCoreContents(owner, repo, coreFilePaths, defaultBranch);

    res.json({
      allFiles,
      coreFiles: coreFilePaths,
      coreContents: coreContents.filter(Boolean),
      defaultBranch,
      readme,
      selectionMethod,
      analysisWarning,
    });
  } catch (error) {
    console.error('Repo code error:', error);
    res.status(500).json({ error: error.message || '服务器内部错误' });
  }
}

function normalizeCoreContent(filePath, rawContent) {
  let content = rawContent;
  if (filePath.endsWith('.ipynb')) {
    try {
      const notebook = JSON.parse(content);
      content = notebook.cells.filter((cell) => cell.cell_type === 'code')
        .map((cell) => Array.isArray(cell.source) ? cell.source.join('') : cell.source)
        .join('\n\n');
    } catch { /* 保留原始内容 */ }
  }
  return content;
}

// 拉取核心文件的内容（优先一次归档请求，缺失项再走 Contents API）
async function fetchCoreContents(owner, repo, coreFilePaths, defaultBranch) {
  let archivedByPath = new Map();
  try {
    const archived = await fetchArchiveFiles({
      owner,
      repo,
      ref: defaultBranch,
      filePaths: coreFilePaths,
    });
    archivedByPath = new Map(archived.map((file) => [file.path, file.content]));
  } catch (error) {
    console.warn(`[repo-core-files] archive fallback: ${error.message}`);
  }

  return Promise.all(
    coreFilePaths.map(async (filePath) => {
      try {
        const archived = archivedByPath.get(filePath);
        const rawContent = archived ?? await fetchFileContent(owner, repo, filePath, defaultBranch);
        const content = rawContent == null ? null : normalizeCoreContent(filePath, rawContent);
        return content ? { path: filePath, content } : null;
      } catch (e) { return null; }
    })
  );
}
