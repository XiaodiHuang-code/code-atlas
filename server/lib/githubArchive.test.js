import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  createArchiveByteLimitStream,
  createRelationScanBudget,
  GITHUB_ARCHIVE_LIMITS,
} from './githubArchive.js';

function scan(path, imports = []) {
  return { path, imports };
}

test('relationship scan budget stops retaining files after the project file ceiling', () => {
  const budget = createRelationScanBudget({ files: 2, imports: 10, bytes: 10_000 });

  assert.equal(budget.retain(scan('a.js')), true);
  assert.equal(budget.retain(scan('b.js')), true);
  assert.equal(budget.retain(scan('c.js')), false);
  assert.equal(budget.retain(scan('d.js')), false);
  assert.deepEqual(budget.snapshot(), {
    exceeded: true,
    reason: 'files',
    files: 2,
    imports: 0,
    bytes: Buffer.byteLength(JSON.stringify(scan('a.js'))) + Buffer.byteLength(JSON.stringify(scan('b.js'))),
    limits: { files: 2, imports: 10, bytes: 10_000 },
  });
});

test('relationship scan budget rejects the scan that exceeds aggregate imports', () => {
  const budget = createRelationScanBudget({ files: 10, imports: 3, bytes: 10_000 });
  const first = scan('a.js', [
    { kind: 'module', specifier: 'one' },
    { kind: 'module', specifier: 'two' },
  ]);
  const rejected = scan('b.js', [
    { kind: 'module', specifier: 'three' },
    { kind: 'module', specifier: 'four' },
  ]);

  assert.equal(budget.retain(first), true);
  assert.equal(budget.retain(rejected), false);
  assert.deepEqual(budget.snapshot(), {
    exceeded: true,
    reason: 'imports',
    files: 1,
    imports: 2,
    bytes: Buffer.byteLength(JSON.stringify(first)),
    limits: { files: 10, imports: 3, bytes: 10_000 },
  });
});

test('relationship scan budget applies the serialized summary byte ceiling exactly', () => {
  const first = scan('a.js', [{ kind: 'module', specifier: 'one' }]);
  const firstBytes = Buffer.byteLength(JSON.stringify(first));
  const budget = createRelationScanBudget({ files: 10, imports: 10, bytes: firstBytes });

  assert.equal(budget.retain(first), true);
  assert.equal(budget.retain(scan('b.js')), false);
  assert.deepEqual(budget.snapshot(), {
    exceeded: true,
    reason: 'bytes',
    files: 1,
    imports: 1,
    bytes: firstBytes,
    limits: { files: 10, imports: 10, bytes: firstBytes },
  });
});

test('archive transport uses a five-minute window and a 512 MB download ceiling', () => {
  assert.deepEqual(GITHUB_ARCHIVE_LIMITS, {
    timeoutMs: 300_000,
    downloadBytes: 512 * 1024 * 1024,
  });
});

test('archive byte limiter passes the exact ceiling and rejects the next chunk', async () => {
  const sink = () => new Writable({ write(_chunk, _encoding, callback) { callback(); } });
  await pipeline(
    Readable.from([Buffer.alloc(3), Buffer.alloc(2)]),
    createArchiveByteLimitStream(5),
    sink(),
  );

  await assert.rejects(
    pipeline(
      Readable.from([Buffer.alloc(3), Buffer.alloc(3)]),
      createArchiveByteLimitStream(5),
      sink(),
    ),
    /仓库归档下载超过/,
  );
});
