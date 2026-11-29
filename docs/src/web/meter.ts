// Stereo output meter with Stage's dB scaling, smooth falloff, peak-hold tick, and tap-to-clear clip indicator.

const FLOOR = -60;
const FALL = 0.9;
const HOLD = 1.2;

export function fraction(peak: number) {
  if (!(peak > 0)) return 0;
  return Math.min(1, Math.max(0, (20 * Math.log10(peak) - FLOOR) / -FLOOR));
}

export class MeterBar {
  readonly element: HTMLElement;
  level = 0;
  hold = 0;
  clipped = false;
  private heldFor = 0;
  private fill: HTMLElement;
  private tick: HTMLElement;
  private drawn = '';

  constructor() {
    this.element = document.createElement('div');
    this.element.className = 'st-meter-bar';
    this.fill = document.createElement('i');
    this.fill.className = 'st-meter-fill';
    this.tick = document.createElement('i');
    this.tick.className = 'st-meter-hold';
    this.element.append(this.fill, this.tick);
  }

  push(peak: number) {
    const f = fraction(peak);
    this.level = Math.max(this.level, f);
    if (f >= this.hold) {
      this.hold = f;
      this.heldFor = 0;
    }
    if (peak >= 1) this.clipped = true;
  }

  step(seconds: number) {
    this.level = Math.max(0, this.level - FALL * seconds);
    this.heldFor += seconds;
    if (this.heldFor > HOLD) this.hold = Math.max(this.level, this.hold - FALL * seconds);
  }

  reset() {
    this.clipped = false;
    this.hold = this.level;
  }

  clear() {
    this.level = 0;
    this.hold = 0;
    this.clipped = false;
    this.heldFor = 0;
    this.draw();
  }

  draw() {
    const state = `${this.level.toFixed(3)}|${this.hold.toFixed(3)}|${this.clipped}`;
    if (state === this.drawn) return;
    this.drawn = state;
    this.fill.style.transform = `scaleX(${this.level.toFixed(3)})`;
    this.tick.style.left = `${(this.hold * 100).toFixed(1)}%`;
    this.tick.style.opacity = this.hold > 0.01 ? '1' : '0';
    this.element.classList.toggle('hot', this.level > 0.92);
    this.element.classList.toggle('clipped', this.clipped);
  }
}

export function createStereoMeter(host: HTMLElement) {
  const bars = [new MeterBar(), new MeterBar()];
  host.replaceChildren(...bars.map((b) => b.element));
  host.addEventListener('click', () => {
    for (const b of bars) b.reset();
  });
  let last = performance.now();

  return {
    push(peaks: [number, number]) {
      bars[0].push(peaks[0]);
      bars[1].push(peaks[1]);
    },
    frame(now: number) {
      const dt = Math.min(0.25, Math.max(0, (now - last) / 1000));
      last = now;
      for (const b of bars) {
        b.step(dt);
        b.draw();
      }
    },
    clear() {
      for (const b of bars) b.clear();
    },
  };
}
