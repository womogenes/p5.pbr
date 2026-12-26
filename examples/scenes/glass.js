let cam;

function setup() {
  createCanvas(960, 640, RAYTRACE);
  pixelDensity(1);
  noStroke();
  samplesPerFrame(4);
  maxBounces(12);
  camera(0, 0, 650, 0, -10, 0, 0, 1, 0);
  perspective(radians(38), width / height, 5, 2000);
  cam = orbitCamera(null, null, { samples: 768 });
}

function panel(x, y, z, w, h, d, color, visible) {
  push();
  cameraVisible(visible);
  translate(x, y, z);
  fill(color);
  box(w, h, d);
  pop();
}

function ball(x, z, radius, tint, index, frost = 0) {
  push();
  translate(x, 125 - radius, z);
  fill(tint);
  glass(index);
  roughness(frost);
  sphere(radius);
  pop();
}

function draw() {
  background(0);
  ambientLight(26);

  push();
  // grain(0.16, 1.5);
  panel(-245, -20, 0, 10, 290, 540, '#c64132', cam.eyeX > -240);
  panel(245, -20, 0, 10, 290, 540, '#269477', cam.eyeX < 240);
  panel(0, -20, -275, 480, 290, 10, 128, cam.eyeZ > -270);
  panel(0, -170, 0, 480, 10, 540, 195, cam.eyeY > -165);
  metallic(0.38);
  roughness(0.08);
  panel(0, 130, 0, 480, 10, 540, 165, cam.eyeY < 125);
  pop();

  push();
  emissiveMaterial(255);
  emissiveStrength(5);
  panel(0, -163, -65, 215, 3, 140, 255, cam.eyeY > -165);

  // A straight line across the back makes the refraction easy to see.
  emissiveStrength(1.5);
  panel(0, 50, -268, 480, 8, 2, 255, cam.eyeZ > -270);
  pop();

  ball(-161, 94, 55, '#ffb551', 1.33);
  ball(-10, -30, 108, 255, 1.52);
  ball(155, 65, 70, '#bdeaff', 1.7, 0.2);
}
