import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { analyzeLocalModule, analyzeLocalProject } from './localProject.js';
import { prepareLocalDirectory, prepareLocalZip, profileLocalProject } from '../../src/lib/localProject.js';
import { readPreparedLocalFile, readPreparedLocalFiles } from '../../src/lib/localProjectSourceRegistry.js';

function fakeFile(name, content, relativePath = name) {
  const bytes = typeof content === 'string' ? strToU8(content) : content;
  return {
    name,
    size: bytes.length,
    webkitRelativePath: relativePath,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    },
    stream() {
      return new Blob([bytes]).stream();
    },
  };
}

test('imports a local directory while preserving its tree and skipping secrets', async () => {
  const prepared = await prepareLocalDirectory([
    fakeFile('main.ts', "import { run } from './lib/run'; run();", 'sample/main.ts'),
    fakeFile('run.ts', 'export const run = () => true;', 'sample/lib/run.ts'),
    fakeFile('README.md', '# Sample', 'sample/README.md'),
    fakeFile('.env', 'TOKEN=secret', 'sample/.env'),
    fakeFile('ignored.js', 'bad()', 'sample/node_modules/pkg/ignored.js'),
  ]);

  assert.equal(prepared.projectName, 'sample');
  assert.deepEqual(prepared.allFiles, ['main.ts', 'lib/run.ts', 'README.md', '.env']);
  assert.ok(!prepared.textFiles.some((file) => file.path === '.env'));
  assert.equal(prepared.importSummary.skippedSensitive, 1);
  assert.equal(prepared.importSummary.skippedIgnored, 1);
  assert.match(prepared.fingerprint, /^(?:[a-f0-9]{64}|fnv1a-[a-f0-9]{8})$/);

  const result = analyzeLocalProject(prepared);
  assert.deepEqual(result.dependencyGraph.dependencies['main.ts'], ['lib/run.ts']);
  assert.equal(result.dependencyGraph.coverage.mode, 'local-upload');
  assert.equal(result.readme, '# Sample');
  assert.ok(result.coreFiles.includes('main.ts'));
});

test('local fingerprints bind the effective analysis mode and remain stable for reordered input', async () => {
  const files = [
    fakeFile('main.ts', "import './helper';", 'cache-demo/src/main.ts'),
    fakeFile('helper.ts', 'export const helper = true;', 'cache-demo/src/helper.ts'),
  ];
  const architecture = await prepareLocalDirectory(files, { analysisMode: 'architecture' });
  const architectureReordered = await prepareLocalDirectory([...files].reverse(), { analysisMode: 'architecture' });
  const standard = await prepareLocalDirectory(files, { analysisMode: 'standard' });

  assert.equal(architecture.fingerprint, architectureReordered.fingerprint);
  assert.notEqual(architecture.fingerprint, standard.fingerprint);
});

test('imports a ZIP project and strips its explicit root folder', async () => {
  const bytes = zipSync({
    'zip-demo/': new Uint8Array(),
    'zip-demo/src/main.py': strToU8('from . import helper'),
    'zip-demo/src/helper.py': strToU8('def run():\n    return True'),
    'zip-demo/assets/logo.png': new Uint8Array([0, 1, 2, 3]),
  });
  const prepared = await prepareLocalZip(fakeFile('zip-demo.zip', bytes));

  assert.equal(prepared.projectName, 'zip-demo');
  assert.deepEqual(prepared.allFiles, ['src/main.py', 'src/helper.py', 'assets/logo.png']);
  assert.equal(prepared.textFiles.length, 2);
  const result = analyzeLocalProject(prepared);
  assert.deepEqual(result.dependencyGraph.dependencies['src/main.py'], ['src/helper.py']);
  assert.equal(result.dependencyGraph.stats.analyzedFileCount, 2);
});

test('streams ZIP imports and reopens one entry without retaining an inflated archive map', async () => {
  const bytes = zipSync({
    'streamed/src/main.ts': strToU8("import './helper';"),
    'streamed/src/helper.ts': strToU8('export const helper = true;'),
    'streamed/README.md': strToU8('# Streamed'),
  });
  const file = fakeFile('streamed.zip', bytes);
  let streamCalls = 0;
  file.arrayBuffer = async () => { throw new Error('ZIP import must not materialize the archive'); };
  const originalStream = file.stream;
  file.stream = () => {
    streamCalls += 1;
    return originalStream();
  };

  const prepared = await prepareLocalZip(file, { analysisMode: 'architecture' });
  assert.equal(streamCalls, 2);
  assert.deepEqual(prepared.dependencyScans.find((scan) => scan.path === 'src/main.ts')?.imports, [
    { kind: 'module', specifier: './helper' },
  ]);

  const reopened = await readPreparedLocalFile(prepared.fingerprint, 'src/helper.ts');
  assert.equal(reopened, 'export const helper = true;');
  assert.equal(streamCalls, 3);

  const batch = await readPreparedLocalFiles(prepared.fingerprint, ['src/main.ts', 'README.md'], {
    maxFiles: 2,
    maxTotalBytes: 1024,
  });
  assert.deepEqual(batch.textFiles, [
    { path: 'src/main.ts', content: "import './helper';" },
    { path: 'README.md', content: '# Streamed' },
  ]);
  assert.deepEqual(batch.failedFiles, []);
  assert.equal(streamCalls, 4, 'two requested ZIP entries must share one archive traversal');
});

