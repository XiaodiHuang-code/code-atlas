import express from 'express';
import { analyzeLocalProjectWithAI } from '../lib/localProject.js';

const router = express.Router();

router.post('/', async (req, res) => {
  try {
    return res.json(await analyzeLocalProjectWithAI(req.body));
  } catch (error) {
    return res.status(400).json({ error: error.message || '本地项目解析失败' });
  }
});

export default router;
