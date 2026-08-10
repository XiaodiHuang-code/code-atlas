import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCallGraph, selectCallGraphScope } from '../../src/lib/callGraph.js';
import { generateCallTree } from '../../shared/analysis/symbolGraph.js';
import { isCurrentSymbolAnalysis, SYMBOL_ANALYSIS_SCHEMA_VERSION } from '../../src/lib/symbolAnalysis.js';

test('builds directed function flow nodes and edges', () => {
  const graph = buildCallGraph({ features: [{ functions: [
    { name: 'main', file: 'app.py', calls: ['load'] },
    { name: 'load', file: 'loader.py', calls: [] },
  ] }] });
  assert.equal(graph.nodes.length, 2);
  assert.equal(graph.edges.length, 1);
  assert.match(graph.edges[0].from, /main/);
  assert.match(graph.edges[0].to, /load/);
  assert.ok(graph.nodes.find((node) => node.name === 'load').y > graph.nodes.find((node) => node.name === 'main').y);
});

test('keeps one logical call level on one wide visual row', () => {
  const roots = Array.from({ length: 12 }, (_, index) => ({
    id: `root-${index}`,
    name: `root${index}`,
    label: `root${index}`,
    file: `entry-${index}.py`,
    kind: 'function',
  }));
  const sink = { id: 'sink', name: 'sink', label: 'sink', file: 'sink.py', kind: 'function' };
  const graph = buildCallGraph({
    symbols: [...roots, sink],
    relations: roots.map((root) => ({ from: root.id, to: sink.id, kind: 'calls' })),
  }, { containerWidth: 620 });

  const positionedRoots = graph.nodes.filter((node) => node.id.startsWith('root-'));
  assert.equal(new Set(positionedRoots.map((node) => node.layerIndex)).size, 1);
  assert.equal(new Set(positionedRoots.map((node) => node.y)).size, 1);
  assert.ok(graph.width > 620);
  assert.equal(graph.layerCount, 2);
});

test('extracts classes, methods and functions as separate symbols with typed relations', () => {
  const data = generateCallTree([{ path: 'service.py', content: `
class Service(BaseService):
    def run(self, value):
        return normalize(value)

def normalize(value):
    return value.strip()

def main(raw):
    service = Service()
    return service.run(raw)
` }]);
  assert.equal(data.version, 3);
  assert.equal(data.stats.files, 1);
  assert.equal(data.stats.classes, 1);
  assert.equal(data.stats.functions, 2);
  assert.equal(data.stats.methods, 1);
  assert.equal(data.stats.calls, 2);
  assert.ok(data.stats.dataNodes > 0);
  assert.ok(data.stats.dataEdges > 0);
  const service = data.symbols.find((symbol) => symbol.kind === 'class' && symbol.name === 'Service');
  const run = data.symbols.find((symbol) => symbol.kind === 'method' && symbol.name === 'run');
  const normalize = data.symbols.find((symbol) => symbol.kind === 'function' && symbol.name === 'normalize');
  assert.ok(service && run && normalize);
  assert.ok(data.relations.some((relation) => relation.kind === 'contains' && relation.from === service.id && relation.to === run.id));
  assert.ok(data.relations.some((relation) => relation.kind === 'calls' && relation.from === run.id && relation.to === normalize.id));
  assert.ok(data.relations.some((relation) => relation.kind === 'constructs' && relation.to === service.id));
  assert.ok(run.dataFlow.nodes.some((node) => node.kind === 'input' && node.name === 'value'));
  assert.ok(run.dataFlow.nodes.some((node) => node.kind === 'output'));
});

test('buildCallGraph supports project and current-file scopes', () => {
  const data = generateCallTree([
    { path: 'a.py', content: 'def start():\n    return helper()\n' },
    { path: 'b.py', content: 'def helper():\n    return 1\n' },
  ]);
  const project = buildCallGraph(data);
  const file = buildCallGraph(data, { filePath: 'a.py' });
  assert.equal(project.nodes.length, 2);
  assert.equal(project.edges.length, 1);
  assert.equal(file.nodes.length, 1);
  assert.equal(file.nodes[0].file, 'a.py');
  assert.equal(file.edges.length, 0);
});

