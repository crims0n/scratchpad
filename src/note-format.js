// SPDX-License-Identifier: GPL-3.0-or-later

import { SPL_COMMANDS } from './spl-language.js';

const xmlErrorNamespaces = new WeakMap();

function isXml(source, Parser) {
  const parser = new Parser();
  // Chromium/WebKit and Firefox use different namespaces for parse errors.
  // Discover the engine's error node once instead of assuming a namespace.
  if (!xmlErrorNamespaces.has(Parser)) {
    const error = parser.parseFromString('<', 'application/xml').getElementsByTagName('parsererror')[0];
    if (!error) return false;
    xmlErrorNamespaces.set(Parser, error.namespaceURI);
  }
  const document = parser.parseFromString(source, 'application/xml');
  return Boolean(document.documentElement)
    && document.getElementsByTagNameNS(xmlErrorNamespaces.get(Parser), 'parsererror').length === 0;
}

function isCsv(source) {
  let columns = 1;
  let expectedColumns = null;
  let rows = 0;
  let quoted = false;
  let afterQuote = false;
  let fieldStart = true;
  let field = '';
  let fields = [];
  let compactHeader = false;
  let quotedEvidence = false;
  let numericEvidence = false;

  function finishField() {
    fields.push(field);
    if (/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[-+]?\d+)?$/i.test(field.trim())) numericEvidence = true;
    field = '';
  }

  for (let index = 0; index <= source.length; index += 1) {
    const character = source[index];
    if (quoted) {
      if (character === undefined) return false;
      if (character === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1; }
        else { quoted = false; afterQuote = true; }
      } else field += character;
      continue;
    }
    if (character === '\n' || character === undefined) {
      if (columns < 2 || (expectedColumns !== null && columns !== expectedColumns)) return false;
      expectedColumns = columns;
      finishField();
      if (rows === 0) {
        compactHeader = fields.every(value => /^[a-z_][\w.-]*$/i.test(value.trim()))
          && fields.some(value => /^[a-z_][\w.-]*$/.test(value) || value.trim().includes('_'));
      }
      fields = [];
      rows += 1;
      columns = 1;
      fieldStart = true;
      afterQuote = false;
    } else if (character === ',') {
      finishField();
      columns += 1;
      fieldStart = true;
      afterQuote = false;
    } else if (character === '"' && fieldStart) {
      quoted = true;
      quotedEvidence = true;
      fieldStart = false;
    } else {
      if (afterQuote || character === '"') return false;
      fieldStart = false;
      field += character;
    }
  }
  // Matching comma counts alone also describe ordinary sentences. Prefer TXT
  // unless records have compact headers, quoted cells, or numeric values.
  return rows >= 2 && (compactHeader || quotedEvidence || numericEvidence);
}

