// SPDX-License-Identifier: GPL-3.0-or-later

import {
  DocInput, EditorState, StateEffect, StateField, ViewPlugin, codeFolding, foldEffect, foldGutter,
  foldKeymap, foldedRanges, foldService, jsonParser, keymap, markdownParser,
  unfoldEffect, xmlParser, yamlParser
} from "./vendor/codemirror.js";

const parsers = { MD: markdownParser, JSON: jsonParser, XML: xmlParser, YAML: yamlParser };
// Formats are plain strings; never resolve one through Object.prototype.
const parserFor = format => typeof format === "string" && Object.hasOwn(parsers, format) ? parsers[format] : null;
export const foldingFormatEffect = StateEffect.define();
// Bound the size of background parse trees and fold indexes.
export const MAX_FOLD_CHARACTERS = 200_000;
export const MAX_FOLD_LINES = 20_000;

export function canFoldDocument(doc, format) {
  return Boolean(parserFor(format)) && doc.length <= MAX_FOLD_CHARACTERS && doc.lines <= MAX_FOLD_LINES;
}

function tagName(node, source) {
  const name = node?.getChild("TagName");
  return name ? source.sliceString(name.from, name.to) : null;
}

const headingLevel = /^(?:ATX|Setext)Heading([1-6])$/;

function bracketedRange(node, opening, closing) {
  const open = node.firstChild, close = node.lastChild;
  return open?.name === opening && close?.name === closing ? { from: open.to, to: close.from } : null;
}

function formatRange(doc, node, format) {
  switch (format) {
    case "JSON":
      if (node.name === "Object") return bracketedRange(node, "{", "}");
      if (node.name === "Array") return bracketedRange(node, "[", "]");
      break;
    case "MD": {
      const heading = headingLevel.exec(node.name);
      if (heading && node.parent) {
        let to = node.parent.to;
        for (let sibling = node.nextSibling; sibling; sibling = sibling.nextSibling) {
          const next = headingLevel.exec(sibling.name);
          if (next && Number(next[1]) <= Number(heading[1])) {
            to = Math.max(node.to, doc.lineAt(sibling.from).from - 1);
            break;
          }
        }
        return { from: doc.lineAt(node.to).to, to };
      }
      if (node.name === "FencedCode" && node.getChildren("CodeMark").length === 2) {
        return { from: doc.lineAt(node.from).to, to: node.to };
      }
      break;
    }
    case "YAML":
      if (node.name === "FlowMapping") return bracketedRange(node, "{", "}");
      if (node.name === "FlowSequence") return bracketedRange(node, "[", "]");
      if (node.name === "BlockLiteral") return { from: doc.lineAt(node.from).to, to: node.to };
      if (node.name === "BlockMapping" || node.name === "BlockSequence") {
        const parent = node.parent;
        if (parent?.name === "Pair" || parent?.name === "Item") {
          return { from: doc.lineAt(parent.from).to, to: node.to };
        }
      }
      break;
  }
  return null;
}

// The error intervals have increasing starts and ends. A rightmost-start
// lookup also catches errors that envelop the entire candidate.
function hasError(errors, from, to) {
  let lo = 0, hi = errors.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (errors[mid].from <= to) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 && errors[lo - 1].to >= from;
}

// Read the actual syntax so delimiters in comments, fenced code, strings, and
// scalar blocks cannot supply fold boundaries. Yield between Lezer advances
// and cursor steps so neither parsing nor the full walk runs during dispatch.
function* buildFoldIndex(doc, format) {
  const parse = parserFor(format).startParse(new DocInput(doc));
  let tree;
  while (!(tree = parse.advance())) yield;

  const candidates = [], errors = [];
  const cursor = tree.cursor();
  do {
    const node = cursor.node;
    let invalid = node.type.isError;
    let range;
    if (format === "XML" && node.name === "Element") {
      const open = node.getChild("OpenTag"), close = node.getChild("CloseTag");
      if (open) {
        invalid = !close || tagName(open, doc) !== tagName(close, doc);
        if (!invalid) range = { from: open.to, to: close.from };
      }
    } else {
      range = formatRange(doc, node, format);
    }
    if (invalid && (errors.length === 0 || node.to > errors.at(-1).to)) {
      errors.push({ from: node.from, to: node.to });
    }
    if (range) candidates.push({ range, from: node.from, to: node.to });
    yield;
  } while (cursor.next());

  const byLine = new Map();
  for (const { range, from, to } of candidates) {
    if (range.from < range.to && !hasError(errors, from, to)) {
      const line = doc.lineAt(range.from);
      if (range.to > line.to) {
        const current = byLine.get(line.from);
        if (!current || range.from < current.from || range.from === current.from && range.to > current.to) {
          byLine.set(line.from, range);
        }
      }
    }
    yield;
  }
  return byLine;
}

// Drain the same index builder for synchronous range verification.
export function getFormatFoldRanges(source, format) {
  if (!parserFor(format) || source.length > MAX_FOLD_CHARACTERS) return [];
  const doc = typeof source === "string" ? EditorState.create({ doc: source }).doc : source;
  if (!canFoldDocument(doc, format)) return [];
  const work = buildFoldIndex(doc, format);
  let step;
  do { step = work.next(); } while (!step.done);
  return [...step.value.values()].sort((a, b) => a.from - b.from);
}

