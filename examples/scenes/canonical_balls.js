// https://github.com/womogenes/fpga-raytracer/blob/main/ctrl/scenes/canonical_balls.json

function setup() {
  createCanvas(1280, 720, RAYTRACE);
  pixelDensity(1);
  noStroke();
  colorMode(RGB, 1);
  linearRGB(true);
  // Match the original tracer: collect emission on path hits, not weighted light samples.
  sampleEmitter(false);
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

const scene = {
  "max_bounces": 3,
  "camera": {
    "origin": [0, 0, 0],
    "forward": [0, 1280, 0],
    "up": [0, 0, 2],
    "right": [2, 0, 0],
    "pitch": 0,
    "yaw": 0
  },
  "materials": {
    "ground": {
      "color": [0.85, 0.8, 1.0],
      "emit_color": [0.1, 0.1, 0.1],
      "smoothness": 1.0,
      "specular_prob": 0.0
    },
    "light": {
      "color": [1, 1, 1],
      "emit_color": [1, 1, 1],
      "smoothness": 1.0,
      "specular_prob": 0.0
    },
    "red": {
      "color": [1, 0.3, 0.3],
      "emit_color": [0.1, 0.1, 0.1],
      "smoothness": 1.0,
      "specular_prob": 0.0
    },
    "green": {
      "color": [0.3, 1, 0.3],
      "emit_color": [0.1, 0.1, 0.1],
      "smoothness": 1.0,
      "specular_prob": 0.0
    },
    "blue": {
      "color": [0.3, 0.3, 1],
      "emit_color": [0.1, 0.1, 0.1],
      "smoothness": 1.0,
      "specular_prob": 0.0
    },
    "black": {
      "color": [0, 0, 0],
      "smoothness": 1.0,
      "specular_prob": 0.0
    }
  },
  "objects": [
    {
      "obj_type": 0,
      "sphere_center": [0, 5, -200],
      "sphere_rad": 199,
      "material": "ground"
    },
    {
      "obj_type": 0,
      "sphere_center": [0, 0, 500],
      "sphere_rad": 450,
      "material": "light"
    },
    {
      "obj_type": 0,
      "sphere_center": [-2, 7, 1],
      "sphere_rad": 2,
      "material": "red"
    },
    {
      "obj_type": 0,
      "sphere_center": [0, 5, 0],
      "sphere_rad": 1,
      "material": "green"
    },
    {
      "obj_type": 0,
      "sphere_center": [1, 4, -0.5],
      "sphere_rad": 0.5,
      "material": "blue"
    }
  ]
};
