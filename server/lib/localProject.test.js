import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { analyzeLocalModule, analyzeLocalProject } from './localProject.js';
import { prepareLocalDirectory, prepareLocalZip, profileLocalProject } from '../../src/lib/localProject.js';

function fakeFile(name, content, relativePath = name) {
  const bytes = typeof content === 'string' ? strToU8(content) : content;
  return {
    name,
    size: bytes.length,
    webkitRelativePath: relativePath,
    async arrayBuffer() {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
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
});

test('rejects ZIP path traversal and server-side paths outside the project', async () => {
  const bytes = zipSync({ '../escape.py': strToU8('print(1)') });
  await assert.rejects(() => prepareLocalZip(fakeFile('bad.zip', bytes)), /路径穿越/);
  assert.throws(() => analyzeLocalProject({
    projectName: 'bad',
    allFiles: ['../escape.py'],
    textFiles: [{ path: '../escape.py', content: 'print(1)' }],
  }), /路径穿越/);
});

test('large local inventories switch to architecture mode instead of failing at 3000 files', () => {
  const allFiles = ['src/main.ts', ...Array.from({ length: 3000 }, (_, index) => `assets/item-${index}.txt`)];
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
  const allFiles = ['src/main.ts', ...Array.from({ length: 1999 }, (_, index) => `assets/item-${index}.txt`)];
  assert.equal(allFiles.length, 2000);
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
