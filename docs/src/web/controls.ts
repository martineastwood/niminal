// Touch-first performance controls for Studio:
// - Relative multi-touch faders (`touch-action: none`, no sudden jumps on touch, simultaneous sweeps)
// - Optional 2D XY pad pairing any two `ctl`s
import { format, positionOf, valueAt, type ControlSpec, type PerformCommand } from './perform';

type SendControl = (cmd: Extract<PerformCommand, { kind: 'control' }>) => void;

type FaderRow = {
  el: HTMLElement;
  fill: HTMLElement;
  thumb: HTMLElement;
  readout: HTMLOutputElement;
  spec: ControlSpec;
  norm: number;
  held: boolean;
  moved: number;
  pointerId: number | null;
  startCoord: number;
  startNorm: number;
  queued: boolean;
};

export function createControlsSurface(options: {
  fadersHost: HTMLElement;
  emptyHost: HTMLElement;
  xyHost: HTMLElement;
  xyToggle: HTMLButtonElement;
  onControl: SendControl;
}) {
  const { fadersHost, emptyHost, xyHost, xyToggle, onControl } = options;
  const rows = new Map<string, FaderRow>();
  let specs: ControlSpec[] = [];
  let key = '';

  // ---- XY pad state
  let xyOpen = false;
  let xyX = '';
  let xyY = '';
  let xyPointer: number | null = null;
  let xyQueued = false;

  const xyHeader = document.createElement('div');
  xyHeader.className = 'st-xy-head';
  const selectX = document.createElement('select');
  selectX.setAttribute('aria-label', 'XY horizontal control');
  const selectY = document.createElement('select');
  selectY.setAttribute('aria-label', 'XY vertical control');
  const labelX = document.createElement('label');
  labelX.append('X ', selectX);
  const labelY = document.createElement('label');
  labelY.append('Y ', selectY);
  xyHeader.append(labelX, labelY);

  const xyPad = document.createElement('div');
  xyPad.className = 'st-xy-pad';
  xyPad.setAttribute('role', 'application');
  xyPad.setAttribute('aria-label', 'XY control pad');
  const xyCrossX = document.createElement('i');
  xyCrossX.className = 'st-xy-line st-xy-line-x';
  const xyCrossY = document.createElement('i');
  xyCrossY.className = 'st-xy-line st-xy-line-y';
  const xyDot = document.createElement('i');
  xyDot.className = 'st-xy-dot';
  const xyReadout = document.createElement('span');
  xyReadout.className = 'st-xy-readout';
  xyPad.append(xyCrossX, xyCrossY, xyDot, xyReadout);
  xyHost.replaceChildren(xyHeader, xyPad);

  const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

  function renderFader(row: FaderRow) {
    const pct = (row.norm * 100).toFixed(2);
    row.fill.style.setProperty('--v', `${pct}%`);
    row.thumb.style.setProperty('--v', `${pct}%`);
    row.readout.textContent = format(row.spec.range, valueAt(row.spec.range, row.norm));
    row.el.setAttribute('aria-valuenow', String(Math.round(row.norm * 100)));
  }

  function renderXY() {
    if (!xyOpen) return;
    const rx = rows.get(xyX);
    const ry = rows.get(xyY);
    if (!rx || !ry) return;
    const xPct = (rx.norm * 100).toFixed(2);
    const yPct = ((1 - ry.norm) * 100).toFixed(2);
    xyCrossX.style.left = `${xPct}%`;
    xyCrossY.style.top = `${yPct}%`;
    xyDot.style.left = `${xPct}%`;
    xyDot.style.top = `${yPct}%`;
    xyReadout.textContent = `${rx.spec.label} ${format(rx.spec.range, valueAt(rx.spec.range, rx.norm))} · ${ry.spec.label} ${format(ry.spec.range, valueAt(ry.spec.range, ry.norm))}`;
  }

  function sendRow(row: FaderRow) {
    onControl({
      kind: 'control',
      name: row.spec.name,
      value: valueAt(row.spec.range, row.norm),
      unit: row.spec.range.unit,
    });
  }

  function scheduleRow(row: FaderRow) {
    if (row.queued) return;
    row.queued = true;
    requestAnimationFrame(() => {
      row.queued = false;
      sendRow(row);
    });
  }

  function buildFader(spec: ControlSpec): FaderRow {
    const el = document.createElement('div');
    el.className = 'st-fader';
    el.tabIndex = 0;
    el.setAttribute('role', 'slider');
    el.setAttribute('aria-label', spec.label);
    el.setAttribute('aria-valuemin', '0');
    el.setAttribute('aria-valuemax', '100');

    const track = document.createElement('div');
    track.className = 'st-fader-track';
    const fill = document.createElement('i');
    fill.className = 'st-fader-fill';
    const thumb = document.createElement('i');
    thumb.className = 'st-fader-thumb';
    const meta = document.createElement('div');
    meta.className = 'st-fader-meta';
    const name = document.createElement('span');
    name.className = 'st-fader-name';
    name.textContent = spec.label;
    const readout = document.createElement('output');
    readout.className = 'st-fader-val';
    meta.append(name, readout);
    track.append(fill, thumb, meta);
    el.append(track);

    const row: FaderRow = {
      el,
      fill,
      thumb,
      readout,
      spec,
      norm: positionOf(spec.range, spec.value),
      held: false,
      moved: 0,
      pointerId: null,
      startCoord: 0,
      startNorm: 0,
      queued: false,
    };

    const isVertical = () => el.getBoundingClientRect().height > el.getBoundingClientRect().width * 1.15;

    el.addEventListener('pointerdown', (e) => {
      if (row.pointerId !== null) return;
      e.preventDefault();
      row.pointerId = e.pointerId;
      row.held = true;
      row.startNorm = row.norm;
      row.startCoord = isVertical() ? e.clientY : e.clientX;
      el.setAttribute('data-active', '');
      try { el.setPointerCapture(e.pointerId); } catch {}
    });

    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== row.pointerId) return;
      e.preventDefault();
      const rect = track.getBoundingClientRect();
      const vertical = rect.height > rect.width * 1.15;
      const span = Math.max(40, vertical ? rect.height : rect.width);
      // relative response: touching anywhere preserves current value; dragging moves smoothly 1:1
      const delta = vertical ? (row.startCoord - e.clientY) / span : (e.clientX - row.startCoord) / span;
      row.norm = clamp01(row.startNorm + delta);
      row.moved = performance.now();
      renderFader(row);
      if (row.spec.name === xyX || row.spec.name === xyY) renderXY();
      scheduleRow(row);
    });

    const release = (e: PointerEvent) => {
      if (e.pointerId !== row.pointerId) return;
      row.pointerId = null;
      row.held = false;
      el.removeAttribute('data-active');
      try { el.releasePointerCapture(e.pointerId); } catch {}
    };
    el.addEventListener('pointerup', release);
    el.addEventListener('pointercancel', release);

    el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.01 : 0.05;
      if (e.key === 'ArrowUp' || e.key === 'ArrowRight') row.norm = clamp01(row.norm + step);
      else if (e.key === 'ArrowDown' || e.key === 'ArrowLeft') row.norm = clamp01(row.norm - step);
      else return;
      e.preventDefault();
      row.moved = performance.now();
      renderFader(row);
      if (row.spec.name === xyX || row.spec.name === xyY) renderXY();
      sendRow(row);
    });

    renderFader(row);
    return row;
  }

  function moveXYFromEvent(e: PointerEvent) {
    const rx = rows.get(xyX);
    const ry = rows.get(xyY);
    if (!rx || !ry) return;
    const rect = xyPad.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    rx.norm = clamp01((e.clientX - rect.left) / rect.width);
    ry.norm = clamp01(1 - (e.clientY - rect.top) / rect.height);
    const now = performance.now();
    rx.moved = now;
    ry.moved = now;
    renderFader(rx);
    renderFader(ry);
    renderXY();
    if (!xyQueued) {
      xyQueued = true;
      requestAnimationFrame(() => {
        xyQueued = false;
        sendRow(rx);
        if (ry !== rx) sendRow(ry);
      });
    }
  }

  xyPad.addEventListener('pointerdown', (e) => {
    if (xyPointer !== null) return;
    e.preventDefault();
    xyPointer = e.pointerId;
    xyPad.setAttribute('data-active', '');
    try { xyPad.setPointerCapture(e.pointerId); } catch {}
    const rx = rows.get(xyX);
    const ry = rows.get(xyY);
    if (rx) rx.held = true;
    if (ry) ry.held = true;
    moveXYFromEvent(e);
  });
  xyPad.addEventListener('pointermove', (e) => {
    if (e.pointerId !== xyPointer) return;
    e.preventDefault();
    moveXYFromEvent(e);
  });
  const releaseXY = (e: PointerEvent) => {
    if (e.pointerId !== xyPointer) return;
    xyPointer = null;
    xyPad.removeAttribute('data-active');
    const rx = rows.get(xyX);
    const ry = rows.get(xyY);
    if (rx) rx.held = false;
    if (ry) ry.held = false;
    try { xyPad.releasePointerCapture(e.pointerId); } catch {}
  };
  xyPad.addEventListener('pointerup', releaseXY);
  xyPad.addEventListener('pointercancel', releaseXY);

  function syncXYVisibility() {
    const canXY = specs.length >= 2;
    xyToggle.hidden = !canXY;
    if (!canXY) xyOpen = false;
    xyToggle.setAttribute('aria-pressed', String(xyOpen));
    xyToggle.toggleAttribute('data-on', xyOpen);
    xyHost.hidden = !xyOpen || !canXY;
    if (xyOpen && canXY) renderXY();
  }

  xyToggle.addEventListener('click', () => {
    xyOpen = !xyOpen;
    syncXYVisibility();
  });

  selectX.addEventListener('change', () => { xyX = selectX.value; renderXY(); });
  selectY.addEventListener('change', () => { xyY = selectY.value; renderXY(); });

  function syncXYSelects() {
    const fillSelect = (sel: HTMLSelectElement, current: string) => {
      sel.replaceChildren(
        ...specs.map((s) => Object.assign(document.createElement('option'), { value: s.name, textContent: s.label })),
      );
      sel.value = current;
    };
    if (!specs.some((s) => s.name === xyX)) xyX = specs[0]?.name ?? '';
    if (!specs.some((s) => s.name === xyY) || (specs.length > 1 && xyY === xyX)) {
      xyY = specs.find((s) => s.name !== xyX)?.name ?? specs[0]?.name ?? '';
    }
    fillSelect(selectX, xyX);
    fillSelect(selectY, xyY);
    syncXYVisibility();
  }

  return {
    update(controls: ControlSpec[]) {
      specs = controls;
      const nextKey = controls.map((c) => `${c.name}:${c.range.min}:${c.range.max}:${c.range.unit}`).join('|');
      if (nextKey !== key) {
        key = nextKey;
        fadersHost.replaceChildren();
        rows.clear();
        for (const spec of controls) {
          const row = buildFader(spec);
          fadersHost.append(row.el);
          rows.set(spec.name, row);
        }
        emptyHost.hidden = controls.length > 0;
        syncXYSelects();
      }
      const now = performance.now();
      for (const spec of controls) {
        const row = rows.get(spec.name);
        if (!row) continue;
        row.spec = spec;
        if (row.held || now - row.moved < 700) continue;
        row.norm = positionOf(spec.range, spec.value);
        renderFader(row);
      }
      if (xyOpen) renderXY();
    },
  };
}
