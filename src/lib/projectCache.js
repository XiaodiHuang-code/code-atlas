const DB_NAME = 'code-atlas-workspace';
const DB_VERSION = 1;
const STORE_NAME = 'projects';

export const PROJECT_SNAPSHOT_SCHEMA_VERSION = 6;

export function isProjectSnapshotCompatible(snapshot, { analysisMode } = {}) {
  if (!snapshot || Number(snapshot.snapshotSchemaVersion) !== PROJECT_SNAPSHOT_SCHEMA_VERSION) return false;
  if (analysisMode !== 'architecture' && analysisMode !== 'standard') return true;
  const cachedAnalysisMode = snapshot.repoData?.analysisMode || snapshot.fileOverviewData?.analysisMode;
  return cachedAnalysisMode === analysisMode;
}

function openDatabase() {
  if (typeof indexedDB === 'undefined') return Promise.reject(new Error('当前浏览器不支持 IndexedDB'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('updatedAt', 'updatedAt');
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('本地缓存数据库打开失败'));
  });
}

async function withStore(mode, operation) {
  const database = await openDatabase();
  try {
    return await new Promise((resolve, reject) => {
      const transaction = database.transaction(STORE_NAME, mode);
      const store = transaction.objectStore(STORE_NAME);
      let request;
      try { request = operation(store); } catch (error) { reject(error); return; }
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error('本地缓存操作失败'));
      transaction.onabort = () => reject(transaction.error || new Error('本地缓存事务中止'));
    });
  } finally {
    database.close();
  }
}

export function projectCacheKeyForRepo(repo) {
  const fullName = String(repo?.full_name || `${repo?.owner?.login || ''}/${repo?.name || ''}`)
    .trim()
    .toLowerCase();
  return fullName ? `github:${fullName}` : null;
}

export function localProjectCacheKey(fingerprint) {
  return fingerprint ? `local:${fingerprint}` : null;
}

export async function getProjectCache(id) {
  if (!id) return null;
  return withStore('readonly', (store) => store.get(id));
}

export async function saveProjectCache(record) {
  if (!record?.id || !record?.snapshot) throw new Error('缓存记录缺少项目标识或快照');
  const existing = await getProjectCache(record.id).catch(() => null);
  const now = new Date().toISOString();
  const next = {
    ...existing,
    ...record,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
  await withStore('readwrite', (store) => store.put(next));
  return next;
}

export async function listProjectCaches() {
  const records = await withStore('readonly', (store) => store.getAll());
  return (records || [])
    .map(({ snapshot: _snapshot, ...meta }) => meta)
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

export async function deleteProjectCache(id) {
  if (!id) return;
  await withStore('readwrite', (store) => store.delete(id));
}
