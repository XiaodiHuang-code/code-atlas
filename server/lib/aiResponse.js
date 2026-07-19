import { callAI, callAIStream } from './ai.js';

export const JSON_OUTPUT_RULES = `## 输出格式硬性要求
- 只输出一个合法 JSON，不要任何解释文字、不要 markdown 围栏
- 所有字符串必须单行，内部的换行/引号必须 JSON 转义（\\n、\\"）
- 不允许尾逗号、不允许注释
- 不要在 JSON 外写任何内容`;

export const STRICT_JSON_SYSTEM = '严格只输出合法 JSON，不要任何额外文本、不要 markdown 围栏。字符串内部换行和双引号必须转义。';

export const RETRY_NOTICE = '\n⚠️ 上次输出无法解析为 JSON，这次只输出合法 JSON，禁止任何解释或 markdown 围栏。\n';

export function buildAICallOptions({
  model,
  modelOverride,
  temperature = 0.7,
  maxTokens,
  signal,
  dataOnly = false,
  codexWorkingDirectory,
} = {}) {
  return { model, modelOverride, temperature, maxTokens, signal, dataOnly, codexWorkingDirectory };
}

export async function requestAIResponse(messages, options = {}) {
  return callAI(messages, buildAICallOptions(options));
}

export async function streamAIResponse(messages, options = {}) {
  return callAIStream(messages, buildAICallOptions(options));
}

export function extractContent(result) {
  return result?.choices?.[0]?.message?.content || '';
}

export function extractUsage(result) {
  const usage = result?.usage;
  return {
    tokensIn: usage?.prompt_tokens || 0,
    tokensOut: usage?.completion_tokens || 0,
    tokensTotal: usage?.total_tokens || 0,
  };
}

function tryParse(s) {
  try { return JSON.parse(s); } catch { return null; }
}

function escapeNewlinesInStrings(s) {
  let out = '';
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (esc) { out += c; esc = false; continue; }
    if (c === '\\') { out += c; esc = true; continue; }
    if (c === '"') { inStr = !inStr; out += c; continue; }
    if (inStr) {
      if (c === '\n') { out += '\\n'; continue; }
      if (c === '\r') { out += '\\r'; continue; }
      if (c === '\t') { out += '\\t'; continue; }
    }
    out += c;
  }
  return out;
}

function repairJSON(s) {
  let t = s;
  t = t.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, ' ');
  t = t.replace(/\/\/[^\n\r]*(?=[\n\r])/g, '');
  t = t.replace(/\/\*[\s\S]*?\*\//g, '');
  t = escapeNewlinesInStrings(t);
  t = t.replace(/,(\s*[\]}])/g, '$1');
  return t;
}

function sliceBalanced(s, openChar, closeChar) {
  const start = s.indexOf(openChar);
  if (start === -1) return null;
  let depth = 0;
  let inStr = false;
  let esc = false;
  let lastClose = -1;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (c === openChar) depth++;
    else if (c === closeChar) {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
      if (depth < 0) { lastClose = i; depth = 0; }
    }
  }
  if (lastClose !== -1) return s.slice(start, lastClose + 1);
  return s.slice(start) + closeChar;
}

export function extractJSON(text, type = 'object') {
  if (!text) return null;

  let cleaned = String(text)
    .replace(/^\uFEFF/, '')
    .replace(/```(?:json|JSON)?\s*/g, '')
    .replace(/```/g, '')
    .trim();

  const openChar = type === 'array' ? '[' : '{';
  const closeChar = type === 'array' ? ']' : '}';

  const direct = tryParse(cleaned);
  if (direct !== null && typeof direct === 'object') return direct;

  const balanced = sliceBalanced(cleaned, openChar, closeChar);
  const candidates = [];
  if (balanced) candidates.push(balanced);

  const pattern = type === 'array' ? /\[[\s\S]*\]/ : /\{[\s\S]*\}/;
  const greedy = cleaned.match(pattern);
  if (greedy) candidates.push(greedy[0]);

  for (const cand of candidates) {
    const p1 = tryParse(cand);
    if (p1 !== null) return p1;
    const p2 = tryParse(repairJSON(cand));
    if (p2 !== null) return p2;
  }

  return null;
}
