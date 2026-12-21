// SPDX-License-Identifier: GPL-3.0-or-later

// The app CSP's style-src has no 'unsafe-inline', so a style element only
// applies if it carries the page's nonce. Tauri replaces the
// __TAURI_STYLE_NONCE__ token in each served HTML page with a fresh random
// number and adds it to style-src; pages expose it in this meta tag for the
// two styles that must be elements: CodeMirror's generated theme and the print
// preview's document styles. Note HTML can't carry a nonce through the
// sanitizer, and a page without Tauri (tests, a plain browser) gets "".
export function styleNonce(doc = document) {
  const value = doc.querySelector('meta[name="style-nonce"]')?.getAttribute("content") ?? "";
  return /^\d+$/.test(value) ? value : "";
}
