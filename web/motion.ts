export class ShakeDetector {
  private axis = -1;
  private previous = 0;
  private lastAt = 0;
  private axisPeak = 0;
  private active = false;
  constructor(private threshold: number, private minInterval: number, private action: () => void) {}
  private handler = (event: DeviceMotionEvent) => {
    if (!this.active) return;
    const vector = event.acceleration;
    if (!vector) return;
    const values = [vector.x ?? 0, vector.y ?? 0, vector.z ?? 0];
    const peak = Math.max(...values.map(Math.abs));
    if (peak < this.threshold) return;
    const axis = values.findIndex(x => Math.abs(x) === peak);
    // A count requires two opposite excursions along the same dominant axis.
    if (this.axis !== axis || peak > this.axisPeak * 2) {
      this.axis = axis; this.previous = Math.sign(values[axis]); this.axisPeak = peak; return;
    }
    const sign = Math.sign(values[axis]), at = performance.now();
    if (sign !== this.previous && at - this.lastAt >= this.minInterval) {
      this.lastAt = at;
      if (this.previous === -1 && sign === 1) this.action();
      this.previous = sign; this.axisPeak = peak;
    }
  };
  async enable() {
    if (!window.isSecureContext) throw new Error('真实体感需要 HTTPS，或本机 localhost 安全环境');
    const ctor = window.DeviceMotionEvent as typeof DeviceMotionEvent & { requestPermission?: () => Promise<string> };
    if (!ctor) throw new Error('当前浏览器不支持体感，请使用点击体验或更换设备');
    if (ctor.requestPermission && await ctor.requestPermission() !== 'granted') throw new Error('未获得体感权限，可参加点击体验');
    this.active = true;
    window.addEventListener('devicemotion', this.handler);
  }
  stop() { this.active = false; window.removeEventListener('devicemotion', this.handler); }
}
