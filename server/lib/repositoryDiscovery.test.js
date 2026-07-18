import test from 'node:test';
import assert from 'node:assert/strict';
import { pickRandomRepositories, seedFrom } from './repositoryDiscovery.js';

const repositories = Array.from({ length: 24 }, (_, index) => ({
  id: index + 1,
  full_name: `owner/repo-${index + 1}`,
}));

test('repository discovery is stable for the same seed', () => {
  const first = pickRandomRepositories(repositories, { seed: 'same-seed', limit: 8 });
  const second = pickRandomRepositories(repositories, { seed: 'same-seed', limit: 8 });
  assert.deepEqual(first.map((repo) => repo.id), second.map((repo) => repo.id));
});

test('repository discovery varies across seeds', () => {
  const first = pickRandomRepositories(repositories, { seed: 'seed-a', limit: 8 });
  const second = pickRandomRepositories(repositories, { seed: 'seed-b', limit: 8 });
  assert.notDeepEqual(first.map((repo) => repo.id), second.map((repo) => repo.id));
});

test('repository discovery excludes visible repositories and removes duplicates', () => {
  const sample = pickRandomRepositories([...repositories, repositories[8]], {
    seed: seedFrom('exclude-test'),
    excludeIds: [1, 2, 3, 4],
    limit: 12,
  });
  assert.equal(sample.length, 12);
  assert.equal(new Set(sample.map((repo) => repo.id)).size, sample.length);
  assert.equal(sample.some((repo) => repo.id <= 4), false);
});