test('prioritizes manifests and source over earlier ZIP documentation', async () => {
  const documentation = strToU8(`documentation:${'x'.repeat(300 * 1024 - 32)}`);
  const archive = {};
  for (let index = 0; index < 42; index += 1) archive[`priority/docs/${index}.md`] = documentation;
  archive['priority/package.json'] = strToU8('{"name":"priority"}');
  archive['priority/src/main.ts'] = strToU8('export const main = true;');
  const prepared = await prepareLocalZip(fakeFile('priority.zip', zipSync(archive)), {
    analysisMode: 'architecture',
  });

  assert.ok(prepared.textFiles.some((entry) => entry.path === 'package.json'));
  assert.ok(prepared.textFiles.some((entry) => entry.path === 'src/main.ts'));
  assert.equal(prepared.importSummary.relations.complete, true);
  assert.equal(prepared.importSummary.deepRead.truncated, false);
});

test('prioritizes manifests and source over excessive directory documentation', async () => {
  const documentation = Array.from({ length: 1800 }, (_, index) => fakeFile(
    'README.md',
    `documentation ${index}`,
    `priority-directory/docs/${String(index).padStart(4, '0')}/README.md`,
  ));
  const prepared = await prepareLocalDirectory([
    ...documentation,
    fakeFile('package.json', '{"name":"priority-directory"}', 'priority-directory/package.json'),
    fakeFile('main.ts', 'export const main = true;', 'priority-directory/src/main.ts'),
  ], { analysisMode: 'architecture' });

  assert.equal(prepared.textFiles.length, 1800);
  assert.ok(prepared.textFiles.some((entry) => entry.path === 'package.json'));
  assert.ok(prepared.textFiles.some((entry) => entry.path === 'src/main.ts'));
  assert.equal(prepared.importSummary.relations.complete, true);
  assert.equal(prepared.importSummary.deepRead.analyzed, 1);
});

test('does not treat ZIP entries skipped by the extraction budget as empty source files', async () => {
  const source = strToU8(`export const value = "${'x'.repeat(400 * 1024 - 64)}";`);
  const archiveEntries = Object.fromEntries(Array.from({ length: 165 }, (_, index) => [
    `large/src/file-${String(index).padStart(3, '0')}.js`,
    source,
  ]));
  const prepared = await prepareLocalZip(fakeFile('large.zip', zipSync(archiveEntries)), {
    analysisMode: 'architecture',
  });

  assert.ok(prepared.importSummary.skippedBudget > 0);
  assert.ok(prepared.textFiles.length > 0);
  assert.ok(prepared.textFiles.every((entry) => entry.content.length > 0));
  assert.equal(prepared.importSummary.relations.analyzed, 165);
  assert.equal(prepared.importSummary.deepRead.truncated, true);
});

test('scans every architecture source relation while retaining only the deep-read sample', async () => {
  const files = Array.from({ length: 1801 }, (_, index) => {
    const name = `file-${String(index).padStart(4, '0')}.ts`;
    const content = index === 1800 ? "import './file-0000';" : `export const value${index} = ${index};`;
    return fakeFile(name, content, `large/src/${name}`);
  });
  const prepared = await prepareLocalDirectory(files, { analysisMode: 'architecture' });

  assert.equal(prepared.textFiles.length, 1800);
  assert.equal(prepared.dependencyScans.length, 1801);
  assert.equal(prepared.importSummary.relations.complete, true);
  assert.equal(prepared.importSummary.deepRead.complete, false);
  assert.ok(!prepared.textFiles.some((file) => file.path === 'src/file-1800.ts'));

  const result = analyzeLocalProject(prepared);
  assert.deepEqual(result.dependencyGraph.dependencies['src/file-1800.ts'], []);
  assert.equal(result.dependencyGraph.stats.analyzedFileCount, 1800);
  assert.equal(result.dependencyGraph.stats.relationScannedFileCount, 1801);
  assert.equal(result.dependencyGraph.coverage.relations.analyzed, 1801);
  assert.equal(result.dependencyGraph.coverage.relations.complete, true);
  assert.equal(result.dependencyGraph.coverage.deepRead.analyzed, 1800);
  assert.equal(result.architectureIndex.profile.fileEdgeCount, 1);
  assert.equal(result.architectureIndex.coverage.relations.scanned, 1801);
  assert.equal(result.architectureIndex.coverage.relations.truncated, false);

  const changedScanOnlyFiles = files.map((file, index) => index === 1800
    ? fakeFile('file-1800.ts', "import './file-0001';", 'large/src/file-1800.ts')
    : file);
  const changed = await prepareLocalDirectory(changedScanOnlyFiles, { analysisMode: 'architecture' });
  assert.notEqual(prepared.fingerprint, changed.fingerprint);
});

