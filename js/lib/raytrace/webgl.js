export const vertex = `#version 300 es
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

export function fragment(layout, {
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
      if (hit.id < 0) return color + weight * decode(sky);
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
