import test from 'node:test';
import assert from 'node:assert/strict';
import { buildProjectGuideContext, normalizeProjectGuide } from './projectGuide.js';

const payload = {
  files: ['src/main.ts', 'src/api/router.ts', 'src/core/service.ts', 'src/core/model.ts', 'src/db/store.ts', 'src/utils.ts'],
  coreFiles: ['src/main.ts', 'src/core/service.ts'],
  dependencies: {
    'src/main.ts': ['src/api/router.ts'],
    'src/api/router.ts': ['src/core/service.ts'],
    'src/core/service.ts': ['src/core/model.ts', 'src/db/store.ts'],
  },
  descriptions: [{ path: 'src/main.ts', role: '入口与装配', summary: '启动服务并注册路由。' }],
};

test('builds grounded guide candidates from descriptions and directed dependencies', () => {
  const context = buildProjectGuideContext(payload);
  const main = context.candidates.find((item) => item.path === 'src/main.ts');
  assert.equal(main.role, '入口与装配');
  assert.deepEqual(main.dependencies, ['src/api/router.ts']);
  assert.ok(context.modules.some((module) => module.name === 'src/core'));
});

test('accepts only real paths and physical module names in an AI guide', () => {
  const context = buildProjectGuideContext(payload);
  const result = normalizeProjectGuide({
    summary: '服务从入口注册路由并进入核心服务。',
    architecture: 'main 装配 router，router 调用 service，service 连接模型与存储。',
    coreFiles: ['src/main.ts', 'src/api/router.ts', 'src/core/service.ts', 'src/core/model.ts', 'src/db/store.ts', 'invented.ts'],
    route: [
      'src/main.ts', 'src/api/router.ts', 'src/core/service.ts', 'src/core/model.ts', 'src/db/store.ts', 'invented.ts',
    ],
    modules: [{ name: 'src/core', responsibility: '核心业务' }, { name: 'invented', responsibility: '不存在' }],
  }, context);
  assert.equal(result.coreFiles.includes('invented.ts'), false);
  assert.equal(result.route.some((item) => item.path === 'invented.ts'), false);
  assert.deepEqual(result.modules.map((module) => module.name), ['src/core']);
});

test('rejects incomplete AI reading routes', () => {
  const context = buildProjectGuideContext(payload);
  assert.throws(() => normalizeProjectGuide({
    summary: '摘要', architecture: '架构', coreFiles: ['src/main.ts'], route: ['src/main.ts'], modules: [],
  }, context), /不完整/);
});
