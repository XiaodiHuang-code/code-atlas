import assert from 'node:assert/strict';
import test from 'node:test';
import { analyzeSymbolDataFlow } from '../../shared/analysis/dataFlow.js';
import { buildDataFlowGraph } from '../../src/lib/dataFlowGraph.js';

test('extracts parameters, transformations, side effects, and returns with source evidence', () => {
  const flow = analyzeSymbolDataFlow({
    symbolId: 'src/service.js::function:create@10',
    params: ['raw: string', 'options = {}'],
    source: [
      'const parsed = parse(raw)',
      'const saved = repository.save(parsed)',
      'emit(saved)',
      'return saved',
    ].join('\n'),
    startLine: 11,
    declarationLine: 10,
  });

  assert.deepEqual(flow.nodes.map((node) => node.kind), [
    'input', 'input', 'transform', 'transform', 'effect', 'output',
  ]);
  assert.equal(flow.nodes[0].line, 10);
  assert.equal(flow.nodes.find((node) => node.name === 'parsed').operation, 'parse');
  assert.equal(flow.nodes.find((node) => node.kind === 'effect').line, 13);
  assert.ok(flow.edges.some((edge) => edge.label === 'raw' && edge.kind === 'argument'));
  assert.ok(flow.edges.some((edge) => edge.label === 'saved' && edge.kind === 'returns'));
  assert.deepEqual(flow.stats, { inputs: 2, transforms: 2, stateWrites: 0, effects: 1, outputs: 1 });
});

test('tracks state writes separately from local transformations', () => {
  const flow = analyzeSymbolDataFlow({
    symbolId: 'service.py::method:Service.run@2',
    params: ['self', 'value'],
    source: 'normalized = clean(value)\nself.current = normalized\nreturn self.current',
    startLine: 3,
    declarationLine: 2,
  });

  assert.equal(flow.stats.inputs, 1);
  assert.equal(flow.stats.stateWrites, 1);
  assert.ok(flow.nodes.some((node) => node.kind === 'state' && node.name === 'self.current'));
  assert.ok(flow.edges.some((edge) => edge.label === 'normalized'));
});

test('lays data flow layers from inputs through outputs', () => {
  const flow = analyzeSymbolDataFlow({
    symbolId: 'flow',
    params: ['input'],
    source: 'value = normalize(input)\nreturn value',
    startLine: 2,
    declarationLine: 1,
  });
  const graph = buildDataFlowGraph(flow, { containerWidth: 600 });
  const input = graph.nodes.find((node) => node.kind === 'input');
  const transform = graph.nodes.find((node) => node.kind === 'transform');
  const output = graph.nodes.find((node) => node.kind === 'output');
  assert.ok(input.y < transform.y);
  assert.ok(transform.y < output.y);
  assert.equal(graph.edges.length, 2);
});

