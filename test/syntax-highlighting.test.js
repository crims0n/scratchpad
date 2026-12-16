// SPDX-License-Identifier: GPL-3.0-or-later

import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import test from "node:test";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { JSDOM } from "jsdom";
import { createEditorDecorationBuilder, highlightPreviewCode } from "../src/syntax-highlighting.js";

const context = vm.createContext({});
vm.runInContext(readFileSync(new URL("../src/vendor/highlight.min.js", import.meta.url), "utf8"), context);
const highlighter = context.hljs;
const tokens = (text, options = {}) => createEditorDecorationBuilder()(text, { highlighter, ...options });
const colored = (text, ranges, className) => ranges.filter(range => range.className === className)
  .map(range => text.slice(range.start, range.end));

test("bundled grammars provide source ranges for JSON, XML, and YAML", () => {
  const json = '{"name":"<unsafe>😀", "count":42, "enabled":true, "items":null}';
  const ranges = tokens(json, { format: "JSON" });
  assert.equal(colored(json, ranges, "syntax-key")[0], '"name"');
  assert.equal(colored(json, ranges, "syntax-string")[0], '"<unsafe>😀"');
  assert.deepEqual(colored(json, ranges, "syntax-number"), ["42"]);
  assert.deepEqual(colored(json, ranges, "syntax-literal"), ["true", "null"]);
  const xml = '<note enabled="true"><!-- comment --><text>&amp;😀</text></note>';
  const xmlRanges = tokens(xml, { format: "XML" });
  assert.deepEqual(colored(xml, xmlRanges, "syntax-key"), ["enabled"]);
  assert.deepEqual(colored(xml, xmlRanges, "syntax-comment"), ["<!-- comment -->"]);
  assert.ok(colored(xml, xmlRanges, "syntax-tag").length);
  const yaml = 'name: Scratchpad\r\nenabled: true\r\ncount: 42\r\n# comment\r\n';
  const yamlRanges = tokens(yaml, { format: "YAML" });
  assert.equal(colored(yaml, yamlRanges, "syntax-key")[0], "name:");
  assert.deepEqual(colored(yaml, yamlRanges, "syntax-literal"), ["true"]);
  assert.deepEqual(colored(yaml, yamlRanges, "syntax-number"), ["42"]);
  assert.deepEqual(colored(yaml, yamlRanges, "syntax-comment"), ["# comment"]);
});

test("bundled SPL grammar colors commands, fields, functions, strings, macros, and comments", () => {
  const spl = 'index=web sourcetype="access" earliest=-24h ```slow```\n| eval ms=round(duration*1000, 2)\n| stats count AS hits by host\n| `my_macro(x)`';
  const ranges = tokens(spl, { format: "SPL" });
  assert.deepEqual(colored(spl, ranges, "syntax-literal"), ["eval", "stats", "AS", "by"]);
  assert.deepEqual(colored(spl, ranges, "syntax-code"), ["index", "sourcetype", "earliest", "ms"]);
  assert.deepEqual(colored(spl, ranges, "syntax-emphasis"), ["round"]);
  assert.deepEqual(colored(spl, ranges, "syntax-string"), ['"access"']);
  assert.deepEqual(colored(spl, ranges, "syntax-number"), ["1000", "2"]);
  assert.deepEqual(colored(spl, ranges, "syntax-comment"), ["```slow```"]);
  assert.deepEqual(colored(spl, ranges, "syntax-meta"), ["`my_macro(x)`"]);
  assert.equal(colored(spl, ranges, "syntax-punctuation").length, 3);
});

test("SPL highlighting keeps qualified field names whole", () => {
  const spl = 'index=web | where host.name = "example" AND source:type != "access"';
  const ranges = tokens(spl, { format: "SPL" });
  assert.deepEqual(colored(spl, ranges, "syntax-code"), ["index", "host.name", "source:type"]);
});

test("SPL highlighting stays fast on long identifier runs", () => {
  const longWord = "a".repeat(20000);
  const start = performance.now();
  assert.deepEqual(tokens(longWord, { format: "SPL" }), []);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 250, `SPL highlighting took ${elapsed.toFixed(1)} ms`);
});

test("labeled spl and splunk preview fences use the bundled SPL grammar", () => {
  const dom = new JSDOM(`<main><pre><code class="language-spl">index=main | stats count</code></pre><pre><code class="language-splunk">| makeresults</code></pre></main>`);
  const container = dom.window.document.querySelector("main");
  assert.equal(highlightPreviewCode(container, highlighter), 2);
  assert.deepEqual([...container.querySelectorAll(".hljs-keyword")].map(node => node.textContent), ["stats", "makeresults"]);
  assert.equal(container.textContent, "index=main | stats count| makeresults");
});

