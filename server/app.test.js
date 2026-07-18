import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from './app.js';

async function withServer(run) {
  const server = createApp({ production: false }).listen(0);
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