test('file scope can add only the direct cross-file call boundary', () => {
  const symbols = [
    { id: 'target', name: 'target', file: 'src/target.js', kind: 'function' },
    { id: 'helper', name: 'helper', file: 'src/target.js', kind: 'function' },
    { id: 'base', name: 'BaseService', file: 'src/target.js', kind: 'class', members: [] },
    { id: 'owner', name: 'Controller', file: 'src/controller.js', kind: 'class', members: ['controller-run'] },
    { id: 'controller-run', name: 'run', className: 'Controller', file: 'src/controller.js', kind: 'method' },
    { id: 'factory', name: 'createService', file: 'src/factory.js', kind: 'function' },
    { id: 'child', name: 'ChildService', file: 'src/child.js', kind: 'class', members: [] },
    { id: 'sink', name: 'persist', file: 'src/store.js', kind: 'function' },
    { id: 'transitive', name: 'route', file: 'src/router.js', kind: 'function' },
    { id: 'unrelated', name: 'unrelated', file: 'src/unrelated.js', kind: 'function' },
  ];
  const relations = [
    { id: 'internal', from: 'helper', to: 'target', kind: 'calls' },
    { id: 'owner-member', from: 'owner', to: 'controller-run', kind: 'contains' },
    { id: 'incoming-call', from: 'controller-run', to: 'target', kind: 'calls' },
    { id: 'incoming-construct', from: 'factory', to: 'base', kind: 'constructs' },
    { id: 'incoming-extends', from: 'child', to: 'base', kind: 'extends' },
    { id: 'outgoing-call', from: 'target', to: 'sink', kind: 'calls' },
    { id: 'second-hop', from: 'transitive', to: 'controller-run', kind: 'calls' },
  ];
  const data = { symbols, relations };

  const local = selectCallGraphScope(data, { filePath: 'src/target.js' });
  assert.deepEqual(local.nodes.map((node) => node.id), ['target', 'helper', 'base']);
  assert.deepEqual(local.edges.map((edge) => edge.id), ['internal']);
  assert.equal(local.hasProjectContext, true);
  assert.equal(local.externalIncomingCount, 3);
  assert.equal(local.externalOutgoingCount, 1);

  const context = selectCallGraphScope(data, {
    filePath: 'src/target.js',
    includeProjectContext: true,
  });
  const visible = new Set(context.nodes.map((node) => node.id));
  assert.deepEqual(visible, new Set(['target', 'helper', 'base', 'owner', 'controller-run', 'factory', 'child', 'sink']));
  assert.ok(context.edges.some((edge) => edge.id === 'owner-member'));
  assert.equal(visible.has('transitive'), false);
  assert.equal(visible.has('unrelated'), false);

  const graph = buildCallGraph(data, {
    filePath: 'src/target.js',
    includeProjectContext: true,
  });
  assert.equal(graph.nodes.length, 8);
  assert.equal(graph.scope.externalNodeCount, 4);
  assert.equal(graph.scope.externalFileCount, 4);
});

test('extracts JavaScript classes, methods and named functions', () => {
  const data = generateCallTree([{ path: 'app.js', content: `
class Controller extends BaseController {
  handle(input) {
    return format(input)
  }
}
function format(value) {
  return String(value)
}
` }]);
  assert.ok(data.symbols.some((symbol) => symbol.kind === 'class' && symbol.name === 'Controller'));
  assert.ok(data.symbols.some((symbol) => symbol.kind === 'method' && symbol.name === 'handle'));
  assert.ok(data.symbols.some((symbol) => symbol.kind === 'function' && symbol.name === 'format'));
});

test('extracts Lua module functions and their calls', () => {
  const data = generateCallTree([{ path: 'lua/code-atlas/init.lua', content: `
local M = {}

function M.prepare(value)
  return value
end

function M.start(value)
  if value then
    return M.prepare(value)
  end
end

return M
` }]);

  const prepare = data.symbols.find((symbol) => symbol.name === 'M.prepare');
  const start = data.symbols.find((symbol) => symbol.name === 'M.start');
  assert.ok(prepare && start);
  assert.deepEqual(start.params, ['value']);
  assert.ok(data.relations.some((relation) => relation.kind === 'calls' && relation.from === start.id && relation.to === prepare.id));
  assert.deepEqual(data.filesAnalyzed, ['lua/code-atlas/init.lua']);
});

test('legacy file-level analyses are not reused as symbol analyses', () => {
  const symbol = { name: 'GPT1Config', kind: 'class', file: 'model.py', line: 38 };
  assert.equal(isCurrentSymbolAnalysis({ summary: '该文件实现了 GPT 模型' }, symbol), false);
  assert.equal(isCurrentSymbolAnalysis({
    schemaVersion: SYMBOL_ANALYSIS_SCHEMA_VERSION,
    subject: { name: 'GPT1Config', kind: 'class', file: 'model.py', line: 38 },
    summary: 'GPT1Config 负责配置特化',
  }, symbol), true);
});
