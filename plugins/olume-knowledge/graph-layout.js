import { forceCenter, forceCollide, forceLink, forceManyBody, forceSimulation } from 'd3-force';

// The older desktop's G6 5.1.1 layout delegates to this d3-force version.
// These are the d3-force parameters of its KnowledgeGraphView at ac41af3ca.
const NODE_DIAMETER = 34;
const COLLISION_STRENGTH = 0.9;
const LINK_DISTANCE = 110;
const REPULSION_STRENGTH = -180;
const LAYOUT_ITERATIONS = 300;

export function layoutGraph(graph, existing = new Map()) {
  if (!graph.nodes.length) return [];
  const nodes = graph.nodes.map(node => {
    const point = existing.get(node.id);
    return { id: node.id, node, ...(point && { x: point.x, y: point.y, fx: point.x, fy: point.y }) };
  });
  const ids = new Set(nodes.map(node => node.id));
  // d3-force mutates its input nodes and links. Only give it fresh records.
  const links = graph.edges.filter(({ source, target }) => ids.has(source) && ids.has(target))
    .map(({ source, target }) => ({ source, target }));
  // Run the same stopped simulation as G6's non-animated render so this
  // layout will also finish in a hidden or minimized desktop window.
  forceSimulation(nodes).stop()
    .force('link', forceLink(links).id(node => node.id).distance(LINK_DISTANCE))
    .force('charge', forceManyBody().strength(REPULSION_STRENGTH))
    .force('center', forceCenter(0, 0))
    .force('collide', forceCollide(NODE_DIAMETER / 2).strength(COLLISION_STRENGTH))
    .tick(LAYOUT_ITERATIONS);
  return nodes.map(({ node, x, y }) => ({ node, x, y }));
}