test("CSV colors repeat by column, respecting quoted commas, escaped quotes, and multiline cells", () => {
  const text = 'name,description,count,extra\r\nAlice,"Hello, ""world""\n# heading",42,tail\r\n';
  const ranges = tokens(text, { format: "CSV" });
  assert.deepEqual(colored(text, ranges, "syntax-csv-0"), ["name", "extra", "Alice", "tail"]);
  assert.deepEqual(colored(text, ranges, "syntax-csv-1"), ["description", '"Hello, ""world""\n# heading"']);
  assert.deepEqual(colored(text, ranges, "syntax-csv-2"), ["count", "42"]);
  assert.equal(colored(text, ranges, "syntax-punctuation").length, 6);
  assert.deepEqual(colored(text, ranges, "syntax-heading"), []);
});

test("TXT and disabled syntax stay plain while Find and Compare keep source offsets", () => {
  for (const options of [{ format: "TXT" }, { format: "JSON", syntaxEnabled: false }]) {
    const text = '# **literal** <unsafe>';
    const ranges = tokens(text, { ...options,
      matches: [{ start: 3, end: 10 }], activeMatchIndex: 0,
      decorations: [{ start: 3, end: 10, className: "diff-text-added" }]
    });
    assert.equal(ranges.some(range => range.className.startsWith("syntax-")), false);
    assert.equal(colored(text, ranges, "find-match active-match")[0], "*litera");
    assert.deepEqual(colored(text, ranges, "diff-text-added"), ["*litera"]);
  }
});

test("structured syntax, Find, and Compare retain independent UTF-16 ranges", () => {
  const text = '{"emoji":"😀", "count":42}';
  const start = text.indexOf("42");
  const ranges = tokens(text, { format: "JSON", matches: [{ start, end: start + 2 }], activeMatchIndex: 0,
    decorations: [{ start: start + 1, end: start + 2, className: "diff-text-added" }]
  });
  assert.deepEqual(colored(text, ranges, "syntax-number"), ["42"]);
  assert.deepEqual(colored(text, ranges, "find-match active-match"), ["42"]);
  assert.deepEqual(colored(text, ranges, "diff-text-added"), ["2"]);
});

test("missing, failing, or unexpected highlighter output falls back to uncolored source", () => {
  for (const faulty of [
    {},
    { getLanguage: () => true, highlight: () => { throw new Error("failed"); } },
    { getLanguage: () => true, highlight: () => ({ value: "changed" }) },
    { getLanguage: () => true, highlight: () => ({ value: '<img onerror="alert(1)">&lt;unsafe&gt;' }) },
    { getLanguage: () => true, highlight: () => ({ value: '<span class="hljs-tag">&lt;unsafe&gt;' }) },
    { getLanguage: () => true, highlight: () => ({ value: '&lt;unsafe&gt;</span>' }) },
    { getLanguage: () => true, highlight: () => ({ value: '<span class="hljs-tag" onclick="alert(1)">&lt;unsafe&gt;</span>' }) }
  ]) assert.deepEqual(tokens("<unsafe>", { format: "XML", highlighter: faulty }), []);
});

test("entity decoding preserves literal ampersands, quotes, Unicode, and whitespace", () => {
  const text = JSON.stringify({ value: "' & < > \" &lt; \r \n \t 😀" });
  assert.deepEqual(colored(text, tokens(text, { format: "JSON" }), "syntax-string"), [text.slice(text.indexOf(":") + 1, -1)]);
});

test("per-pane cache avoids parsing unchanged text and invalidates on edits, formats, and toggles", () => {
  let calls = 0;
  const counting = {
    getLanguage: language => highlighter.getLanguage(language),
    highlight: (text, options) => { calls += 1; return highlighter.highlight(text, options); }
  };
  const primary = createEditorDecorationBuilder(), secondary = createEditorDecorationBuilder();
  const options = { format: "JSON", highlighter: counting }, text = '{"count":42}';
  assert.deepEqual(primary(text, options), primary(text, options));
  primary(text, { ...options, matches: [{ start: 9, end: 11 }], decorations: [{ start: 9, end: 11, className: "diff-text-added" }] });
  assert.equal(calls, 1);
  secondary(text, options); assert.equal(calls, 2);
  primary('{"count":43}', options); assert.equal(calls, 3);
  primary('{"count":43}', { ...options, format: "YAML" }); assert.equal(calls, 4);
  primary(text, { ...options, syntaxEnabled: false }); assert.equal(calls, 4);
  primary(text, options); assert.equal(calls, 5);
});

test("Markdown syntax ranges color headings, inline markup, and fenced code", () => {
  const text = "# Heading\n- [ ] A **strong** [link](https://example.com)\n```js\nconst answer = 42;\n```";
  const ranges = tokens(text, { format: "MD" });
  assert.deepEqual(colored(text, ranges, "syntax-heading"), ["Heading"]);
  assert.deepEqual(colored(text, ranges, "syntax-emphasis"), ["**strong**"]);
  assert.deepEqual(colored(text, ranges, "syntax-link"), ["[link](https://example.com)"]);
  assert.deepEqual(colored(text, ranges, "syntax-code-block"), ["const answer = 42;"]);
});

