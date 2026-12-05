// SPDX-License-Identifier: GPL-3.0-or-later

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { createNoteFormatDetector, detectNoteFormat } from '../src/note-format.js';

const dom = new JSDOM();
const detect = content => detectNoteFormat(content, dom.window.DOMParser);

test('detects JSON containers, leaving primitives and incomplete documents as text', () => {
  for (const content of ['{}', '[]', '{"order_id": 3}', '\ufeff\r\n [1, {"a": true}] \r\n']) {
    assert.equal(detect(content), 'JSON', content);
  }
  for (const content of ['42', 'true', 'null', '"hello"', '{"a":', '{"a": 1,}']) {
    assert.equal(detect(content), 'TXT', content);
  }
});

test('detects complete XML with declarations, namespaces, and literal parsererror tags', () => {
  for (const content of [
    '<order_id>3</order_id>', '<?xml version="1.0"?><root/>',
    '<root xmlns="urn:notes"><child/></root>', '<root><parsererror/></root>',
    '<!-- comment --><root><![CDATA[*literal*]]></root>'
  ]) assert.equal(detect(content), 'XML', content);
  for (const content of ['<root>', '<root></other>', '<a/><b/>', '<root>&undefined;</root>',
    '<!DOCTYPE root SYSTEM "https://example.com/external.dtd"><root/>']) {
    assert.equal(detect(content), 'TXT', content);
  }
});

test('recognizes YAML structure while avoiding lone mappings and ordinary lists', () => {
  for (const content of [
    'name: scratchpad\nversion: 1', 'server:\n  port: 8080',
    'fruits:\n  - apple\n  - pear', '---\nname: scratchpad',
    '---\n# settings\nname: scratchpad\nenabled: true',
    'description: |\n  # This is literal text\n  and more text\nenabled: true',
    '- name: one\n  enabled: true'
  ]) assert.equal(detect(content), 'YAML', content);
  for (const content of ['Meeting: Friday', 'https://example.com', '---', 'name: one\nordinary prose']) {
    assert.equal(detect(content), 'TXT', content);
  }
  assert.equal(detect('- apple\n- pear'), 'MD');
});

test('recognizes parser errors in the browser engine namespace', () => {
  class BrowserParser extends dom.window.DOMParser {
    parseFromString(source, type) {
      const document = super.parseFromString(source, type);
      if (document.getElementsByTagName('parsererror').length) {
        return super.parseFromString('<root><parsererror xmlns="http://www.w3.org/1999/xhtml">Invalid XML</parsererror></root>', type);
      }
      return document;
    }
  }
  assert.equal(detectNoteFormat('<root>', BrowserParser), 'TXT');
  assert.equal(detectNoteFormat('<root/>', BrowserParser), 'XML');
});

test('recognizes common Markdown and keeps fenced structured examples as Markdown', () => {
  for (const content of [
    '# Notes', 'Heading\n=======', '- task', '1. task', '> quote',
    '[link](https://example.com)', '**x**', '__important__', '`code`', '*italic*', '_italic_', '~~deleted~~',
    '| Name | Value |\n| --- | --- |\n| a | b |',
    '```json\n{"a": 1}\n```', '```xml\n<root/>\n```',
    '---\ntitle: Notes\n---\n\n# Heading\nSome prose'
  ]) assert.equal(detect(content), 'MD', content);
});

test('recognizes table separators with horizontal indentation and optional opening pipes', () => {
  assert.equal(detect('Name | Value\n\n\t| :--- | ---: |\nItem | 3'), 'MD');
  assert.equal(detect('Name | Value\n  :--- | ---: |\nItem | 3'), 'MD');
});

test('inline code pairs whole backtick runs and keeps quoted pipes out of SPL detection', () => {
  assert.equal(detect('Run ``echo `name` | stats count | sort - count`` in the example.'), 'MD');
  assert.equal(detect('A literal ``backtick` in prose.'), 'TXT');
  assert.equal(detect('error | ``my_macro(`host`)`` | stats count | sort - count'), 'SPL');
});

