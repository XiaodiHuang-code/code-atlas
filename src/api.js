const API_BASE = import.meta.env?.VITE_API_BASE || '';

function jsonHeaders(extra = {}) {
  return { 'Content-Type': 'application/json', ...extra };
}

export async function searchGitHubProjects(query) {
  const response = await fetch(`${API_BASE}/api/search?q=${encodeURIComponent(query)}`);
  const data = await response.json();
  
  if (data.error) {
    throw new Error(data.error);
  }
  
  return data.items || [];
}

export async function getTrendingGitHubProjects({ refresh = false, excludeIds = [] } = {}) {
  const params = new URLSearchParams();
  if (refresh) {
    params.set('refresh', '1');
    params.set('seed', `${Date.now()}-${Math.random()}`);
    if (excludeIds.length) params.set('exclude', excludeIds.join(','));
  }
  const suffix = params.size ? `?${params.toString()}` : '';
  const response = await fetch(`${API_BASE}/api/search/trending${suffix}`);
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || '无法获取热门项目');
  return {
    items: data.items || [],
    mode: data.mode || (refresh ? 'discovery' : 'weekly'),
    since: data.since || null,
  };
}

export async function getRepoCode(owner, repo, onStatus) {
  onStatus?.('正在获取项目代码...');
  
  const response = await fetch(`${API_BASE}/api/repo/code?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}`, {
    headers: jsonHeaders(),
  });
  const data = await response.json();
  
  if (data.error) {
    throw new Error(data.error);
  }
  
  return data;
}

export async function getDependencyGraph(owner, repo, branch, options = {}) {
  const params = new URLSearchParams({ owner, repo });
  if (branch) params.set('branch', branch);
  if (options.analysisMode === 'standard' || options.analysisMode === 'architecture') {
    params.set('analysisMode', options.analysisMode);
  }
  if (Object.prototype.hasOwnProperty.call(options, 'moduleRoot') && options.moduleRoot != null) {
    params.set('moduleRoot', options.moduleRoot || '.');
  }
  const response = await fetch(`${API_BASE}/api/repo/dependencies?${params.toString()}`, {
    headers: jsonHeaders(),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || '依赖图分析失败');
  return data;
}

export async function analyzeLocalProject(project) {
  const response = await fetch(`${API_BASE}/api/repo/local`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      projectName: project.projectName,
      allFiles: project.allFiles,
      textFiles: project.textFiles,
      fingerprint: project.fingerprint,
      analysisMode: project.analysisMode,
      analysisPreference: project.analysisPreference,
      projectProfile: project.projectProfile,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || '本地项目解析失败');
  return data;
}

export async function analyzeLocalModule(project) {
  const response = await fetch(`${API_BASE}/api/repo/local/module`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify(project),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || '本地模块解析失败');
  return data;
}

export async function explainArchitectureModule(payload, { signal } = {}) {
  const response = await fetch(`${API_BASE}/api/architecture/module/explain`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify(payload),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || 'AI 模块架构解读失败');
  return data;
}

export async function getFileContent(owner, repo, filePath, branch, signal) {
  const response = await fetch(`${API_BASE}/api/file/content?owner=${encodeURIComponent(owner)}&repo=${encodeURIComponent(repo)}&path=${encodeURIComponent(filePath)}&branch=${encodeURIComponent(branch)}`, { signal });
  const data = await response.json();
  
  if (data.error) {
    throw new Error(data.error);
  }
  
  return data.content;
}

export async function explainFile(filePath, content, onProgress, repoName) {
  const response = await fetch(`${API_BASE}/api/file/explain`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ filePath, content, repoName })
  });

  // 缓存命中时返回的是普通 JSON，不是流式
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    return data;
  }
  
  // 流式读取
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let result = null;
  let buffer = '';
  
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || ''; // 保留不完整的行
    
    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const jsonStr = line.slice(6).trim();
        if (!jsonStr) continue;
        
        try {
          const data = JSON.parse(jsonStr);
          if (data.chunk) {
            onProgress?.(data.chunk);
          }
          if (data.done && data.result) {
            result = data.result;
          }
          if (data.error) {
            throw new Error(data.error);
          }
        } catch (e) {
          // 只抛出非 JSON 解析错误
          if (e.message && !e.message.includes('JSON') && !e.message.includes('Unexpected token')) {
            throw e;
          }
        }
      }
    }
  }
  
  // 处理最后的 buffer
  if (buffer.startsWith('data: ')) {
    try {
      const data = JSON.parse(buffer.slice(6).trim());
      if (data.done && data.result) {
        result = data.result;
      }
    } catch (e) {}
  }
  
  if (!result) {
    throw new Error('AI 解读失败');
  }
  
  return result;
}

