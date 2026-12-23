// Each row holds either a bounding box and skip index, or a primitive and its material.
export function buildBVH(p, shapes, nodes) {
  const axes = [0, 1, 2];
  const bounds = points => [Math.min, Math.max].map(f => axes.map(k => f(...points.map(v => v[k]))));
  const rows = [];

  // Cumulative surface-area cost for all splits of a sorted axis.
  function costs(list) {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    return list.map(({ box }, i) => {
      for (let k = 0; k < 3; k++) {
        lo[k] = Math.min(lo[k], box[0][k]);
        hi[k] = Math.max(hi[k], box[1][k]);
      }
      const x = hi[0] - lo[0], y = hi[1] - lo[1], z = hi[2] - lo[2];
      return (i + 1) * (x*y + y*z + z*x);
    });
  }

  // Preorder traversal skips a missed subtree in one step.
  function split(group) {
    if (group.length === 1) {
      const { local, albedo, surface, emission, specular, ink } = group[0];
      rows.push([...local, ...albedo, ...surface, ...emission, ...specular, ...ink]);
      return;
    }
    const [lo, hi] = bounds(group.flatMap(item => item.box));
    const row = [...lo, 0, ...hi];
    rows.push(row);
    let cost = Infinity, sorted, index = 0;
    for (const k of axes) {
      const order = group.slice().sort((a, b) => (a.box[0][k] + a.box[1][k]) - (b.box[0][k] + b.box[1][k]));
      const prefix = costs(order);
      const suffix = costs(order.reverse());
      order.reverse();
      for (let i = 1; i < order.length; i++) {
        const score = prefix[i-1] + suffix[order.length-i-1];
        if (score < cost || (score === cost && Math.abs(2*i - group.length) < Math.abs(2*index - group.length))) {
          cost = score;
          sorted = order;
          index = i;
        }
      }
    }
    split(sorted.slice(0, index));
    split(sorted.slice(index));
    row[3] = -rows.length;
  }

  // Very large surfaces overlap many nodes. Batch them before traversing the compact mesh.
  const size = s => Math.max(...s.box[1].map((x, i) => x - s.box[0][i]));
  const cutoff = 4 * shapes.map(size).sort((a, b) => a - b)[shapes.length >> 1];
  let bulk = [], tree = [];
  for (const s of shapes) {
    if (s.local[3] !== 5 || size(s) > cutoff) bulk.push(s);
    else tree.push(s);
  }
  if (bulk.length > 32) {
    bulk = [];
    tree = shapes;
  }

  // Merge matching unoutlined triangle pairs. Types 6–8 are axis-aligned rectangles.
  const pending = new Map(), paired = new Set(), rects = [];
  for (const s of bulk) {
    if (s.local[3] !== 5 || s.ink[3] || s.surface[2]) continue;
    const [lo, hi] = s.box;
    const k = lo.findIndex((x, i) => x === hi[i]);
    if (k === -1) continue;
    const u = (k+1)%3, v = (k+2)%3;
    let mask = 0;
    for (const offset of [0, 4, 8]) {
      const x = s.local[u] + (offset ? s.local[offset + u] : 0);
      const y = s.local[v] + (offset ? s.local[offset + v] : 0);
      if ((x === lo[u] || x === hi[u]) && (y === lo[v] || y === hi[v]))
        mask |= 1 << ((x === hi[u]) + 2*(y === hi[v]));
    }
    // Four corner bits. Three must be set and the shared edge must be a diagonal.
    if (![7, 11, 13, 14].includes(mask)) continue;
    const id = [lo, hi, s.local[7], s.local[11], s.albedo, s.surface, s.emission, s.specular, s.ink].join(',');
    const mate = pending.get(id);
    if (!mate || ![6, 9].includes(mate.mask & mask)) {
      pending.set(id, { s, mask });
      continue;
    }
    paired.add(s);
    paired.add(mate.s);
    pending.delete(id);
    rects.push({ ...s, local: [...lo, 6 + k, ...hi, s.local[7], 0, 0, 0, s.local[11], 0, 0, 0, 0] });
  }
  bulk = bulk.filter(s => !paired.has(s)).concat(rects);
  bulk.sort((a, b) => a.local[3] - b.local[3]);
  for (const s of bulk) split([s]);
  if (tree.length) split(tree);

  const kind = tree.every(s => s.local[3] === 5) ? 'mesh' : 'tree';
  const layout = kind + bulk.map(s => s.local[3]).join('');
  if (p._renderer.compute) {
    const pixels = nodes?.height === rows.length ? nodes.pixels : new Float32Array(rows.length * 36);
    rows.forEach((row, i) => pixels.set(row, i * 36));
    const emits = tree.some(({ emission: [r, g, b] }) => r || g || b);
    return { pixels, height: rows.length, layout, emits };
  }
  if (!nodes?.color || nodes.height !== rows.length) {
    nodes?.remove?.();
    nodes = p.createFramebuffer({
      width: 9, height: rows.length, density: 1, format: p.FLOAT,
      textureFiltering: p.NEAREST, depth: false, antialias: false,
    });
    nodes.loadPixels();
  }
  rows.forEach((row, i) => nodes.pixels.set(row, i * 36));
  nodes.layout = layout;
  const gl = p.drawingContext;
  const premultiply = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  nodes.updatePixels();
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, premultiply);
  nodes.bulk = bulk.flatMap(s => s.local);
  return nodes;
}
