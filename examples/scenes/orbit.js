const loopSeconds = 120;
const fps = 60;
const frames = Math.round(loopSeconds * fps);
let t;
const sunRadius = 200;
const eye = [0, -150, 0];

// [distance in meters, revolutions per cycle, phase in turns, eccentricity]
// Integer revolutions repeat the same safe crossings every cycle.
const planets = [
  [[8593, 21, 0.601], 254, '#84cd60', [[900, 51, 0.65], 80, '#a3a5ab']],
  [
    [11691, 13, 0.166],
    272,
    '#597aff',
    [[1000, 46, 0.09], 97, '#ff4808', null, 0.5],
  ],
  [[16458, 8, 0.753], 959, '#31d1a1', [[1700, 35, 0.45], 73, '#7086ae']],
  [[20000, 6, 0.405], 651, '#9de2ff'],
];

const twins = {
  orbit: [5000, 48, 0.971],
  separation: 500,
  size: 1.2,
  revolutions: 96,
  phase: 0.05,
  bodies: [
    [169, '#ffc365'],
    [170, '#e35d34'],
  ],
};

// Perihelion 2,500 m, aphelion 24,000 m.
const interloper = [[13250, 11, 0.41, 43 / 53], 83, '#a6faff'];

function setup() {
  frameRate(fps);
  createCanvas(600, 600, WEBGL);
  samplesPerFrame(16);
  toneMap(100);
  noStroke();
  ortho();
  camera(...eye, 0, 0, 0, 0, 0, 1);
  orbitCamera();

  // saveMP4('outer-wilds-raytrace', loopSeconds);
}

function angle(revolutions, phase) {
  return TWO_PI * (t * revolutions + phase);
}

function orbit([distance, revolutions, phase, e = 0]) {
  const mean = angle(revolutions, phase);
  let a = mean;
  // Kepler's equation places the sun at one focus.
  if (e) {
    for (let i = 0; i < 6; i++) a -= (a - e * sin(a) - mean) / (1 - e * cos(a));
  }
  translate(distance * (cos(a) - e), 0, distance * sqrt(1 - e * e) * sin(a));
}

function body(radius, color, size = 1.5) {
  fill(color);
  sphere(radius * size);
}

function planet([path, radius, color, moon, glow]) {
  push();
  orbit(path);
  if (glow) {
    emissiveMaterial(color);
    emissiveStrength(glow);
  }
  body(radius, color);
  if (moon) planet(moon);
  pop();
}

function draw() {
  t = ((frameCount - 1) % frames) / frames;
  background(0);
  scale(width / 50000);
  // fog(0.0005);

  push();
  translate(0, 100, 0); // Top at y = 0, through every sphere's center.
  fill(renderMode() === WEBGL ? 0 : 90);
  cylinder(50000, 200);
  pop();

  push();
  fill(0);
  emissiveMaterial(255, 195, 89);
  emissiveStrength(1000);
  sphere(sunRadius);
  pop();

  rotateY(-PI / 6); // Keep the Interloper clear of the sun in the tilted view.
  for (const p of planets) planet(p);
  planet(interloper);

  push();
  orbit(twins.orbit);
  rotateY(-angle(twins.revolutions, twins.phase));
  translate(-twins.separation / 2, 0, 0);
  body(...twins.bodies[0], twins.size);
  translate(twins.separation, 0, 0);
  body(...twins.bodies[1], twins.size);
  pop();
}

function keyPressed() {
  if (key === '1') renderMode(WEBGL);
  if (key === '2') renderMode(RAYTRACE);
}
