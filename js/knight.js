// https://github.com/womogenes/fpga-raytracer/blob/main/ctrl/scenes/knight.json
let scene, cam;
const center = [0.19, -0.74, -2.02]; // Bounds midpoint of the spheres and chess pieces

async function setup() {
  scene = await loadJSON('scenes/knight.json');
  createCanvas(600, 600, RAYTRACE);
  pixelDensity(1);
  noStroke();
  colorMode(RGB, 1);
  linearRGB(true);
  maxBounces(scene.max_bounces);

  samplesPerFrame(8);
  cam = orbitCamera(scene.camera, center, {
    frame: [500, 100],
    clip: [1, 200],
    samples: 256,
  });
}

function draw() {
  background(0);

  // Look through the near wall while keeping it in the light paths.
  const { eyeX: x, eyeY: y, eyeZ: z } = cam;
  const hidden = {
    'Material.060': y < -42,
    'Material.056': y > 20,
    'Material.054': x > 12,
    'Material.001': x < -12,
    'Material.050': z < -6,
    'Material.055': z > 6,
    'lambert2SG.002': z > 5.79,
    'Material.053': z > 100,
  };

  let previous;
  for (const obj of scene.objects) {
    const m = scene.materials[obj.material];
    if (m !== previous) {
      fill(...m.color);
      emissiveMaterial(...m.emit_color);
      specularMaterial(...m.spec_color);
      specularProbability(m.specular_prob);
      roughness(1 - m.smoothness);
      cameraVisible(!hidden[obj.material]);
      previous = m;
    }
    if (obj.trig) {
      const [a, u, v] = obj.trig;
      triangle3D(
        a,
        u.map((x, i) => x + a[i]),
        v.map((x, i) => x + a[i]),
      );
    } else {
      push();
      translate(...obj.sphere_center);
      sphere(obj.sphere_rad);
      pop();
    }
  }
}
