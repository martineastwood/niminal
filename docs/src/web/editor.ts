// The code editor the web pages share: the language's own highlighting in the site's two grounds, the
// language server's help, Run keys, and a flash over the code that has just been run.
import { basicSetup, EditorView } from 'codemirror';
import { Compartment, EditorState, Prec, RangeSet, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, GutterMarker, gutter, keymap } from '@codemirror/view';
import { indentWithTab } from '@codemirror/commands';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { lintGutter } from '@codemirror/lint';
import { acceptCompletion } from '@codemirror/autocomplete';
import { tags } from '@lezer/highlight';
import DOMPurify from 'dompurify';
// the same lexer, palette and language-server client the Stage editor uses
import { colours, niminal } from '../../../editors/codemirror/language';
import { connectLanguageServer, languageClient } from '../../../editors/codemirror/lsp';
import { semanticHighlighting } from '../../../editors/codemirror/semantic';
import { blockAround, statementStarts } from '../../../editors/codemirror/blocks';
import { createLiveHighlighter, liveHighlightExtensions, recordEvaluation } from './highlight';
import type { Status } from './engine';

const paperColours = syntaxHighlighting(HighlightStyle.define([
  { tag: tags.keyword, color: '#8250df' },
  { tag: tags.comment, color: '#6e7781' },
  { tag: tags.string, color: '#1a7f37' },
  { tag: [tags.number, tags.atom], color: '#b35900' },
  { tag: tags.typeName, color: '#0a7e7e' },
  { tag: tags.className, color: '#1a7f37' },
  { tag: tags.function(tags.variableName), color: '#0550ae' },
  { tag: tags.propertyName, color: '#a5303d' },
  { tag: tags.local(tags.variableName), color: '#a5303d' },
  { tag: tags.definition(tags.variableName), color: '#9a6700' },
  { tag: tags.special(tags.variableName), color: '#953800' },
  { tag: tags.operator, color: '#57606a' },
  { tag: [tags.punctuation, tags.bracket], color: '#57606a' },
]));
const editorTheme = (dark: boolean) => EditorView.theme({
  '&': { backgroundColor: 'var(--panel)', color: 'var(--panel-ink)', fontSize: '0.9rem' },
  '.cm-content': { fontFamily: 'var(--mono)', caretColor: 'var(--accent)', padding: '0.6rem 0' },
  '.cm-gutters': { backgroundColor: 'var(--panel-bar)', color: 'var(--panel-muted)', border: 'none', borderRight: '1px solid var(--panel-line)', fontFamily: 'var(--mono)' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--accent) 7%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--panel-ink)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { backgroundColor: 'color-mix(in srgb, var(--accent) 28%, transparent)' },
  '.cm-matchingBracket': { outline: '1px solid var(--accent)', backgroundColor: 'transparent' },
  '.cm-tooltip': { backgroundColor: 'var(--bg-elevated)', color: 'var(--ink)', border: '1px solid var(--line-strong)', borderRadius: '4px', maxWidth: '36rem' },
  '.cm-tooltip pre': { whiteSpace: 'pre-wrap', fontFamily: 'var(--mono)' },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--accent-ink)' },
}, { dark });
// the compiler's colours for what it has resolved: Stage's are for the ink ground, so paper gets its own
const paperSemantic = Prec.high(EditorView.theme({
  '.cm-sem-function': { color: '#0550ae' },
  '.cm-sem-class, .cm-sem-namespace': { color: '#0a7e7e' },
  '.cm-sem-variable': { color: '#9a6700' },
  '.cm-sem-parameter': { color: '#a5303d' },
  '.cm-sem-enumMember': { color: '#b35900' },
  '.cm-sem-enum': { color: '#1a7f37' },
}));

const flashOn = StateEffect.define<{ from: number; to: number }>();
const flashOff = StateEffect.define<null>();
const flashField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    value = value.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(flashOn)) value = Decoration.set([Decoration.mark({ class: 'cm-flash' }).range(e.value.from, e.value.to)]);
      if (e.is(flashOff)) value = Decoration.none;
    }
    return value;
  },
  provide: (f) => EditorView.decorations.from(f),
});

// a button in the margin beside the first line of every statement: one tap runs that block, no keyboard needed.
// ▶ is for code that makes sound when it runs (`hook.start`, `at +2bars ...`), ↻ for code that only defines something
// (`clip`, `instr`, `fx`, `ctl`, `use`, `tempo`, ...): running it updates the piece, and what is playing changes
const DEFINES = /^\s*(use|config|tempo|meter|bus|fx|instr|mono|clip|ctl|fn|const|scene|arrangement)\b|^\s*[A-Za-z_]\w*\s*=(?!=)/;

