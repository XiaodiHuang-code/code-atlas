import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../app.js';

async function withServer(options, run) {
  const server = createApp({ production: false, ...options }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

function post(baseURL, body, { origin } = {}) {
  return fetch(`${baseURL}/api/architecture/module/explain`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: JSON.stringify(body),
  });
}

function postRaw(baseURL, body, { origin } = {}) {
  return fetch(`${baseURL}/api/architecture/module/explain`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body,
  });
}

function payload() {
  const selected = {
    id: 'module:app', name: 'app', root: 'app', kind: 'app',
    files: ['app/package.json', 'app/main.ts'],
    manifestPath: 'app/package.json',
  };
  const core = {
    id: 'module:core', name: 'core', root: 'core', kind: 'package',
    files: ['core/package.json', 'core/index.ts'],
    manifestPath: 'core/package.json',
  };
  return {
    repoName: 'demo',
    projectKey: 'demo',
    module: selected,
    modules: [selected, core],
    moduleEdges: [{
      id: 'edge:app-core', from: selected.id, to: core.id, weight: 1,
      evidence: [{ kind: 'file-dependency', fromFile: 'app/main.ts', toFile: 'core/index.ts' }],
    }],
    sourceFiles: [{ path: 'app/main.ts', content: 'import "../core";' }],
  };
}

test('POST /api/architecture/module/explain rejects invalid graph input before AI', async () => {
  let called = false;
  await withServer({
    architectureService: {
      explainModule: async () => {
        called = true;
        return {};
      },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, { module: { id: 'module:app' } });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /模块清单/);
    assert.equal(called, false);
  });
});

test('POST /api/architecture/module/explain passes a bounded verified context to its service', async () => {
  let received;
  let receivedContext;
  await withServer({
    architectureService: {
      explainModule: async (input, context) => {
        received = input;
        receivedContext = context;
        return { schemaVersion: 1, role: '应用层' };
      },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, payload());
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { schemaVersion: 1, role: '应用层' });
    assert.equal(received.module.id, 'module:app');
    assert.equal(received.moduleEdges[0].from, 'module:app');
    assert.equal(received.moduleEdges[0].to, 'module:core');
    assert.equal(received.sourceFiles[0].path, 'app/main.ts');
    assert.ok(receivedContext.signal instanceof AbortSignal);
  });
});

test('POST /api/architecture/module/explain rejects untrusted browser origins', async () => {
  let called = false;
  await withServer({
    architectureService: {
      explainModule: async () => {
        called = true;
        return {};
      },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, payload(), { origin: 'https://untrusted.example' });
    assert.equal(response.status, 403);
    assert.equal(called, false);
  });
});

test('POST /api/architecture/module/explain rejects an untrusted origin before parsing JSON', async () => {
  await withServer({}, async (baseURL) => {
    const response = await postRaw(baseURL, '{', { origin: 'https://untrusted.example' });
    assert.equal(response.status, 403);
  });
});

test('POST /api/architecture/module/explain accepts an IPv6 loopback browser origin', async () => {
  await withServer({
    architectureService: {
      explainModule: async () => ({ schemaVersion: 1, role: 'ok' }),
    },
  }, async (baseURL) => {
    const response = await post(baseURL, payload(), { origin: 'http://[::1]:5173' });
    assert.equal(response.status, 200);
  });
});

test('POST /api/architecture/module/explain enforces a server-side concurrency ceiling', async () => {
  let started = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await withServer({
    architectureService: {
      explainModule: async () => {
        started += 1;
        await gate;
        return { schemaVersion: 1, role: 'ok' };
      },
    },
  }, async (baseURL) => {
    const first = post(baseURL, payload());
    const second = post(baseURL, payload());
    while (started < 2) await new Promise((resolve) => setImmediate(resolve));
    const rejected = await post(baseURL, payload());
    assert.equal(rejected.status, 429);
    release();
    assert.deepEqual((await Promise.all([first, second])).map((response) => response.status), [200, 200]);
  });
});

test('POST /api/architecture/module/explain preserves the existing JSON error shape', async () => {
  await withServer({
    architectureService: {
      explainModule: async () => { throw new Error('provider unavailable'); },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, payload());
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'provider unavailable' });
  });
});
