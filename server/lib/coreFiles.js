import path from 'path';

const posix = path.posix;

const LOW_VALUE_SEGMENTS = new Set([
  'assets', 'docs', 'examples', 'example', 'tests', 'test', 'fixtures', 'templates',
  'tools', 'scripts', 'benchmarks', 'benchmark', 'migrations', 'upload', 'downloads',
]);

function coreScore(filePath) {
  const normalized = filePath.replaceAll('\\', '/');
  const lower = normalized.toLowerCase();
  const parts = lower.split('/');
  const stem = posix.basename(lower, posix.extname(lower));
  let score = 0;

  if (parts.some((part) => LOW_VALUE_SEGMENTS.has(part))) score -= 35;
  if (/(^|\/)(?:test|tests|example|examples)[_/]/.test(lower)) score -= 25;
  if (/__init__|index|types|constants|utils?$/.test(stem)) score -= 10;
  if (/generated|mock|fixture|debug|demo|sample|push[_-].*to[_-]|download/.test(lower)) score -= 30;

  if (/(?:^|\/)(?:src|lib|app|core|server|model|models|training)(?:\/|$)/.test(lower)) score += 18;
  if (/(?:^|\/)(?:framework|service|services|api|controller|engine|runtime|dataloader)(?:\/|$)/.test(lower)) score += 14;
  if (/^(?:main|app|server|cli|train|trainer|pipeline|engine|model)$/.test(stem)) score += 38;
  if (/(?:^|_)(?:main|server|train|trainer|framework|pipeline|model)(?:_|$)/.test(stem)) score += 24;
  if (/base[_-]?(?:framework|model|service|trainer)/.test(stem)) score += 28;
  if (parts.length <= 3) score += 12;
  else score += Math.max(0, 8 - parts.length);

  return score;
}

/**
 * 在 AI 不可用时提供稳定的核心文件选择。选择会兼顾得分与目录覆盖，避免一个大型
 * model 目录占满全部名额。
 */
export function selectCoreFiles(codeFiles, limit = 12) {
  const candidates = [...new Set(codeFiles)]
    .filter((filePath) => typeof filePath === 'string' && filePath.trim())
    .map((filePath) => ({
      path: filePath,
      score: coreScore(filePath),
      area: filePath.split('/').slice(0, -1).slice(0, 3).join('/') || '.',
    }))
    .sort((a, b) => b.score - a.score || a.path.localeCompare(b.path));

  const selected = [];
  const perArea = new Map();
  for (const candidate of candidates) {
    const count = perArea.get(candidate.area) || 0;
    if (count >= 3) continue;
    selected.push(candidate.path);
    perArea.set(candidate.area, count + 1);
    if (selected.length >= limit) break;
  }

  if (selected.length < Math.min(limit, candidates.length)) {
    for (const candidate of candidates) {
      if (selected.includes(candidate.path)) continue;
      selected.push(candidate.path);
      if (selected.length >= limit) break;
    }
  }
  return selected;
}

export function validateCoreFiles(candidatePaths, codeFiles, limit = 12) {
  const available = new Set(codeFiles);
  return [...new Set(Array.isArray(candidatePaths) ? candidatePaths : [])]
    .filter((filePath) => typeof filePath === 'string' && available.has(filePath))
    .slice(0, limit);
}