test('long notes still use full-document block and structured format hints', () => {
  const prose = 'Meeting notes for the operations team.\n'.repeat(1200);
  assert.equal(detect(prose), 'TXT');
  assert.equal(detect(`See **summary** for the outcome.\n${prose}`), 'MD');
  assert.equal(detect(`${prose}\n# Follow-up`), 'MD');
  assert.equal(detect(`${prose}\nSee **summary** for the outcome.`), 'TXT');
  assert.equal(detect(`index=web host.name=example source:type=access\n${prose}`), 'SPL');
});

test('format detection stays fast on long backtracking-prone inputs', () => {
  const cases = [
    ['SPL terms on long identifier', `index=1 ${'a'.repeat(50000)}`, 'TXT'],
    ['Markdown table separator with long horizontal whitespace', `a\n${' '.repeat(40000)}x`, 'TXT'],
    ['unclosed bold markers', '**a '.repeat(10000), 'TXT'],
    ['unclosed emphasis markers', `${' *a'.repeat(10000)}b`, 'TXT'],
    ['unmatched backtick run', `x ${'`'.repeat(10000)}${'a'.repeat(10000)}`, 'TXT']
  ];
  for (const [label, content, expected] of cases) {
    const start = performance.now();
    assert.equal(detect(content), expected, label);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 250, `${label} took ${elapsed.toFixed(1)} ms`);
  }
});

test('recognizes CSV with consistent columns, quoted commas, escapes, and multiline fields', () => {
  for (const content of [
    'name,age\nAlice,30', 'name,age\r\nAlice,30\r\n',
    'name,description\nAlice,"one, two"',
    'name,description\nAlice,"said ""hello"""',
    'name,description\nAlice,"first line\nsecond line"',
    'name,description\nAlice,"first line\n# Heading\n- bullet"',
    'a,b,c\n1,,3', 'a,b\nc,d\ne,f',
    'name,value\nAlice,**bold**', 'name,url\nAlice,[link](https://example.com)'
  ]) assert.equal(detect(content), 'CSV', content);
  for (const content of [
    'one, two, three', 'a,b\n1,2,3', 'a,b\n"unclosed,2',
    'a,b\n"closed"tail,2', 'a,b\nunquoted"quote,2', 'ordinary prose\nmore prose'
  ]) assert.equal(detect(content), 'TXT', content);
});

test('empty and ambiguous notes fall back to TXT', () => {
  for (const content of ['', ' \r\n ', null, undefined, 'Notes for tomorrow', 'file_name', '2 < 3']) {
    assert.equal(detect(content), 'TXT', String(content));
  }
});

test('Markdown headings and common prose do not become incidental YAML or CSV', () => {
  for (const content of [
    '# Shopping\n\nmilk: 2\neggs: 12',
    '# Meeting notes\n## Attendees\nOwner: Pat\nDue: Friday',
    '# Meeting notes\nOwner: Pat\nDue: Friday',
    '# Plan, today\n- Call, tomorrow'
  ]) assert.equal(detect(content), 'MD', content);
  for (const content of [
    'Note: call mom\nTodo: groceries', 'Owner: Pat\nDue: Friday',
    'Hi Bob, thanks\nSee you later, Alice',
    'Thanks, Bob\nCheers, Alice',
    'Hi Bob, thanks\nSee you later, Alice\nGood morning, everyone'
  ]) assert.equal(detect(content), 'TXT', content);
});

