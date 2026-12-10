import { deepEqual, equal } from 'node:assert/strict';
import { test } from 'node:test';
import { mergeGraph } from '../graph-view.js';

const node = (id: string, label = id) => ({ id, label });
const edge = (source: string, target: string) => ({ id: `${source}/${target}`, source, target });

test('Graph expansion adds neighbors and preserves existing nodes and relations', () => {
  const first = mergeGraph(undefined, { nodes: [node('a', 'Pump'), node('b')], edges: [edge('a', 'b')] });
  const expanded = mergeGraph(first, { nodes: [node('a'), node('c')], edges: [edge('a', 'b'), edge('a', 'c'), edge('a', 'unknown')] });
  deepEqual(expanded.nodes, [node('a', 'Pump'), node('b'), node('c')]);
  deepEqual(expanded.edges, [edge('a', 'b'), edge('a', 'c')]);
});

test('Graph expansion marks the cap and removes edges to omitted nodes', () => {
  const nodes = Array.from({ length: 201 }, (_, index) => node(String(index)));
  const graph = mergeGraph(undefined, { nodes, edges: [edge('0', '199'), edge('0', '200')] });
  equal(graph.nodes.length, 200);
  equal(graph.truncated, true);
  deepEqual(graph.edges, [edge('0', '199')]);
});
