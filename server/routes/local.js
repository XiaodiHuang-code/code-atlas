import express from 'express';
import { analyzeLocalModule, analyzeLocalProjectWithAI } from '../lib/localProject.js';

const router = express.Router();

router.post('/module', (req, res) => {
  try {
    return res.json(analyzeLocalModule(req.body));
  } catch (error) {
    return res.status(400).json({ error: error.message || '本地模块解析失败' });
  }
});

router.post('/', async (req, res) => {
  try {
    return res.json(await analyzeLocalProjectWithAI(req.body));
  } catch (error) {
    return res.status(400).json({ error: error.message || '本地项目解析失败' });
  }
});

export default router;
