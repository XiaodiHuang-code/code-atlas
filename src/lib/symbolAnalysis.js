export const SYMBOL_ANALYSIS_SCHEMA_VERSION = 4;

export function isCurrentSymbolAnalysis(analysis, symbol) {
  if (!analysis || !symbol) return false;
  const subject = analysis.subject;
  return analysis.schemaVersion === SYMBOL_ANALYSIS_SCHEMA_VERSION
    && subject?.name === symbol.name
    && subject?.kind === symbol.kind
    && subject?.file === symbol.file
    && Number(subject?.line || 0) === Number(symbol.line || 0);
}
