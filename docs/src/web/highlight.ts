// Dynamic live highlighting for Studio, modeled on Stage's highlight.ts:
// - Glowing notes in patterns as they play (synced to what is heard at the speakers)
// - Glowing instrument names when they sound, and control names when sliders move
// - Coloured left bars beside playing `clip` and `scene` header lines
import { ChangeSet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView } from '@codemirror/view';
import type { Status } from './engine';
import { sceneStates } from './perform';

const STEPS = 6;
const TRAIL_SECONDS = 0.28;
export const CLIP_COLOURS = ['#e9b66e', '#8cbce7', '#c6a1e8', '#a5c98d', '#e08b8b', '#74c7c3'];
const CONTROL_COLOUR = '#e6e1d3';
const REMEMBERED = 64;

type Evaluated = { id: number; base: number; text: string };
type Drift = { base: number; unit: (byte: number) => number; length: number; changes: ChangeSet };

const evaluated = StateEffect.define<Evaluated>();
const setHits = StateEffect.define<DecorationSet>();
const setHeaders = StateEffect.define<DecorationSet>();

function unitMap(text: string): (byte: number) => number {
  const bytes = new TextEncoder().encode(text);
  if (bytes.length === text.length) return (byte) => byte;
  const map = new Uint32Array(bytes.length + 1);
  let byte = 0;
  let unit = 0;
  const encoder = new TextEncoder();
  for (const ch of text) {
    const n = encoder.encode(ch).length;
    for (let i = 0; i < n; i++) map[byte + i] = unit;
    byte += n;
    unit += ch.length;
  }
  map[byte] = unit;
  return (b) => map[Math.min(b, bytes.length)];
}

const driftField = StateField.define<Map<number, Drift>>({
  create: () => new Map(),
  update(value, tr) {
    let next = value;
    if (tr.docChanged && value.size) {
      next = new Map();
      for (const [id, entry] of value) next.set(id, { ...entry, changes: entry.changes.compose(tr.changes) });
    }
    for (const effect of tr.effects) {
      if (!effect.is(evaluated)) continue;
      if (next === value) next = new Map(value);
      const { id, base, text } = effect.value;
      next.set(id, {
        base,
        unit: unitMap(text),
        length: new TextEncoder().encode(text).length,
        changes: ChangeSet.empty(tr.state.doc.length),
      });
      for (const old of next.keys()) {
        if (next.size > REMEMBERED) next.delete(old);
        else break;
      }
    }
    return next;
  },
});

