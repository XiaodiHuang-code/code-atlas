import cors from 'cors';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createArchitectureRouter } from './routes/architecture.js';
import chatRouter from './routes/chat.js';
import configRouter from './routes/config.js';
import { createDependenciesRouter } from './routes/dependencies.js';
import fileRouter from './routes/file.js';
import localRouter from './routes/local.js';
import repoRouter from './routes/repo.js';
import { createReviewRouter } from './routes/review.js';
import searchRouter from './routes/search.js';
import { requireTrustedOrigin, trustedCorsOptions } from './lib/transport.js';

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));

export function createApp({
  production = process.env.NODE_ENV === 'production',
  reviewService,
  architectureService,
  dependencyService,
} = {}) {
  const app = express();

  // Every browser-facing API shares one explicit origin policy. Keep this before
  // route-local parsers so an untrusted page cannot force large body allocation.
  app.use('/api', requireTrustedOrigin());
  app.use('/api', cors(trustedCorsOptions));

  // This route owns its concurrency and body-size gates so they run before JSON parsing.
  app.use('/api/architecture', createArchitectureRouter(architectureService));
  app.use(express.json({ limit: '24mb' }));

  app.use('/api/search', searchRouter);
  app.use('/api/repo/code', repoRouter);
  app.use('/api/repo/dependencies', createDependenciesRouter(dependencyService));
  app.use('/api/repo/local', localRouter);
  app.use('/api/file', fileRouter);
  app.use('/api/chat/code', chatRouter);
  app.use('/api/review', createReviewRouter(reviewService));
  app.use('/api/config', configRouter);

  app.get('/health', (_request, response) => {
    response.json({ status: 'ok', mode: production ? 'production' : 'development' });
  });

  app.use('/api', (_request, response) => {
    response.status(404).json({ error: 'API endpoint not found' });
  });

  if (production) {
    const distPath = path.resolve(moduleDirectory, '../dist');
    app.use(express.static(distPath));
    app.get('*', (_request, response) => {
      response.sendFile(path.join(distPath, 'index.html'));
    });
  }

  return app;
}
