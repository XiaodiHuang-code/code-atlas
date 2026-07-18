import assert from 'node:assert/strict';
import test from 'node:test';
import { replyToReview } from '../../src/api.js';

function streamResponse(chunks) {
  const encoder = new TextEncoder();
  return new Response(new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  }), { headers: { 'Content-Type': 'text/event-stream' } });
}

const request = {
  filePath: 'src/demo.js',
  fileContent: 'const value = maybe();',
  repoName: 'demo',
  thread: { filePath: 'src/demo.js', startLine: 1, endLine: 1 },
  message: 'Why?',
  language: 'en',
};

test('review reply client accepts SSE data fields without a space and split network chunks', async () => {
  const originalFetch = globalThis.fetch;
  const progress = [];
  globalThis.fetch = async () => streamResponse([
    'data:{"choices":[{"delta":{"content":"Exact',
    ' answer"}}]}\n\n',
    'data: [DONE]\n\n',
  ]);
  try {
    const result = await replyToReview(request, (content) => progress.push(content));
    assert.equal(result, 'Exact answer');
    assert.deepEqual(progress, ['Exact answer']);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('review reply client rejects a stream that ends without DONE', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => streamResponse([
    'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n',
  ]);
  try {
    await assert.rejects(
      replyToReview(request),
      /ended before completion/,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('review reply client rejects malformed complete events even when DONE follows', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => streamResponse([
    'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n',
    'data: {malformed}\n\n',
    'data: [DONE]\n\n',
  ]);
  try {
    await assert.rejects(replyToReview(request), /malformed data/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('review reply client rejects abnormal provider finish reasons', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => streamResponse([
    'data: {"choices":[{"delta":{"content":"Partial"}}]}\n\n',
    'data: {"choices":[{"delta":{},"finish_reason":"length"}]}\n\n',
    'data: [DONE]\n\n',
  ]);
  try {
    await assert.rejects(replyToReview(request), /length/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
