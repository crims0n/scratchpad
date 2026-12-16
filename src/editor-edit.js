// SPDX-License-Identifier: GPL-3.0-or-later

export function getChangedRange(previousValue, nextValue) {
  let start = 0;
  while (
    start < previousValue.length &&
    start < nextValue.length &&
    previousValue[start] === nextValue[start]
  ) start += 1;

  let previousEnd = previousValue.length;
  let nextEnd = nextValue.length;
  while (
    previousEnd > start &&
    nextEnd > start &&
    previousValue[previousEnd - 1] === nextValue[nextEnd - 1]
  ) {
    previousEnd -= 1;
    nextEnd -= 1;
  }

  // Never split a surrogate pair: when the common prefix or suffix ends between
  // the two halves, widen the change to cover the whole code point.
  const isHigh = (text, index) => /[\uD800-\uDBFF]/.test(text[index] || "");
  if (start > 0 && (isHigh(previousValue, start - 1) || isHigh(nextValue, start - 1))) start -= 1;
  if (
    (previousEnd < previousValue.length && isHigh(previousValue, previousEnd - 1)) ||
    (nextEnd < nextValue.length && isHigh(nextValue, nextEnd - 1))
  ) {
    previousEnd += 1;
    nextEnd += 1;
  }

  return {
    start,
    previousEnd,
    replacement: nextValue.slice(start, nextEnd)
  };
}

export function applyEditorEdit(textarea, edit) {
  if (typeof textarea.applyEdit === "function") {
    textarea.applyEdit(edit);
    return;
  }
  const selectionDirection = textarea.selectionDirection;
  const change = getChangedRange(textarea.value, edit.value);

  textarea.setSelectionRange(change.start, change.previousEnd);
  const usedNativeUndo = typeof document.execCommand === "function" &&
    document.execCommand("insertText", false, change.replacement);

  if (!usedNativeUndo) {
    textarea.setRangeText(change.replacement, change.start, change.previousEnd, "end");
    textarea.dispatchEvent(new window.Event("input", { bubbles: true }));
  }

  textarea.setSelectionRange(edit.selectionStart, edit.selectionEnd, selectionDirection);
}
