// p5.raytrace.js — p5.js 2.4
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

  for (const name of ['roughness', 'metallic', 'emissionStrength', 'sampleEmitter',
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
    previousUniforms = {};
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
        s.specularProbability, s.cameraVisible, s.cameraOnly, s.sampleEmitter, s.strokeColor ? s.strokeWeight : 0];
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
        if (type === 0 && !s.cameraOnly && s.sampleEmitter !== false && s.curEmissiveColor.slice(0, 3).some(Boolean)) {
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
      // Only crossing zero changes how radiance is accumulated.
      uniforms.exposure = exposure > 0;
      let reset = changed;
      for (const key in uniforms) {
        const value = uniforms[key], old = this.previousUniforms[key];
        if (value === old) continue;
        const array = Array.isArray(value) || ArrayBuffer.isView(value);
        if (array && value.length === old?.length && value.every((v, i) => v === old[i])) continue;
        this.previousUniforms[key] = array ? value.slice() : value;
        reset = true;
      }
      uniforms.exposure = exposure;
      this.samples = reset ? 0 : this.samples + 1;
      if (this.orbitTarget && (this.samples + 1) * this.batch >= this.orbitTarget &&
          !p._recording && !p.mouseIsPressed && !p.touches.length) p.noLoop();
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

  // --- Camera ---

  // Install once in setup. With no view, orbit the current p5 camera.
  function installCamera(fn, hooks) {
    fn.orbitCamera = function (view, target = [0, 0, 0], { frame, clip, samples } = {}) {
      const r = this._renderer;
      const cam = view ? this.createCamera() : r.states.curCamera;
      if (view) {
        const { origin, forward, up, right } = view;
        cam.camera(...origin, ...target, ...up);
        frame ??= [this.width, this.height];
        clip ??= [cam.cameraNear, cam.cameraFar];
        const aspect = this.width / this.height;
        const h = Math.max(frame[1] * Math.hypot(...up), frame[0] * Math.hypot(...right) / aspect)
          * clip[0] / (2 * Math.hypot(...forward));
        cam.frustum(-h * aspect, h * aspect, h, -h, ...clip);
        this.setCamera(cam);
      }

      const batch = r.batch;
      let previous;
      this._orbitFrame = () => {
        this.orbitControl(1, view ? -1 : 1);
        if (r.mode !== fn.RAYTRACE) return;
        const matrix = cam.cameraMatrix.mat4;
        const moving = previous && matrix.some((x, i) => x !== previous[i]);
        previous = matrix.slice();
        this.samplesPerFrame(moving ? 1 : batch);
        r.orbitTarget = moving ? 0 : samples;
      };
      const resume = () => requestAnimationFrame(() => {
        if (!this._recording) this.loop();
      });
      for (const event of ['pointerdown', 'wheel', 'touchstart'])
        this.canvas.addEventListener(event, resume, { passive: true, signal: this._removeSignal });
      return cam;
    };

    hooks.predraw = function () {
      if (!this._recording) this._orbitFrame?.();
    };
  }

  // --- Bounding volume hierarchy ---

  // Each row holds either a bounding box and skip index, or a primitive and its material.
  function buildBVH(p, shapes, nodes) {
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

  // --- WebGL ---

  const vertex = `#version 300 es
  in vec3 aPosition;
  uniform mat4 projection, view;
  out vec3 nearPoint, farPoint;
  void main() {
    gl_Position = vec4(aPosition.xy * 2., 0., 1.);
    mat4 unproject = inverse(projection * view);
    vec4 a = unproject * vec4(gl_Position.xy, -1., 1.);
    vec4 b = unproject * vec4(gl_Position.xy, 1., 1.);
    nearPoint = a.xyz / a.w;
    farPoint = b.xyz / b.w;
  }`;

  function fragment(layout, {
    DIRECT: direct, GLASS: glass, OUTLINES: outlines, METAL: metal,
    FOG: fog, GRAIN: textured, AREAS: areas,
  }) {
    const tree = layout.startsWith('tree') || layout.startsWith('mesh');
    const prefix = tree ? layout.slice(4) : '';
    return `#version 300 es
  precision highp float;
  precision highp int;
  const float EPS = 0.0005;
  uniform bool display, linearRGB, defaultLight;
  uniform int lightCount, batch, bounces;
  uniform float samples, density, exposure;
  uniform sampler2D historyTex;
  uniform vec2 resolution;
  uniform vec3 sky, ambient, lightsAt[8], lightColors[8], falloff;
  uniform vec4 emitters${areas > 1 ? `[${areas}]` : ''};
  struct Material { vec4 base, surface, emission, specular, ink; };
  ${tree ? `
  uniform highp sampler2D nodes;
  uniform mat4 bulk[${prefix.length || 1}];
  vec4 dataAt(int i, int col) { return texelFetch(nodes, ivec2(col, i), 0); }
  Material material(int i) {
    return Material(dataAt(i,4), dataAt(i,5), dataAt(i,6), dataAt(i,7), dataAt(i,8));
  }` : `
  const int MAX = ${layout.length || 1};
  uniform mat4 local[MAX];
  uniform vec4 albedo[MAX], surface[MAX], emission[MAX], specular[MAX], ink[MAX];
  Material material(int i) {
    return Material(albedo[i], surface[i], emission[i], specular[i], ink[i]);
  }`}
  in vec3 nearPoint, farPoint;
  out vec4 pixel;

  struct Hit { float t; int id; vec3 normal; };
  void acceptHit(inout Hit hit, int id, float t, vec3 n) {
    if (t > EPS && t < hit.t) hit = Hit(t, id, n);
  }

  void intersect(inout Hit hit, int i, int type, mat4 m, vec3 origin, vec3 dir, bool primary) {
    if (primary ? m[2].w > 0. : m[2].w < 0.) return;
    if (type >= 6 && type <= 8) {
      int axis = type - 6;
      vec3 lo = m[0].xyz, hi = m[1].xyz;
      float t = (lo[axis] - origin[axis]) / dir[axis];
      if (t <= EPS || t >= hit.t) return;
      vec3 point = origin + t*dir;
      point[axis] = lo[axis];
      if (all(greaterThanEqual(point,lo)) && all(lessThanEqual(point,hi)))
        acceptHit(hit, i, t, mat3(1.)[axis]);
      return;
    }
    if (type == 5) {
      vec3 o = origin - m[0].xyz, b = m[1].xyz, c = m[2].xyz;
      vec3 p = cross(dir, c), q = cross(o, b);
      float det = dot(b, p);
      vec2 uv = vec2(dot(o, p), dot(dir, q)) / det;
      if (uv.x >= 0. && uv.y >= 0. && uv.x + uv.y <= 1.)
        acceptHit(hit, i, dot(c, q) / det, cross(b, c));
      return;
    }
    vec3 o = (m * vec4(origin, 1)).xyz;
    vec3 d = mat3(m) * dir;
    if (type == 0 || type == 9) {
      if (type == 9) { o = origin - m[0].xyz; d = dir; }
      // Measure from the closest point to avoid cancellation on distant spheres.
      float a = dot(d,d), mid = -dot(o,d) / a;
      vec3 closest = o + mid*d;
      float h2 = (type == 9 ? m[1].x : 1.) - dot(closest,closest);
      if (h2 < 0.) return;
      float h = sqrt(h2 / a);
      float t = mid - h > EPS ? mid - h : mid + h;
      acceptHit(hit, i, t, o + t*d);
      if (type == 9) return;
    } else if (type == 1) {
      vec3 a = (-1. - o) / d, b = (1. - o) / d;
      vec3 lo = min(a, b), hi = max(a, b);
      float start = max(max(lo.x, lo.y), lo.z);
      float end = min(min(hi.x, hi.y), hi.z);
      if (start > end) return;
      float t = start > EPS ? start : end;
      vec3 side = start > EPS ? lo : hi;
      acceptHit(hit, i, t, sign(o + t*d) * vec3(equal(side, vec3(t))));
    } else if (type == 2) {
      float t = -o.z / d.z;
      if (all(lessThanEqual(abs(o.xy + t * d.xy), vec2(1))))
        acceptHit(hit, i, t, vec3(0, 0, 1));
    } else {
      bool cone = type == 4;
      for (float y = -1.; y <= 1.; y += 2.) {
        float t = (y - o.y) / d.y;
        vec2 cap = o.xz + t * d.xz;
        if (dot(cap, cap) <= 1.) acceptHit(hit, i, t, vec3(0, y, 0));
        if (cone) break;
      }
      vec3 metric = vec3(1, cone ? -0.25 : 0., 1);
      vec3 q = o;
      if (cone) q.y -= 1.;
      float a = dot(d * metric, d), b = dot(d * metric, q);
      float c = dot(q * metric, q) - (cone ? 0. : 1.);
      float disc = b*b - a*c;
      if (disc < 0.) return;
      for (float side = -1.; side <= 1.; side += 2.) {
        float t = (-b + side * sqrt(disc)) / a;
        if (abs(o.y + d.y*t) <= 1.)
          acceptHit(hit, i, t, (q + d*t) * metric);
      }
    }
    if (hit.id == i) hit.normal = transpose(mat3(m)) * hit.normal;
  }

  Hit trace(vec3 origin, vec3 dir, float limit, bool primary) {
    Hit hit = Hit(limit, -1, vec3(0));
    ${tree ? `
    vec3 inv = 1. / dir;
    // One fixed-type loop per group of primitives outside the tree.
    ${prefix.replace(/(.)\1*/g,(group,type,i)=>`
    for (int j = ${i}; j < ${i+group.length}; j++) {
      intersect(hit, j, ${type}, bulk[j], origin, dir, primary);
    }`)}
    int i = ${prefix.length};
    while (i < textureSize(nodes, 0).y) {
      vec4 a = dataAt(i,0), b = dataAt(i,1);
      if (a.w < 0.) {
        vec3 t0 = (a.xyz - origin) * inv, t1 = (b.xyz - origin) * inv;
        vec3 lo = min(t0, t1), hi = max(t0, t1);
        float start = max(max(lo.x, lo.y), max(lo.z, EPS));
        float end = min(min(hi.x, hi.y), min(hi.z, hit.t));
        i = start > end ? int(-a.w) : i + 1;
      } else {
        intersect(hit, i, ${layout.startsWith('mesh') ? '5' : 'int(a.w)'}, mat4(a, b, dataAt(i,2), dataAt(i,3)), origin, dir, primary);
        i++;
      }
    }
    ` : [...layout].map((type, i) =>
      `intersect(hit, ${i}, ${type}, local[${i}], origin, dir, primary);`).join('\n')}
    if (hit.id >= 0) hit.normal = normalize(hit.normal);
    return hit;
  }

  uint seed;
  vec3 lightSample;
  float random01() {
    seed = seed * 1664525u + 1013904223u;
    uint x = (seed ^ (seed >> 16)) * 2246822519u;
    return float(x ^ (x >> 13)) / 4294967296.;
  }
  vec3 unit(vec2 uv) {
    float z = 2. * uv.x - 1., a = 6.283185 * uv.y;
    return vec3(sqrt(1. - z*z) * vec2(cos(a), sin(a)), z);
  }

  vec3 decode(vec3 c) { return linearRGB ? c : c*c; }
  float emitterId(int i) { return -${tree ? 'dataAt(i,3)' : 'local[i][3]'}.w; }

  // Sample the solid angle of the emitter. The closest hit decides visibility.
  vec3 areaLight(vec3 p, vec3 n, bool volume) {
    int i = ${areas > 1 ? `min(int(lightSample.z * float(${areas})), ${areas - 1})` : '0'};
    vec4 source = emitters${areas > 1 ? '[i]' : ''};
    vec3 delta = source.xyz - p;
    float d2 = dot(delta,delta), r2 = source.w * source.w;
    vec3 axis = d2 > 0. ? delta * inversesqrt(d2) : vec3(0,0,1);
    float cap = d2 <= r2 ? 2. : 1. - sqrt(1. - r2/d2);
    float z = 1. - cap * lightSample.x, a = 6.283185 * lightSample.y;
    vec3 u = normalize(cross(axis, abs(axis.z) < 0.9 ? vec3(0,0,1) : vec3(1,0,0)));
    vec3 l = z*axis + sqrt(1. - z*z)*(cos(a)*u + sin(a)*cross(axis,u));
    float cosine = volume ? 0.25 : dot(n,l);
    if (cosine <= 0.) return vec3(0);
    Hit h = trace(p, l, 1e8, false);
    if (h.id < 0 || emitterId(h.id) != float(i+1)) return vec3(0);
    Material m = material(h.id);
    return decode(m.emission.rgb) * (m.surface.w * cosine * 2. * cap * float(${areas}) * exp(-density*h.t));
  }

  vec3 lighting(vec3 p, vec3 n, bool volume) {
    if (lightCount == 0 && defaultLight) return vec3(0.2 + max(0., dot(n, normalize(vec3(-1,-1,2)))));
    vec3 light = lightCount > 0 && length(ambient) == 0. ? vec3(0.06) : ambient;
    if (volume) light = vec3(0);
    for (int j = 0; j < lightCount; j++) {
      vec3 delta = lightsAt[j] - p;
      float r = length(delta);
      vec3 l = delta / r;
      float cosine = volume ? 0.25 : dot(n,l);
      if (cosine <= 0.) continue;
      Hit blocker = trace(p, l, r, false);
      if (blocker.id >= 0 && length(material(blocker.id).emission.rgb) == 0.) continue;
      if (${fog}) cosine *= exp(-density * r);
      light += lightColors[j] * cosine / dot(falloff, vec3(1., r, r*r));
    }
    return light;
  }

  float grainAt(vec3 p) {
    uvec3 q = floatBitsToUint(floor(p) + vec3(123.5));
    uint h = (q.x * 1597334677u) ^ (q.y * 3812015801u) ^ (q.z * 2798796415u);
    h = (h ^ (h >> 16)) * 2246822519u;
    return float(h ^ (h >> 13)) / 2147483648. - 1.;
  }

  vec3 radiance(vec3 origin, vec3 dir, Hit hit, vec3 firstSample) {
    vec3 color = vec3(0), weight = vec3(1);
    float medium = density;
    bool sampled = false;
    for (int bounce = 0; bounce < bounces; bounce++) {
      if (bounce > 0) {
        hit = trace(origin, dir, 1e8, false);
        if (${areas > 0}) lightSample = vec3(random01(), random01(), random01());
      }
      vec3 xi = bounce == 0 ? firstSample : vec3(random01(), random01(), random01());
      if (${fog} && bounces > 1 && medium > 0.) {
        float distance = -log(max(1. - random01(), 1e-7)) / medium;
        if (distance < min(hit.t, length(farPoint - nearPoint))) {
          origin += distance * dir;
          if (lightCount > 0) color += weight * lighting(origin, vec3(0), true);
          if (${areas > 0}) color += weight * areaLight(origin, vec3(0), true);
          sampled = true;
          dir = unit(xi.yz);
          continue;
        }
      }
      if (hit.id < 0) { color += weight * decode(sky); break; }
      Material m = material(hit.id);
      vec3 p = origin + dir * hit.t;
      bool outside = dot(dir, hit.normal) < 0.;
      vec3 n = outside ? hit.normal : -hit.normal;
      vec3 base = decode(m.base.rgb);
      vec4 mat = m.surface;
      if (${textured} && m.emission.a > 0.) {
        vec3 q = p / ${tree ? 'dataAt(hit.id,1).w' : 'local[hit.id][1].w'};
        float g = m.emission.a * grainAt(q);
        base *= 1. + g;
        mat.x = clamp(mat.x * (1. + g), 0., 1.);
      }
      if (!${areas > 0} || !sampled || emitterId(hit.id) <= 0.)
        color += weight * decode(m.emission.rgb) * mat.w;
      sampled = false;
      if (exposure == 0. && all(greaterThanEqual(color, vec3(1)))) break;
      origin = p + n * EPS;
      vec3 mirror = reflect(dir, n);
      if (${glass} && mat.z > 0.) {
        vec3 through = refract(dir, n, outside ? 1./mat.z : mat.z);
        // Unpolarized Fresnel reflectance, including rays exiting the glass.
        vec2 c = vec2(-dot(n, dir), abs(dot(n, through)));
        vec2 d = c.yx * (outside ? mat.z : 1./mat.z);
        vec2 f = (c - d) / max(c + d, vec2(1e-7));
        float fresnel = 0.5 * dot(f,f);
        if (length(through) == 0. || xi.x < fresnel) dir = mirror;
        else {
          dir = through;
          origin = p - n * EPS;
          medium = outside ? m.base.a : density;
          if (outside) weight *= base;
        }
        if (mat.x > 0.) {
          vec3 scatter = dir + mat.x * unit(xi.yz);
          if (dot(scatter,n) * dot(dir,n) > 0.) dir = normalize(scatter);
        }
        continue;
      }
      if (${direct} && mat.y < 1.) color += weight * (1. - mat.y) * base * lighting(origin, n, false);
      if (${areas > 0}) {
        float diffuse = m.specular.a >= 0. ? (mat.x == 1. ? 1. : 1. - m.specular.a) : 1. - mat.y;
        if (diffuse > 0.) color += weight * diffuse * base * areaLight(origin, n, false);
      }
      if (bounce + 1 == bounces) break;
      if (${!metal} || m.specular.a >= 0.) {
        float spec = xi.x < m.specular.a ? 1. - mat.x : 0.;
        sampled = spec == 0.;
        weight *= mix(base, decode(m.specular.rgb), spec);
        dir = normalize(mix(normalize(n + unit(xi.yz)), mirror, spec));
      } else {
        if (mat.y > 0. && mat.x > 0.) mirror = normalize(mirror + mat.x * unit(xi.yz));
        weight *= base;
        sampled = xi.x >= mat.y;
        dir = sampled ? normalize(n + unit(xi.yz)) : mirror;
      }
    }
    return linearRGB && exposure == 0. ? min(color, vec3(1)) : color;
  }

  vec3 render(vec3 origin, vec3 dir) {
    vec3 dx = dFdx(origin), dy = dFdy(origin);
    vec3 du = dFdx(dir), dv = dFdy(dir);
    Hit hit = trace(origin, dir, 1e8, true);
    if (!${fog} && hit.id < 0) return decode(sky);
    vec4 ink = hit.id < 0 ? vec4(0) : material(hit.id).ink;
    if (${outlines} && ink.a > 0.) {
      for (int j = 0; j < 4; j++) {
        float shift = j % 2 == 0 ? ink.a : -ink.a;
        Hit edge = trace(origin + shift * (j < 2 ? dx : dy), dir + shift * (j < 2 ? du : dv), 1e8, true);
        if (edge.id != hit.id || dot(hit.normal, edge.normal) < 0.7) return decode(ink.rgb);
      }
    }
    vec3 sum = vec3(0);
    // Single scattering: integrate the visible segment, including shadow rays.
    if (${fog} && bounces == 1 && density > 0.) {
      float opacity = 1. - exp(-density * min(hit.t, length(farPoint - nearPoint)));
      for (int j = 0; j < batch && (lightCount > 0 || ${areas > 0}); j++) {
        if (${areas > 0}) lightSample = vec3(random01(), random01(), random01());
        float u = (float(j) + random01()) / float(batch);
        float t = -log(1. - opacity * u) / density;
        if (lightCount > 0) sum += lighting(origin + t * dir, vec3(0), true);
        if (${areas > 0}) sum += areaLight(origin + t * dir, vec3(0), true);
      }
      return mix(radiance(origin, dir, hit, vec3(0)), sum / float(batch), opacity);
    }
    // Randomly shifted R3 sequence for the first scatter at each pixel.
    seed -= uint(samples) * 747796405u;
    vec3 shift = vec3(random01(), random01(), random01());
    seed += uint(samples) * 747796405u;
    vec3 lightShift;
    if (${areas > 0}) lightShift = vec3(random01(), random01(), random01());
    for (int j = 0; j < batch; j++) {
      float index = samples * float(batch) + float(j);
      vec3 xi = fract(shift + index * vec3(0.81917251, 0.67104361, 0.54970048));
      // R2 disk samples, stratified across emitters.
      if (${areas > 0}) lightSample = fract(lightShift + vec3(index * vec2(0.754877666, 0.569840291), float(j) / float(batch)));
      sum += radiance(origin, dir, hit, xi);
    }
    return sum / float(batch);
  }

  void main() {
    if (display) {
      pixel = texelFetch(historyTex, ivec2(gl_FragCoord.xy), 0);
      if (exposure > 0.) {
        vec3 x = exposure * pixel.rgb;
        pixel.rgb = x / (1. + x);
      }
      if (!linearRGB) pixel = sqrt(pixel);
      return;
    }
    seed = uint(gl_FragCoord.x) + uint(resolution.x) * uint(gl_FragCoord.y) + uint(samples) * 747796405u;
    vec3 dir = normalize(farPoint - nearPoint);
    vec3 color = render(nearPoint, dir);
    if (samples > 0.) color = mix(texelFetch(historyTex, ivec2(gl_FragCoord.xy), 0).rgb, color, 1. / (samples + 1.));
    pixel = vec4(color, 1);
  }`;
  }

  // --- WebGPU ---

  // Optional WebGPU backend. Present directly while p5 handles input.
  function installWebGPU(fn, hooks) {
    hooks.postsetup = async function () {
      const r = this._renderer;
      if (this._recording || !r.mode || !navigator.gpu || !new URLSearchParams(location.search).has('gpu')) return;
      try {
        const adapter = await navigator.gpu.requestAdapter();
        if (!adapter || this._removeSignal.aborted) return;
        const device = await adapter.requestDevice();
        if (this._removeSignal.aborted) return device.destroy();
        r.disposeGPU = error => {
          if (error) console.warn('Falling back to WebGL', error);
          r.output?.getContext('webgpu')?.unconfigure();
          r.output?.remove();
          r.output = r.compute = r.disposeGPU = null;
          r.dirty = true;
          device.destroy(); // Also destroys all buffers owned by this device.
        };
        device.lost.then(info => r.disposeGPU?.(info));
        device.onuncapturederror = e => r.disposeGPU?.(e.error);
        r.compute = backend(r, device);
      } catch (error) {
        r.disposeGPU?.();
        console.warn(error);
      }
    };

    function backend(r, device) {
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
          const module = device.createShaderModule({ code: computeShader.replace('// BULK', bulk) });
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
      this._renderer?.disposeGPU?.();
    };
  }

  const computeShader = `struct Frame {
  unproject: mat4x4f,
  size: vec2f, samples: f32, batch: f32,
  bounces: f32, linearRGB: f32, defaultLight: f32, lightCount: f32,
  sky: vec3f, count: f32,
  ambient: vec3f, bulk: f32,
  falloff: vec3f, density: f32,
  lightsAt: array<vec4f, 8>,
  lightColors: array<vec4f, 8>,
  emitters: array<vec4f, 8>,
  exposure: f32,
}

struct Node {
  local: mat4x4f,
  base: vec4f, surface: vec4f, emission: vec4f, specular: vec4f, ink: vec4f,
}

@group(0) @binding(0) var<uniform> frame: Frame;
@group(0) @binding(1) var<storage, read> nodes: array<Node>;
@group(0) @binding(2) var<storage, read_write> history: array<vec4f>;
@group(0) @binding(3) var output: texture_storage_2d<rgba8unorm, write>;

override BVH = true;
override POINTS = true;
override AREAS = 0u;
override MESH = false;
override TREE_EMITS = true;
override GRAIN = false;
override FOG = false;
override DIRECT = false;
override GLASS = false;
override OUTLINES = false;
override METAL = false;
const EPS = 0.0005;
const MISS = 0xffffffffu;
struct Hit { t: f32, id: u32, normal: vec3f }

fn accept(hit: ptr<function, Hit>, id: u32, t: f32, normal: vec3f) {
  if ((t > EPS) & (t < (*hit).t)) { *hit = Hit(t, id, normal); }
}

fn triangle(hit: ptr<function, Hit>, id: u32, a: vec3f, b: vec3f, c: vec3f, dir: vec3f) {
  let p = cross(dir, c);
  let q = cross(a, b);
  let inv = 1 / dot(b, p);
  let uv = vec2f(dot(a, p), dot(dir, q)) * inv;
  if (all(uv >= vec2f(0)) & (uv.x + uv.y <= 1)) {
    accept(hit, id, dot(c, q) * inv, cross(b, c));
  }
}

fn intersect(hit: ptr<function, Hit>, id: u32, kind: u32, m: mat4x4f, origin: vec3f, dir: vec3f, inv: vec3f, primary: bool) {
  if select((m[2].w < 0), (m[2].w > 0), primary) { return; }
  if kind >= 6 && kind <= 8 {
    let k = kind - 6;
    let lo = m[0].xyz;
    let hi = m[1].xyz;
    let t = (lo[k] - origin[k]) * inv[k];
    var point = origin + t * dir;
    point[k] = lo[k];
    if (all(point >= lo) & all(point <= hi)) {
      var n = vec3f(0);
      n[k] = 1;
      accept(hit, id, t, n);
    }
    return;
  }
  if kind == 5 {
    triangle(hit, id, origin - m[0].xyz, m[1].xyz, m[2].xyz, dir);
    return;
  }
  let transform = mat3x3f(m[0].xyz, m[1].xyz, m[2].xyz);
  let o = select(transform * origin + m[3].xyz, origin - m[0].xyz, kind == 9);
  let d = select(transform * dir, dir, kind == 9);
  if kind == 0 || kind == 9 {
    let a = dot(d,d);
    let mid = -dot(o,d) / a;
    let closest = o + mid*d;
    let h2 = select(1., m[1].x, kind == 9) - dot(closest,closest);
    if h2 < 0 { return; }
    let h = sqrt(h2 / a);
    let t = select(mid + h, mid - h, mid - h > EPS);
    accept(hit, id, t, o + t*d);
    if kind == 9 { return; }
  } else if kind == 1 {
    let a = (vec3f(-1) - o) / d;
    let b = (vec3f(1) - o) / d;
    let lo = min(a,b);
    let hi = max(a,b);
    let start = max(max(lo.x,lo.y),lo.z);
    let end = min(min(hi.x,hi.y),hi.z);
    if start > end { return; }
    let t = select(end, start, start > EPS);
    let side = select(hi, lo, start > EPS);
    accept(hit, id, t, sign(o + t*d) * vec3f(side == vec3f(t)));
  } else if kind == 2 {
    let t = -o.z / d.z;
    if all(abs(o.xy + t*d.xy) <= vec2f(1)) { accept(hit, id, t, vec3f(0,0,1)); }
  } else {
    let cone = kind == 4;
    let cap = (-1 - o.y) / d.y;
    let bottom = o.xz + cap*d.xz;
    if dot(bottom,bottom) <= 1 { accept(hit, id, cap, vec3f(0,-1,0)); }
    if !cone {
      let top = (1 - o.y) / d.y;
      let p = o.xz + top*d.xz;
      if dot(p,p) <= 1 { accept(hit, id, top, vec3f(0,1,0)); }
    }
    let metric = vec3f(1, select(0., -0.25, cone), 1);
    let q = o - vec3f(0,f32(cone),0);
    let a = dot(d * metric, d);
    let b = dot(d * metric, q);
    let c = dot(q * metric, q) - f32(!cone);
    let disc = b*b - a*c;
    if disc < 0 { return; }
    let side = (vec2f(-b) + vec2f(-1,1) * sqrt(disc)) / a;
    let valid = abs(vec2f(o.y) + d.y*side) <= vec2f(1);
    if valid.x { accept(hit, id, side.x, (q + d*side.x) * metric); }
    if valid.y { accept(hit, id, side.y, (q + d*side.y) * metric); }
  }
  if (*hit).id == id { (*hit).normal = (*hit).normal * transform; }
}

fn trace(origin: vec3f, dir: vec3f, limit: f32, primary: bool, terminal: bool) -> Hit {
  var hit = Hit(limit, MISS, vec3f(0));
  let inv = 1 / dir;
  // BULK
  // At the final indirect bounce only emission matters. A nearer dark
  // surface in the tree cannot change an already dark hit.
  if terminal && !TREE_EMITS && hit.id != MISS && all(nodes[hit.id].emission.rgb == vec3f(0)) {
    return hit;
  }
  var i = u32(frame.bulk);
  while BVH && i < u32(frame.count) {
    let a = nodes[i].local[0];
    let b = nodes[i].local[1];
    if a.w < 0 {
      let t0 = (a.xyz - origin) * inv;
      let t1 = (b.xyz - origin) * inv;
      let lo = min(t0,t1);
      let hi = max(t0,t1);
      let start = max(max(lo.x,lo.y),max(lo.z,EPS));
      let end = min(min(hi.x,hi.y),min(hi.z,hit.t));
      i = select(i + 1, u32(-a.w), start > end);
    } else {
      if MESH {
        let c = nodes[i].local[2];
        if select(c.w >= 0, c.w <= 0, primary) { triangle(&hit, i, origin - a.xyz, b.xyz, c.xyz, dir); }
      } else {
        intersect(&hit, i, u32(a.w), nodes[i].local, origin, dir, inv, primary);
      }
      i++;
    }
  }
  if !terminal && hit.id != MISS { hit.normal = normalize(hit.normal); }
  return hit;
}

var<private> seed: u32;
var<private> lightSample: vec3f;
var<private> primaryLight: vec3f;
fn random01() -> f32 {
  seed = seed * 1664525u + 1013904223u;
  let x = (seed ^ (seed >> 16)) * 2246822519u;
  return f32(x ^ (x >> 13)) * (1. / 4294967296.);
}

fn unit(uv: vec2f) -> vec3f {
  let z = 2 * uv.x - 1;
  let a = 6.283185 * uv.y;
  return vec3f(sqrt(1 - z*z) * vec2f(cos(a), sin(a)), z);
}

// Sample the solid angle of the emitter. The closest hit decides visibility.
fn areaLight(p: vec3f, n: vec3f, volume: bool) -> vec3f {
  let i = min(u32(lightSample.z * f32(AREAS)), AREAS - 1u);
  let source = frame.emitters[i];
  let delta = source.xyz - p;
  let d2 = dot(delta,delta);
  let r2 = source.w * source.w;
  let axis = select(vec3f(0,0,1), normalize(delta), d2 > 0);
  let cap = select(2., 1. - sqrt(max(0., 1. - r2/d2)), d2 > r2);
  let z = 1. - cap * lightSample.x;
  let a = 6.283185 * lightSample.y;
  let u = normalize(cross(axis, select(vec3f(1,0,0), vec3f(0,0,1), abs(axis.z) < 0.9)));
  let l = z*axis + sqrt(1 - z*z)*(cos(a)*u + sin(a)*cross(axis,u));
  let cosine = select(dot(n,l), 0.25, volume);
  if cosine <= 0 { return vec3f(0); }
  let h = trace(p, l, 1e8, false, true);
  if h.id == MISS || -nodes[h.id].local[3].w != f32(i+1) { return vec3f(0); }
  return decode(nodes[h.id].emission.rgb) * (nodes[h.id].surface.w * cosine * 2 * cap * f32(AREAS) * exp(-frame.density*h.t));
}

fn lighting(p: vec3f, n: vec3f, volume: bool) -> vec3f {
  if !POINTS && frame.defaultLight != 0 {
    return vec3f(0.2 + max(0., dot(n, normalize(vec3f(-1,-1,2)))));
  }
  var light = select(frame.ambient, vec3f(0.06), POINTS && all(frame.ambient == vec3f(0)));
  if volume { light = vec3f(0); }
  for (var i = 0u; POINTS && i < u32(frame.lightCount); i++) {
    let delta = frame.lightsAt[i].xyz - p;
    let r = length(delta);
    let l = delta / r;
    var cosine = select(dot(n,l), 0.25, volume);
    if cosine <= 0 { continue; }
    let blocker = trace(p, l, r, false, true);
    if blocker.id != MISS && all(nodes[blocker.id].emission.rgb == vec3f(0)) { continue; }
    if FOG { cosine *= exp(-frame.density * r); }
    light += frame.lightColors[i].rgb * cosine / dot(frame.falloff, vec3f(1,r,r*r));
  }
  return light;
}

fn grainAt(p: vec3f) -> f32 {
  let q = bitcast<vec3u>(floor(p) + vec3f(123.5));
  var h = (q.x * 1597334677u) ^ (q.y * 3812015801u) ^ (q.z * 2798796415u);
  h = (h ^ (h >> 16)) * 2246822519u;
  return f32(h ^ (h >> 13)) / 2147483648. - 1;
}

fn decode(c: vec3f) -> vec3f {
  return select(c*c, c, frame.linearRGB != 0);
}

fn clampColor(c: vec3f) -> vec3f {
  return select(c, min(c, vec3f(1)), frame.linearRGB != 0 && frame.exposure == 0);
}

fn radiance(start: vec3f, ray: vec3f, first: Hit, path: u32, sample: vec3f, range: f32) -> vec3f {
  var origin = start;
  var dir = ray;
  var hit = first;
  var color = vec3f(0);
  var weight = vec3f(1);
  var medium = frame.density;
  var sampled = false;
  var remaining = frame.batch;
  var scale = 1.;
  var offset = vec3f(0);
  for (var bounce = 0u; bounce < u32(frame.bounces); bounce++) {
    // Trace a stratified subset of paths past the first indirect bounce.
    var keep = remaining;
    if !FOG && !GLASS && bounce > 0 && remaining > 2 {
      keep = max(2., floor(remaining * 0.5));
    }
    let last = f32(path) >= keep || bounce + 1 == u32(frame.bounces);
    let terminal = last && !FOG && !DIRECT && !GLASS && AREAS == 0;
    if bounce > 0 {
      hit = trace(origin, dir, 1e8, false, terminal);
      if AREAS > 0 { lightSample = vec3f(random01(), random01(), random01()); }
    }
    var xi = sample;
    if bounce > 0 { xi = vec3f(random01(), random01(), random01()); }
    if FOG && frame.bounces > 1 && medium > 0 {
      let distance = -log(max(1 - random01(), 1e-7)) / medium;
      if distance < min(hit.t, range) {
        origin += distance * dir;
        if POINTS { color += weight * lighting(origin, vec3f(0), true); }
        if AREAS > 0 { color += weight * areaLight(origin, vec3f(0), true); }
        sampled = true;
        dir = unit(xi.yz);
        continue;
      }
    }
    if hit.id == MISS { color += weight * decode(frame.sky); break; }
    let id = hit.id;
    var mat = nodes[id].surface;
    if AREAS == 0 || !sampled || nodes[id].local[3].w >= 0 {
      color += weight * decode(nodes[id].emission.rgb) * mat.w;
    }
    sampled = false;
    if frame.exposure == 0 && all(color >= vec3f(1)) { break; }
    if terminal { break; }
    let p = origin + dir * hit.t;
    let outside = dot(dir, hit.normal) < 0;
    let n = select(-hit.normal, hit.normal, outside);
    var base = decode(nodes[id].base.rgb);
    if GRAIN && nodes[id].emission.a > 0 {
      let g = nodes[id].emission.a * grainAt(p / nodes[id].local[1].w);
      base *= 1 + g;
      mat.x = clamp(mat.x * (1 + g), 0., 1.);
    }
    origin = p + n * EPS;
    var mirror = reflect(dir,n);
    if GLASS && mat.z > 0 {
      let through = refract(dir, n, select(mat.z, 1/mat.z, outside));
      let c = vec2f(-dot(n, dir), abs(dot(n, through)));
      let d = c.yx * select(1/mat.z, mat.z, outside);
      let f = (c - d) / max(c + d, vec2f(1e-7));
      let fresnel = 0.5 * dot(f,f);
      if all(through == vec3f(0)) || xi.x < fresnel {
        dir = mirror;
      } else {
        dir = through;
        origin = p - n * EPS;
        medium = select(frame.density, nodes[id].base.a, outside);
        if outside { weight *= base; }
      }
      if mat.x > 0 {
        let scatter = dir + mat.x * unit(xi.yz);
        if dot(scatter,n) * dot(dir,n) > 0 { dir = normalize(scatter); }
      }
      continue;
    }
    if DIRECT && mat.y < 1 {
      // All paths at a pixel share the first surface and its shadow rays in clear air.
      let reuse = !FOG && bounce == 0 && POINTS;
      var light = primaryLight;
      if !reuse || path == 0u { light = lighting(origin,n,false); }
      if reuse { primaryLight = light; }
      color += weight * (1 - mat.y) * base * light;
    }
    if AREAS > 0 {
      let prob = nodes[id].specular.a;
      let diffuse = select(1 - mat.y, select(1 - prob, 1., mat.x == 1), prob >= 0);
      if diffuse > 0 { color += weight * diffuse * base * areaLight(origin, n, false); }
    }
    if last { break; }
    if keep < remaining {
      // Compensate future lighting only, after the renderer's per-path clamp.
      let next = frame.batch / keep;
      offset += (scale - next) * clampColor(color);
      scale = next;
      remaining = keep;
    }
    let specular = nodes[id].specular;
    if !METAL || specular.a >= 0 {
      let spec = select(0., 1 - mat.x, xi.x < specular.a);
      sampled = spec == 0;
      weight *= mix(base, decode(specular.rgb), spec);
      dir = normalize(mix(normalize(n + unit(xi.yz)), mirror, spec));
    } else {
      if mat.y > 0 && mat.x > 0 { mirror = normalize(mirror + mat.x * unit(xi.yz)); }
      weight *= base;
      if xi.x < mat.y { dir = mirror; }
      else { sampled = true; dir = normalize(n + unit(xi.yz)); }
    }
  }
  return offset + scale * clampColor(color);
}

struct Ray { origin: vec3f, dir: vec3f, range: f32 }

fn camera(pixel: vec2f) -> Ray {
  let uv = ((pixel + 0.5) / frame.size * 2 - 1) * vec2f(1,-1);
  let a = frame.unproject * vec4f(uv, -1, 1);
  let b = frame.unproject * vec4f(uv, 1, 1);
  let origin = a.xyz / a.w;
  let delta = b.xyz / b.w - origin;
  return Ray(origin, normalize(delta), length(delta));
}

fn render(pixel: vec2f) -> vec3f {
  let ray = camera(pixel);
  let hit = trace(ray.origin, ray.dir, 1e8, true, false);
  if !FOG && hit.id == MISS { return decode(frame.sky); }
  if OUTLINES && hit.id != MISS && nodes[hit.id].ink.a > 0 {
    let ink = nodes[hit.id].ink;
    for (var j = 0; j < 4; j++) {
      let shift = select(-ink.a, ink.a, j % 2 == 0);
      let next = camera(pixel + select(vec2f(0,shift), vec2f(shift,0), j < 2));
      let edge = trace(next.origin, next.dir, 1e8, true, false);
      if edge.id != hit.id || dot(hit.normal, edge.normal) < 0.7 { return decode(ink.rgb); }
    }
  }
  var sum = vec3f(0);
  if FOG && frame.bounces == 1 && frame.density > 0 {
    let opacity = 1 - exp(-frame.density * min(hit.t, ray.range));
    for (var i = 0u; i < u32(frame.batch) && (POINTS || AREAS > 0); i++) {
      if AREAS > 0 { lightSample = vec3f(random01(), random01(), random01()); }
      let u = (f32(i) + random01()) / frame.batch;
      let t = -log(1 - opacity * u) / frame.density;
      if POINTS { sum += lighting(ray.origin + t * ray.dir, vec3f(0), true); }
      if AREAS > 0 { sum += areaLight(ray.origin + t * ray.dir, vec3f(0), true); }
    }
    let surface = radiance(ray.origin, ray.dir, hit, 0u, vec3f(0), ray.range);
    return mix(surface, sum / frame.batch, opacity);
  }
  // Randomly shifted R3 sequence for the first scatter at each pixel.
  seed -= u32(frame.samples) * 747796405u;
  let shift = vec3f(random01(), random01(), random01());
  seed += u32(frame.samples) * 747796405u;
  var lightShift = vec3f(0);
  if AREAS > 0 { lightShift = vec3f(random01(), random01(), random01()); }
  for (var i = 0u; i < u32(frame.batch); i++) {
    let index = frame.samples * frame.batch + f32(i);
    let xi = fract(shift + index * vec3f(0.81917251, 0.67104361, 0.54970048));
    // R2 disk samples, stratified across emitters.
    if AREAS > 0 { lightSample = fract(lightShift + vec3f(index * vec2f(0.754877666, 0.569840291), f32(i) / frame.batch)); }
    sum += radiance(ray.origin, ray.dir, hit, i, xi, ray.range);
  }
  return sum / frame.batch;
}

@compute @workgroup_size(8,8)
fn main(@builtin(global_invocation_id) pixel: vec3u) {
  let size = vec2u(frame.size);
  if any(pixel.xy >= size) { return; }
  let index = pixel.x + size.x * pixel.y;
  seed = pixel.x + size.x * (size.y - pixel.y - 1) + u32(frame.samples) * 747796405u;
  var color = render(vec2f(pixel.xy));
  if frame.samples > 0 { color = mix(history[index].rgb, color, 1 / (frame.samples + 1)); }
  history[index] = vec4f(color,1);
  if frame.exposure > 0 {
    let x = frame.exposure * color;
    color = x / (1 + x);
  }
  if frame.linearRGB == 0 { color = sqrt(color); }
  textureStore(output, pixel.xy, vec4f(color,1));
}
`;
});
