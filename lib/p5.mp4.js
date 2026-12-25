p5.registerAddon((p5, fn) => {
  // Serialized into a dedicated worker; keep its dependencies inside the function.
  async function encode() {
    try {
      importScripts('https://cdn.jsdelivr.net/npm/h264-mp4-encoder@1.0.12/embuild/dist/h264-mp4-encoder.web.js');
      const encoder = await HME.createH264MP4Encoder();
      self.onmessage = ({ data }) => {
        if (data === null) {
          encoder.finalize();
          const file = encoder.FS.readFile(encoder.outputFilename);
          encoder.delete();
          self.postMessage(file, [file.buffer]);
          return;
        }
        if (data instanceof Uint8ClampedArray) {
          encoder.addFrameRgba(data);
        } else {
          Object.assign(encoder, data, { speed: 10, quantizationParameter: 18 });
          encoder.initialize();
        }
        self.postMessage(null);
      };
      self.postMessage(null);
    } catch (error) {
      self.postMessage({ error: String(error) });
    }
  }

  function createEncoderWorker() {
    const script = new Blob([`(${encode})();`], { type: 'text/javascript' });
    const url = URL.createObjectURL(script);
    try {
      return new Worker(url);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  fn.saveMP4 = async function (name, seconds) {
    if (this._recording) return;
    const fps = this.getTargetFrameRate();
    const frames = Math.round(seconds * fps);
    const { width, height } = this;
    if (width % 2 || height % 2)
      throw Error('MP4 requires even canvas dimensions');
    const worker = createEncoderWorker();
    const progress = this.createP()
      .position(8, 0)
      .style('color', 'white')
      .style('background', '#000a');
    const ctx = new OffscreenCanvas(width, height).getContext('2d', {
      willReadFrequently: true,
    });
    const receive = () =>
      new Promise((resolve, reject) => {
        worker.onmessage = ({ data }) =>
          data?.error ? reject(Error(data.error)) : resolve(data);
        worker.onerror = reject;
      });

    const wasLooping = this.isLooping();
    const previousFrame = this.frameCount;
    this._recording = true;
    this.noLoop();
    try {
      await receive();
      worker.postMessage({ width, height, frameRate: fps });
      let ready = receive();
      this.frameCount = 0;
      for (let i = 1; i <= frames; i++) {
        await this.redraw();
        const output = this._renderer.output;
        ctx.drawImage(
          output && !output.hidden ? output : this.canvas,
          0,
          0,
          width,
          height,
        );
        const { data } = ctx.getImageData(0, 0, width, height);
        // Render the next frame while the worker encodes this one.
        await ready;
        worker.postMessage(data, [data.buffer]);
        ready = receive();
        progress.html(`Rendered ${i} / ${frames}`);
      }
      await ready;
      worker.postMessage(null);
      this.downloadFile(
        new Blob([await receive()], { type: 'video/mp4' }),
        name,
        'mp4',
      );
    } finally {
      worker.terminate();
      progress.remove();
      this.frameCount = previousFrame;
      this._recording = false;
      if (wasLooping) this.loop();
    }
  };
});
