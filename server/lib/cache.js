import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
const dataDirectory = path.resolve(
  process.env.CODE_ATLAS_DATA_DIR || path.join(moduleDirectory, '../../data'),
);
const cacheFile = path.join(dataDirectory, 'cache.json');
const persistToDisk = process.env.CACHE_STORAGE !== 'memory';

function cacheKey(type, repoName, resourceKey) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([type || '', repoName || '', resourceKey || '']))
    .digest('hex');
}

function loadEntries() {
  if (!persistToDisk || !fs.existsSync(cacheFile)) return new Map();
  try {
    const payload = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
    const now = Date.now();
    return new Map(Object.entries(payload?.entries || {}).filter(([, entry]) => (
      !entry?.expiresAt || Date.parse(entry.expiresAt) > now
    )));
  } catch (error) {
    console.warn('[cache] ignoring unreadable cache file:', error.message);
    return new Map();
  }
}

const entries = loadEntries();

function sweepExpired(now = Date.now()) {
  let deleted = 0;
  for (const [key, entry] of entries) {
    if (entry?.expiresAt && Date.parse(entry.expiresAt) <= now) {
      entries.delete(key);
      deleted += 1;
    }
  }
  return deleted;
}

function persist() {
  if (!persistToDisk) return;
  fs.mkdirSync(dataDirectory, { recursive: true });
  const temporaryFile = `${cacheFile}.${process.pid}.tmp`;
  fs.writeFileSync(temporaryFile, JSON.stringify({ version: 1, entries: Object.fromEntries(entries) }));
  fs.renameSync(temporaryFile, cacheFile);
}

export function getCache(type, repoName, resourceKey) {
  const key = cacheKey(type, repoName, resourceKey);
  const entry = entries.get(key);
  if (!entry) return null;
  if (entry.expiresAt && Date.parse(entry.expiresAt) <= Date.now()) {
    entries.delete(key);
    persist();
    return null;
  }
  return entry.result;
}

// Cache entries are permanent by default. Callers can opt into a positive TTL.
export function setCache(type, repoName, resourceKey, result, ttlMs = 0) {
  sweepExpired();
  const key = cacheKey(type, repoName, resourceKey);
  entries.set(key, {
    type,
    repoName: repoName || null,
    resourceKey: resourceKey || null,
    result,
    createdAt: new Date().toISOString(),
    expiresAt: ttlMs > 0 ? new Date(Date.now() + ttlMs).toISOString() : null,
  });
  persist();
}

export function deleteCacheGroup(type, repoName, resourceKeyPrefix = '') {
  let deleted = 0;
  for (const [key, entry] of entries) {
    if (
      entry.type === type
      && entry.repoName === (repoName || null)
      && String(entry.resourceKey || '').startsWith(resourceKeyPrefix)
    ) {
      entries.delete(key);
      deleted += 1;
    }
  }
  if (deleted) persist();
  return deleted;
}