class RunMarker extends GutterMarker {
  constructor(readonly defines: boolean) { super(); }
  eq(other: RunMarker) { return other.defines === this.defines; }
  toDOM() {
    const el = document.createElement('span');
    el.className = this.defines ? 'cm-run cm-update' : 'cm-run';
    el.textContent = this.defines ? '↻' : '▶';
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', this.defines ? 'Update this definition' : 'Run this line');
    return el;
  }
}
// `use` and `config` are read when the whole piece starts; run on their own they would be an error, so they get no button
const WHOLE_PIECE_ONLY = /^\s*(use|config)\b/;
const playMarker = new RunMarker(false);
const updateMarker = new RunMarker(true);
const runGutter = (onRun: () => void) => gutter({
  class: 'cm-run-gutter',
  markers(view) {
    const doc = view.state.doc;
    const lines = doc.toString().split('\n');
    return RangeSet.of(statementStarts(lines).filter((i) => !WHOLE_PIECE_ONLY.test(lines[i])).map((i) => (DEFINES.test(lines[i]) ? updateMarker : playMarker).range(doc.line(i + 1).from)));
  },
  initialSpacer: () => playMarker,
  domEventHandlers: {
    mousedown(view, line, event) {
      // keep the editor's focus (and the on-screen keyboard) where it is
      event.preventDefault();
      view.dispatch({ selection: { anchor: line.from } });
      onRun();
      return true;
    },
  },
});

export type CodeEditor = ReturnType<typeof createEditor>;

/** The number under `column` in `line`, or the first one after it (ignoring comments and identifiers like `c4`). */
function numberAt(line: string, column: number): { from: number; to: number; end: number } | null {
  const comment = line.indexOf('//');
  const found: { from: number; to: number; end: number }[] = [];
  for (const match of line.matchAll(/(?<![\w.])\d+(?:\.\d+)?/g)) {
    if (comment >= 0 && match.index >= comment) break;
    let from = match.index;
    if (line[from - 1] === '-' && !/[\w)\]]/.test(line[from - 2] ?? ' ')) from -= 1;
    const to = match.index + match[0].length;
    found.push({ from, to, end: to + (/^[a-z%]*/i.exec(line.slice(to))?.[0].length ?? 0) });
  }
  return found.find((n) => column >= n.from && column <= n.end) ?? found.find((n) => n.from >= column) ?? null;
}

/** Move a numeric literal by `steps`, scaling step size with magnitude so 440 moves by 1 and 4400 by 10. */
function nudgeValue(text: string, steps: number) {
  const value = Number(text);
  const decimals = text.split('.')[1]?.length ?? 0;
  const magnitude = Math.abs(value) >= 1 ? 10 ** (Math.floor(Math.log10(Math.abs(value))) - 2) : 0;
  const step = Math.max(10 ** -decimals, magnitude);
  const next = Math.round((value + steps * step) / 10 ** -decimals) * 10 ** -decimals;
  const out = next.toFixed(decimals);
  return /^-0(\.0*)?$/.test(out) ? out.slice(1) : out;
}

