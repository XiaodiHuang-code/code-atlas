export const REVIEW_REPORT_SCHEMA_VERSION = 2;

const SEVERITY_ORDER = { error: 0, warning: 1, suggestion: 2, note: 3 };
const FILE_STATUSES = new Set([
  'queued', 'pending', 'loading', 'running', 'reviewing', 'completed', 'succeeded', 'failed', 'skipped',
  'cancelled', 'interrupted', 'not-reviewed',
]);
const THREAD_STATUSES = new Set(['open', 'handled', 'stale', 'superseded']);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function cleanText(value, fallback = '', maxLength = 20_000) {
  if (typeof value !== 'string') return fallback;
  const text = value.trim();
  return text ? text.slice(0, maxLength) : fallback;
}

function cleanPath(value) {
  return cleanText(value, '', 1_000).replace(/\\/g, '/').replace(/^\.\//, '');
}

function cleanTimestamp(value) {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (Number.isFinite(value)) return value;
  return null;
}

function positiveLine(value, fallback = 1) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(1, Math.trunc(number)) : fallback;
}

function normalizeSeverity(value) {
  const severity = cleanText(value).toLowerCase();
  if (severity in SEVERITY_ORDER) return severity;
  if (['critical', 'high', 'fatal', 'blocker'].includes(severity)) return 'error';
  if (['medium', 'warn', 'moderate'].includes(severity)) return 'warning';
  if (['low', 'info', 'recommendation'].includes(severity)) return 'suggestion';
  return 'note';
}

function normalizeThreadStatus(thread) {
  if (thread?.stale) return 'stale';
  if (thread?.superseded) return 'superseded';
  const status = cleanText(thread?.status).toLowerCase();
  if (status === 'handled' || status === 'resolved' || status === 'closed') return 'handled';
  return THREAD_STATUSES.has(status) ? status : 'open';
}

function normalizeVerdict(value) {
  const verdict = cleanText(value).toLowerCase().replace(/[\s-]+/g, '_');
  if (['confirmed', 'valid', 'issue', 'confirmed_issue'].includes(verdict)) return 'confirmed';
  if (['false_positive', 'falsepositive', 'rejected', 'invalid'].includes(verdict)) return 'false_positive';
  return 'pending';
}

function normalizeOrigin(value) {
  const origin = cleanText(value).toLowerCase();
  return origin === 'ai' || origin === 'assistant' ? 'ai' : 'user';
}

function normalizeRole(value) {
  const role = cleanText(value).toLowerCase();
  if (role === 'assistant' || role === 'ai') return 'assistant';
  if (role === 'system') return 'system';
  return 'user';
}

function sanitizeMessage(message, index) {
  if (!message || typeof message !== 'object') return null;
  const content = cleanText(message.content, '', 20_000);
  if (!content) return null;
  return {
    id: cleanText(message.id, `message-${index}`, 300),
    role: normalizeRole(message.role),
    content,
    failed: Boolean(message.failed),
    createdAt: cleanTimestamp(message.createdAt),
  };
}

function sanitizeFinding(finding, fallback = {}) {
  if (!finding || typeof finding !== 'object') return null;
  const startLine = positiveLine(finding.startLine ?? finding.lineStart ?? finding.line, 1);
  const endLine = Math.max(startLine, positiveLine(
    finding.endLine ?? finding.lineEnd ?? finding.startLine ?? finding.line,
    startLine,
  ));
  const explanation = cleanText(finding.explanation ?? finding.description ?? finding.message);
  const title = cleanText(finding.title, explanation.slice(0, 160), 300);
  if (!title && !explanation) return null;
  const messages = (Array.isArray(finding.messages) ? finding.messages : [])
    .map(sanitizeMessage)
    .filter(Boolean)
    .sort((left, right) => compareText(String(left.createdAt || ''), String(right.createdAt || ''))
      || compareText(left.id, right.id));
  return {
    id: cleanText(finding.threadId ?? finding.id, cleanText(fallback.id), 300),
    origin: normalizeOrigin(finding.origin ?? finding.source ?? fallback.origin),
    startLine,
    endLine,
    severity: normalizeSeverity(finding.severity),
    category: cleanText(finding.category, 'other', 80).toLowerCase(),
    title,
    explanation,
    scenario: cleanText(finding.scenario ?? finding.trigger),
    suggestion: cleanText(finding.suggestion ?? finding.recommendation),
    status: normalizeThreadStatus(finding),
    verdict: normalizeVerdict(finding.verdict ?? finding.decision ?? finding.verification ?? finding.resolution),
    messages,
    createdAt: cleanTimestamp(finding.createdAt),
    updatedAt: cleanTimestamp(finding.updatedAt),
  };
}

