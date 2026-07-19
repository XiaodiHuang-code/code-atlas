function text(value, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function recordIdentity(record) {
  const analysis = record?.analysis || {};
  const subject = analysis.subject || {};
  return [
    record?.provider,
    record?.model,
    record?.createdAt,
    subject.file,
    subject.kind,
    subject.name,
    subject.line,
    analysis.path,
  ].map((value) => String(value || '')).join('|');
}

function stableValueHash(value) {
  const text = JSON.stringify(value) || '';
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function createAnalysisRecord(analysis, metadata = {}) {
  const createdAt = text(metadata.createdAt)
    || text(analysis?.generatedAt)
    || (metadata.legacy ? '' : new Date().toISOString());
  const provider = text(metadata.provider)
    || text(analysis?.analysisProvider)
    || 'unknown';
  const model = text(metadata.model)
    || text(analysis?.analysisModel)
    || 'default';
  const suffix = Math.random().toString(36).slice(2, 9);
  return {
    id: text(metadata.id) || `${provider}:${model}:${createdAt}:${suffix}`,
    provider,
    model,
    createdAt,
    cached: Boolean(metadata.cached ?? analysis?.cached),
    legacy: Boolean(metadata.legacy),
    analysis,
  };
}

export function normalizeAnalysisHistory(history, legacyAnalysis, legacyMetadata = {}) {
  const records = (Array.isArray(history) ? history : []).flatMap((item, index) => {
    if (!item) return [];
    if (item.analysis) return [createAnalysisRecord(item.analysis, {
      ...item,
      id: item.id || `legacy:${stableValueHash(item.analysis)}:${index}`,
    })];
    return [createAnalysisRecord(item, {
      ...legacyMetadata,
      id: `legacy:${stableValueHash(item)}:${index}`,
      legacy: true,
    })];
  });

  if (legacyAnalysis) {
    const legacy = createAnalysisRecord(legacyAnalysis, {
      ...legacyMetadata,
      id: legacyMetadata.id || `legacy:${recordIdentity({
        provider: legacyMetadata.provider,
        model: legacyMetadata.model,
        createdAt: legacyMetadata.createdAt,
        analysis: legacyAnalysis,
      })}`,
      legacy: true,
    });
    const duplicate = records.some((record) => (
      record.analysis === legacyAnalysis
      || recordIdentity(record) === recordIdentity(legacy)
      || (record.analysis?.generatedAt && record.analysis.generatedAt === legacyAnalysis.generatedAt
        && record.analysis?.analysisModel === legacyAnalysis.analysisModel)
    ));
    if (!duplicate) records.push(legacy);
  }

  const seen = new Set();
  return records
    .filter((record) => {
      if (!record?.analysis || seen.has(record.id)) return false;
      seen.add(record.id);
      return true;
    })
    .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')));
}

export function appendAnalysisHistory(history, record) {
  if (!record?.analysis) return Array.isArray(history) ? history : [];
  return [record, ...(Array.isArray(history) ? history : []).filter((item) => item?.id !== record.id)];
}
