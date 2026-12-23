// Install once in setup. With no view, orbit the current p5 camera.
export function installCamera(fn, hooks) {
  fn.orbitCamera = function (view, target = [0, 0, 0], { frame, clip, samples } = {}) {
    const r = this._renderer;
    const cam = view ? this.createCamera() : r.states.curCamera;
    if (view) {
      const { origin, forward, up, right } = view;
      cam.camera(...origin, ...target, ...up);
      frame ??= [this.width, this.height];
      clip ??= [cam.cameraNear, cam.cameraFar];
      const aspect = this.width / this.height;
      const h = Math.max(frame[1] * Math.hypot(...up), frame[0] * Math.hypot(...right) / aspect)
        * clip[0] / (2 * Math.hypot(...forward));
      cam.frustum(-h * aspect, h * aspect, h, -h, ...clip);
      this.setCamera(cam);
    }

    const batch = r.batch;
    let previous;
    this._orbitFrame = () => {
      this.orbitControl(1, view ? -1 : 1);
      if (r.mode !== fn.RAYTRACE) return;
      const matrix = cam.cameraMatrix.mat4;
      const moving = previous && matrix.some((x, i) => x !== previous[i]);
      previous = matrix.slice();
      this.samplesPerFrame(moving ? 1 : batch);
      // r.samples counts prior batches in the last completed frame.
      if (samples && !moving && r.samples && (r.samples + 2) * batch >= samples &&
          !this.mouseIsPressed && !this.touches.length) this.noLoop();
    };
    const resume = () => requestAnimationFrame(() => {
      if (!this._recording) this.loop();
    });
    for (const event of ['pointerdown', 'wheel', 'touchstart'])
      this.canvas.addEventListener(event, resume, { passive: true, signal: this._removeSignal });
    return cam;
  };

  hooks.predraw = function () {
    if (!this._recording) this._orbitFrame?.();
  };
}
