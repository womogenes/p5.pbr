function setup() {
  createCanvas(600, 600, RAYTRACE);
  samplesPerFrame(16);
  noStroke();

  camera(0, -100, 0, 0, 0, 0, 1, 0, 0);
  perspective(PI / 3, width / height, 0.01, 1000);
  orbitCamera(null, null, { samples: 512 });
}

function draw() {
  background(0);
  ambientLight(0);

  push();
  emissiveMaterial(0);
  translate(0, 5.5, 0);
  fill(180);
  box(100, 1, 100);
  pop();

  emissiveMaterial(255);
  box(10);
}
