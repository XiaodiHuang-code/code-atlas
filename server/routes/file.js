import express from 'express';
import { fetchFileContent } from '../lib/github.js';
import { handleExplain } from '../lib/explain.js';
import { handleDeleteFileOverviewCache, handleFileOverview } from '../lib/fileOverview.js';
import { handleSimulate, handlePrerequisites } from '../lib/prerequisites.js';
import { handleFunctionOverview } from '../lib/functionOverview.js';
import { handleProjectGuide } from '../lib/projectGuide.js';

const router = express.Router();

// ==================== GET /content ====================
router.get('/content', async (req, res) => {
  const { owner, repo, path: filePath, branch = 'main' } = req.query;
  if (!owner || !repo || !filePath) {
    return res.status(400).json({ error: '缺少参数' });
  }

  try {
    const content = await fetchFileContent(owner, repo, filePath, branch);
    if (content == null) return res.status(404).json({ error: '文件不存在或无法读取' });
    res.json({ content });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// ==================== POST /explain ====================
router.post('/explain', async (req, res) => {
  const action = req.body?.action;
  if (action === 'fileOverview') return handleFileOverview(req, res);
  if (action === 'function-overview') return handleFunctionOverview(req, res);
  if (action === 'project-guide') return handleProjectGuide(req, res);
  if (action) return res.status(400).json({ error: `不支持的文件分析操作: ${action}` });

  return handleExplain(req, res);
});

router.delete('/overview-cache', handleDeleteFileOverviewCache);

// ==================== POST /prerequisites ====================
router.post('/prerequisites', async (req, res) => {
  if (req.body?.action === 'simulate') return handleSimulate(req, res);
  if (req.body?.action) return res.status(400).json({ error: `不支持的前置知识操作: ${req.body.action}` });

  return handlePrerequisites(req, res);
});

export default router;
