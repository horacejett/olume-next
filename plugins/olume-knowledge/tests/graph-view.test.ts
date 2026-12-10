import { deepEqual, equal, ok } from 'node:assert/strict';
import { test } from 'node:test';
import { mergeGraph } from '../graph-view.js';
import { layoutGraph } from '../graph-layout.js';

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

test('The old d3-force parameters keep linked nodes close in a deterministic initial layout', () => {
  const graph = { nodes: Object.freeze([node('a'), node('b'), node('c'), node('d')]),
    edges: Object.freeze([Object.freeze(edge('a', 'b')), Object.freeze(edge('b', 'c'))]) };
  const points = layoutGraph(graph);
  const [a, b, c, isolated] = points;
  const distance = (from: typeof a, to: typeof a) => Math.hypot(from.x - to.x, from.y - to.y);
  ok(distance(a, b) >= 34 && distance(a, b) < 115);
  ok(distance(b, c) >= 34 && distance(b, c) < 115);
  ok(distance(a, isolated) > distance(a, b));
  deepEqual(layoutGraph(graph), points);
  equal(graph.edges[0].source, 'a');
});

test('Incremental force layout keeps the dragged and previously placed coordinates', () => {
  const graph = { nodes: [node('a'), node('b'), node('c')], edges: [edge('a', 'b'), edge('b', 'c')] };
  const moved = new Map([['a', { x: 100, y: 90 }], ['b', { x: 0, y: -40 }]]);
  const [first, second, added] = layoutGraph(graph, moved);
  deepEqual(first, { node: node('a'), x: 100, y: 90 });
  deepEqual(second, { node: node('b'), x: 0, y: -40 });
  ok(Number.isFinite(added.x) && Number.isFinite(added.y));
});
