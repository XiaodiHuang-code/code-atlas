import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './app.js';

async function withServer(run, options = {}) {
  const server = createApp({ production: false, ...options }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test('exposes the Code Atlas health endpoint', async () => {
  await withServer(async (baseURL) => {
    const response = await fetch(`${baseURL}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok', mode: 'development' });
  });
});

test('returns a structured 404 for unknown API routes', async () => {
  await withServer(async (baseURL) => {
    const response = await fetch(`${baseURL}/api/not-found`);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'API endpoint not found' });
  });
});

test('rejects untrusted browser origins across API routes', async () => {
  await withServer(async (baseURL) => {
    const response = await fetch(`${baseURL}/api/not-found`, {
      headers: { Origin: 'https://untrusted.example' },
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  });
});

test('allows CLI requests without opening CORS and echoes trusted loopback origins', async () => {
  await withServer(async (baseURL) => {
    const cliResponse = await fetch(`${baseURL}/api/not-found`);
    assert.equal(cliResponse.status, 404);
    assert.equal(cliResponse.headers.get('access-control-allow-origin'), null);

    const loopbackOrigin = 'http://localhost:5173';
    const browserResponse = await fetch(`${baseURL}/api/not-found`, {
      headers: { Origin: loopbackOrigin },
    });
    assert.equal(browserResponse.status, 404);
    assert.equal(browserResponse.headers.get('access-control-allow-origin'), loopbackOrigin);
  });
});

test('rejects an untrusted origin before the shared JSON parser', async () => {
  await withServer(async (baseURL) => {
    const response = await fetch(`${baseURL}/api/review/file`, {
      method: 'POST',
      headers: {
        Origin: 'https://untrusted.example',
        'Content-Type': 'application/json',
      },
      body: '{',
    });
    assert.equal(response.status, 403);
  });
});

test('rejects cross-site browser GETs without Origin before starting dependency analysis', async () => {
  let called = 0;
  await withServer(async (baseURL) => {
    const response = await fetch(`${baseURL}/api/repo/dependencies?owner=a&repo=b`, {
      headers: {
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'no-cors',
        'Sec-Fetch-Dest': 'image',
      },
    });
    assert.equal(response.status, 403);
    assert.equal(called, 0);
  }, {
    dependencyService: {
      async handleDependencyGraph(_request, response) {
        called += 1;
        response.json({ ok: true });
      },
    },
  });
});
