import assert from 'node:assert/strict';
import http from 'node:http';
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

test('GET /api/repo/dependencies enforces a server-side concurrency ceiling', async () => {
  let started = 0;
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  await withServer({
    dependencyService: {
      handleDependencyGraph: async (_request, response) => {
        started += 1;
        await gate;
        response.json({ ok: true });
      },
    },
  }, async (baseURL) => {
    const url = `${baseURL}/api/repo/dependencies?owner=o&repo=r`;
    const first = fetch(url);
    const second = fetch(url);
    while (started < 2) await new Promise((resolve) => setImmediate(resolve));
    const rejected = await fetch(url);
    assert.equal(rejected.status, 429);
    release();
    assert.deepEqual((await Promise.all([first, second])).map((response) => response.status), [200, 200]);
  });
});

test('GET /api/repo/dependencies aborts work when the client disconnects', async () => {
  let started;
  const didStart = new Promise((resolve) => { started = resolve; });
  let observedAbort;
  const didAbort = new Promise((resolve) => { observedAbort = resolve; });
  await withServer({
    dependencyService: {
      handleDependencyGraph: async (_request, _response, { signal }) => {
        assert.ok(signal instanceof AbortSignal);
        started();
        await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
        observedAbort(signal.aborted);
      },
    },
  }, async (baseURL) => {
    const request = http.get(`${baseURL}/api/repo/dependencies?owner=o&repo=r`);
    request.on('error', () => {});
    await didStart;
    request.destroy();
    assert.equal(await didAbort, true);
  });
});

test('GET /api/repo/dependencies preserves a structured service error', async () => {
  await withServer({
    dependencyService: {
      handleDependencyGraph: async () => { throw new Error('transport failed'); },
    },
  }, async (baseURL) => {
    const response = await fetch(`${baseURL}/api/repo/dependencies?owner=o&repo=r`);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), { error: 'transport failed' });
  });
});
