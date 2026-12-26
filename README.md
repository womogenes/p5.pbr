[warning: vibe-slopped repo]

# p5.pbr

This is a small p5.js addon to do physically based rendering for 3D scenes. The goal is for you to be able to do something like this:

```js
function setup() {
  createCanvas(1280, 1280, RAYTRACE);
  pixelDensity(1);
  noStroke();

  samplesPerFrame(16);

  camera(0, -500, 2e3, 0, 0, 0, 0, 1, 0);
  perspective(radians(40), width / height, 1, 1e4);
}

function draw() {
  background(32);
  ambientLight(22);

  const t = frameCount * 0.01 * TWO_PI;
  rotateY(t * 0.5);

  push();
  translate(0, -5550, 0);
  emissiveMaterial(255);
  emissionStrength(1.25);
  cylinder(11000, 10);
  pop();

  push();
  translate(0, 170, 0);
  fill(202);
  metallic(0.12);
  cylinder(5000, 10);
  pop();

  push();
  translate(-330, 0, 0);
  fill(255, 147, 137);
  metallic(1);
  roughness(0.22);
  sphere(165);
  pop();

  push();
  metallic(1);
  sphere(165);
  pop();

  push();
  translate(330, 0, 0);
  fill(102, 108, 219);
  sphere(165);
  pop();

  noLoop();
}
```

And it will render:

![](gallery/spheres.png)

## Usage

Load `lib/p5.pbr.js` after `p5[.min].js`:

```html
<script src="https://cdn.jsdelivr.net/npm/p5@2.4.0/lib/p5.min.js"></script>
<script src="lib/p5.pbr.js"></script>
<script src="sketch.js"></script>
```

The addon uses WebGL by default. Add `?gpu` to the page URL to try WebGPU (more customization to come)

We also have an optional `lib/p5.mp4.js` for recording animations. If you'd like to use it, include

```html
<script src="lib/p5.mp4.js">
```

and this line at the end of your `setup()` function:

```js
saveMP4('<filename>', <duration_sec>);
```

Animations are by default 60 FPS.

[to explain: camera stuff. orbitcam renders 1 frame while camera moves.]

### API

Materials are set with commands akin to `fill` and `stroke`.

```js
fill(r, g, b); // ------------- base color / albedo
metallic(s); // --------------- probability of specular reflection
roughness(s); // -------------- if diffuse, lerp amt from specular to diffuse
grain(amt, size); // ---------- "procedural surface variation"
glass(ior, density); // ------- refraction index + internal cloudiness
specularMaterial(r, g, b); // - color of specular reflection
emissiveMaterial(r, g, b); // - emissive color
emissionStrength(n); // ------- multiplier to above
```