export function createEditor(options: {
  parent: HTMLElement;
  /** the language server's connection: `engine.exchange` */
  exchange: (message: Record<string, unknown>) => Promise<Record<string, unknown>[]>;
  uri?: string;
  /** Mod-Enter */
  onRun: () => void;
  /** Mod-Shift-Enter */
  onRunAll: () => void;
  /** the text changed (by typing, or by being set) */
  onChange?: () => void;
}) {
  const root = document.documentElement;
  const lsp = languageClient((html) => DOMPurify.sanitize(html));
  const ground = new Compartment();
  const wrap = new Compartment();
  const groundExtensions = () => {
    const dark = root.dataset.mode !== 'paper';
    return [editorTheme(dark), dark ? colours : [paperColours, paperSemantic]];
  };
  const nudge = (steps: number, runAfter = true) => {
    const head = view.state.selection.main.head;
    const line = view.state.doc.lineAt(head);
    const hit = numberAt(line.text, head - line.from);
    if (!hit) return false;
    const from = line.from + hit.from;
    const to = line.from + hit.to;
    const next = nudgeValue(view.state.sliceDoc(from, to), steps);
    view.dispatch({
      changes: { from, to, insert: next },
      selection: { anchor: from + next.length },
      scrollIntoView: true,
    });
    if (runAfter) options.onRun();
    return true;
  };
  const view = new EditorView({
    parent: options.parent,
    state: EditorState.create({
      doc: '',
      extensions: [
        Prec.highest(keymap.of([
          { key: 'Mod-Shift-Enter', run: () => { options.onRunAll(); return true; } },
          { key: 'Mod-Enter', run: () => { options.onRun(); return true; } },
          { key: 'Mod-Alt-ArrowUp', run: () => nudge(1) },
          { key: 'Mod-Alt-ArrowDown', run: () => nudge(-1) },
          { key: 'Mod-Alt-Shift-ArrowUp', run: () => nudge(10) },
          { key: 'Mod-Alt-Shift-ArrowDown', run: () => nudge(-10) },
        ])),
        flashField,
        liveHighlightExtensions,
        // left of the line numbers
        runGutter(options.onRun),
        basicSetup,
        // Tab takes the suggestion when the list is open, and indents otherwise
        keymap.of([{ key: 'Tab', run: acceptCompletion }, indentWithTab]),
        niminal,
        semanticHighlighting,
        // mistakes, completion and hovers come from the language server, running in a worker
        lsp.plugin(options.uri ?? 'file:///studio.nml', 'niminal'),
        lintGutter(),
        EditorView.updateListener.of((update) => { if (update.docChanged) options.onChange?.(); }),
        ground.of(groundExtensions()),
        wrap.of(EditorView.lineWrapping),
      ],
    }),
  });
  void connectLanguageServer(lsp, options.exchange, (message) => console.info(message));

  let flashTimer: number | undefined;
  const highlighter = createLiveHighlighter(view);
  return {
    view,
    get value() { return view.state.doc.toString(); },
    set value(text: string) { view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); },
    select(from: number, to: number) { view.focus(); view.dispatch({ selection: { anchor: from, head: to }, scrollIntoView: true }); },
    /** Follow the page's ink or paper ground. */
    applyGround() { view.dispatch({ effects: ground.reconfigure(groundExtensions()) }); },
    /** Turn soft line wrapping on or off. */
    setWrap(on: boolean) { view.dispatch({ effects: wrap.reconfigure(on ? EditorView.lineWrapping : []) }); },
    /** Record an evaluation's text and starting offset so playing notes highlight in place as you edit. */
    recordEval(id: number, base: number, text: string) { recordEvaluation(view, id, base, text); },
    /** Feed the latest live status into the highlighter. */
    updateLive(status: Status | null) { highlighter.update(status); },
    /** Flash a control's name when moved from Perform. */
    movedControl(name: string) { highlighter.movedControl(name); },
    /** Paint live note/instrument highlights for this frame (pass `active = false` when hidden/sleeping). */
    paintLive(now: number, active: boolean) { highlighter.paint(now, active); },
    /** Clear all live highlights and clip/scene markers. */
    clearLive() { highlighter.clear(); },
    /** Nudge the number under (or after) the cursor on the current line and re-run its block. */
    nudgeNumber(steps: number) { return nudge(steps); },
    /** Mark code as just run, for a moment. */
    flash(from: number, to: number) {
      if (to <= from) return;
      view.dispatch({ effects: flashOn.of({ from, to }) });
      clearTimeout(flashTimer);
      flashTimer = window.setTimeout(() => view.dispatch({ effects: flashOff.of(null) }), 900);
    },
    /** Put a line of code in above the line the cursor is on, and show it. For the things that are tedious to type. */
    insertLine(text: string) {
      const line = view.state.doc.lineAt(view.state.selection.main.head);
      view.dispatch({
        changes: { from: line.from, insert: `${text}\n` },
        selection: { anchor: line.from + text.length },
        scrollIntoView: true,
      });
      view.focus();
      return { from: line.from, to: line.from + text.length };
    },
    /** The selection, or the block the cursor is in: the code Run sends. Null between blocks. */
    target() {
      const selection = view.state.selection.main;
      if (!selection.empty) return { from: selection.from, to: selection.to };
      const line = view.state.doc.lineAt(selection.head);
      const hit = blockAround(view.state.doc.toString().split('\n'), line.number - 1);
      if (!hit) return null;
      return { from: view.state.doc.line(hit.start + 1).from, to: view.state.doc.line(hit.end + 1).to };
    },
  };
}
