import test from 'node:test';
import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { analyzeLocalProject } from './localProject.js';
import { prepareLocalDirectory, prepareLocalZip } from '../../src/lib/localProject.js';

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

test('rejects ZIP path traversal and server-side paths outside the project', async () => {
  const bytes = zipSync({ '../escape.py': strToU8('print(1)') });
  await assert.rejects(() => prepareLocalZip(fakeFile('bad.zip', bytes)), /路径穿越/);
  assert.throws(() => analyzeLocalProject({
    projectName: 'bad',
    allFiles: ['../escape.py'],
    textFiles: [{ path: '../escape.py', content: 'print(1)' }],
  }), /路径穿越/);
});
