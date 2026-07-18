export function descriptionsToPathMap(descriptions = []) {
  return Object.fromEntries(
    (Array.isArray(descriptions) ? descriptions : [])
      .filter((item) => item?.path)
      .map((item) => [item.path, item]),
  );
}

export function descriptionsFromPathMap(pathMap = {}, files = []) {
  return files.map((path) => pathMap?.[path]).filter(Boolean);
}

export function cachedAnalysisForLanguage(overview, language, files) {
  const pathMap = overview?.aiAnalysisByLanguage?.[language];
  if (!pathMap) return null;
  const descriptions = descriptionsFromPathMap(pathMap, files);
  return descriptions.length === files.length ? descriptions : null;
}

export function migrateLegacyAnalysisCache(overview) {
  if (!overview?.descriptions?.length) return overview;
  const versionLanguage = /^v3:(zh|en)$/.exec(overview.aiDescriptionVersion || '')?.[1] || 'zh';
  const existing = overview.aiAnalysisByLanguage?.[versionLanguage] || {};
  return {
    ...overview,
    aiAnalysisByLanguage: {
      ...(overview.aiAnalysisByLanguage || {}),
      [versionLanguage]: {
        ...descriptionsToPathMap(overview.descriptions),
        ...existing,
      },
    },
  };
}

export function storeAnalysisForLanguage(overview, language, descriptions) {
  return {
    ...(overview || {}),
    descriptions,
    aiAnalysisByLanguage: {
      ...(overview?.aiAnalysisByLanguage || {}),
      [language]: descriptionsToPathMap(descriptions),
    },
  };
}