function findingIdentity(finding, source = finding) {
  const reviewedLocation = source?.reviewedLocation && typeof source.reviewedLocation === 'object'
    ? source.reviewedLocation
    : source;
  const reviewedStartLine = positiveLine(
    reviewedLocation?.startLine ?? reviewedLocation?.lineStart ?? reviewedLocation?.line,
    finding.startLine,
  );
  const reviewedEndLine = Math.max(reviewedStartLine, positiveLine(
    reviewedLocation?.endLine
      ?? reviewedLocation?.lineEnd
      ?? reviewedLocation?.startLine
      ?? reviewedLocation?.line,
    finding.endLine,
  ));
  return [
    reviewedStartLine,
    reviewedEndLine,
    finding.category,
    finding.title.toLowerCase(),
  ].join(':');
}

function compareFindings(left, right) {
  return left.startLine - right.startLine
    || left.endLine - right.endLine
    || SEVERITY_ORDER[left.severity] - SEVERITY_ORDER[right.severity]
    || compareText(left.title, right.title)
    || compareText(left.id, right.id);
}

function batchFileEntries(batch) {
  if (Array.isArray(batch?.targets)) {
    return batch.targets
      .map((target) => [cleanPath(target?.filePath ?? target?.path), target])
      .filter(([path]) => path);
  }
  if (Array.isArray(batch?.files)) {
    return batch.files.map((entry) => [cleanPath(entry?.path), entry]).filter(([path]) => path);
  }
  if (!batch?.files || typeof batch.files !== 'object') return [];
  return Object.entries(batch.files).map(([path, entry]) => [cleanPath(path), entry || {}]).filter(([path]) => path);
}

function summaryForFile(path, entry, summaries) {
  const record = summaries?.[path];
  return cleanText(
    entry?.summary
      ?? entry?.resultSnapshot?.summary
      ?? entry?.result?.summary
      ?? (typeof record === 'string' ? record : record?.summary),
  );
}

function findingsForFile(path, entry, threads, batchId) {
  const threadIds = new Set(Array.isArray(entry?.threadIds) ? entry.threadIds.map(String) : []);
  const sourceThreads = Array.isArray(threads?.[path]) ? threads[path] : [];
  const scopedThreads = batchId
    ? sourceThreads.filter((thread) => thread?.batchId === batchId
      || thread?.reviewRunId === batchId
      || thread?.sessionId === batchId
      || thread?.reviewSessionId === batchId
      || threadIds.has(String(thread?.id)))
    : sourceThreads;
  const snapshot = entry?.resultSnapshot ?? entry?.result;
  const snapshotFindings = Array.isArray(snapshot?.findings) ? snapshot.findings : [];
  const result = [];
  const seen = new Set();

  for (const source of [...scopedThreads, ...snapshotFindings]) {
    const finding = sanitizeFinding(source);
    if (!finding) continue;
    const identity = findingIdentity(finding, source);
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(finding);
  }
  return result.sort(compareFindings);
}

function sanitizeFileStatus(value) {
  const status = cleanText(value).toLowerCase();
  if (!FILE_STATUSES.has(status)) return 'not-reviewed';
  if (status === 'queued') return 'pending';
  if (status === 'running') return 'reviewing';
  if (status === 'completed') return 'succeeded';
  return status;
}

function sanitizeFileEntry(path, entry, threads, summaries, batchId) {
  const error = entry?.error && typeof entry.error === 'object' ? entry.error : {};
  const findings = findingsForFile(path, entry, threads, batchId);
  return {
    path,
    status: sanitizeFileStatus(entry?.status),
    provider: cleanText(entry?.provider, '', 100),
    model: cleanText(entry?.model, '', 300),
    sourceHash: cleanText(entry?.sourceHash, '', 300),
    summary: summaryForFile(path, entry, summaries),
    error: {
      code: cleanText(entry?.errorCode ?? error.code, '', 100),
      message: cleanText(
        entry?.errorMessage ?? error.message ?? (typeof entry?.error === 'string' ? entry.error : ''),
        '',
        2_000,
      ),
    },
    startedAt: cleanTimestamp(entry?.startedAt),
    completedAt: cleanTimestamp(entry?.completedAt ?? entry?.reviewedAt),
    findingCount: Math.max(0, Math.trunc(Number(entry?.findingCount) || 0), findings.length),
    threadIds: [...new Set((Array.isArray(entry?.threadIds) ? entry.threadIds : [])
      .map((id) => cleanText(String(id), '', 300)).filter(Boolean))].sort(compareText),
    findings,
  };
}