test('uses retained local source as a relation fallback for a truncated compact scan', () => {
  const result = analyzeLocalProject({
    projectName: 'scan-fallback',
    allFiles: [
      'packages/a/package.json',
      'packages/a/src/index.ts',
      'packages/b/package.json',
      'packages/b/src/index.ts',
    ],
    textFiles: [
      { path: 'packages/a/package.json', content: '{"name":"a"}' },
      { path: 'packages/a/src/index.ts', content: "import '../../../packages/b/src/index';" },
      { path: 'packages/b/package.json', content: '{"name":"b"}' },
      { path: 'packages/b/src/index.ts', content: 'export const b = true;' },
    ],
    dependencyScans: [
      { path: 'packages/a/src/index.ts', imports: [], truncated: true },
      { path: 'packages/b/src/index.ts', imports: [] },
    ],
    analysisMode: 'architecture',
  });

  assert.ok(result.architectureIndex.moduleEdges.some((edge) => (
    edge.from === 'module:packages/a' && edge.to === 'module:packages/b'
  )));
  assert.equal(result.architectureIndex.coverage.complete, false);
});

test('rejects ZIP path traversal and server-side paths outside the project', async () => {
  const bytes = zipSync({ '../escape.py': strToU8('print(1)') });
  await assert.rejects(() => prepareLocalZip(fakeFile('bad.zip', bytes)), /路径穿越/);
  assert.throws(() => analyzeLocalProject({
    projectName: 'bad',
    allFiles: ['../escape.py'],
    textFiles: [{ path: '../escape.py', content: 'print(1)' }],
  }), /路径穿越/);
  assert.throws(() => analyzeLocalProject({
    projectName: 'bad-scan',
    allFiles: ['src/main.ts'],
    textFiles: [{ path: 'src/main.ts', content: 'export {}' }],
    dependencyScans: [{ path: 'src/main.ts', imports: [{ kind: 'module', specifier: 'bad\npath' }] }],
  }), /依赖声明路径不正确/);
});

test('only very large local inventories switch to architecture mode automatically', () => {
  const ordinaryFiles = ['src/main.ts', ...Array.from({ length: 2999 }, (_, index) => `assets/item-${index}.txt`)];
  assert.equal(profileLocalProject(ordinaryFiles).recommendedMode, 'standard');

  const allFiles = ['src/main.ts', ...Array.from({ length: 9999 }, (_, index) => `assets/item-${index}.txt`)];
  const profile = profileLocalProject(allFiles);
  assert.equal(profile.recommendedMode, 'architecture');

  const result = analyzeLocalProject({
    projectName: 'large-local',
    allFiles,
    textFiles: [{ path: 'src/main.ts', content: 'export function main() { return true; }' }],
    analysisMode: 'architecture',
    projectProfile: profile,
  });
  assert.equal(result.analysisMode, 'architecture');
  assert.equal(result.dependencyGraph.stats.fileCount, 1);
  assert.equal(result.callTreeData, null);
  assert.equal(result.architectureIndex.profile.recommendedMode, 'architecture');
});

test('local automatic mode uses the same inclusive large-project boundary as the server', () => {
  const allFiles = ['src/main.ts', ...Array.from({ length: 9999 }, (_, index) => `assets/item-${index}.txt`)];
  assert.equal(allFiles.length, 10000);
  assert.equal(profileLocalProject(allFiles).recommendedMode, 'architecture');
});

test('analyzes one local architecture module without building a project-wide call tree', () => {
  const result = analyzeLocalModule({
    projectName: 'workspace',
    allFiles: ['packages/app/src/index.ts', 'packages/core/src/index.ts'],
    scopeFiles: ['packages/app/src/index.ts'],
    textFiles: [{ path: 'packages/app/src/index.ts', content: 'export function start() { return true; }' }],
    moduleId: 'module:packages/app',
  });
  assert.equal(result.scope.moduleId, 'module:packages/app');
  assert.equal(result.coverage.mode, 'local-module');
  assert.equal(result.coverage.analyzed, 1);
  assert.equal(result.callTreeData.stats.functions, 1);
});
