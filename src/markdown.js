// SPDX-License-Identifier: GPL-3.0-or-later

const MARKDOWN_ALLOWED_TAGS = new Set([
  "a", "blockquote", "br", "code", "del", "em", "h1", "h2", "h3", "h4",
  "h5", "h6", "hr", "img", "input", "li", "ol", "p", "pre", "strong",
  "table", "tbody", "td", "th", "thead", "tr", "ul"
]);

const MARKDOWN_DROP_CONTENT_TAGS = new Set([
  "audio", "base", "button", "canvas", "embed", "form", "iframe", "link",
  "math", "meta", "object", "script", "select", "style", "svg", "textarea",
  "video"
]);

const MARKDOWN_ALLOWED_ATTRIBUTES = {
  a: new Set(["href", "title"]),
  code: new Set(["class"]),
  img: new Set(["alt", "src", "title"]),
  input: new Set(["checked", "disabled", "type"]),
  ol: new Set(["start"]),
  td: new Set(["align"]),
  th: new Set(["align"])
};

// ASCII control characters (including tab, CR, LF and NUL) are never part of
// a link Scratchpad will render or hand to the operating system. Browsers
// silently drop some of them, so accepting them would let the checked value
// differ from the one that is used.
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const IMAGE_DATA_URL = /^data:image\/(png|gif|jpe?g|webp);base64,/i;
const EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

// Returns the exact string to use for a safe link or image source, or null.
// Validation and use share one value: links are parsed as absolute URLs and
// returned as parsed.href, so a value such as "http ://x" cannot pass as http
// and then resolve as a relative path.
export function normalizeMarkdownUrl(value, isImage = false) {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || CONTROL_CHARACTERS.test(trimmed)) return null;

  if (isImage) return IMAGE_DATA_URL.test(trimmed) ? trimmed : null;
  if (trimmed.startsWith("#")) return trimmed;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  return EXTERNAL_PROTOCOLS.has(parsed.protocol) ? parsed.href : null;
}

export function isSafeMarkdownUrl(value, isImage = false) {
  return normalizeMarkdownUrl(value, isImage) !== null;
}

// Decides what clicking a link in the rendered preview should do. Kept apart
// from the DOM so the policy that hands URLs to the operating system can be
// tested on its own.
export function resolveLinkAction(href) {
  const url = normalizeMarkdownUrl(href);
  // In-document anchors are inert: no heading ids are generated and the
  // sanitizer strips id attributes, so there is nothing to jump to. They are
  // still called out here so they are never mistaken for something to hand to
  // the operating system.
  if (url === null || url.startsWith("#")) return { kind: "ignore" };
  return { kind: "external", url };
}

export function sanitizeMarkdownHtml(html) {
  const template = document.createElement("template");
  template.innerHTML = html;

  const elements = Array.from(template.content.querySelectorAll("*"));
  elements.forEach(element => {
    const tag = element.tagName.toLowerCase();

    if (MARKDOWN_DROP_CONTENT_TAGS.has(tag)) {
      element.remove();
      return;
    }
    if (!MARKDOWN_ALLOWED_TAGS.has(tag)) {
      // Spreading a huge child list into replaceWith() can exceed the
      // engine's argument limit. Moving children into a fragment stays linear.
      const children = element.ownerDocument.createDocumentFragment();
      while (element.firstChild) children.appendChild(element.firstChild);
      element.replaceWith(children);
      return;
    }

    const allowedAttributes = MARKDOWN_ALLOWED_ATTRIBUTES[tag] || new Set();
    Array.from(element.attributes).forEach(attribute => {
      if (!allowedAttributes.has(attribute.name.toLowerCase())) {
        element.removeAttribute(attribute.name);
      }
    });

    if (tag === "a") {
      const href = normalizeMarkdownUrl(element.getAttribute("href"));
      if (href === null) {
        element.removeAttribute("href");
      } else {
        element.setAttribute("href", href);
        element.setAttribute("target", "_blank");
        element.setAttribute("rel", "noopener noreferrer");
      }
    }

    if (tag === "img") {
      const src = normalizeMarkdownUrl(element.getAttribute("src"), true);
      if (src === null) {
        element.remove();
        return;
      }
      element.setAttribute("src", src);
      element.setAttribute("loading", "lazy");
      element.setAttribute("referrerpolicy", "no-referrer");
    }

    if (tag === "input") {
      if (element.getAttribute("type") !== "checkbox") {
        element.remove();
        return;
      }
      element.setAttribute("disabled", "");
    }

    if ((tag === "td" || tag === "th") && element.hasAttribute("align")) {
      const align = element.getAttribute("align").toLowerCase();
      if (["left", "center", "right"].includes(align)) {
        // Exported HTML matches these with case-sensitive attribute selectors.
        element.setAttribute("align", align);
      } else {
        element.removeAttribute("align");
      }
    }

    if (tag === "code" && element.hasAttribute("class")) {
      const safeClasses = element.className
        .split(/\s+/)
        .filter(className => /^language-[a-z0-9_-]+$/i.test(className));
      if (safeClasses.length > 0) {
        element.className = safeClasses.join(" ");
      } else {
        element.removeAttribute("class");
      }
    }
  });

  template.content.querySelectorAll("li").forEach(listItem => {
    const firstChild = listItem.firstElementChild;
    const checkbox = firstChild?.matches('input[type="checkbox"]')
      ? firstChild
      : firstChild?.tagName === "P"
        ? firstChild.firstElementChild
        : null;

    if (checkbox?.matches('input[type="checkbox"]')) {
      listItem.classList.add("task-list-item");
    }
  });

  return template.innerHTML;
}

export function renderMarkdown(rawText, emptyFallback = "", markedApi = globalThis.window?.marked) {
  if (!markedApi) return "";
  const source = rawText || emptyFallback;
  if (typeof markedApi.parse === "function") {
    return sanitizeMarkdownHtml(markedApi.parse(source));
  }
  if (typeof markedApi === "function") {
    return sanitizeMarkdownHtml(markedApi(source));
  }
  throw new Error("Markdown parser is unavailable");
}
