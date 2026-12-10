// Keep the interactions of the old knowledge graph with the plugin's existing canvas.
const MIN_ZOOM = 0.25;
const MAX_ZOOM = 4;
const NODE_RADIUS = 6;

export function mergeGraph(graph, added) {
  const nodes = new Map((graph?.nodes ?? []).map(node => [node.id, node]));
  for (const node of added.nodes) {
    if (!nodes.has(node.id)) nodes.set(node.id, node);
  }
  const visible = [...nodes.values()].slice(0, 200);
  const ids = new Set(visible.map(node => node.id));
  const edges = new Map();
  for (const edge of [...(graph?.edges ?? []), ...added.edges]) {
    if (ids.has(edge.source) && ids.has(edge.target)) edges.set(edge.id, edge);
  }
  return { nodes: visible, edges: [...edges.values()].slice(0, 500),
    truncated: graph?.truncated || added.truncated || nodes.size > visible.length || edges.size > 500 };
}

export function createGraphViewport(canvas, { select, expand }) {
  const context = canvas.getContext('2d');
  const theme = window.matchMedia('(prefers-color-scheme: dark)');
  const points = new Map();
  let edges = [];
  let width = 0;
  let height = 0;
  let offsetX = 0;
  let offsetY = 0;
  let zoom = 1;
  let selected;
  let highlights = new Set();
  let drag;

  function draw() {
    if (!context || !width || !height) return;
    const colors = getComputedStyle(canvas);
    const scale = canvas.width / width;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, width, height);
    context.lineWidth = 1;
    context.strokeStyle = colors.getPropertyValue('--graph-edge');
    for (const { source, target } of edges) {
      const from = points.get(source);
      const to = points.get(target);
      if (!from || !to) continue;
      context.beginPath();
      context.moveTo(offsetX + from.x * zoom, offsetY + from.y * zoom);
      context.lineTo(offsetX + to.x * zoom, offsetY + to.y * zoom);
      context.stroke();
    }
    context.font = '12px system-ui';
    for (const point of points.values()) {
      const x = offsetX + point.x * zoom;
      const y = offsetY + point.y * zoom;
      if (x < -12 || x > width + 12 || y < -12 || y > height + 12) continue;
      const emphasized = point.node.id === selected || highlights.has(point.node.id);
      context.fillStyle = colors.getPropertyValue(emphasized ? '--graph-highlight' : '--graph-node');
      context.beginPath();
      context.arc(x, y, emphasized ? NODE_RADIUS + 2 : NODE_RADIUS, 0, Math.PI * 2);
      context.fill();
      if (!emphasized && points.size > 12) continue;
      const label = point.node.label.slice(0, 38);
      const labelX = Math.min(x + 12, Math.max(4, width - context.measureText(label).width - 4));
      const labelY = Math.max(17, y - 10);
      context.fillStyle = colors.getPropertyValue('--graph-background');
      context.fillRect(labelX - 3, labelY - 12, context.measureText(label).width + 6, 16);
      context.fillStyle = colors.getPropertyValue('--graph-label');
      context.fillText(label, labelX, labelY);
    }
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    offsetX += (rect.width - width) / 2;
    offsetY += (rect.height - height) / 2;
    width = rect.width;
    height = rect.height;
    const density = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    draw();
  }

  function moveTo(point) {
    offsetX = width / 2 - point.x * zoom;
    offsetY = height / 2 - point.y * zoom;
  }

  function fit() {
    if (points.size <= 1) {
      zoom = 1;
      moveTo(points.values().next().value ?? { x: 0, y: 0 });
    } else {
      const xs = [...points.values()].map(point => point.x);
      const ys = [...points.values()].map(point => point.y);
      const [left, right] = [Math.min(...xs), Math.max(...xs)];
      const [top, bottom] = [Math.min(...ys), Math.max(...ys)];
      const horizontal = (width - 64) / Math.max(1, right - left);
      const vertical = (height - 56) / Math.max(1, bottom - top);
      zoom = Math.max(MIN_ZOOM, Math.min(1.5, horizontal, vertical));
      moveTo({ x: (left + right) / 2, y: (top + bottom) / 2 });
    }
    draw();
  }

  function zoomBy(factor, x = width / 2, y = height / 2) {
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * factor));
    offsetX = x - (x - offsetX) * next / zoom;
    offsetY = y - (y - offsetY) * next / zoom;
    zoom = next;
    draw();
  }

  function coordinates(event) {
    const rect = canvas.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function hit({ x, y }) {
    return [...points.values()].reverse().find(point =>
      Math.hypot(x - offsetX - point.x * zoom, y - offsetY - point.y * zoom) < 12);
  }

  canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    const position = coordinates(event);
    const point = hit(position);
    drag = { pointerId: event.pointerId, position, point, x: point?.x ?? offsetX, y: point?.y ?? offsetY, moved: false };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener('pointermove', event => {
    if (drag?.pointerId !== event.pointerId) return;
    const position = coordinates(event);
    const dx = position.x - drag.position.x;
    const dy = position.y - drag.position.y;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    drag.moved = true;
    if (drag.point) {
      drag.point.x = drag.x + dx / zoom;
      drag.point.y = drag.y + dy / zoom;
    } else {
      offsetX = drag.x + dx;
      offsetY = drag.y + dy;
    }
    draw();
  });
  canvas.addEventListener('pointerup', event => {
    if (drag?.pointerId !== event.pointerId) return;
    const last = drag;
    drag = undefined;
    if (!last.moved && last.point) select(last.point.node.id);
  });
  canvas.addEventListener('lostpointercapture', () => { drag = undefined; });
  canvas.addEventListener('dblclick', event => {
    const point = hit(coordinates(event));
    if (point) expand(point.node.id);
  });
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    const { x, y } = coordinates(event);
    zoomBy(event.deltaY < 0 ? 1.15 : 1 / 1.15, x, y);
  }, { passive: false });
  canvas.addEventListener('keydown', event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const move = { ArrowLeft: [30, 0], ArrowRight: [-30, 0], ArrowUp: [0, 30], ArrowDown: [0, -30] }[event.key];
    if (move) {
      offsetX += move[0];
      offsetY += move[1];
      draw();
    } else if (event.key === '+' || event.key === '=') zoomBy(1.2);
    else if (event.key === '-') zoomBy(1 / 1.2);
    else if (event.key === 'Home') fit();
    else return;
    event.preventDefault();
  });
  new ResizeObserver(resize).observe(canvas);
  theme.addEventListener('change', draw);

  return {
    setGraph(graph, preserve = false, anchor) {
      if (!preserve) {
        drag = undefined;
        points.clear();
      }
      const center = points.get(anchor) ?? { x: 0, y: 0 };
      const added = graph.nodes.filter(node => !points.has(node.id));
      const spacing = preserve ? Math.max(62, added.length * 5) : Math.max(110, added.length * 3);
      for (const [index, node] of added.entries()) {
        const angle = (index * Math.PI * 2) / Math.max(1, added.length);
        const radius = !preserve && added.length === 1 ? 0 : spacing;
        points.set(node.id, { node, x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius });
      }
      edges = graph.edges;
      if (!preserve) {
        selected = undefined;
        highlights = new Set();
        resize();
        fit();
      } else draw();
    },
    fit,
    zoomBy,
    focus(id) { if (points.has(id)) { moveTo(points.get(id)); draw(); } },
    select(id) { selected = id; draw(); },
    highlight(ids) { highlights = new Set(ids); draw(); },
  };
}
