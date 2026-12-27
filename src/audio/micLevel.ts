/** Input level meter for the waveform (the speech engine doesn't expose audio levels). */
export class MicLevel {
  level = 0;
  /** Adaptive background-noise level; "voice" is anything clearly above it. */
  private floor = 0.03;
  private voiceAt = 0;
  private ctx: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private raf = 0;

  async start() {
    if (this.stream) return;
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      return; // level bars are cosmetic
    }
    this.ctx ??= new AudioContext();
    if (this.ctx.state === "suspended") await this.ctx.resume();
    const analyser = this.ctx.createAnalyser();
    analyser.fftSize = 512;
    this.ctx.createMediaStreamSource(this.stream).connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    this.voiceAt = performance.now();
    const tick = () => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      this.level = Math.min(1, Math.sqrt(sum / buf.length) * 6);
      // Noise floor falls fast and rises slowly, so speech doesn't raise it.
      this.floor = this.level < this.floor ? this.level : this.floor + (this.level - this.floor) * 0.002;
      if (this.level > Math.max(0.1, this.floor * 2.5)) this.voiceAt = performance.now();
      this.raf = requestAnimationFrame(tick);
    };
    tick();
  }

  /** Milliseconds since the mic last heard voice, or null when the meter isn't running (permission denied, not started). */
  silentFor(now = performance.now()): number | null {
    return this.stream ? now - this.voiceAt : null;
  }

  stop() {
    cancelAnimationFrame(this.raf);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.level = 0;
  }
}
