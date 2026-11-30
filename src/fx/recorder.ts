/**
 * Records a vertical 9:16 clip (camera + 3D + overlay) ready for Reels / TikTok / Shorts.
 * Composites the layers every frame onto one canvas and uses MediaRecorder. Saved locally.
 */
export class Recorder {
  private canvas = document.createElement('canvas');
  private ctx = this.canvas.getContext('2d')!;
  private rec?: MediaRecorder;
  private chunks: Blob[] = [];
  recording = false;
  startedAt = 0;

  constructor() { this.canvas.width = 720; this.canvas.height = 1280; }

  start(audio?: MediaStream) {
    const stream = this.canvas.captureStream(30);
    audio?.getAudioTracks().forEach((t) => stream.addTrack(t));
    const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm', 'video/mp4'];
    const mimeType = types.find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
    this.rec = new MediaRecorder(stream, mimeType ? { mimeType, videoBitsPerSecond: 6_000_000 } : undefined);
    this.chunks = [];
    this.rec.ondataavailable = (e) => { if (e.data.size) this.chunks.push(e.data); };
    this.rec.start(250);
    this.recording = true;
    this.startedAt = performance.now();
  }

  stop(): Promise<Blob> {
    return new Promise((res) => {
      if (!this.rec) return res(new Blob());
      this.rec.onstop = () => res(new Blob(this.chunks, { type: this.rec?.mimeType || 'video/webm' }));
      this.rec.stop();
      this.recording = false;
    });
  }

  /** Draw one composited frame from full-screen layers (the GL layer already holds the camera). */
  capture(layers: HTMLCanvasElement[], screenW: number, screenH: number) {
    if (!this.recording) return;
    const W = this.canvas.width, H = this.canvas.height, g = this.ctx;
    // crop window: the centred 9:16 slice of the screen
    const cropW = Math.min(screenW, (screenH * 9) / 16), cropH = Math.min(screenH, (cropW * 16) / 9);
    const cx = (screenW - cropW) / 2, cy = (screenH - cropH) / 2;
    const s = W / cropW;
    g.save();
    g.fillStyle = '#fffaf0'; g.fillRect(0, 0, W, H);
    g.setTransform(s, 0, 0, s, -cx * s, -cy * s);
    for (const l of layers) g.drawImage(l, 0, 0, screenW, screenH);
    g.restore();
    // watermark
    g.font = '600 26px Inter, "Segoe UI", system-ui, sans-serif';
    g.fillStyle = 'rgba(10,10,10,0.55)';
    g.fillText('puffkin', 28, H - 32);
  }
}
