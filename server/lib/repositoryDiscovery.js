export function seedFrom(value) {
  const text = String(value ?? Date.now());
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 0x6D2B79F5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickRandomRepositories(items, { seed, excludeIds = [], limit = 8 } = {}) {
  const excluded = new Set(excludeIds.map(String));
  const unique = new Map();
  for (const item of items || []) {
    if (!item?.id || excluded.has(String(item.id)) || unique.has(item.id)) continue;
    unique.set(item.id, item);
  }

  const pool = [...unique.values()];
  const random = createRandom(seedFrom(seed));
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const target = Math.floor(random() * (index + 1));
    [pool[index], pool[target]] = [pool[target], pool[index]];
  }
  return pool.slice(0, Math.max(0, limit));
}
