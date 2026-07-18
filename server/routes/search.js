import express from 'express';
import { githubFetch } from '../lib/github.js';
import { pickRandomRepositories, seedFrom } from '../lib/repositoryDiscovery.js';

const router = express.Router();

const COMMON_QUALIFIERS = 'fork:false archived:false';

async function searchOnce(query, perPage = 20, { sort = 'stars', page = 1 } = {}) {
  const safePerPage = Math.max(1, Math.min(100, Number(perPage) || 20));
  const safePage = Math.max(1, Math.min(10, Number(page) || 1));
  const safeSort = ['stars', 'forks', 'help-wanted-issues', 'updated'].includes(sort) ? sort : 'stars';
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=${safeSort}&order=desc&per_page=${safePerPage}&page=${safePage}`;
  try {
    const res = await githubFetch(url);
    if (!res || !res.ok) return [];
    const data = await res.json();
    return Array.isArray(data.items) ? data.items : [];
  } catch {
    return [];
  }
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function alnum(s) {
  return (s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
}

function scoreRepo(repo, qRaw) {
  const q = qRaw.toLowerCase().trim();
  const qAlnum = alnum(qRaw);
  const qTokens = q.split(/\s+/).filter(t => t.length > 0);

  const name = (repo.name || '').toLowerCase();
  const fullName = (repo.full_name || '').toLowerCase();
  const nameAlnum = alnum(repo.name);
  const desc = (repo.description || '').toLowerCase();
  const topics = Array.isArray(repo.topics) ? repo.topics.map(t => t.toLowerCase()) : [];
  const stars = repo.stargazers_count || 0;

  let score = 0;

  if (name === q) score += 1000;
  if (nameAlnum === qAlnum && qAlnum.length > 0) score += 600;
  if (name.includes(q) && q.length > 0) score += 300;
  if (fullName.includes(q) && q.length > 0) score += 150;

  let nameTokenHits = 0;
  let descTokenHits = 0;
  let topicTokenHits = 0;
  for (const t of qTokens) {
    if (!t) continue;
    const tAlnum = alnum(t);
    if (name.includes(t) || (tAlnum && nameAlnum.includes(tAlnum))) nameTokenHits += 1;
    if (desc.includes(t)) descTokenHits += 1;
    if (topics.some(tp => tp.includes(t))) topicTokenHits += 1;
  }
  score += nameTokenHits * 80;
  score += topicTokenHits * 40;
  score += descTokenHits * 15;

  if (qAlnum && nameAlnum) {
    const dist = levenshtein(nameAlnum, qAlnum);
    const longest = Math.max(nameAlnum.length, qAlnum.length);
    const sim = longest > 0 ? 1 - dist / longest : 0;
    score += sim * 120;
  }

  score += Math.log10(Math.max(1, stars)) * 8;

  return score;
}

router.get('/', async (req, res) => {
  const { q } = req.query;
  if (!q || !q.trim()) {
    return res.status(400).json({ error: '缺少搜索关键词' });
  }

  const raw = q.trim();
  const tokens = raw.split(/\s+/).filter(Boolean);
  const condensed = raw.replace(/\s+/g, '');

  const queries = new Set();
  queries.add(`${raw} in:name,description,topics ${COMMON_QUALIFIERS}`);
  queries.add(`${raw} in:name ${COMMON_QUALIFIERS}`);

  if (tokens.length >= 2) {
    queries.add(`${tokens.join(' OR ')} in:name,description,topics ${COMMON_QUALIFIERS}`);
  }
  if (condensed && condensed !== raw) {
    queries.add(`${condensed} in:name,description,topics ${COMMON_QUALIFIERS}`);
  }
  if (tokens.length === 1 && raw.length >= 4) {
    queries.add(`${raw} in:readme ${COMMON_QUALIFIERS}`);
  }

  try {
    const resultsList = await Promise.all(
      Array.from(queries).map(qry => searchOnce(qry, 20))
    );

    const merged = new Map();
    for (const list of resultsList) {
      for (const item of list) {
        if (!item || !item.id) continue;
        if (!merged.has(item.id)) merged.set(item.id, item);
      }
    }

    const candidates = Array.from(merged.values());

    const ranked = candidates
      .map(r => ({ repo: r, score: scoreRepo(r, raw) }))
      .filter(x => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 10)
      .map(x => x.repo);

    return res.json({ items: ranked });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

router.get('/trending', async (req, res) => {
  const since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const activeSince = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const isDiscovery = req.query.refresh === '1';
  try {
    if (!isDiscovery) {
      const weekly = await searchOnce(`created:>=${since} stars:>=3 ${COMMON_QUALIFIERS}`, 50);
      return res.json({
        items: weekly.slice(0, 8),
        since,
        mode: 'weekly',
      });
    }

    const seed = seedFrom(req.query.seed);
    const discoveryTopics = [
      'developer-tools',
      'machine-learning',
      'web-development',
      'data-science',
      'database',
      'cli',
      'visualization',
      'productivity',
      'devops',
      'education',
    ];
    const topic = discoveryTopics[seed % discoveryTopics.length];
    const query = `topic:${topic} stars:>=500 pushed:>=${activeSince} ${COMMON_QUALIFIERS}`;
    const page = 1 + ((seed >>> 8) % 2);
    const candidates = await searchOnce(query, 80, { sort: 'updated', page });
    const qualityPool = candidates.filter((repo) => (
      repo?.id
      && repo.description
      && !repo.archived
      && !repo.disabled
      && !repo.fork
      && Number(repo.stargazers_count || 0) >= 500
    ));
    const excludeIds = String(req.query.exclude || '').split(',').filter(Boolean).slice(0, 50);
    const items = pickRandomRepositories(qualityPool, { seed, excludeIds, limit: 8 });
    return res.json({
      items,
      since,
      activeSince,
      mode: 'discovery',
      topic,
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

export default router;
