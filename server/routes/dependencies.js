import express from 'express';
import { handleDependencyGraph } from '../lib/dependencies.js';

const router = express.Router();
router.get('/', handleDependencyGraph);

export default router;