const foldIndexEffect = StateEffect.define();
const foldingCandidates = StateField.define({
  create: () => ({ format: "TXT", byLine: null }),
  update(value, transaction) {
    let { format } = value;
    let byLine = null;
    for (const effect of transaction.effects) {
      if (effect.is(foldingFormatEffect)) format = effect.value;
      if (effect.is(foldIndexEffect)) byLine = effect.value;
    }
    if (transaction.docChanged || format !== value.format) return { format, byLine: null };
    return byLine ? { format, byLine } : value;
  }
});

const FOLD_EDIT_DELAY_MS = 70;
const FOLD_SLICE_MS = 4;

const foldIndexPlugin = ViewPlugin.fromClass(class {
  constructor(view) {
    this.view = view;
    this.timer = null;
    this.schedule(0);
  }

  update({ docChanged, startState, state }) {
    if (docChanged || startState.field(foldingCandidates).format !== state.field(foldingCandidates).format) {
      this.schedule(docChanged ? FOLD_EDIT_DELAY_MS : 0);
    }
  }

  schedule(delay) {
    this.cancel();
    const { state, win } = this.view;
    const { format } = state.field(foldingCandidates);
    if (!canFoldDocument(state.doc, format)) return;

    const work = buildFoldIndex(state.doc, format);
    const runSlice = () => {
      const deadline = win.performance.now() + FOLD_SLICE_MS;
      let step;
      do { step = work.next(); } while (!step.done && win.performance.now() < deadline);
      if (step.done) {
        this.timer = null;
        this.view.dispatch({ effects: foldIndexEffect.of(step.value) });
      } else {
        this.timer = win.setTimeout(runSlice, 0);
      }
    };
    this.timer = win.setTimeout(runSlice, delay);
  }

  cancel() {
    this.view.win.clearTimeout(this.timer);
    this.timer = null;
  }

  destroy() { this.cancel(); }
});

export function getEditorFolds(state) {
  const ranges = [];
  foldedRanges(state).between(0, state.doc.length, (from, to) => { ranges.push({ from, to }); });
  return ranges;
}

export function getEditorFoldAtLine(state, lineNumber) {
  return state.field(foldingCandidates).byLine?.get(state.doc.line(lineNumber).from) ?? null;
}

export function revealFoldedRange(view, start, end) {
  const effects = getEditorFolds(view.state)
    .filter(range => range.from < end && range.to > start || start === end && range.from < start && range.to > start)
    .map(range => unfoldEffect.of(range));
  if (effects.length) view.dispatch({ effects });
}

export function editorFolding(format = "TXT") {
  return [
    foldingCandidates.init(() => ({ format, byLine: null })),
    foldIndexPlugin,
    foldService.of((state, from) => state.field(foldingCandidates).byLine?.get(from) ?? null),
    codeFolding({
      preparePlaceholder: (state, range) => state.doc.lineAt(range.to).number - state.doc.lineAt(range.from).number,
      placeholderDOM(view, onclick, count) {
        const button = view.dom.ownerDocument.createElement("button");
        button.type = "button";
        button.className = "cm-foldPlaceholder";
        button.textContent = `… ${count} line${count === 1 ? "" : "s"}`;
        button.title = button.ariaLabel = `Expand ${count} hidden line${count === 1 ? "" : "s"}`;
        button.onclick = onclick;
        button.onkeydown = event => { if (event.key === "Enter" || event.key === " ") event.stopPropagation(); };
        return button;
      }
    }),
    keymap.of(foldKeymap),
    // CodeMirror maps active folds through edits. Refresh their counts now and
    // check the mapped boundaries when the current document's index arrives.
    EditorState.transactionExtender.of(transaction => {
      const indexArrived = transaction.effects.some(effect => effect.is(foldIndexEffect));
      const formatChanged = transaction.effects.some(effect => effect.is(foldingFormatEffect));
      const folded = transaction.effects.some(effect => effect.is(foldEffect));
      if (!transaction.docChanged && !indexArrived && !formatChanged && !folded) return null;
      const state = transaction.state;
      const { format, byLine } = state.field(foldingCandidates);
      const enabled = canFoldDocument(state.doc, format);
      const switchedFormats = format !== transaction.startState.field(foldingCandidates).format;
      const folds = foldedRanges(state);
      if (!folds.size) return null;

      const effects = [];
      if (transaction.docChanged && enabled && !switchedFormats) {
        const touched = new Map();
        transaction.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
          folds.between(fromB, toB, (from, to) => { touched.set(`${from}:${to}`, { from, to }); });
        });
        for (const range of touched.values()) {
          effects.push(unfoldEffect.of(range), foldEffect.of(range));
        }
      } else if (!enabled || switchedFormats || byLine) {
        folds.between(0, state.doc.length, (from, to) => {
          const candidate = byLine?.get(state.doc.lineAt(from).from);
          if (!enabled || switchedFormats || candidate?.from !== from || candidate?.to !== to) {
            effects.push(unfoldEffect.of({ from, to }));
          }
        });
      }
      return effects.length ? { effects } : null;
    })
  ];
}

export function editorFoldGutter() {
  return foldGutter({
    markerDOM(open) {
      // CodeMirror hides gutters from assistive technology. Keep markers out of
      // the tab order; keyboard folding uses foldKeymap, and the placeholder is
      // a focusable expansion button within the document.
      const marker = document.createElement("span");
      marker.className = "editor-fold-toggle";
      marker.textContent = open ? "⌄" : "›";
      marker.title = open ? "Collapse section" : "Expand section";
      marker.setAttribute("data-expanded", String(open));
      return marker;
    },
    foldingChanged: update => update.startState.field(foldingCandidates) !== update.state.field(foldingCandidates)
  });
}