// These are structural hints, not a YAML validator. A lone "Meeting: Friday"
// or a plain bullet list is too ambiguous to call YAML.
function isYaml(source) {
  const lines = source.split('\n');
  let mappings = 0;
  let nested = false;
  let blockIndent = null;
  let explicitDocument = false;
  let typedValue = false;
  let headings = 0;
  let blockScalar = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^#{1,6}(?:[ \t]|$)/.test(line)) {
      headings += 1;
    }
    if (!line.trim() || /^\s*#/.test(line)) continue;
    if (/^(?:---|\.\.\.)\s*$/.test(line) || /^%YAML\s+\d+\.\d+\s*$/.test(line)) {
      explicitDocument = true;
      continue;
    }
    const indent = line.match(/^ */)[0].length;
    if (blockIndent !== null && indent > blockIndent) continue;
    blockIndent = null;
    const mapping = /^\s*(?:-\s+)?(?:[\w.-]+|"[^"\n]+"|'[^'\n]+'):(?:[ \t]+(.*)|$)/.exec(line);
    if (mapping) {
      mappings += 1;
      const value = (mapping[1] ?? '').trim();
      if (/^(?:true|false|null|~|[-+]?(?:0x[\da-f]+|\d+(?:\.\d+)?(?:e[-+]?\d+)?))(?:[ \t]*(?:#.*)?)$/i.test(value)
        || /^(?:["'\[{]|[|>][+-]?(?:[ \t]|$))/.test(value)) typedValue = true;
      if (indent > 0) nested = true;
      if (/:[ \t]*[|>][+-]?[ \t]*(?:#.*)?$/.test(line)) {
        blockIndent = indent;
        blockScalar = true;
      }
    } else if (mappings > 0 && /^ +-[ \t]+\S/.test(line)) {
      nested = true;
    } else {
      return false;
    }
  }
  // A heading plus flat mappings is indistinguishable from a YAML comment
  // plus properties. Prefer Markdown for that ambiguity, while nested data,
  // scalar blocks, and document markers provide stronger YAML evidence.
  if (!explicitDocument && !nested && !blockScalar && headings > 0) return false;
  return (mappings >= 2 && typedValue) || (mappings >= 1 && (nested || blockScalar || explicitDocument));
}

// Commands that can begin a search with a leading pipe. "from" is left out
// because "| from | to |" is a common Markdown table header.
const SPL_GENERATING = /^\|[ \t]*(?:tstats|mstats|inputlookup|inputcsv|makeresults|rest|datamodel|metadata|metasearch|loadjob|savedsearch|dbinspect|eventcount|multisearch|union|gentimes)\b(?![ \t]*\|)/;
const SPL_SEARCH_START = /^(?:search[ \t]+)?(?:index|sourcetype|source|host|eventtype)[ \t]*=[ \t]*\S/i;
const SPL_PIPE_COMMAND = new RegExp(`\\|[ \\t]*(?:${SPL_COMMANDS.join('|')})\\b(?![ \\t]*\\|)`, 'g');
const MARKDOWN_INLINE_SCAN_LIMIT = 4096;

function* inlineCodeSpans(line) {
  const runs = [...line.matchAll(/`+/g)];
  const nextRunOfLength = new Map();
  const closingRuns = [];
  // Pair whole runs in two passes so an unmatched opener never rescans a line.
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const length = runs[index][0].length;
    closingRuns[index] = nextRunOfLength.get(length);
    nextRunOfLength.set(length, index);
  }
  for (let index = 0; index < runs.length; index += 1) {
    const close = closingRuns[index];
    if (close === undefined) continue;
    yield [runs[index].index, runs[close].index + runs[close][0].length];
    index = close;
  }
}

function withoutInlineCode(line) {
  const parts = [];
  let offset = 0;
  for (const [start, end] of inlineCodeSpans(line)) {
    parts.push(line.slice(offset, start), ' ');
    offset = end;
  }
  return offset === 0 ? line : parts.join('') + line.slice(offset);
}

// SPL is recognized from where a search starts, not from loose keywords, so
// prose that mentions "stats" or a stray pipe stays ordinary text.
function isSpl(source) {
  const query = source.replace(/```[\s\S]*?```/g, ' ').trim();
  if (SPL_GENERATING.test(query)) return true;
  // Inline code (and macro arguments) can mention pipes without being commands.
  const commands = query.includes('`') ? query.split('\n').map(withoutInlineCode).join('\n') : query;
  const pipeCommands = commands.match(SPL_PIPE_COMMAND)?.length ?? 0;
  if (SPL_SEARCH_START.test(query)) {
    // Without a pipe, a lone "index=3" is too ambiguous; ask for a second term.
    const firstLineTerms = query.split('\n', 1)[0].match(/(?<![\w.:])[\w.:]+[ \t]*!?=[ \t]*(?:"[^"\n]*"|[^\s|]+)/g)?.length ?? 0;
    return pipeCommands >= 1 || firstLineTerms >= 2;
  }
  // Ignore inline SPL comments, but keep multiline fence markers as Markdown
  // evidence instead of discarding them along with triple-backtick comments.
  const markdownSource = source.replace(/```[^\n]*?```/g, ' ');
  return pipeCommands >= 2 && !hasMarkdownBlocks(markdownSource);
}

function hasMarkdownBlocks(source) {
  return /^ {0,3}(?:#{1,6}(?:\s|$)|`{3,}|~{3,}|>\s|[-*+]\s+\S|\d+[.)]\s+\S)/m.test(source)
    || /^\S.*\n {0,3}(?:={3,}|-{3,})[ \t]*$/m.test(source)
    || /^[ \t]*(?:\|[ \t]*)?:?-{3,}:?[ \t]*\|[\t |:\-]*$/m.test(source);
}

function hasMarkdownInline(source) {
  // Inline markup is a fallback hint. Give it a fixed budget even on long lines.
  const sample = source.slice(0, MARKDOWN_INLINE_SCAN_LIMIT);
  return sample.split('\n').some(line => (
    /!?\[[^\]\n]+\]\([^\n)]+\)/.test(line)
    || (line.includes('`') && !inlineCodeSpans(line).next().done)
    || /\*\*\S(?:[^\n]*?\S)?\*\*|__\S(?:[^\n]*?\S)?__|~~\S(?:[^\n]*?\S)?~~/.test(line)
    || /(?:^|\s)([*_])\S(?:[^\n]*?\S)?\1(?=$|[\s.,!?:;])/.test(line)
  ));
}

export function detectNoteFormat(content, Parser = globalThis.DOMParser ?? globalThis.window?.DOMParser) {
  const source = String(content ?? '').replace(/\r\n?/g, '\n').trim();
  if (!source) return 'TXT';
  if (source.startsWith('{') || source.startsWith('[')) {
    try {
      const value = JSON.parse(source);
      if (value !== null && typeof value === 'object') return 'JSON';
    } catch { /* Incomplete JSON is ordinary text until it can be recognized. */ }
  }
  // Parse into a detached XML document, never an HTML document or the live UI.
  // DTDs are outside this detector's scope; do not resolve declared entities.
  if (source.startsWith('<') && !/<!DOCTYPE/i.test(source) && Parser) {
    try {
      if (isXml(source, Parser)) return 'XML';
    } catch { /* Malformed XML stays text. */ }
  }
  if (isYaml(source)) return 'YAML';
  // Check complete CSV records before Markdown hints inside quoted cells.
  if (isCsv(source)) return 'CSV';
  if (isSpl(source)) return 'SPL';
  if (hasMarkdownBlocks(source) || hasMarkdownInline(source)) return 'MD';
  return 'TXT';
}

export function createNoteFormatDetector(Parser) {
  const cache = new WeakMap();
  return note => {
    const previous = cache.get(note);
    if (previous && previous.content === note.content) return previous.format;
    const format = detectNoteFormat(note.content, Parser);
    cache.set(note, { content: note.content, format });
    return format;
  };
}
