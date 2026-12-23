// p5.js 2.4
import { buildBVH } from './bvh.js';
import { installCamera } from './camera.js';
import { vertex, fragment } from './webgl.js';
import { installWebGPU } from './webgpu.js';

p5.registerAddon((p5, fn, hooks) => {
  p5.buildBVH = buildBVH;
  installCamera(fn, hooks);
  installWebGPU(fn, hooks);

  const axes = [0, 1, 2];
  fn.RAYTRACE = 'raytrace';

  fn.samplesPerFrame = function (n) {
    this._renderer.batch = Math.max(1, Math.floor(n));
  };

  // Reinhard mapping after accumulation. Zero keeps the original display.
  fn.toneMap = function (exposure = 1) {
    this._renderer.states.setValue('exposure', Math.max(0, exposure));
  };

  fn.renderMode = function (mode) {
    if (!(this._renderer instanceof Tracer)) throw Error('Start with WEBGL or RAYTRACE');
    if (mode === undefined) return this._renderer.mode;
    this._renderer.mode = mode;
    if (this._renderer.output) this._renderer.output.hidden = mode === fn.WEBGL;
  };

  fn.triangle3D = function (a, b, c) {
    const r = this._renderer;
    if (r.mode === fn.RAYTRACE) return r.record(5, [a, b, c]);
    this.beginShape(fn.TRIANGLES);
    for (const v of [a, b, c]) this.vertex(...v);
    this.endShape();
  };

  fn.grain = function (amount, size = 1) {
    this._renderer.states.setValue('grain', amount);
    this._renderer.states.setValue('grainSize', size);
  };

  fn.glass = function (index = 1.5, density = 0) {
    this._renderer.states.setValue('glass', index);
    this._renderer.states.setValue('cloudiness', Math.max(0, density));
  };

  for (const name of ['roughness', 'metallic', 'emissionStrength',
    'specularProbability', 'cameraVisible', 'cameraOnly', 'linearRGB', 'maxBounces', 'fog']) {
    fn[name] = function (value) {
      this._renderer.states.setValue(name, value);
    };
  }

  class Tracer extends p5.RendererGL {
    mode = fn.RAYTRACE;
    batch = 1;
    shapes = [];
    previousShapes = [];
    dirty = true;
    programs = new Map();
    sky = [0, 0, 0];

    // p5 resets the WebGL context when smooth() or noSmooth() changes antialiasing.
    _resetContext(callback, args) {
      return super._resetContext(callback, args, this.constructor);
    }

    background(...args) {
      if (this.mode === fn.RAYTRACE) {
        this.shapes.length = 0;
        this.sky = this._pInst.color(...args)._array.slice(0, 3);
      }
      super.background(...args);
    }

    record(type, size) {
      const s = this.states;
      const matrix = s.uModelMatrix;
      // Match the same draw call in the previous frame before doing any transforms.
      const vertices = type === 5 ? [...size[0], ...size[1], ...size[2]] : size;
      const key = [type, ...vertices, ...matrix.mat4,
        ...s.curFillColor, ...s.curEmissiveColor, ...s.curSpecularColor, ...s.curStrokeColor,
        s.roughness, s.metallic, s._useMetalness, s.glass, s.cloudiness, s.grain, s.grainSize, s.emissionStrength,
        s.specularProbability, s.cameraVisible, s.cameraOnly, s.strokeColor ? s.strokeWeight : 0];
      const old = this.previousShapes[this.shapes.length];
      if (old && key.every((v, i) => v === old.key[i])) {
        this.shapes.push(old);
        return;
      }
      this.dirty = true;
      let local, box, emitter;
      if (type === 5) {
        const m = matrix.mat4;
        const points = size.map(([x,y,z]) => axes.map(k => m[k]*x + m[k+4]*y + m[k+8]*z + m[k+12]));
        const [a, b, c] = points;
        const edge = v => v.map((x,i) => x - a[i]);
        local = [...a, type, ...edge(b), 0, ...edge(c), 0, 0, 0, 0, 1];
        box = [Math.min, Math.max].map(f => axes.map(k => f(a[k], b[k], c[k])));
      } else {
        const model = matrix.clone().scale(...size);
        const m = model.mat4;
        const center = Array.from(m.slice(12,15));
        const extent = axes.map(k => Math.abs(m[k]) + Math.abs(m[k+4]) + (type === 2 ? 0 : Math.abs(m[k+8])));
        box = [-1, 1].map(sign => center.map((x,k) => x + sign * extent[k]));
        // Uniform spheres need only a world-space center and squared radius.
        const dot = (i, j) => m[i]*m[j] + m[i+1]*m[j+1] + m[i+2]*m[j+2];
        const r2 = dot(0, 0), tolerance = r2 * 1e-6;
        if (type === 0 && !s.cameraOnly && s.curEmissiveColor.slice(0, 3).some(Boolean)) {
          // Bound the transformed sphere, including nonuniform scale and shear.
          const radius = Math.sqrt(Math.max(...axes.map(i => axes.reduce((sum, j) =>
            sum + Math.abs(dot(4*i, 4*j)), 0))));
          emitter = [...center, radius];
        }
        if (type === 0 && Math.max(Math.abs(dot(4,4) - r2), Math.abs(dot(8,8) - r2),
            Math.abs(dot(0,4)), Math.abs(dot(0,8)), Math.abs(dot(4,8))) < tolerance) {
          local = [...center, 9, r2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1];
        } else {
          if (!model.invert(model)) return;
          local = Array.from(model.mat4);
          local[3] = type;
        }
      }
      // The affine matrix's unused bottom row carries type and visibility.
      local[7] = s.grainSize || 1;
      local[11] = s.cameraOnly ? -1 : s.cameraVisible === false ? 1 : 0;
      this.shapes.push({
        local, box, key, emitter,
        albedo: [...s.curFillColor.slice(0, 3), s.cloudiness || 0],
        surface: [s.roughness ?? 0, s.metallic ?? s._useMetalness, s.glass ?? 0, s.emissionStrength ?? 1],
        emission: [...s.curEmissiveColor.slice(0, 3), s.grain || 0],
        specular: [...s.curSpecularColor.slice(0, 3), s.specularProbability ?? -1],
        ink: [...s.curStrokeColor.slice(0, 3), s.strokeColor ? s.strokeWeight : 0],
      });
    }

    finishDraw() {
      if (this.mode === fn.WEBGL) return super.finishDraw();
      const p = this._pInst, s = this.states;
      if (s.pointLightPositions.length > 24) throw Error('At most 8 point lights supported');
      const uniforms = {
        density: Math.max(0, s.fog || 0),
        bounces: s.maxBounces ?? 6,
        linearRGB: s.linearRGB ?? false,
        defaultLight: !this.shapes.some(({ local, emission: [r, g, b] }) => local[11] >= 0 && (r || g || b)) && !s.ambientLightColors.length,
        batch: this.batch,
        sky: this.sky,
        view: Array.from(s.uViewMatrix.mat4),
        projection: Array.from(s.uPMatrix.mat4),
        resolution: [this.GL.drawingBufferWidth, this.GL.drawingBufferHeight],
        ambient: s.ambientLightColors.length ? s.ambientLightColors.slice(0, 3) : [0, 0, 0],
        lightCount: s.pointLightPositions.length / 3,
        lightsAt: s.pointLightPositions,
        lightColors: s.pointLightDiffuseColors,
        falloff: [s.constantAttenuation, s.linearAttenuation, s.quadraticAttenuation],
      };
      // Avoid tree traversal for small sketches. Reuse static geometry across camera moves.
      const changed = this.dirty || this.shapes.length !== this.previousShapes.length;
      this.dirty = false;
      const tree = this.shapes.length > 16;
      if (changed) {
        this.emitters = [];
        for (const shape of this.shapes) {
          if (!shape.emitter) continue;
          // Additional emitters still contribute through ordinary path hits.
          const slot = this.emitters.length / 4;
          shape.local[15] = slot < 8 ? -(slot + 1) : 1;
          if (slot < 8) this.emitters.push(...shape.emitter);
        }
        if (tree) this.nodes = p5.buildBVH(p, this.shapes, this.nodes);
        this.layout = tree ? this.nodes.layout : this.shapes.map(shape => shape.local[3]).join('');
        this.glass = this.shapes.some(s => s.surface[2] > 0);
        this.textured = this.shapes.some(s => s.emission[3]);
        this.cloudy = this.shapes.some(s => s.surface[2] > 0 && s.albedo[3]);
        this.outlines = this.shapes.some(s => s.ink[3] > 0);
        this.metal = this.shapes.some(s => s.specular[3] < 0);
      }

      // Compile out unused features and keep the last few variants for animated scenes.
      const areas = this.emitters.length / 4;
      if (areas) uniforms.emitters = this.emitters;
      const features = {
        DIRECT: !!(uniforms.lightCount || uniforms.defaultLight || uniforms.ambient.some(Boolean)),
        GLASS: this.glass,
        OUTLINES: this.outlines,
        METAL: this.metal,
        FOG: uniforms.density > 0 || this.cloudy,
        GRAIN: this.textured,
        AREAS: areas,
      };
      const exposure = s.exposure || 0;
      const scene = JSON.stringify(uniforms) + (exposure > 0);
      uniforms.exposure = exposure;
      this.samples = !changed && scene === this.previous ? this.samples + 1 : 0;
      this.previous = scene;
      [this.previousShapes, this.shapes] = [this.shapes, this.previousShapes];
      this.shapes.length = 0;
      if (this.compute) {
        this.compute(uniforms, features, changed, tree);
        return super.finishDraw();
      }
      const key = [this.layout, ...Object.values(features)].join();
      if (!this.programs.has(key)) {
        if (this.programs.size === 4) this.programs.delete(this.programs.keys().next().value);
        this.programs.set(key, p.createShader(vertex, fragment(this.layout, features)));
      }
      const program = this.programs.get(key);
      if (tree) {
        uniforms.nodes = this.nodes.color;
        if (this.nodes.bulk.length) uniforms.bulk = this.nodes.bulk;
      } else if (!this.samples) {
        for (const key of ['local', 'albedo', 'surface', 'emission', 'specular', 'ink'])
          uniforms[key] = this.previousShapes.flatMap(shape => shape[key]);
      }
      p.push();
      p.noStroke();
      p.fill(255);
      const drawPass = (values) => {
        p.shader(program);
        for (const [key, value] of Object.entries(values)) program.setUniform(key, value);
        super.plane();
      };
      this.historyBuffers ??= [0, 1].map(() => p.createFramebuffer({ format: p.FLOAT, depth: false, antialias: false }));
      const [last, next] = this.historyBuffers;
      next.draw(() => drawPass({ ...(this.samples ? {} : uniforms), display: false, samples: this.samples, historyTex: last.color }));
      drawPass({ display: true, exposure, historyTex: next.color });
      this.historyBuffers.reverse();
      p.pop();
      return super.finishDraw();
    }
  }

  // The analytic shapes fit in [-1, 1] on each axis.
  const sizes = {
    sphere: r => [r, r, r],
    box: (w = 50, h = w, d = h) => [w / 2, h / 2, d / 2],
    plane: (w, h) => [w / 2, h / 2, 1],
    cylinder: (r, h) => [r, h / 2, r],
    cone: (r, h) => [r, h / 2, r],
  };
  Object.keys(sizes).forEach((name, type) => {
    Tracer.prototype[name] = function (...args) {
      if (this.mode === fn.WEBGL) return p5.RendererGL.prototype[name].apply(this, args);
      this.record(type, sizes[name](...args));
    };
  });
  p5.renderers[fn.RAYTRACE] = Tracer;
  p5.renderers[fn.WEBGL] = class extends Tracer {
    mode = fn.WEBGL;
  };
});
