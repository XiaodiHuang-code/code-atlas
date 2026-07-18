import express from 'express';
import {
  ReviewInputError,
  normalizeReviewFileInput,
  normalizeReviewReplyInput,
  normalizeReviewResult,
  replyToReview,
  reviewFile,
} from '../lib/review.js';
import { getAIConfig } from '../lib/config.js';

function errorStatus(error) {
  return error instanceof ReviewInputError ? error.statusCode : 500;
}

function errorMessage(error, fallback) {
  return error instanceof ReviewInputError ? error.message : (error?.message || fallback);
}

async function writeSSE(streamResponse, response) {
  response.status(200);
  response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  response.setHeader('Cache-Control', 'no-cache, no-transform');
  response.setHeader('Connection', 'keep-alive');
  response.flushHeaders?.();

  const reader = streamResponse?.body?.getReader?.();
  if (!reader) throw new Error('AI 服务未返回可读取的流');
  const decoder = new TextDecoder();
  let buffer = '';
  let sawDone = false;
  const flushCompleteEvents = () => {
    buffer = buffer.replace(/\r\n/g, '\n');
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const event = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      if (event.trim()) {
        response.write(`${event}\n\n`);
        if (/^data:\s*\[DONE\]\s*$/m.test(event)) sawDone = true;
      }
      boundary = buffer.indexOf('\n\n');
    }
  };
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) {
        buffer += decoder.decode(value, { stream: true });
        flushCompleteEvents();
      }
    }
    buffer += decoder.decode();
    buffer = buffer.replace(/\r/g, '\n');
    flushCompleteEvents();
    if (buffer.trim()) throw new Error('AI 服务回复流在事件中途结束');
    if (!sawDone) throw new Error('AI 服务回复流提前结束');
  } finally {
    reader.releaseLock?.();
  }
  response.end();
}

export function createReviewRouter(service = {}) {
  const customReview = typeof service.reviewFile === 'function' ? service.reviewFile : null;
  const customReply = typeof service.replyToReview === 'function' ? service.replyToReview : null;
  const router = express.Router();

  router.post('/file', async (request, response) => {
    try {
      const input = normalizeReviewFileInput(request.body);
      const configured = getAIConfig();
      const rawResult = await (customReview ? customReview(input) : reviewFile(request.body));
      const result = normalizeReviewResult(rawResult, {
        lineCount: input.lines.length,
        scope: input.scope,
        language: input.language,
      });
      if (!result) throw new Error('AI 审查结果格式无效');
      return response.json({
        ...result,
        reviewMeta: {
          provider: configured.provider || '',
          model: (configured.provider === 'codex' ? configured.codexModel : configured.model) || 'default',
        },
      });
    } catch (error) {
      return response.status(errorStatus(error)).json({ error: errorMessage(error, 'AI 代码审查失败') });
    }
  });

  router.post('/reply', async (request, response) => {
    try {
      const input = normalizeReviewReplyInput(request.body);
      const streamResponse = await (customReply ? customReply(input) : replyToReview(request.body));
      return await writeSSE(streamResponse, response);
    } catch (error) {
      if (response.headersSent) {
        response.write(`\n\ndata: ${JSON.stringify({ error: error?.message || '审查回复失败' })}\n\n`);
        response.end();
        return undefined;
      }
      return response.status(errorStatus(error)).json({ error: errorMessage(error, '审查回复失败') });
    }
  });

  return router;
}

export default createReviewRouter();
