// SPDX-License-Identifier: GPL-3.0-or-later

export function noteExportFilename(title, extension) {
  const candidate = String(title || "note").normalize("NFC")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "")
    .match(/^.{0,80}/su)[0];
  // Bound the UTF-8 filename length without splitting an astral letter.
  const encoder = new TextEncoder();
  let stem = "";
  let bytes = 0;
  for (const character of candidate) {
    bytes += encoder.encode(character).length;
    if (bytes > 240) break;
    stem += character;
  }
  stem = stem.replace(/-+$/g, "") || "note";
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])$/i.test(stem)) stem = `note-${stem}`;
  return `${stem}.${extension}`;
}

export function downloadNoteFile(content, filename, type) {
  const link = document.createElement("a");
  if (link.download === undefined) throw new Error("File downloads are unavailable");
  const url = URL.createObjectURL(new Blob([content], { type }));
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Give the browser time to consume the download before releasing it.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
