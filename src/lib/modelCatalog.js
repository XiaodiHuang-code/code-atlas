export function filterModelCatalog(models, query = '') {
  const catalog = Array.isArray(models) ? models : [];
  const normalizedQuery = String(query).trim().toLowerCase();
  if (!normalizedQuery) return catalog;
  return catalog.filter((model) => (
    String(model?.id || '').toLowerCase().includes(normalizedQuery)
    || String(model?.label || '').toLowerCase().includes(normalizedQuery)
  ));
}