export async function chatAboutCode(filePath, fileContent, chatHistory, message, onChunk, repoName, allFiles) {
  const response = await fetch(`${API_BASE}/api/chat/code`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ filePath, fileContent, chatHistory, message, repoName, allFiles })
  });
  
  if (!response.ok) {
    const data = await response.json();
    throw new Error(data.error || '请求失败');
  }
  
  // 流式读取
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let fullContent = '';
  
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    
    const chunk = decoder.decode(value);
    const lines = chunk.split('\n');
    
    for (const line of lines) {
      if (line.startsWith('data: ') && line !== 'data: [DONE]') {
        try {
          const data = JSON.parse(line.slice(6));
          const content = data.choices?.[0]?.delta?.content;
          if (content) {
            fullContent += content;
            onChunk?.(fullContent);
          }
        } catch (e) {
          // 忽略解析错误
        }
      }
    }
  }
  
  return fullContent;
}

export async function reviewCode({
  filePath,
  fileContent,
  repoName,
  language = 'zh',
  scope,
  context,
  signal,
}) {
  const response = await fetch(`${API_BASE}/api/review/file`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ filePath, fileContent, repoName, language, scope, context }),
    signal,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || 'AI code review failed');
  return {
    summary: typeof data.summary === 'string' ? data.summary : '',
    findings: Array.isArray(data.findings) ? data.findings : [],
    provider: typeof data.reviewMeta?.provider === 'string' ? data.reviewMeta.provider : '',
    model: typeof data.reviewMeta?.model === 'string' ? data.reviewMeta.model : '',
  };
}

export async function replyToReview({
  filePath,
  fileContent,
  repoName,
  thread,
  message,
  language = 'zh',
}, onChunk) {
  const response = await fetch(`${API_BASE}/api/review/reply`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ filePath, fileContent, repoName, thread, message, language }),
  });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(data.error || 'Review reply failed');
  }

  const reader = response.body?.getReader();
  if (!reader) throw new Error('The response stream is unavailable');
  const decoder = new TextDecoder();
  let buffer = '';
  let fullContent = '';
  let streamError = '';
  let sawDone = false;

  const consumeLine = (line) => {
    const match = line.match(/^data:\s?(.*)$/);
    if (!match) return;
    const payload = match[1].trim();
    if (payload === '[DONE]') {
      sawDone = true;
      return;
    }
    try {
      const data = JSON.parse(payload);
      if (data.error) {
        streamError = String(data.error);
        return;
      }
      const finishReason = data.choices?.[0]?.finish_reason;
      if (finishReason && finishReason !== 'stop') {
        streamError = `The review reply stopped before completion (${finishReason})`;
        return;
      }
      const content = data.choices?.[0]?.delta?.content ?? data.content ?? data.chunk;
      if (!content) return;
      fullContent += content;
      onChunk?.(fullContent);
    } catch {
      streamError = 'The review reply stream contained malformed data';
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';
    lines.forEach(consumeLine);
  }
  buffer += decoder.decode();
  if (buffer.trim()) consumeLine(buffer.trim());
  if (streamError) throw new Error(streamError);
  if (!sawDone) throw new Error('The review reply stream ended before completion');
  if (!fullContent.trim()) throw new Error('The AI returned an empty review reply');
  return fullContent;
}


