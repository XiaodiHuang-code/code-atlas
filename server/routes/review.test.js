import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../app.js';

async function withServer(options, run) {
  const server = createApp({ production: false, ...options }).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const address = server.address();
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

function post(baseURL, path, body) {
  return fetch(`${baseURL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('POST /api/review/file rejects incomplete input before calling AI', async () => {
  let called = false;
  await withServer({
    reviewService: {
      reviewFile: async () => {
        called = true;
        return { summary: '', findings: [] };
      },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, '/api/review/file', {
      filePath: 'src/demo.js',
      fileContent: 'const value = 1;',
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /项目名称/);
    assert.equal(called, false);
  });
});

test('POST /api/review/file passes a validated absolute-line scope to the review service', async () => {
  let received;
  const expected = { summary: 'No concrete issues found.', findings: [] };
  await withServer({
    reviewService: {
      reviewFile: async (input) => {
        received = input;
        return expected;
      },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, '/api/review/file', {
      repoName: 'demo',
      filePath: 'src/demo.js',
      fileContent: 'first();\nsecond();\nthird();',
      language: 'en',
      scope: { startLine: 2, endLine: 2, selectedCode: 'second()' },
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.deepEqual({ summary: body.summary, findings: body.findings }, expected);
    assert.equal(typeof body.reviewMeta.provider, 'string');
    assert.equal(typeof body.reviewMeta.model, 'string');
    assert.equal(received.scope.startLine, 2);
    assert.equal(received.scope.endLine, 2);
    assert.equal(received.lines[1], 'second();');
  });
});

test('POST /api/review/reply streams provider-compatible SSE', async () => {
  let received;
  const encoder = new TextEncoder();
  await withServer({
    reviewService: {
      replyToReview: async (input) => {
        received = input;
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"Exact answer"}}]}\n\n'));
            controller.enqueue(encoder.encode('data: [DONE]\n\n'));
            controller.close();
          },
        }));
      },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, '/api/review/reply', {
      repoName: 'demo',
      filePath: 'src/demo.js',
      fileContent: 'const value = maybe();\nreturn value.id;',
      message: 'Explain the trigger.',
      thread: {
        filePath: 'src/demo.js',
        startLine: 1,
        endLine: 2,
        selectedCode: 'const value = maybe();\nreturn value.id;',
      },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/event-stream/);
    assert.match(await response.text(), /Exact answer/);
    assert.equal(received.codeSnippet, 'const value = maybe();\nreturn value.id;');
  });
});

test('POST /api/review/reply refuses to answer against changed source', async () => {
  let called = false;
  await withServer({
    reviewService: {
      replyToReview: async () => {
        called = true;
        throw new Error('must not be called');
      },
    },
  }, async (baseURL) => {
    const response = await post(baseURL, '/api/review/reply', {
      filePath: 'src/demo.js',
      fileContent: 'const replacement = safe();',
      message: 'Why?',
      thread: {
        filePath: 'src/demo.js',
        startLine: 1,
        endLine: 1,
        selectedCode: 'const old = unsafe();',
      },
    });
    assert.equal(response.status, 409);
    assert.match((await response.json()).error, /代码已变化/);
    assert.equal(called, false);
  });
});

test('POST /api/review/reply emits a separate error event for a truncated provider stream', async () => {
  const encoder = new TextEncoder();
  await withServer({
    reviewService: {
      replyToReview: async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"half'));
          controller.close();
        },
      })),
    },
  }, async (baseURL) => {
    const response = await post(baseURL, '/api/review/reply', {
      filePath: 'src/demo.js',
      fileContent: 'const value = maybe();',
      message: 'Why?',
      thread: {
        filePath: 'src/demo.js',
        startLine: 1,
        endLine: 1,
        selectedCode: 'const value = maybe();',
      },
    });
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, /\n\ndata: \{"error":/);
    assert.match(body, /事件中途结束/);
  });
});