function decoField(effectType: typeof setHits) {
  return StateField.define<DecorationSet>({
    create: () => Decoration.none,
    update(value, tr) {
      for (const e of tr.effects) if (e.is(effectType)) return e.value;
      return tr.docChanged ? value.map(tr.changes) : value;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
}

const hitsField = decoField(setHits);
const headersField = decoField(setHeaders);

export const liveHighlightExtensions = [driftField, hitsField, headersField];

export function recordEvaluation(view: EditorView, id: number, base: number, text: string) {
  view.dispatch({ effects: evaluated.of({ id, base, text }) });
}

type ClipInfo = NonNullable<Status['status']>['clips'][number];

function windowOf(clip: ClipInfo) {
  return clip.endless ? 1 : Math.max(clip.length ?? 1, 1e-6);
}

function sinceOnset(clip: ClipInfo, start: number, cycles: number) {
  if (clip.endless) {
    const age = cycles - Math.floor(clip.cycles ?? 0) - start;
    return age >= 0 ? age : null;
  }
  const w = windowOf(clip);
  const phase = ((cycles % w) + w) % w;
  return (((phase - start) % w) + w) % w;
}

export function createLiveHighlighter(view: EditorView) {
  let snapshot: Status | null = null;
  let updatedAt = 0;
  let shown = '';
  let headed = '';
  let headedDoc: unknown = null;
  let definedIn: unknown = null;
  let defined = new Map<string, { from: number; to: number }>();
  let controlsIn: unknown = null;
  let controls = new Map<string, { from: number; to: number }>();
  const movedAt = new Map<string, number>();

  function definitions() {
    if (definedIn === view.state.doc) return defined;
    definedIn = view.state.doc;
    defined = new Map();
    for (let n = 1; n <= view.state.doc.lines; n++) {
      const line = view.state.doc.line(n);
      const found =
        /^(\s*(?:instr|mono)\s+)([A-Za-z_]\w*)/.exec(line.text) ??
        /^(\s*(?:const\s+)?)([A-Za-z_]\w*)(?=\s*=\s*(?:kit|sample)\b)/.exec(line.text);
      if (found) defined.set(found[2], { from: line.from + found[1].length, to: line.from + found[1].length + found[2].length });
    }
    return defined;
  }

  function controlNames() {
    if (controlsIn === view.state.doc) return controls;
    controlsIn = view.state.doc;
    controls = new Map();
    for (let n = 1; n <= view.state.doc.lines; n++) {
      const line = view.state.doc.line(n);
      const found = /^(\s*(?:ctl|macro)\s+)([A-Za-z_]\w*)/.exec(line.text);
      if (found) controls.set(found[2], { from: line.from + found[1].length, to: line.from + found[1].length + found[2].length });
    }
    return controls;
  }

  function markHeaders(status: Status['status']) {
    const states = new Map<string, { classes: string; colour: string }>();
    if (status) {
      status.clips.forEach((clip, index) => {
        const classes = [
          clip.running && !clip.muted ? 'cm-live-on' : '',
          clip.muted ? 'cm-live-muted' : '',
        ].filter(Boolean);
        if (classes.length) {
          states.set(`clip ${clip.name}`, { classes: classes.join(' '), colour: CLIP_COLOURS[index % CLIP_COLOURS.length] });
        }
      });
      const scenes = status.scenes ?? [];
      const sceneMap = sceneStates(scenes);
      for (const scene of scenes) {
        const st = sceneMap.get(scene.name)?.state;
        const cls = st === 'playing' ? 'cm-live-on' : st === 'included' || st === 'partial' ? 'cm-live-part' : '';
        if (cls) states.set(`scene ${scene.name}`, { classes: cls, colour: '#e9b66e' });
      }
    }
    const sig = JSON.stringify([...states]);
    if (sig === headed && view.state.doc === headedDoc) return;
    headed = sig;
    headedDoc = view.state.doc;
    const marks = [];
    for (let n = 1; n <= view.state.doc.lines; n++) {
      const line = view.state.doc.line(n);
      const header = /^\s*(clip|scene)\s+([A-Za-z_]\w*)/.exec(line.text);
      const state = header && states.get(`${header[1]} ${header[2]}`);
      if (state) {
        marks.push(
          Decoration.line({
            class: `cm-live ${state.classes}`,
            attributes: { style: `--hit:${state.colour}` },
          }).range(line.from),
        );
      }
    }
    view.dispatch({ effects: setHeaders.of(Decoration.set(marks)) });
  }

  function clearHits() {
    if (!shown) return;
    shown = '';
    view.dispatch({ effects: setHits.of(Decoration.none) });
  }

  return {
    update(status: Status | null, now = performance.now()) {
      snapshot = status;
      updatedAt = now;
      markHeaders(status?.status ?? null);
      if (!status?.status) clearHits();
    },
    movedControl(name: string, now = performance.now()) {
      movedAt.set(name, now);
    },
    clear() {
      snapshot = null;
      movedAt.clear();
      markHeaders(null);
      clearHits();
    },
    paint(now = performance.now(), active = true) {
      if (!active || !snapshot?.status) {
        clearHits();
        return;
      }
      const s = snapshot.status;
      const beats = Number.isFinite(s.beats_per_bar) ? Math.max(1, s.beats_per_bar) : 4;
      const secondsPerCycle = (60 / Math.max(1, s.bpm)) * beats;
      // compensate for the audio buffer ahead of the speakers so highlights match what you hear
      const elapsed = Math.min(2, Math.max(0, (now - updatedAt) / 1000)) - snapshot.buffered;
      const evals = view.state.field(driftField);
      const ranges: { from: number; to: number; step: number; colour: string }[] = [];
      const sounding = new Map<string, { step: number; colour: string }>();

      s.clips.forEach((clip, index) => {
        if (!clip.running || clip.muted || clip.cycles == null || !clip.lanes?.length) return;
        const cycles = clip.cycles + elapsed / secondsPerCycle;
        if (cycles < 0) return;
        const colour = CLIP_COLOURS[index % CLIP_COLOURS.length];
        for (const lane of clip.lanes) {
          for (const event of lane.events) {
            const age = sinceOnset(clip, event.start, cycles);
            if (age === null) continue;
            const seconds = age * secondsPerCycle;
            if (seconds >= TRAIL_SECONDS) continue;
            const step = Math.max(1, Math.ceil((1 - seconds / TRAIL_SECONDS) * STEPS));
            if (clip.instrument && step > (sounding.get(clip.instrument)?.step ?? 0)) {
              sounding.set(clip.instrument, { step, colour });
            }
            const text = event.eval == null ? undefined : evals.get(event.eval);
            if (!event.src || !text) continue;
            if (event.src[1] > text.length) continue;
            const from = text.changes.mapPos(text.base + text.unit(event.src[0]), 1);
            const to = text.changes.mapPos(text.base + text.unit(event.src[1]), -1);
            if (to <= from || to > view.state.doc.length) continue;
            ranges.push({ from, to, step, colour });
          }
        }
      });

      if (movedAt.size) {
        const names = controlNames();
        for (const [name, at] of movedAt) {
          const seconds = Math.max(0, (now - at) / 1000);
          if (seconds >= TRAIL_SECONDS) {
            movedAt.delete(name);
            continue;
          }
          const where = names.get(name);
          if (!where) continue;
          const step = Math.max(1, Math.ceil((1 - seconds / TRAIL_SECONDS) * STEPS));
          ranges.push({ ...where, step, colour: CONTROL_COLOUR });
        }
      }

      if (sounding.size) {
        const defs = definitions();
        for (const [name, { step, colour }] of sounding) {
          const at = defs.get(name);
          if (at) ranges.push({ from: at.from, to: at.to, step, colour });
        }
      }

      ranges.sort((a, b) => a.from - b.from || a.to - b.to);
      const signature = ranges.map((r) => `${r.from}:${r.to}:${r.step}:${r.colour}`).join(',');
      if (signature === shown) return;
      shown = signature;
      const marks = ranges.map((r) =>
        Decoration.mark({
          class: `cm-hit cm-hit-${r.step}`,
          attributes: { style: `--hit:${r.colour}` },
        }).range(r.from, r.to),
      );
      view.dispatch({ effects: setHits.of(Decoration.set(marks, true)) });
    },
  };
}
