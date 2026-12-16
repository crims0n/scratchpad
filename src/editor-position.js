// SPDX-License-Identifier: GPL-3.0-or-later

export function getCursorPosition(
  text,
  selectionStart = 0,
  selectionEnd = selectionStart,
  selectionDirection = "none"
) {
  const activeOffset = selectionStart !== selectionEnd && selectionDirection === "backward"
    ? selectionStart
    : selectionEnd;
  const offset = Math.max(0, Math.min(activeOffset, text.length));
  // Count line breaks in place: slicing and matching the prefix copied it and
  // built an array of every break on each cursor move.
  let line = 1;
  let lastLineBreak = -1;
  for (let index = text.indexOf("\n"); index !== -1 && index < offset; index = text.indexOf("\n", index + 1)) {
    line += 1;
    lastLineBreak = index;
  }

  return { line, column: offset - lastLineBreak };
}
