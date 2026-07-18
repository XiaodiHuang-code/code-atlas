function normalized(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLocaleLowerCase()
    .replace(/[\\_.:/#@()\[\]{}-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function compact(value) {
  if (Array.isArray(value)) return value.map(compact).join(' ');
  if (value && typeof value === 'object') return Object.values(value).map(compact).join(' ');
  return String(value || '');
}

function subsequenceScore(text, token) {
  if (token.length < 3 || text.length > 800) return 0;
  let tokenIndex = 0;
  let first = -1;
  let last = -1;
  for (let index = 0; index < text.length && tokenIndex < token.length; index += 1) {
    if (text[index] !== token[tokenIndex]) continue;
    if (first < 0) first = index;
    last = index;
    tokenIndex += 1;
  }
  if (tokenIndex !== token.length) return 0;
  const span = Math.max(token.length, last - first + 1);
  return Math.max(4, Math.round(18 * (token.length / span)));
}

function tokenScore(item, token) {
  const title = normalized(item.title);
  const path = normalized(item.path);
  const kind = normalized(item.kind);
  const text = normalized(compact(item.searchText));
  if (title === token) return 130;
  if (path === token) return 120;
  if (title.startsWith(token)) return 100;
  if (title.split(' ').some((word) => word.startsWith(token))) return 88;
  if (title.includes(token)) return 76;
  if (path.split(' ').some((part) => part === token)) return 70;
  if (path.includes(token)) return 58;
  if (kind === token) return 42;
  if (text.includes(token)) return 34;
  return Math.max(subsequenceScore(title, token), subsequenceScore(path, token));
}

export function rankGraphItems(items = [], query = '', { limit = Number.POSITIVE_INFINITY } = {}) {
  const normalizedQuery = normalized(query);
  if (!normalizedQuery) return [];
  const tokens = normalizedQuery.split(' ').filter(Boolean);
  return items.flatMap((item, index) => {
    const scores = tokens.map((token) => tokenScore(item, token));
    if (scores.some((score) => score === 0)) return [];
    const exactBonus = normalized(item.title) === normalizedQuery || normalized(item.path) === normalizedQuery ? 80 : 0;
    return [{ ...item, score: scores.reduce((total, score) => total + score, 0) + exactBonus, searchIndex: index }];
  }).sort((a, b) => b.score - a.score || a.searchIndex - b.searchIndex).slice(0, limit);
}

export function searchText(...values) {
  return values.map(compact).join(' ');
}
