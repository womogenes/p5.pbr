// https://github.com/womogenes/fpga-raytracer/blob/main/ctrl/scenes/canonical_balls.json
let scene;

async function setup() {
  scene = await loadJSON('scenes/canonical_balls.json');
  createCanvas(1280, 720, RAYTRACE);
  pixelDensity(1);
  noStroke();
  colorMode(RGB, 1);
  linearRGB(true);
  samplesPerFrame(4);
  maxBounces(scene.max_bounces);

  orbitCamera(scene.camera, [0, 5, 0], { frame: [1280, 720], clip: [1, 1000], samples: 512 });
}

function draw() {
  background(0);
  for (const { material, sphere_center, sphere_rad } of scene.objects) {
    const m = scene.materials[material];
    push();
    translate(...sphere_center);
    fill(...m.color);
    emissiveMaterial(...m.emit_color);
    specularProbability(m.specular_prob);
    roughness(1 - m.smoothness);
    sphere(sphere_rad);
    pop();
  }
}
