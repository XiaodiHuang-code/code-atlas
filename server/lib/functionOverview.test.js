import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSymbolOverviewPrompt, validateSymbolOverview } from './functionOverview.js';

test('class overview prompt keeps the class as subject and includes project relationships', () => {
  const prompt = buildSymbolOverviewPrompt({
    repoName: 'demo',
    filePath: 'model.py',
    symbol: 'GPT1Config',
    symbolName: 'GPT1Config',
    symbolKind: 'class',
    kindLabel: '类',
    source: 'class GPT1Config(GPTConfig):\n    block_size = 128',
    startLine: 38,
    endLine: 45,
    params: [],
    calls: [],
    upstream: [],
    downstream: [{ symbol: 'GPTConfig', relation: 'extends' }],
    members: [],
    bases: ['GPTConfig'],
    structuralRelations: [{ symbol: 'GPTConfig', relation: 'extends', direction: 'downstream' }],
    projectContext: { files: 20, symbols: 80, directUpstream: 0, directDownstream: 1 },
  });
  assert.match(prompt, /唯一分析对象：类 GPT1Config/);
  assert.match(prompt, /在整个项目中的层次和地位/);
  assert.match(prompt, /GPTConfig/);
  assert.match(prompt, /"projectPosition"/);
  assert.match(prompt, /"dependencies"/);
});

test('symbol overview validation rejects file-level summaries and incomplete class answers', () => {
  const common = {
    role: 'GPT1Config 是配置特化节点',
    projectPosition: 'GPT1Config 位于模型配置层。',
    responsibilities: ['声明第一代模型的配置约束'],
    boundaries: ['不负责执行模型前向计算'],
    relationshipSummary: 'GPT1Config 向下继承 GPTConfig，静态图未识别到直接上游。',
    dependencies: [{ symbol: 'GPTConfig', relation: 'extends', direction: 'downstream', intent: '复用基础配置' }],
  };
  assert.match(validateSymbolOverview({ ...common, summary: '该文件实现了 GPT 风格模型。' }, {
    symbolName: 'GPT1Config', symbolKind: 'class', expectedRelations: 1,
  }), /文件级摘要/);
  assert.equal(validateSymbolOverview({ ...common, summary: 'GPT1Config 将基础配置约束为第一代模型所需的参数集合。' }, {
    symbolName: 'GPT1Config', symbolKind: 'class', expectedRelations: 1,
  }), '');
  assert.match(validateSymbolOverview({ ...common, boundaries: [], summary: 'GPT1Config 负责配置特化。' }, {
    symbolName: 'GPT1Config', symbolKind: 'class', expectedRelations: 1,
  }), /职责边界/);
});
