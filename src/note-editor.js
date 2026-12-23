// SPDX-License-Identifier: GPL-3.0-or-later

import {
  Compartment, Decoration, EditorSelection, EditorState, EditorView,
  GutterMarker, StateEffect, StateField, Transaction,
  standardKeymap, drawSelection, dropCursor, gutter, history, historyKeymap,
  foldEffect, insertNewline, isolateHistory, keymap, lineNumbers,
  placeholder as editorPlaceholder, redo, undo, unfoldEffect
} from "./vendor/codemirror.js";
import { getChangedRange } from "./editor-edit.js";
import { DEFAULT_EDITOR_WORD_WRAP } from "./view-preferences.js";
import { styleNonce } from "./style-nonce.js";
import { createEditorDecorationBuilder } from "./syntax-highlighting.js";
import { canFoldDocument, editorFolding, editorFoldGutter, foldingFormatEffect, getEditorFolds, getEditorFoldAtLine, revealFoldedRange } from "./editor-folding.js";

const editors = new WeakMap();
const presentationEffect = StateEffect.define();
const presentationField = StateField.define({
  create: () => ({ marks: Decoration.none, changedLines: new Set(), changeType: null }),
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (effect.is(presentationEffect)) return effect.value;
    }
    return transaction.docChanged
      ? { marks: value.marks.map(transaction.changes), changedLines: new Set(), changeType: null }
      : value;
  },
  provide: field => EditorView.decorations.from(field, value => value.marks)
});

function countWords(doc, from = 0, to = doc.length, continueWord = false) {
  let words = 0;
  for (const chunk of doc.iterRange(from, to)) {
    for (const _ of chunk.matchAll(/\S+/g)) words += 1;
    if (continueWord && /^\S/.test(chunk)) words -= 1;
    continueWord = /\S/.test(chunk.at(-1) ?? "");
  }
  return words;
}

function countAffectedWords(doc, from, to) {
  // Also check the character after the edit: deleting or inserting whitespace
  // can join or split a word whose first character is outside the edit.
  return countWords(doc, from, Math.min(doc.length, to + 1), /\S/.test(doc.sliceString(Math.max(0, from - 1), from)));
}

const wordCount = StateField.define({
  create: state => countWords(state.doc),
  update(words, transaction) {
    if (transaction.docChanged) {
      transaction.changes.iterChanges((fromBefore, toBefore, fromAfter, toAfter) => {
        words += countAffectedWords(transaction.newDoc, fromAfter, toAfter)
          - countAffectedWords(transaction.startState.doc, fromBefore, toBefore);
      });
    }
    return words;
  }
});

class ChangeMarker extends GutterMarker {
  constructor(type) { super(); this.elementClass = `editor-line-number-diff-${type}`; }
}
const changeMarkers = { added: new ChangeMarker("added"), removed: new ChangeMarker("removed") };
const comparisonGutter = gutter({
  class: "note-editor-diff-gutter",
  lineMarker(view, line) {
    const presentation = view.state.field(presentationField);
    return presentation.changedLines.has(view.state.doc.lineAt(line.from).number - 1)
      ? changeMarkers[presentation.changeType] ?? null : null;
  },
  lineMarkerChange: update => update.docChanged || update.transactions.some(transaction =>
    transaction.effects.some(effect => effect.is(presentationEffect)))
});

export function getNoteEditor(element) { return editors.get(element); }

// Session folds keep each note's source to validate them on return, so only the
// most recently left notes are remembered.
const MAX_FOLD_SESSIONS = 20;

function rememberFoldSession(sessions, key, session) {
  sessions.delete(key);
  sessions.set(key, session);
  while (sessions.size > MAX_FOLD_SESSIONS) sessions.delete(sessions.keys().next().value);
}

function getBoundedSelection(start, end, direction, length) {
  const to = Math.max(0, Math.min(length, end));
  const from = Math.max(0, Math.min(to, start));
  return direction === "backward" ? EditorSelection.single(to, from) : EditorSelection.single(from, to);
}

