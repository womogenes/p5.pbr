// Optional WebGPU backend. Present directly while p5 handles input.
export function installWebGPU(fn, hooks) {
  const url = new URL('./webgpu.wgsl', import.meta.url);

  hooks.postsetup = async function () {
    const r = this._renderer;
    if (this._recording || !r.mode || !navigator.gpu || !new URLSearchParams(location.search).has('gpu')) return;
    try {
      const adapter = await navigator.gpu.requestAdapter();
      if (!adapter) return;
      const device = await adapter.requestDevice();
      const fallback = e => {
        console.warn('Falling back to WebGL', e);
        r.output?.remove();
        r.compute = null;
        r.dirty = true;
      };
      device.lost.then(fallback);
      device.onuncapturederror = e => fallback(e.error);
      const response = await fetch(url);
      if (!response.ok) throw Error(response.statusText);
      const code = await response.text();
      r.compute = backend(r, device, code);
    } catch (error) {
      console.warn(error);
    }
  };

  function backend(r, device, code) {
    const pipelines = new Map();
    const output = document.createElement('canvas');
    const context = output.getContext('webgpu');
    context.configure({ device, format: 'rgba8unorm',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT });
    output.style.cssText = 'position:absolute;pointer-events:none;z-index:1';
    output.hidden = r.mode === fn.WEBGL;
    r.canvas.before(output);
    r.output = output;
    const buffer = (size, usage) => device.createBuffer({ size, usage });
    const data = new Float32Array(136);
    const params = buffer(data.byteLength, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    let nodes, history;

    return (u, features, changed, tree) => {
      const { layout, previousShapes: shapes } = r;
      const BVH = tree && r.nodes.height > layout.length - 4;
      const POINTS = u.lightCount > 0;
      const constants = { ...features, BVH, POINTS, MESH: layout.startsWith('mesh'), TREE_EMITS: !tree || r.nodes.emits };
      const key = [layout, ...Object.values(constants)].join();
      if (!pipelines.has(key)) {
        // A constant kind lets the compiler discard unrelated intersection tests.
        const bulk = layout.replace(/^(mesh|tree)/, '').replace(/(.)\1*/g, (group, kind, start) => `
          for (var j = ${start}u; j < ${start + group.length}u; j++) {
            intersect(&hit, j, ${kind}u, nodes[j].local, origin, dir, inv, primary);
          }`);
        const module = device.createShaderModule({ code: code.replace('// BULK', bulk) });
        if (pipelines.size === 4) pipelines.delete(pipelines.keys().next().value);
        pipelines.set(key, device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main', constants } }));
      }
      const pipeline = pipelines.get(key);
      const [w, h] = u.resolution;
      if (!history || output.width !== w || output.height !== h) {
        output.width = w;
        output.height = h;
        output.style.width = r.canvas.style.width;
        output.style.height = r.canvas.style.height;
        history?.destroy();
        history = buffer(w*h*16, GPUBufferUsage.STORAGE);
      }
      if (changed || !nodes) {
        const rows = tree ? r.nodes.pixels : new Float32Array(shapes.flatMap(s =>
          [...s.local, ...s.albedo, ...s.surface, ...s.emission, ...s.specular, ...s.ink]));
        if (!nodes || nodes.size < rows.byteLength) {
          nodes?.destroy();
          nodes = buffer(Math.max(144, rows.byteLength), GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST);
        }
        device.queue.writeBuffer(nodes, 0, rows);
      }
      if (!r.samples) {
        const inverse = new DOMMatrix(u.projection).multiply(new DOMMatrix(u.view)).inverse();
        data.set(inverse.toFloat32Array());
        data.set([w, h, 0, u.batch, u.bounces, u.linearRGB, u.defaultLight, u.lightCount,
          ...u.sky, tree ? r.nodes.height : shapes.length,
          ...u.ambient, tree ? layout.length - 4 : shapes.length, ...u.falloff, u.density], 16);
        if (features.AREAS) data.set(u.emitters, 100);
        for (let i = 0; i < u.lightCount; i++) {
          data.set(u.lightsAt.slice(i*3,i*3+3), 36+i*4);
          data.set(u.lightColors.slice(i*3,i*3+3), 68+i*4);
        }
      }
      data[18] = r.samples;
      data[132] = u.exposure;
      device.queue.writeBuffer(params, 0, data);
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [{ buffer: params }, { buffer: nodes }, { buffer: history }, context.getCurrentTexture().createView()]
          .map((resource, binding) => ({ resource, binding })),
      }));
      pass.dispatchWorkgroups(Math.ceil(w/8), Math.ceil(h/8));
      pass.end();
      device.queue.submit([encoder.finish()]);
    };
  }

  hooks.remove = function () {
    this._renderer?.output?.remove();
  };
}