function scopePaths(batch, entries) {
  const values = Array.isArray(batch?.scope?.paths)
    ? batch.scope.paths
    : Array.isArray(batch?.filePaths) ? batch.filePaths
      : Array.isArray(batch?.targets) ? batch.targets.map((target) => target?.filePath ?? target?.path)
        : entries.map(([path]) => path);
  return [...new Set(values.map(cleanPath).filter(Boolean))].sort(compareText);
}

function reportTotals(files) {
  const totals = {
    files: files.length,
    succeededFiles: 0,
    failedFiles: 0,
    skippedFiles: 0,
    cancelledFiles: 0,
    interruptedFiles: 0,
    findings: 0,
    statuses: { open: 0, handled: 0, stale: 0, superseded: 0 },
    severities: { error: 0, warning: 0, suggestion: 0, note: 0 },
    verdicts: { pending: 0, confirmed: 0, false_positive: 0 },
  };
  for (const file of files) {
    if (file.status === 'succeeded') totals.succeededFiles += 1;
    else if (file.status === 'failed') totals.failedFiles += 1;
    else if (file.status === 'skipped') totals.skippedFiles += 1;
    else if (file.status === 'cancelled') totals.cancelledFiles += 1;
    else if (file.status === 'interrupted') totals.interruptedFiles += 1;
    for (const finding of file.findings) {
      totals.findings += 1;
      totals.statuses[finding.status] = (totals.statuses[finding.status] || 0) + 1;
      totals.severities[finding.severity] += 1;
      totals.verdicts[finding.verdict] += 1;
    }
  }
  totals.reportedFindings = files.reduce((sum, file) => sum + file.findingCount, 0);
  return totals;
}

/** Builds a whitelisted, source-free, deterministic review report model. */
export function buildReviewReport(input = {}) {
  const project = input.project && typeof input.project === 'object' ? input.project : {};
  const suppliedSession = input.session ?? input.batch;
  const batch = suppliedSession && typeof suppliedSession === 'object' ? suppliedSession : {};
  const threads = input.reviewThreadsByFile ?? input.threadsByFile ?? {};
  const summaries = input.reviewSummariesByFile ?? input.summariesByFile ?? {};
  const entries = batchFileEntries(batch);
  const batchId = cleanText(batch.id, '', 300);
  const paths = scopePaths(batch, entries);
  const entryMap = new Map(entries);

  if (!paths.length && threads && typeof threads === 'object') {
    for (const path of Object.keys(threads).map(cleanPath).filter(Boolean).sort(compareText)) paths.push(path);
  }
  const files = [...new Set(paths)]
    .sort(compareText)
    .map((path) => sanitizeFileEntry(path, entryMap.get(path) || {}, threads, summaries, batchId));
  const language = input.language === 'en' || batch.language === 'en' ? 'en' : 'zh';
  const report = {
    schemaVersion: REVIEW_REPORT_SCHEMA_VERSION,
    exportedAt: cleanTimestamp(input.exportedAt) || new Date().toISOString(),
    language,
    project: {
      id: cleanText(project.id ?? input.projectKey, '', 300),
      name: cleanText(project.name ?? project.fullName ?? project.full_name, 'Unnamed project', 500),
      source: cleanText(project.source, project.isLocal ? 'local' : 'github', 40),
      revision: cleanText(project.revision ?? project.branch ?? project.defaultBranch, '', 300),
    },
    batch: {
      id: batchId,
      status: cleanText(batch.status, 'completed', 40),
      scope: {
        type: cleanText(typeof batch.scope === 'string' ? batch.scope : batch.scope?.type, 'custom', 40),
        paths: files.map((file) => file.path),
      },
      provider: cleanText(batch.provider, 'unknown', 100),
      model: cleanText(batch.model, 'default', 300),
      createdAt: cleanTimestamp(batch.createdAt),
      startedAt: cleanTimestamp(batch.startedAt),
      completedAt: cleanTimestamp(batch.completedAt),
    },
    totals: null,
    files,
  };
  report.totals = reportTotals(files);
  return report;
}

