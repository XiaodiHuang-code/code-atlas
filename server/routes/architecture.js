import cors from 'cors';
import express from 'express';
import {
  explainArchitectureModule,
  ModuleOverviewInputError,
  normalizeModuleOverviewInput,
} from '../lib/moduleOverview.js';

const MAX_ARCHITECTURE_BODY_BYTES = 24 * 1024 * 1024;
const MAX_CONCURRENT_REQUESTS = 2;

function errorStatus(error) {
  return error instanceof ModuleOverviewInputError ? error.statusCode : 500;
}

function trustedOrigin(origin) {
  if (!origin) return true;
  const configured = new Set(String(process.env.CODE_ATLAS_ALLOWED_ORIGINS || '')
    .split(',').map((value) => value.trim()).filter(Boolean));
  if (configured.has(origin)) return true;
  try {
    const hostname = new URL(origin).hostname.replace(/^\[|\]$/g, '');
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
  } catch {
    return false;
  }
}

export function createArchitectureRouter(service = {}) {
  const explainModule = typeof service.explainModule === 'function'
    ? service.explainModule
    : (input, context) => explainArchitectureModule(input, { signal: context.signal });
  const router = express.Router();
  let activeRequests = 0;

  // Reject browser origins before CORS and body parsing so an untrusted page cannot
  // make the loopback service allocate and parse a large JSON request.
  router.use((request, response, next) => {
    if (!trustedOrigin(request.get('Origin'))) {
      return response.status(403).json({ error: '不允许来自该页面来源的架构 AI 请求' });
    }
    return next();
  });
  router.use(cors({
    origin(origin, callback) {
      callback(null, origin && trustedOrigin(origin) ? origin : false);
    },
    methods: ['POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
  }));
  router.use((request, response, next) => {
    if (request.method !== 'POST') return next();
    const contentLength = Number(request.get('Content-Length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_ARCHITECTURE_BODY_BYTES) {
      return response.status(413).json({ error: '架构 AI 请求内容过大' });
    }
    if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
      return response.status(429).json({ error: '架构 AI 解读并发已达上限，请稍后重试' });
    }
    activeRequests += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeRequests = Math.max(0, activeRequests - 1);
      request.off('aborted', release);
      response.off('finish', release);
      response.off('close', release);
    };
    request.once('aborted', release);
    response.once('finish', release);
    response.once('close', release);
    return next();
  });
  router.use(express.json({ limit: MAX_ARCHITECTURE_BODY_BYTES }));
  router.use((error, _request, response, next) => {
    if (error?.type === 'entity.too.large') {
      return response.status(413).json({ error: '架构 AI 请求内容过大' });
    }
    if (error instanceof SyntaxError) {
      return response.status(400).json({ error: '架构 AI 请求不是有效 JSON' });
    }
    return next(error);
  });

  router.post('/module/explain', async (request, response) => {
    const controller = new AbortController();
    const abortIfDisconnected = () => {
      if (!response.writableEnded) controller.abort('client-disconnected');
    };
    request.once('aborted', abortIfDisconnected);
    response.once('close', abortIfDisconnected);
    try {
      const input = normalizeModuleOverviewInput(request.body);
      const result = await explainModule(input, { signal: controller.signal });
      if (controller.signal.aborted || response.writableEnded) return undefined;
      return response.json(result);
    } catch (error) {
      if (controller.signal.aborted || response.writableEnded) return undefined;
      return response.status(errorStatus(error)).json({
        error: error?.message || 'AI 模块解读失败',
      });
    } finally {
      request.off('aborted', abortIfDisconnected);
      response.off('close', abortIfDisconnected);
    }
  });

  return router;
}

export default createArchitectureRouter();