export async function getPrerequisites(filePath, content) {
  const response = await fetch(`${API_BASE}/api/file/prerequisites`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ filePath, content })
  });
  
  const data = await response.json();
  
  if (data.error) {
    throw new Error(data.error);
  }
  
  return data;
}

export async function getFunctionOverview({
  repoName, filePath, content, symbolName, symbolKind, className, params, calls,
  upstream, downstream, members, bases, structuralRelations, projectContext, startLine, endLine,
  modelOverride, force = false,
}) {
  const response = await fetch(`${API_BASE}/api/file/explain`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      action: 'function-overview', repoName, filePath, content,
      symbolName, symbolKind, className, params, calls, upstream, downstream, members,
      bases, structuralRelations, projectContext, startLine, endLine, modelOverride, force,
    }),
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data;
}


export function parsePythonDependencies(allFiles, codeFiles) {
  const pyFiles = allFiles.filter(f => f.endsWith('.py'));

  // 建立模块名 → 文件路径的映射
  const moduleMap = new Map();
  for (const filePath of pyFiles) {
    // model.py → model
    // utils/helper.py → utils.helper
    // package/__init__.py → package
    const withoutExt = filePath.replace(/\.py$/, '');
    const moduleName = withoutExt.replace(/\//g, '.');
    moduleMap.set(moduleName, filePath);

    // __init__.py 的包名
    if (filePath.endsWith('/__init__.py')) {
      const pkgName = filePath.replace('/__init__.py', '').replace(/\//g, '.');
      moduleMap.set(pkgName, filePath);
    }

    // 也映射最后一段（短名）
    const parts = withoutExt.split('/');
    const shortName = parts[parts.length - 1];
    if (shortName !== '__init__' && !moduleMap.has(shortName)) {
      moduleMap.set(shortName, filePath);
    }
  }

  const dependencies = {}; // { filePath: [dependsOnFilePath, ...] }

  for (const file of codeFiles) {
    if (!file.path.endsWith('.py')) continue;
    const deps = new Set();
    const lines = file.content.split('\n');
    const fileDir = file.path.includes('/') ? file.path.substring(0, file.path.lastIndexOf('/')) : '';

    for (const line of lines) {
      const trimmed = line.trim();

      // from xxx import yyy
      const fromMatch = trimmed.match(/^from\s+([\w.]+)\s+import/);
      if (fromMatch) {
        const mod = fromMatch[1];

        // 相对导入
        if (mod.startsWith('.')) {
          const relMod = mod.substring(1); // 去掉前导点
          // 在当前目录下查找
          const candidates = [
            fileDir ? `${fileDir}/${relMod.replace(/\./g, '/')}` : relMod.replace(/\./g, '/'),
            fileDir ? `${fileDir}/${relMod.replace(/\./g, '/')}.py` : `${relMod.replace(/\./g, '/')}.py`,
            fileDir ? `${fileDir}/${relMod.replace(/\./g, '/')}/__init__.py` : `${relMod.replace(/\./g, '/')}/__init__.py`,
          ];
          if (!relMod) {
            // from . import xxx → 当前包的 __init__.py
            candidates.push(`${fileDir}/__init__.py`);
          }
          for (const c of candidates) {
            const resolved = pyFiles.find(f => f === c || f === c + '.py' || f.startsWith(c + '/'));
            if (resolved && resolved !== file.path) {
              deps.add(resolved);
              break;
            }
          }
        } else {
          // 绝对导入 - 尝试匹配项目内文件
          const resolved = moduleMap.get(mod);
          if (resolved && resolved !== file.path) {
            deps.add(resolved);
          } else {
            // 尝试匹配父模块 (from model.layers import xxx → model/layers.py)
            const parts = mod.split('.');
            for (let i = parts.length; i > 0; i--) {
              const partial = parts.slice(0, i).join('.');
              const r = moduleMap.get(partial);
              if (r && r !== file.path) {
                deps.add(r);
                break;
              }
            }
          }
        }
        continue;
      }

      // import xxx
      const importMatch = trimmed.match(/^import\s+([\w.]+)/);
      if (importMatch) {
        const mod = importMatch[1];
        const resolved = moduleMap.get(mod);
        if (resolved && resolved !== file.path) {
          deps.add(resolved);
        }
      }
    }

    dependencies[file.path] = [...deps];
  }

  return dependencies;
}

export async function getFileOverviewDescriptions({
  files,
  fileInfos = [],
  dependencies = {},
  fileContents = {},
  codeFiles = [],
  repoName,
  projectKey,
  language = 'zh',
  focusPath = '',
  modelOverride,
  force = false,
}) {
  const contentMap = {
    ...Object.fromEntries(codeFiles.map((file) => [file.path, file.content])),
    ...fileContents,
  };
  const infoMap = new Map(fileInfos.map((info) => [info.path, info]));
  const upstream = Object.fromEntries(files.map((path) => [path, []]));
  for (const [from, targets] of Object.entries(dependencies)) {
    for (const target of targets || []) if (upstream[target]) upstream[target].push(from);
  }
  const analysisFiles = files.map((path) => {
    const info = infoMap.get(path) || {};
    return {
      path,
      imports: info.imports || [],
      functions: info.functions || [],
      classes: info.classes || [],
      exports: info.exports || info.mainSymbols || [],
      upstream: upstream[path] || [],
      downstream: dependencies[path] || [],
      content: contentMap[path] || '',
    };
  });
  const response = await fetch(`${API_BASE}/api/file/explain`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      action: 'fileOverview', files: analysisFiles, repoName, projectKey, language,
      focusPath, modelOverride, force,
    })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || 'AI 文件职责分析失败');
  return data;
}