function ensureReport(value) {
  if (value?.schemaVersion !== REVIEW_REPORT_SCHEMA_VERSION || !Array.isArray(value.files)) {
    return buildReviewReport(value);
  }
  const files = Object.fromEntries(value.files.map((file) => [file?.path, {
    status: file?.status,
    provider: file?.provider,
    model: file?.model,
    sourceHash: file?.sourceHash,
    summary: file?.summary,
    error: file?.error,
    findingCount: file?.findingCount,
    threadIds: file?.threadIds,
    startedAt: file?.startedAt,
    completedAt: file?.completedAt,
    resultSnapshot: { findings: file?.findings },
  }]));
  return buildReviewReport({
    exportedAt: value.exportedAt,
    language: value.language,
    project: value.project,
    batch: { ...value.batch, files },
  });
}

export function serializeReviewReportJSON(value) {
  return `${JSON.stringify(ensureReport(value), null, 2)}\n`;
}

function escapeHTML(value) {
  return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function tableCell(value) {
  return escapeHTML(value).replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
}

function inlineCode(value) {
  const text = String(value ?? '');
  const longest = Math.max(0, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}${escapeHTML(text)}${fence}`;
}

function paragraph(value) {
  return escapeHTML(value).replace(/\r?\n/g, '  \n');
}

const COPY = {
  zh: {
    title: '代码审查报告', project: '项目', batch: '审查批次', scope: '范围', provider: '模型服务',
    generated: '导出时间', overview: '概览', metric: '指标', value: '数量', files: '文件结果',
    fileStatus: '文件状态', summary: '摘要', failure: '失败原因', finding: '发现', location: '位置',
    severity: '级别', category: '类别', status: '状态', decision: '人工结论', explanation: '说明',
    scenario: '触发场景', suggestion: '建议方向', discussion: '讨论', incomplete: '回复未完整返回',
    noFindings: '本文件没有可导出的审查发现。', findings: '审查发现', succeededFiles: '成功文件',
    failedFiles: '失败文件', skippedFiles: '跳过文件', cancelledFiles: '取消文件',
    interruptedFiles: '中断文件',
    error: '严重', warning: '警告', suggestionLevel: '建议', note: '备注',
    open: '待处理', handled: '已处理', stale: '源码已变化', superseded: '历史结论',
    confirmed: '确认问题', falsePositive: '误报', pendingVerdict: '未确认',
    user: '用户', assistant: 'AI', system: '系统',
  },
  en: {
    title: 'Code Review Report', project: 'Project', batch: 'Review batch', scope: 'Scope', provider: 'Provider / model',
    generated: 'Exported at', overview: 'Overview', metric: 'Metric', value: 'Count', files: 'File results',
    fileStatus: 'File status', summary: 'Summary', failure: 'Failure', finding: 'Finding', location: 'Location',
    severity: 'Severity', category: 'Category', status: 'Status', decision: 'Human decision', explanation: 'Explanation',
    scenario: 'Trigger / impact', suggestion: 'Suggested direction', discussion: 'Discussion', incomplete: 'Reply ended before completion',
    noFindings: 'This file has no exportable review findings.', findings: 'Findings', succeededFiles: 'Succeeded files',
    failedFiles: 'Failed files', skippedFiles: 'Skipped files', cancelledFiles: 'Cancelled files',
    interruptedFiles: 'Interrupted files',
    error: 'Error', warning: 'Warning', suggestionLevel: 'Suggestion', note: 'Note',
    open: 'Open', handled: 'Handled', stale: 'Source changed', superseded: 'Historical',
    confirmed: 'Confirmed issue', falsePositive: 'False positive', pendingVerdict: 'Unreviewed',
    user: 'User', assistant: 'AI', system: 'System',
  },
};

function severityLabel(copy, severity) {
  return severity === 'suggestion' ? copy.suggestionLevel : copy[severity] || severity;
}

function verdictLabel(copy, verdict) {
  if (verdict === 'false_positive') return copy.falsePositive;
  if (verdict === 'pending') return copy.pendingVerdict;
  return copy[verdict] || verdict;
}

/** Serializes a report as deterministic Chinese or English Markdown. */
export function serializeReviewReportMarkdown(value, options = {}) {
  const report = ensureReport(value);
  const requestedLanguage = typeof options === 'string' ? options : options.language;
  const language = requestedLanguage === 'en' || (!requestedLanguage && report.language === 'en') ? 'en' : 'zh';
  const copy = COPY[language];
  const lines = [
    `# ${copy.title}`,
    '',
    `- ${copy.project}: ${paragraph(report.project.name)}`,
    `- ${copy.batch}: ${inlineCode(report.batch.id || '-')}`,
    `- ${copy.scope}: ${paragraph(report.batch.scope.type)} · ${report.files.length}`,
    `- ${copy.provider}: ${paragraph(report.batch.provider)} / ${paragraph(report.batch.model)}`,
    `- ${copy.generated}: ${inlineCode(report.exportedAt)}`,
    '',
    `## ${copy.overview}`,
    '',
    `| ${copy.metric} | ${copy.value} |`,
    '|---|---:|',
    `| ${copy.succeededFiles} | ${report.totals.succeededFiles} |`,
    `| ${copy.failedFiles} | ${report.totals.failedFiles} |`,
    `| ${copy.skippedFiles} | ${report.totals.skippedFiles} |`,
    `| ${copy.cancelledFiles} | ${report.totals.cancelledFiles} |`,
    `| ${copy.interruptedFiles} | ${report.totals.interruptedFiles} |`,
    `| ${copy.findings} | ${report.totals.findings} |`,
    `| ${copy.error} | ${report.totals.severities.error} |`,
    `| ${copy.warning} | ${report.totals.severities.warning} |`,
    `| ${copy.suggestionLevel} | ${report.totals.severities.suggestion} |`,
    `| ${copy.note} | ${report.totals.severities.note} |`,
    '',
    `## ${copy.files}`,
  ];

  for (const file of report.files) {
    lines.push('', `### ${inlineCode(file.path)}`, '', `- ${copy.fileStatus}: ${paragraph(file.status)}`);
    if (file.provider || file.model) {
      lines.push(`- ${copy.provider}: ${paragraph(file.provider || 'unknown')} / ${paragraph(file.model || 'default')}`);
    }
    if (file.summary) lines.push(`- ${copy.summary}: ${paragraph(file.summary)}`);
    if (file.error.message) {
      const errorLabel = file.error.code ? `${file.error.code}: ${file.error.message}` : file.error.message;
      lines.push(`- ${copy.failure}: ${paragraph(errorLabel)}`);
    }
    if (!file.findings.length) {
      lines.push('', copy.noFindings);
      continue;
    }
    for (let index = 0; index < file.findings.length; index += 1) {
      const finding = file.findings[index];
      const range = finding.startLine === finding.endLine
        ? `${file.path}:L${finding.startLine}`
        : `${file.path}:L${finding.startLine}-L${finding.endLine}`;
      lines.push(
        '',
        `#### ${index + 1}. [${severityLabel(copy, finding.severity)}] ${paragraph(finding.title)}`,
        '',
        `- ${copy.location}: ${inlineCode(range)}`,
        `- ${copy.category}: ${paragraph(finding.category)}`,
        `- ${copy.status}: ${paragraph(copy[finding.status] || finding.status)}`,
        `- ${copy.decision}: ${paragraph(verdictLabel(copy, finding.verdict))}`,
      );
      if (finding.explanation) lines.push('', `**${copy.explanation}**`, '', paragraph(finding.explanation));
      if (finding.scenario) lines.push('', `**${copy.scenario}**`, '', paragraph(finding.scenario));
      if (finding.suggestion) lines.push('', `**${copy.suggestion}**`, '', paragraph(finding.suggestion));
      if (finding.messages.length) {
        lines.push('', `**${copy.discussion}**`, '');
        for (const message of finding.messages) {
          const author = copy[message.role] || message.role;
          const suffix = message.failed ? ` · ${copy.incomplete}` : '';
          lines.push(`- **${author}${suffix}**${message.createdAt ? ` (${inlineCode(message.createdAt)})` : ''}: ${paragraph(message.content)}`);
        }
      }
    }
  }

  return `${lines.join('\n').replace(/\n{3,}/g, '\n\n')}\n`;
}

export const reviewReportToJSON = serializeReviewReportJSON;
export const reviewReportToMarkdown = serializeReviewReportMarkdown;
