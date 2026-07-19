import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import test from 'node:test';
import {
  buildModuleOverviewPrompt,
  explainArchitectureModule,
  normalizeModuleOverviewInput,
  normalizeModuleOverviewResult,
} from './moduleOverview.js';

function requestPayload(overrides = {}) {
  const app = {
    id: 'module:apps/web',
    name: '@demo/web',
    packageName: '@demo/web',
    root: 'apps/web',
    kind: 'workspace-package',
    manifestPath: 'apps/web/package.json',
    files: ['apps/web/package.json', 'apps/web/src/main.ts', 'apps/web/src/view.ts'],
    stats: {
      fileCount: 3,
      sourceFileCount: 2,
      relationScannedSourceFileCount: 2,
      analyzedSourceFileCount: 1,
      incomingModuleCount: 0,
      outgoingModuleCount: 1,
    },
    boundary: { strategy: 'manifest', confidence: 1, evidence: ['apps/web/package.json'] },
    entrypoints: [{ kind: 'export', name: '.', targets: ['./src/main.ts'] }],
    publicApi: { exports: [{ name: '.', targets: ['./src/main.ts'] }], bins: [] },
    externalDependencies: [{ name: 'react', declaredTypes: ['runtime'], importEvidenceCount: 1 }],
  };
  const core = {
    id: 'module:packages/core',
    name: '@demo/core',
    packageName: '@demo/core',
    root: 'packages/core',
    kind: 'workspace-package',
    manifestPath: 'packages/core/package.json',
    files: ['packages/core/package.json', 'packages/core/src/index.ts'],
    stats: {
      fileCount: 2,
      sourceFileCount: 1,
      relationScannedSourceFileCount: 1,
      analyzedSourceFileCount: 1,
      incomingModuleCount: 1,
      outgoingModuleCount: 0,
    },
  };
  return {
    repoName: 'demo',
    projectKey: 'demo@123',
    language: 'zh',
    module: app,
    modules: [app, core],
    moduleEdges: [{
      id: 'edge:web-core',
      from: app.id,
      to: core.id,
      relation: 'depends-on',
      types: ['file-import'],
      weight: 2,
      confidence: 0.95,
      evidence: [{
        kind: 'file-dependency',
        fromFile: 'apps/web/src/main.ts',
        toFile: 'packages/core/src/index.ts',
      }],
    }],
    sourceFiles: [
      { path: 'apps/web/src/view.ts', content: 'export function View() { return null; }' },
      { path: 'apps/web/src/main.ts', content: 'import { start } from "@demo/core";\nstart();' },
      { path: 'apps/web/package.json', content: '{"name":"@demo/web"}' },
    ],
    ...overrides,
  };
}

function rawOverview(overrides = {}) {
  return {
    role: '应用入口与流程编排层',
    responsibility: '启动 Web 应用并将界面流程连接到核心能力。',
    systemPosition: '位于依赖图上游，通过一条已验证关系消费核心模块。',
    inputs: [{
      description: '核心启动能力',
      moduleId: 'module:packages/core',
      evidenceFiles: ['apps/web/src/main.ts'],
    }],
    outputs: [],
    publicCapabilities: [{
      name: 'Web 启动入口',
      description: '装配并启动应用。',
      evidenceFiles: ['apps/web/src/main.ts'],
    }],
    dependencyInsights: [{
      edgeId: 'edge:web-core',
      from: 'invented:module',
      to: 'invented:target',
      direction: 'incoming',
      reason: '入口将核心包作为启动阶段的下游能力。',
      evidenceFiles: ['apps/web/src/main.ts'],
    }],
    risks: [],
    evidenceFiles: ['apps/web/src/main.ts'],
    confidence: 0.88,
    ...overrides,
  };
}

test('normalizes a bounded module context from verified graph facts', () => {
  const input = normalizeModuleOverviewInput(requestPayload());
  assert.equal(input.module.id, 'module:apps/web');
  assert.equal(input.module.position.primaryRole, 'entry');
  assert.deepEqual(input.module.position.outgoingModuleIds, ['module:packages/core']);
  assert.equal(input.modules.find((module) => module.id === 'module:packages/core').position.primaryRole, 'foundation');
  assert.deepEqual(input.moduleEdges.map((edge) => edge.id), ['edge:web-core']);
  assert.equal(input.sourceFiles[0].path, 'apps/web/src/main.ts');
  assert.ok(input.sourceFiles.some((file) => file.path === 'apps/web/package.json'));
  assert.ok(input.sourceFiles.some((file) => file.path === 'apps/web/src/main.ts'));
  assert.match(buildModuleOverviewPrompt(input), /不得新增、删除、反转或改写依赖/);
  assert.match(buildModuleOverviewPrompt(input), /动态加载、反射和生成代码的依赖仍可能未出现/);
  assert.match(buildModuleOverviewPrompt(input), /edge:web-core/);
  assert.match(buildModuleOverviewPrompt(input), /"primaryRole":"entry"/);
  assert.equal(input.graphStats.relationCoverage, 1);
  assert.equal(input.graphStats.deepReadCoverage, 2 / 3);
  assert.equal(input.graphStats.relationScanComplete, true);
  assert.equal(input.graphStats.graphContextComplete, true);
});

test('tells the model not to infer missing edges from partial relation coverage', () => {
  const payload = requestPayload();
  payload.modules[1].stats.relationScannedSourceFileCount = 0;
  payload.module = payload.modules[0];
  const input = normalizeModuleOverviewInput(payload);

  assert.equal(input.graphStats.relationScanComplete, false);
  assert.equal(input.graphStats.graphContextComplete, false);
  assert.match(buildModuleOverviewPrompt(input), /不能把“没有某条边”当成“不存在依赖”的证据/);
});