export async function deleteFileOverviewCache(repoName, projectKey) {
  const response = await fetch(`${API_BASE}/api/file/overview-cache`, {
    method: 'DELETE',
    headers: jsonHeaders(),
    body: JSON.stringify({ repoName, projectKey }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || data.error) throw new Error(data.error || '删除 AI 文件职责缓存失败');
  return data;
}

export async function simulateCode(code) {
  const response = await fetch(`${API_BASE}/api/file/prerequisites`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ action: 'simulate', code })
  });
  
  const data = await response.json();
  
  if (data.error && !data.output) {
    throw new Error(data.error);
  }
  
  return data;
}

// ==================== AI 配置 API ====================

// 获取当前 AI 配置（脱敏）
export async function getAIConfig() {
  const response = await fetch(`${API_BASE}/api/config/ai`);
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.config;
}

// 保存 AI 配置到后端
export async function saveAIConfig({
  provider, baseURL, apiKey, model, apiProtocol, modelsPath, apiKeyHeader,
  apiKeyPrefix, temperature, reasoningEffort, aiCoreSelection, githubToken,
}) {
  const response = await fetch(`${API_BASE}/api/config/ai`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({
      provider, baseURL, apiKey, model, apiProtocol, modelsPath, apiKeyHeader,
      apiKeyPrefix, temperature, reasoningEffort, aiCoreSelection, githubToken,
    }),
  });
  const data = await response.json();
  if (data.error) throw new Error(data.error);
  return data.config;
}

// 获取 AI 服务商可用模型列表
export async function getAIModels(config) {
  const response = await fetch(`${API_BASE}/api/config/models`, config ? {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify(config),
  } : undefined);
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || '模型列表读取失败');
  return { models: data.models || [], source: data.source || '' };
}

export async function getAIProviderStatus() {
  const response = await fetch(`${API_BASE}/api/config/status`);
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || 'Provider 状态检查失败');
  return data;
}

export async function getAIProjectGuide(payload) {
  const response = await fetch(`${API_BASE}/api/file/explain`, {
    method: 'POST',
    headers: jsonHeaders(),
    body: JSON.stringify({ action: 'project-guide', ...payload }),
  });
  const data = await response.json();
  if (!response.ok || data.error) throw new Error(data.error || '项目导览校验失败');
  return data;
}
