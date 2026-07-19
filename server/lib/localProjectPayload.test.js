import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLocalModuleAnalysisRequest,
  buildLocalProjectAnalysisRequest,
  MAX_LOCAL_MODULE_BODY_BYTES,
} from '../../src/lib/localProjectPayload.js';
import { analyzeLocalModule as requestLocalModuleAnalysis } from '../../src/api.js';

function projectFixture() {
  return {
    projectName: 'bounded-local',
    allFiles: ['package.json', 'src/main.ts', 'src/other.ts'],
    textFiles: [
      { path: 'package.json', content: `{"padding":"${'x'.repeat(5_000)}"}` },
      { path: 'src/main.ts', content: "import './other';\nexport const main = true;" },
      { path: 'src/other.ts', content: `export const other = '${'y'.repeat(5_000)}';` },
    ],
    dependencyScans: [
      { path: 'src/main.ts', imports: [{ kind: 'module', specifier: './other' }] },
      { path: 'src/other.ts', imports: [] },
    ],
    fingerprint: 'fixture',
    analysisMode: 'architecture',
    analysisPreference: 'architecture',
    projectProfile: { recommendedMode: 'architecture' },
  };
}

test('bounds the final local request while prioritizing relation scans and one source body', () => {
  const result = buildLocalProjectAnalysisRequest(projectFixture(), { maxBytes: 1_500 });

  assert.ok(result.bodyBytes <= 1_500);
  assert.equal(result.payload.dependencyScans.length, 2);
  assert.ok(result.payload.textFiles.some((file) => file.path === 'src/main.ts'));
  assert.ok(result.omittedTextFiles > 0);
  assert.equal(result.omittedDependencyScans, 0);
});

test('rejects a request whose fixed inventory cannot leave room for one source', () => {
  assert.throws(
    () => buildLocalProjectAnalysisRequest(projectFixture(), { maxBytes: 100 }),
    /安全上限/,
  );
});

function moduleFixture() {
  return {
    projectName: 'module-local',
    allFiles: ['src/main.ts', 'src/helper.ts', 'outside/unused.ts'],
    scopeFiles: ['src/main.ts', 'src/helper.ts'],
    textFiles: [
      { path: 'src/main.ts', content: `export const value = "${'😀\\"'.repeat(120)}";` },
      { path: 'src/helper.ts', content: `export const helper = '${'y'.repeat(1_000)}';` },
      { path: 'outside/unused.ts', content: 'export const unused = true;' },
    ],
    dependencyScans: [
      { path: 'src/main.ts', imports: [{ kind: 'module', specifier: './helper' }] },
      { path: 'src/helper.ts', imports: [] },
      { path: 'outside/unused.ts', imports: [] },
    ],
    moduleId: 'module:src',
  };
}

test('builds a UTF-8 exact module body from scoped inventory and prioritizes source text', () => {
  const fixture = moduleFixture();
  const minimumPayload = {
    projectName: fixture.projectName,
    allFiles: fixture.scopeFiles,
    textFiles: [fixture.textFiles[0]],
    dependencyScans: [],
    scopeFiles: fixture.scopeFiles,
    moduleId: fixture.moduleId,
    truncated: false,
  };
  const minimumBytes = Buffer.byteLength(JSON.stringify(minimumPayload), 'utf8');
  const result = buildLocalModuleAnalysisRequest(fixture, { maxBytes: minimumBytes });

  assert.equal(result.bodyBytes, Buffer.byteLength(result.body, 'utf8'));
  assert.equal(result.bodyBytes, minimumBytes - 1, 'truncated=true is one UTF-8 byte shorter than false');
  assert.deepEqual(result.payload.allFiles, fixture.scopeFiles);
  assert.deepEqual(result.payload.scopeFiles, fixture.scopeFiles);
  assert.deepEqual(result.payload.textFiles.map((file) => file.path), ['src/main.ts']);
  assert.deepEqual(result.payload.dependencyScans, []);
  assert.equal(result.payload.truncated, true);
  assert.equal(result.ignoredOutOfScopeTextFiles, 1);
  assert.equal(result.ignoredOutOfScopeDependencyScans, 1);

  assert.throws(
    () => buildLocalModuleAnalysisRequest(fixture, { maxBytes: minimumBytes - 2 }),
    /安全上限/,
  );
});

test('keeps the default local module request safely below the 24 MB parser boundary', () => {
  const content = '"'.repeat(390 * 1024);
  const scopeFiles = Array.from({ length: 32 }, (_, index) => `src/file-${index}.ts`);
  const result = buildLocalModuleAnalysisRequest({
    projectName: 'large-module',
    allFiles: [...scopeFiles, 'outside.ts'],
    scopeFiles,
    textFiles: scopeFiles.map((path, index) => ({
      path,
      content: index === 0 ? `export const first = '${content}';` : `export const value = '${content}';`,
    })),
    dependencyScans: scopeFiles.map((path) => ({ path, imports: [] })),
    moduleId: 'module:large',
  });

  assert.equal(result.bodyBytes, Buffer.byteLength(result.body, 'utf8'));
  assert.ok(result.bodyBytes <= MAX_LOCAL_MODULE_BODY_BYTES);
  assert.ok(result.bodyBytes < 24 * 1024 * 1024);
  assert.ok(result.omittedTextFiles > 0);
  assert.equal(result.payload.allFiles.length, scopeFiles.length);
  assert.ok(result.payload.textFiles.length > 0);
});

test('the local module API uses the bounded builder and surfaces a server 413', async () => {
  const originalFetch = globalThis.fetch;
  let sentBody = '';
  globalThis.fetch = async (_url, init) => {
    sentBody = init.body;
    return {
      ok: false,
      status: 413,
      async json() { return { error: '本地模块请求体过大' }; },
    };
  };
  try {
    await assert.rejects(() => requestLocalModuleAnalysis(moduleFixture()), /请求体过大/);
    const payload = JSON.parse(sentBody);
    assert.deepEqual(payload.allFiles, ['src/main.ts', 'src/helper.ts']);
    assert.ok(Buffer.byteLength(sentBody, 'utf8') <= MAX_LOCAL_MODULE_BODY_BYTES);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
