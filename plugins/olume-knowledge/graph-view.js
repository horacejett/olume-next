// The graph is a desktop display of the ported overview/expand provider contract.
export function drawGraph(canvas, graph) {
  const context = canvas.getContext('2d');
  if (!context) return [];
  const rect = canvas.getBoundingClientRect();
  const scale = window.devicePixelRatio || 1;
  const width = Math.max(240, rect.width);
  const height = Math.max(210, rect.height);
  canvas.width = width * scale;
  canvas.height = height * scale;
  context.scale(scale, scale);
  const center = [width / 2, height / 2];
  const points = graph.nodes.map((node, index, all) => {
    const angle = (index * Math.PI * 2) / Math.max(1, all.length);
    return {
      node, x: center[0] + Math.cos(angle) * (width / 2 - 36),
      y: center[1] + Math.sin(angle) * (height / 2 - 28),
    };
  });
  const byId = new Map(points.map(point => [point.node.id, point]));
  context.strokeStyle = '#8192a3';
  context.lineWidth = 1;
  for (const { source, target } of graph.edges) {
    const from = byId.get(source);
    const to = byId.get(target);
    if (!from || !to) continue;
    context.beginPath();
    context.moveTo(from.x, from.y);
    context.lineTo(to.x, to.y);
    context.stroke();
  }
  context.fillStyle = '#5379b1';
  for (const { x, y } of points) {
    context.beginPath();
    context.arc(x, y, 6, 0, Math.PI * 2);
    context.fill();
  }
  return points;
}