test('strong YAML and CSV evidence still wins over literal Markdown in data', () => {
  for (const content of [
    '%YAML 1.2\n---\n# Settings\n\nname: scratchpad',
    '# Settings\nname: scratchpad\nenabled: true\nserver:\n  port: 80',
    'description: |\n  # Heading\n\n  ## Subheading\n  literal text\nenabled: true'
  ]) assert.equal(detect(content), 'YAML', content);
  for (const content of [
    'First name,Age\nAlice Smith,30',
    '"# Heading",description\nAlice,"- bullet, with comma"',
    'First name,Description\nAlice Smith,"a sentence, and another"'
  ]) assert.equal(detect(content), 'CSV', content);
});

test('leading YAML comments do not override nested structure or scalar blocks', () => {
  for (const content of [
    '# CI workflow\n# Runs on push\n\nname: CI\non: push\njobs:\n  test:\n    runs-on: ubuntu-latest',
    '# Config\n\nport: 80\nserver:\n  host: x',
    '# Description\n\nsummary: |\n  # Literal heading\n  ordinary text\nenabled: true',
    '# Description\n\nsummary: |\n  # Literal heading\n  ordinary text',
    '---\n# Config\n\nport: 80\nhost: x'
  ]) assert.equal(detect(content), 'YAML', content);
});

test('ambiguous flat heading/mapping notes favor Markdown, with or without a blank line', () => {
  for (const content of [
    '# Config\n\nport: 80\nhost: x',
    '# Shopping\nmilk: 2\neggs: 12',
    '# Settings\nname: scratchpad\nenabled: true'
  ]) assert.equal(detect(content), 'MD', content);
  assert.equal(detect('port: 80\nhost: x'), 'YAML', 'unheaded typed properties still provide YAML evidence');
});

test('caches unchanged content without leaking format across notes or revisions', () => {
  let parses = 0;
  class CountingParser extends dom.window.DOMParser {
    parseFromString(...args) { parses += 1; return super.parseFromString(...args); }
  }
  const getFormat = createNoteFormatDetector(CountingParser);
  const note = { id: 'same', content: '<root/>' };
  assert.equal(getFormat(note), 'XML');
  note.title = 'Changed title';
  assert.equal(getFormat(note), 'XML');
  assert.equal(parses, 2, 'one error-namespace probe and one content parse');
  note.content = '{"a":1}';
  assert.equal(getFormat(note), 'JSON');
  assert.equal(getFormat({ id: 'same', content: 'ordinary text' }), 'TXT');
  note.content = '<changed/>';
  assert.equal(getFormat(note), 'XML');
  assert.equal(parses, 3, 'the error-namespace probe is reused');
});

test('recognizes SPL from where a search starts, keeping prose and Markdown about SPL as text', () => {
  for (const content of [
    'index=main sourcetype=access_combined | stats count by host',
    'index=web sourcetype=access_combined status=500',
    'search index=web error | timechart span=1h count',
    '| tstats count where index=* by sourcetype',
    '| makeresults\n| eval now=now()',
    '"connection refused" | stats count by host | sort - count',
    'error ```ignore | stats count``` | stats count by host | sort - count',
    'error | `my_macro(x)` | stats count by host | sort - count',
    '```Failed logins```\nindex=auth action=failure\n| stats count by user'
  ]) assert.equal(detect(content), 'SPL', content);
  for (const content of [
    'index=_internal',
    'We set index=3 yesterday.',
    'Use the | stats command | and stuff',
    'error OR fail* | top limit=5 host'
  ]) assert.equal(detect(content), 'TXT', content);
  for (const content of [
    '| from | to |\n| --- | --- |\n| a | b |',
    '| name | stats |\n| --- | --- |\n| a | b |',
    '# Splunk notes\n\nRun `| stats count` then `| sort - count`.',
    'Run `| stats count` then `| sort - count`.',
    'Use `index=web | stats count | sort - count` to see the busiest hosts.',
    'Use ``index=web | stats count | sort - count`` to see the busiest hosts.',
    '```text\nNotes\n```\nerror | stats count | sort - count',
    '```spl\nindex=main | stats count\n```\nThat is the query.'
  ]) assert.equal(detect(content), 'MD', content);
});