test('treats repository-tree truncation as partial AI graph context', () => {
  const input = normalizeModuleOverviewInput(requestPayload({
    architectureCoverage: {
      complete: false,
      relations: { scanned: 3, total: 3, truncated: false },
    },
    architectureProfile: { truncated: true },
  }));

  assert.equal(input.graphStats.relationScannedSourceFileCount, 3);
  assert.equal(input.graphStats.relationScanComplete, false);
  assert.equal(input.graphStats.graphContextComplete, false);
});

test('rejects dependency evidence that contradicts module file ownership', () => {
  const payload = requestPayload();
  payload.moduleEdges[0].evidence[0].toFile = 'apps/web/src/view.ts';
  assert.throws(() => normalizeModuleOverviewInput(payload), /模块边界不一致/);
});

test('rejects a project context that assigns one file to multiple modules', () => {
  const payload = requestPayload();
  payload.modules[1].files.push('apps/web/src/main.ts');
  assert.throws(() => normalizeModuleOverviewInput(payload), /同时属于多个模块/);
});

test('rejects conflicting selected-module facts and model identifiers', () => {
  const conflicting = requestPayload();
  conflicting.module = { ...conflicting.module, kind: 'invented-kind' };
  assert.throws(() => normalizeModuleOverviewInput(conflicting), /静态信息.*不一致/);
  assert.throws(() => normalizeModuleOverviewInput(requestPayload({ modelOverride: 'model\nother' })), /模型名称不能包含空白字符/);
});

test('derives static edge direction and endpoints instead of trusting AI fields', () => {
  const input = normalizeModuleOverviewInput(requestPayload());
  const result = normalizeModuleOverviewResult(rawOverview(), input);
  assert.deepEqual(result.dependencyInsights[0], {
    edgeId: 'edge:web-core',
    from: 'module:apps/web',
    to: 'module:packages/core',
    direction: 'outgoing',
    counterpartModuleId: 'module:packages/core',
    reason: '入口将核心包作为启动阶段的下游能力。',
    evidenceFiles: ['apps/web/src/main.ts'],
  });
  assert.deepEqual(result.risks, []);
  assert.deepEqual(result.outputs, []);
});

test('rejects AI module, edge, and source references outside the input whitelist', () => {
  const input = normalizeModuleOverviewInput(requestPayload());
  assert.throws(() => normalizeModuleOverviewResult(rawOverview({
    inputs: [{ description: '虚构输入', moduleId: 'module:invented', evidenceFiles: [] }],
  }), input), /白名单中的模块/);
  assert.throws(() => normalizeModuleOverviewResult(rawOverview({
    dependencyInsights: [{ edgeId: 'edge:invented', reason: '虚构关系', evidenceFiles: [] }],
  }), input), /白名单中的关系/);
  assert.throws(() => normalizeModuleOverviewResult(rawOverview({
    evidenceFiles: ['apps/web/src/not-provided.ts'],
  }), input), /白名单中的引用/);
  assert.throws(() => normalizeModuleOverviewResult(rawOverview({
    outputs: [{ description: '错误地把依赖方写成输出对象', moduleId: 'module:packages/core', evidenceFiles: [] }],
  }), input), /方向.*不一致/);
});

test('accepts an isolated module analysis with empty relationship and risk arrays', () => {
  const payload = requestPayload();
  payload.modules = [payload.module];
  payload.moduleEdges = [];
  const input = normalizeModuleOverviewInput(payload);
  const result = normalizeModuleOverviewResult(rawOverview({
    inputs: [],
    dependencyInsights: [],
    publicCapabilities: [],
    risks: [],
  }), input);
  assert.deepEqual(result.dependencyInsights, []);
  assert.deepEqual(result.risks, []);
});

test('passes an explicit model override and returns validated metadata', async () => {
  const input = normalizeModuleOverviewInput(requestPayload({
    projectKey: `model-override-${Date.now()}`,
    modelOverride: 'gpt-test-module',
    force: true,
  }));
  let receivedOptions;
  const controller = new AbortController();
  const result = await explainArchitectureModule(input, {
    signal: controller.signal,
    getAIConfigImpl: () => ({ provider: 'openai', model: 'configured-model' }),
    requestAIResponseImpl: async (_messages, options) => {
      receivedOptions = options;
      return { choices: [{ message: { content: JSON.stringify(rawOverview()) } }] };
    },
    now: () => new Date('2026-07-19T00:00:00.000Z'),
  });
  assert.equal(receivedOptions.modelOverride, 'gpt-test-module');
  assert.equal(receivedOptions.dataOnly, true);
  assert.equal(receivedOptions.signal, controller.signal);
  assert.equal(result.analysisModel, 'gpt-test-module');
  assert.equal(result.analysisProvider, 'openai');
  assert.equal(result.generatedAt, '2026-07-19T00:00:00.000Z');
  assert.equal(result.cached, false);
});

test('Codex module analysis uses and removes an isolated data-only workspace', async () => {
  const input = normalizeModuleOverviewInput(requestPayload({
    projectKey: `codex-isolation-${Date.now()}`,
    force: true,
  }));
  let isolatedPath;
  await explainArchitectureModule(input, {
    getAIConfigImpl: () => ({ provider: 'codex', codexModel: 'gpt-test-module' }),
    requestAIResponseImpl: async (_messages, options) => {
      isolatedPath = options.codexWorkingDirectory;
      assert.equal(options.dataOnly, true);
      assert.ok(existsSync(isolatedPath));
      return { choices: [{ message: { content: JSON.stringify(rawOverview()) } }] };
    },
  });
  assert.ok(isolatedPath);
  assert.equal(existsSync(isolatedPath), false);
});
