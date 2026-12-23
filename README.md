[warning: vibe-slopped repo]

# p5.js raytracing

I've been wanting to make a small p5.js addon that renders 3d scenes with raytracing (pathtracing). The goal is you can do something like this:

```js
function setup() {
  createCanvas(1280, 1280, RAYTRACE);
  pixelDensity(1);
  noStroke();

  // noSmooth();
  samplesPerFrame(16);

  camera(0, -500, 2e3, 0, 0, 0, 0, 1, 0);
  perspective(radians(40), width / height, 1, 1e4);

  // saveMP4('spheres', (5 * 2) / 3);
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

This is my attempt at vibe-coding something like this in an evening. Hopefully I will clean it up later and make it look nice.