// A small source/selection API keeps application features independent of the
// editor engine. CodeMirror's document is the only copy of editable content.
export function createNoteEditor(element, { label, placeholder = "" } = {}) {
  const listeners = new Map();
  const readonlyConfig = new Compartment();
  const placeholderConfig = new Compartment();
  const gutterConfig = new Compartment();
  const wrapConfig = new Compartment();
  const buildDecorations = createEditorDecorationBuilder();
  // Each adapter belongs to one pane; keys identify collection + note.
  const foldSessions = new Map();
  let foldSessionKey = null;
  let foldFormat = "TXT";
  let comparing = false;
  let readOnly = false;
  let placeholderText = placeholder;
  let gutterSettings = "";
  let silent = false;
  let destroyed = false;
  let documentVersion = 0;
  let wordWrap = DEFAULT_EDITOR_WORD_WRAP;
  let selectionStats;
  let view;
  function emit(type, event) {
    for (const listener of listeners.get(type) ?? []) {
      listener(event);
      if (event?.defaultPrevented) break;
    }
  }
  const contentAttributes = {
    "aria-label": label, spellcheck: "false", autocorrect: "off",
    autocapitalize: "off", autocomplete: "off", tabindex: "0"
  };
  function extensions() {
    return [
      // CodeMirror mounts its generated styles as a style element in a
      // document; without the nonce the CSP blocks it.
      EditorView.cspNonce.of(styleNonce(element.ownerDocument)),
      history(), drawSelection(), dropCursor(),
      EditorState.tabSize.of(4), presentationField, wordCount,
      readonlyConfig.of([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]),
      placeholderConfig.of([editorPlaceholder(placeholderText), EditorView.contentAttributes.of({ "aria-placeholder": placeholderText })]),
      gutterConfig.of([]),
      wrapConfig.of(wordWrap ? EditorView.lineWrapping : []),
      EditorView.contentAttributes.of(contentAttributes),
      EditorView.domEventHandlers({
        keydown(event) { emit("keydown", event); return event.defaultPrevented; },
        paste(event) { if (!readOnly) emit("paste", event); return event.defaultPrevented; },
        scroll(event) { emit("scroll", event); },
        mouseup(event) { emit("mouseup", event); },
        keyup(event) { emit("keyup", event); },
        focus(event) { emit("focus", event); }
      }),
      // Register folding's keymap after Scratchpad's DOM handlers too: the
      // first keymap installs CodeMirror's shared keyboard event handler.
      editorFolding(foldFormat),
      keymap.of([
        { key: "Enter", run: insertNewline, shift: insertNewline },
        ...historyKeymap,
        // Scratchpad's list-move and Enter helpers run before these bindings.
        ...standardKeymap.filter(binding => binding.key !== "Enter")
      ]),
      EditorView.updateListener.of(update => {
        if (update.docChanged) documentVersion += 1;
        if (silent) return;
        if (update.docChanged) emit("input");
        if (update.selectionSet || update.docChanged) emit("select");
      })
    ];
  }
  view = new EditorView({ parent: element, state: EditorState.create({ extensions: extensions() }) });
  const adapter = {
    element,
    get view() { return view; },
    get contentDOM() { return view.contentDOM; },
    get value() { return view.state.doc.toString(); },
    get documentVersion() { return documentVersion; },
    get wordCount() { return view.state.field(wordCount); },
    get selectionStats() {
      const { doc, selection: { main: { from, to } } } = view.state;
      if (from === to) return null;
      if (selectionStats?.version !== documentVersion || selectionStats.from !== from || selectionStats.to !== to) {
        selectionStats = { version: documentVersion, from, to, words: countWords(doc, from, to), characters: to - from };
      }
      return selectionStats;
    },
    setWordWrap(enabled) {
      if (enabled === wordWrap) return;
      wordWrap = enabled;
      const effects = [wrapConfig.reconfigure(enabled ? EditorView.lineWrapping : [])];
      if (view.scrollDOM.scrollTop > 0) {
        // Reflow changes the pixel offset and height of wrapped lines. Keep the
        // source line at the top of the viewport anchored through measurement.
        const top = view.scrollDOM.scrollTop - view.documentPadding.top;
        const anchor = view.lineBlockAtHeight(Math.max(0, top)).from;
        effects.push(EditorView.scrollIntoView(anchor, { y: "start", yMargin: 0 }));
      }
      view.dispatch({ effects });
    },
    // Line and column of an offset without materializing the document.
    lineColumnAt(offset) {
      const doc = view.state.doc;
      const line = doc.lineAt(Math.max(0, Math.min(doc.length, offset)));
      return { line: line.number, column: Math.max(0, Math.min(doc.length, offset)) - line.from + 1 };
    },
    set value(value) { this.loadDocument(value); },
    // Loading a note/collection resets history even when its text is identical.
    // This prevents Undo from copying edits from the previously displayed note.
    loadDocument(value, { foldKey = null, format = "TXT" } = {}) {
      // Compare mode unfolds everything, so what it shows says nothing about the
      // folds the note had: leave the saved session for the next normal load.
      if (foldSessionKey !== null && !comparing) {
        const ranges = getEditorFolds(view.state);
        if (ranges.length) rememberFoldSession(foldSessions, foldSessionKey, { source: this.value, format: foldFormat, ranges });
        else foldSessions.delete(foldSessionKey);
      }
      foldSessionKey = foldKey;
      foldFormat = format;
      documentVersion += 1;
      silent = true;
      try {
        gutterSettings = "";
        view.setState(EditorState.create({ doc: String(value ?? ""), extensions: extensions() }));
        const saved = foldSessions.get(foldSessionKey);
        if (!comparing && saved?.format === format && canFoldDocument(view.state.doc, format) && saved.source === this.value) {
          view.dispatch({ effects: saved.ranges.map(range => foldEffect.of(range)) });
        } else if (!comparing) foldSessions.delete(foldSessionKey);
      } finally { silent = false; }
    },
    // MCP supplies the final content. Map a suffix through the current editing
    // session instead of recreating its history and folds. A different note or
    // mismatched prefix must still use the normal full-document load.
    updateFromAppend(value, { foldKey = null, format = "TXT" } = {}) {
      const content = String(value ?? "");
      const previous = this.value;
      if (foldKey !== foldSessionKey || !content.startsWith(previous)) {
        this.loadDocument(content, { foldKey, format });
        return;
      }
      const effects = format !== foldFormat ? [foldingFormatEffect.of(format)] : [];
      if (content === previous && !effects.length) return;
      foldFormat = format;
      silent = true;
      try {
        view.dispatch({
          changes: { from: view.state.doc.length, insert: content.slice(previous.length) },
          selection: view.state.selection,
          effects,
          annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false), isolateHistory.of("full")]
        });
      } finally { silent = false; }
    },
    get selectionStart() { return view.state.selection.main.from; },
    get selectionEnd() { return view.state.selection.main.to; },
    get selectionDirection() { return view.state.selection.main.anchor > view.state.selection.main.head ? "backward" : "forward"; },
    setSelectionRange(start, end, direction = "forward") {
      view.dispatch({ selection: getBoundedSelection(start, end, direction, view.state.doc.length) });
    },
    applyEdit(edit) {
      if (readOnly) return;
      const change = getChangedRange(this.value, edit.value);
      const changes = view.state.changes({ from: change.start, to: change.previousEnd, insert: change.replacement });
      view.dispatch({
        changes,
        selection: getBoundedSelection(edit.selectionStart, edit.selectionEnd, this.selectionDirection, changes.newLength),
        annotations: [Transaction.userEvent.of("input.scratchpad"), isolateHistory.of("full")],
        scrollIntoView: true
      });
    },
    undo() { return !readOnly && undo(view); },
    redo() { return !readOnly && redo(view); },
    focus() { view.focus(); },
    select() { this.focus(); this.setSelectionRange(0, view.state.doc.length); },
    get readOnly() { return readOnly; },
    set readOnly(value) {
      if (readOnly === Boolean(value)) return;
      readOnly = Boolean(value);
      view.dispatch({ effects: readonlyConfig.reconfigure([EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)]) });
    },
    get placeholder() { return placeholderText; },
    set placeholder(value) {
      if (placeholderText === value) return;
      placeholderText = value;
      view.dispatch({ effects: placeholderConfig.reconfigure([editorPlaceholder(value), EditorView.contentAttributes.of({ "aria-placeholder": value })]) });
    },
    get scrollTop() { return view.scrollDOM.scrollTop; },
    set scrollTop(value) { view.scrollDOM.scrollTop = value; },
    get scrollLeft() { return view.scrollDOM.scrollLeft; },
    set scrollLeft(value) { view.scrollDOM.scrollLeft = value; },
    get scrollHeight() { return view.scrollDOM.scrollHeight; },
    get clientHeight() { return view.scrollDOM.clientHeight; },
    scrollToRange(start, end) {
      revealFoldedRange(view, start, end);
      view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.range(start, end), { y: "center" }) });
    },
    revealRange(start, end) { revealFoldedRange(view, start, end); },
    get foldedRanges() { return getEditorFolds(view.state); },
    toggleFold(lineNumber) {
      const folded = getEditorFolds(view.state).find(range => view.state.doc.lineAt(range.from).number === lineNumber);
      const range = folded ?? getEditorFoldAtLine(view.state, lineNumber);
      if (!range) return false;
      view.dispatch({ effects: (folded ? unfoldEffect : foldEffect).of(range) });
      return true;
    },
    setPresentation(options = {}) {
      const marks = buildDecorations(this.value, options).map(range => Decoration.mark({
        class: range.className, ...(range.tagName ? { tagName: range.tagName } : {})
      }).range(range.start, range.end));
      const folding = canFoldDocument(view.state.doc, options.format);
      const settings = `${Boolean(options.lineNumbers)}:${Boolean(options.compare)}:${folding}`;
      const effects = [presentationEffect.of({
        marks: Decoration.set(marks, true), changedLines: new Set(options.changedLines ?? []), changeType: options.changeType
      })];
      // Compare the defaulted format: an omitted format is TXT, and comparing the
      // raw undefined against "TXT" re-dispatched the effect on every update.
      const format = options.format ?? "TXT";
      if (format !== foldFormat) {
        foldFormat = format;
        effects.push(foldingFormatEffect.of(foldFormat));
      }
      if (options.compare && !comparing) {
        // Remember the folds compare mode is about to open, and put them back
        // when it ends if the source has not changed in between.
        const ranges = getEditorFolds(view.state);
        if (foldSessionKey !== null) {
          if (ranges.length) rememberFoldSession(foldSessions, foldSessionKey, { source: this.value, format: foldFormat, ranges });
          else foldSessions.delete(foldSessionKey);
        }
        effects.push(...ranges.map(range => unfoldEffect.of(range)));
      } else if (!options.compare && comparing && foldSessionKey !== null) {
        const saved = foldSessions.get(foldSessionKey);
        if (saved?.format === foldFormat && canFoldDocument(view.state.doc, format) && saved.source === this.value) {
          effects.push(...saved.ranges.map(range => foldEffect.of(range)));
        } else foldSessions.delete(foldSessionKey);
      }
      comparing = Boolean(options.compare);
      if (settings !== gutterSettings) {
        gutterSettings = settings;
        effects.push(gutterConfig.reconfigure([
          ...(options.lineNumbers ? [lineNumbers()] : []),
          ...(folding ? [editorFoldGutter()] : []),
          ...(options.compare ? [comparisonGutter] : [])
        ]));
      }
      view.dispatch({ effects });
    },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    // Integration tests can dispatch the same DOM keyboard/paste events as the
    // browser; synthetic input is reserved for silent fixture content loads.
    dispatchEvent(event) {
      if (event.type === "input" || event.type === "select") {
        emit(event.type, event); return !event.defaultPrevented;
      }
      return view.contentDOM.dispatchEvent(event);
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      view.destroy();
      editors.delete(element);
    }
  };
  editors.set(element, adapter);
  return adapter;
}
