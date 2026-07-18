// GitHub transport with token rotation, mirror, and proxy support.
import { ProxyAgent, fetch as undiciFetch } from 'undici';
import { getAIConfig } from './config.js';

let proxyDispatcher;

function getProxyDispatcher() {
  const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY
    || process.env.https_proxy || process.env.http_proxy;
  if (!proxy) return undefined;
  proxyDispatcher ||= new ProxyAgent(proxy);
  return proxyDispatcher;
}

function isRawURL(url) {
  return url.includes('raw.githubusercontent.com');
}

function rewriteMirror(url) {
  const mirror = process.env.GITHUB_MIRROR_URL;
  if (!mirror || !isRawURL(url)) return url;
  return url.replace('https://raw.githubusercontent.com', mirror.replace(/\/$/, ''));
}

let rrCounter = 0;

function loadTokens() {
  const multi = process.env.GITHUB_TOKENS;
  const single = process.env.GITHUB_TOKEN;
  const cfgToken = getAIConfig().githubToken;
  const raw = (multi || single || cfgToken || '').trim();
  if (!raw) return [];
  return raw
    .split(/[,;\s]+/)
    .map(t => t.trim())
    .filter(Boolean);
}

function tokenAt(index) {
  const list = loadTokens();
  if (list.length === 0) return '';
  return list[((index % list.length) + list.length) % list.length];
}

function indexAt(index) {
  const list = loadTokens();
  if (list.length === 0) return -1;
  return ((index % list.length) + list.length) % list.length;
}

function nextBaseIndex() {
  return rrCounter++;
}

function buildHeaders(token, extra = {}) {
  const h = {
    'Accept': 'application/vnd.github.v3+json',
    'User-Agent': 'Code-Atlas',
    ...extra,
  };
  if (token) h['Authorization'] = `Bearer ${token}`;
  return h;
}

function tokenFp(token) {
  if (!token) return 'none';
  if (token.length <= 10) return token.slice(0, 4) + '…';
  return token.slice(0, 6) + '…' + token.slice(-2);
}

const ROTATABLE_STATUS = new Set([401, 403, 429]);
const LOG_ENABLED = String(process.env.GITHUB_DEBUG_LOG || '').toLowerCase() === 'true';

export async function githubFetch(url, init = {}) {
  const list = loadTokens();
  const base = nextBaseIndex();
  const attempts = Math.max(1, Math.min(list.length || 1, 3));

  const { headers: extraHeaders, ...rest } = init || {};

  let lastRes = null;
  for (let i = 0; i < attempts; i++) {
    const token = list.length > 0 ? tokenAt(base + i) : '';
    const idx = list.length > 0 ? indexAt(base + i) : -1;
    const dispatcher = getProxyDispatcher();
    const fetchOpts = {
      ...rest,
      headers: buildHeaders(token, extraHeaders),
    };
    if (dispatcher) fetchOpts.dispatcher = dispatcher;
    const res = await undiciFetch(url, fetchOpts);

    if (LOG_ENABLED) {
      const remaining = res.headers.get('x-ratelimit-remaining');
      const reset = res.headers.get('x-ratelimit-reset');
      const u = typeof url === 'string' ? url.replace('https://api.github.com', '') : String(url);
      console.log(
        `[gh] try=${i + 1}/${attempts} token#${idx}/${list.length} ${tokenFp(token)} ${res.status} remaining=${remaining} reset=${reset} url=${u.slice(0, 80)}`
      );
    }

    if (res.ok) return res;
    if (!ROTATABLE_STATUS.has(res.status)) return res;

    lastRes = res;
    if (list.length <= 1) break;
  }

  return lastRes;
}

export function getTokenCount() {
  return loadTokens().length;
}

export async function githubRawFetch(url, init = {}) {
  const rewritten = rewriteMirror(url);
  const dispatcher = getProxyDispatcher();
  const fetchOpts = { ...init };
  if (dispatcher) fetchOpts.dispatcher = dispatcher;
  const response = await undiciFetch(rewritten, fetchOpts);
  return response;
}

export async function fetchFileContent(owner, repo, path, branch = 'main') {
  const encodedPath = path.split('/').map(encodeURIComponent).join('/');
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${encodedPath}?ref=${encodeURIComponent(branch)}`;
  const res = await githubFetch(apiUrl);
  if (!res.ok) return null;
  const data = await res.json();

  let content = null;
  if (data.content) {
    content = Buffer.from(data.content, 'base64').toString('utf-8');
  } else if (data.git_url) {
    // Contents API 对较大文件不返回 content；Git Blobs API 仍可直接返回 base64，
    // 不依赖部分网络环境中不可达的 raw.githubusercontent.com。
    const blobRes = await githubFetch(data.git_url);
    if (blobRes.ok) {
      const blob = await blobRes.json();
      if (blob.content && blob.encoding === 'base64') {
        content = Buffer.from(blob.content.replace(/\n/g, ''), 'base64').toString('utf-8');
      }
    }
  } else if (data.download_url) {
    const rawRes = await githubRawFetch(data.download_url, { signal: AbortSignal.timeout(15_000) });
    if (rawRes.ok) content = await rawRes.text();
  }

  if (content && path.endsWith('.ipynb')) {
    try {
      const nb = JSON.parse(content);
      content = nb.cells
        .filter(c => c.cell_type === 'code')
        .map(c => Array.isArray(c.source) ? c.source.join('') : c.source)
        .join('\n\n');
    } catch (e) {
      // ignore parse error
    }
  }

  return content;
}