test("Markdown highlights a triple-backtick inline span without opening a fence", () => {
  const text = "```inline```\n```unmatched``\n# Heading";
  const ranges = tokens(text, { format: "MD" });
  assert.deepEqual(colored(text, ranges, "syntax-code"), ["```inline```"]);
  assert.deepEqual(colored(text, ranges, "syntax-code-block"), []);
  assert.deepEqual(colored(text, ranges, "syntax-heading"), ["Heading"]);
});

test("Markdown code highlighting ends when its blockquote ends", () => {
  const text = [
    "> ```js", "> > ```", "> const outer = 1;", "# Heading",
    "> > ~~~foo`bar", ">>const nested = 2;", "> **parent**"
  ].join("\n");
  const ranges = tokens(text, { format: "MD" });
  assert.deepEqual(colored(text, ranges, "syntax-code-block"), ["> ```", "const outer = 1;", "const nested = 2;"]);
  assert.deepEqual(colored(text, ranges, "syntax-heading"), ["Heading"]);
  assert.deepEqual(colored(text, ranges, "syntax-emphasis"), ["**parent**"]);
});

test("presentation ranges clamp offsets and discard unsupported decoration classes", () => {
  const text = "# changed heading";
  const ranges = tokens(text, { matches: [{ start: -5, end: 9 }, { start: NaN, end: 10 }], activeMatchIndex: 0,
    decorations: [
      { start: 0, end: Infinity, className: "diff-line-removed" },
      { start: 2, end: 9, className: "diff-text-removed" },
      { start: 0, end: 2, className: 'unsafe" onclick="alert(1)' }
    ]
  });
  assert.ok(ranges.every(range => range.start >= 0 && range.end <= text.length && range.end > range.start));
  assert.deepEqual(colored(text, ranges, "find-match active-match"), ["# changed"]);
  assert.deepEqual(colored(text, ranges, "diff-line-removed"), [text]);
  assert.deepEqual(colored(text, ranges, "diff-text-removed"), ["changed"]);
  assert.equal(ranges.some(range => range.className.includes("onclick")), false);
});

test("preview highlighting only processes supported, explicitly labeled fences", () => {
  const dom = new JSDOM(`
    <main>
      <pre><code class="language-js">const value = &lt;unsafe&gt;;</code></pre>
      <pre><code class="language-madeup">plain</code></pre>
      <pre><code>unlabeled</code></pre>
    </main>
  `);
  const calls = [];
  const highlighter = {
    getLanguage: (language) => language === "js",
    highlight: (code, options) => {
      calls.push({ code, options });
      return { value: '<span class="hljs-keyword">const</span> value = &lt;unsafe&gt;;' };
    }
  };
  const container = dom.window.document.querySelector("main");

  assert.equal(highlightPreviewCode(container, highlighter), 1);
  assert.deepEqual(calls, [{
    code: "const value = <unsafe>;",
    options: { language: "js", ignoreIllegals: true }
  }]);
  assert.equal(container.querySelector(".language-js").classList.contains("hljs"), true);
  assert.equal(container.querySelector(".hljs-keyword").textContent, "const");
  assert.equal(container.querySelector(".language-madeup").textContent, "plain");
});

test("formats never resolve a highlight language through Object.prototype", () => {
  for (const format of ["toString", "constructor", "__proto__", "valueOf"]) {
    assert.doesNotThrow(() => tokens('{"a": 1}', { format }), format);
    assert.equal(tokens('{"a": 1}', { format }).some(range => range.className?.startsWith("syntax-")), false, format);
  }
});

test("Markdown emphasis pairs matching delimiters, allows one-character content, and ignores intraword underscores", () => {
  const emphasis = text => colored(text, tokens(text, { format: "MD" }), "syntax-emphasis");
  assert.deepEqual(emphasis("x **a** y"), ["**a**"]);
  assert.deepEqual(emphasis("__a__ and ~~b~~"), ["__a__", "~~b~~"]);
  assert.deepEqual(emphasis("**foo__ bar"), []);
  assert.deepEqual(emphasis("snake_case_identifiers and x__y__z"), []);
  assert.deepEqual(emphasis("_em_ and a*b*c"), ["_em_", "*b*"]);
  assert.deepEqual(emphasis("** alone ** and ****"), []);
  // Unclosed or mismatched backtick runs never open a span in the middle of a run.
  const code = text => colored(text, tokens(text, { format: "MD" }), "syntax-code");
  assert.deepEqual(code("```a`` `c`"), ["`c`"]);
  assert.deepEqual(code("``a` b"), []);
});

test("very large documents skip syntax colours but keep Find marks", async () => {
  const { MAX_HIGHLIGHT_CHARACTERS } = await import("../src/syntax-highlighting.js");
  const large = "**bold** ".repeat(Math.ceil((MAX_HIGHLIGHT_CHARACTERS + 1) / 9));
  const ranges = tokens(large, { format: "MD", matches: [{ start: 0, end: 4 }] });
  assert.deepEqual(ranges.map(range => range.className), ["find-match"]);
  assert.ok(tokens("**bold**", { format: "MD" }).some(range => range.className === "syntax-emphasis"));
});
