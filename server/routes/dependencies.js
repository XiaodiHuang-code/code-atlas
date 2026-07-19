import express from 'express';
import { handleDependencyGraph } from '../lib/dependencies.js';

const MAX_CONCURRENT_REQUESTS = 2;

export function createDependenciesRouter(service = {}) {
  const analyze = typeof service.handleDependencyGraph === 'function'
    ? service.handleDependencyGraph
    : handleDependencyGraph;
  const router = express.Router();
  let activeRequests = 0;

  router.get('/', async (request, response) => {
    if (activeRequests >= MAX_CONCURRENT_REQUESTS) {
      return response.status(429).json({ error: '依赖分析并发已达上限，请稍后重试' });
    }
    activeRequests += 1;
    const controller = new AbortController();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      activeRequests = Math.max(0, activeRequests - 1);
    };
    const abortIfDisconnected = () => {
      if (!response.writableEnded) controller.abort(new Error('client-disconnected'));
      release();
    };
    request.once('aborted', abortIfDisconnected);
    response.once('finish', release);
    response.once('close', abortIfDisconnected);
    try {
      return await analyze(request, response, { signal: controller.signal });
    } catch (error) {
      if (controller.signal.aborted || response.destroyed || response.writableEnded) return undefined;
      return response.status(500).json({ error: error?.message || '依赖图分析失败' });
    } finally {
      request.off('aborted', abortIfDisconnected);
      response.off('finish', release);
      response.off('close', abortIfDisconnected);
      release();
    }
  });

  return router;
}

export default createDependenciesRouter();
