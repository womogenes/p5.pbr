struct Frame {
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
  if select(m[2].w < 0, m[2].w > 0, primary) { return; }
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
    if hit.id == MISS { return offset + scale * (color + weight * decode(frame.sky)); }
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
