// SPDX-License-Identifier: GPL-3.0-or-later

export const INDENT_WIDTH = 4;

export function getLineStart(value, position) {
  return value.lastIndexOf("\n", position - 1) + 1;
}

export function getLineEnd(value, position) {
  const lineEnd = value.indexOf("\n", position);
  return lineEnd === -1 ? value.length : lineEnd;
}

export function getIndentColumns(indentation) {
  return [...indentation].reduce(
    (columns, character) => character === "\t"
      ? columns + INDENT_WIDTH - (columns % INDENT_WIDTH)
      : columns + 1,
    0
  );
}

export function removeIndentLevel(indentation) {
  if (indentation.endsWith("\t")) return indentation.slice(0, -1);
  return indentation.slice(0, Math.max(0, indentation.length - INDENT_WIDTH));
}

export function getBlockquotePrefix(line, maxDepth = Infinity) {
  if (maxDepth === 0) return "";
  const leading = line.match(/^[ \t]{0,3}/)[0];
  if (line[leading.length] !== ">") return "";

  let position = leading.length;
  for (let depth = 0; depth < maxDepth && line[position] === ">"; depth += 1) {
    position += 1;
    if (line[position] === " " || line[position] === "\t") position += 1;
  }
  return line.slice(0, position);
}

export function parseListLine(line) {
  const container = getBlockquotePrefix(line);
  const content = line.slice(container.length);
  const match = content.match(/^([ \t]*)([-+*]|(\d+)([.)]))([ \t]+)(.*)$/);
  if (!match) return null;

  const [, indentation, marker, number, delimiter, spacing, body] = match;
  // A task marker is "[ ]" or "[x]" followed by whitespace or the end of the
  // line; "[x]foo" is ordinary text.
  const task = body.match(/^\[([ xX])\](?:([ \t]+)(.*))?$/);
  const markerStart = container.length + indentation.length;
  const contentStart = markerStart + marker.length + spacing.length +
    (task ? 3 + (task[2] || "").length : 0);

  return {
    body: task ? task[3] ?? "" : body,
    container,
    contentStart,
    delimiter,
    indentation,
    indentColumns: getIndentColumns(indentation),
    marker,
    markerStart,
    number: number ? Number(number) : null,
    spacing,
    task: task ? { checked: task[1].toLowerCase() === "x", spacing: task[2] || " " } : null
  };
}

function getFenceMarker(line, quoteDepth) {
  const match = line.match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
  if (!match) return null;
  const [, indentation, marker, suffix] = match;
  if (marker[0] === "`" && suffix.includes("`")) return null;
  return {
    character: marker[0],
    indentation,
    length: marker.length,
    quoteDepth,
    suffix
  };
}

export function getFenceLine(line, previousFence) {
  // Quote markers beyond the opening depth are part of the code body.
  const container = getBlockquotePrefix(line, previousFence?.quoteDepth);
  const quoteDepth = container ? container.split(">").length - 1 : 0;
  const activeFence = previousFence && quoteDepth === previousFence.quoteDepth ? previousFence : null;
  const marker = getFenceMarker(line.slice(container.length), quoteDepth);
  const closesFence = Boolean(
    activeFence && marker &&
    marker.character === activeFence.character &&
    marker.length >= activeFence.length &&
    /^[ \t]*$/.test(marker.suffix)
  );
  const nextFence = closesFence ? null : activeFence ?? marker;
  return { container, activeFence, marker, closesFence, nextFence };
}

export function getFenceStateBeforeLine(value, lineStart) {
  if (lineStart === 0) return null;
  let previousFence = null;

  for (const line of value.slice(0, lineStart - 1).split("\n")) {
    previousFence = getFenceLine(line, previousFence).nextFence;
  }

  const line = value.slice(lineStart, getLineEnd(value, lineStart));
  return getFenceLine(line, previousFence).activeFence;
}

export function isInsideFencedCode(value, position) {
  const lineStart = getLineStart(value, position);
  return Boolean(getFenceStateBeforeLine(value, lineStart));
}

export function isEscaped(value, position) {
  let backslashes = 0;
  for (let index = position - 1; index >= 0 && value[index] === "\\"; index -= 1) {
    backslashes += 1;
  }
  return backslashes % 2 === 1;
}

export function isInsideInlineCode(value, position) {
  const line = value.slice(getLineStart(value, position), position);
  let openRun = 0;

  for (let index = 0; index < line.length;) {
    if (line[index] !== "`" || isEscaped(line, index)) {
      index += 1;
      continue;
    }

    let end = index + 1;
    while (line[end] === "`") end += 1;
    const run = end - index;
    openRun = openRun === run ? 0 : (openRun === 0 ? run : openRun);
    index = end;
  }

  return openRun > 0;
}
