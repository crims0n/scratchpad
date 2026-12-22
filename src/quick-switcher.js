// SPDX-License-Identifier: GPL-3.0-or-later

export function createQuickSwitcher({ backdrop, getState, getNoteFormat, onSelect, onVisibilityChange, trapModalFocus }) {
  const dialog = backdrop.querySelector("[role='dialog']");
  const input = dialog.querySelector("[role='combobox']");
  const list = dialog.querySelector("[role='listbox']");
  const status = dialog.querySelector("[role='status']");
  const closeButton = dialog.querySelector("button");
  const document = dialog.ownerDocument;
  let previousFocus = null;
  let results = [];
  let selectedIndex = -1;

  const isOpen = () => previousFocus !== null;

  function selectIndex(index, scroll = true) {
    list.children[selectedIndex]?.setAttribute("aria-selected", "false");
    selectedIndex = index;
    const option = list.children[index];
    if (option) {
      option.setAttribute("aria-selected", "true");
      input.setAttribute("aria-activedescendant", option.id);
      if (scroll) option.scrollIntoView?.({ block: "nearest" });
    } else {
      input.removeAttribute("aria-activedescendant");
    }
  }

  function makeOption(result, index) {
    const option = document.createElement("li");
    option.id = `quick-switcher-option-${index}`;
    option.setAttribute("role", "option");
    option.setAttribute("aria-selected", "false");
    option.dataset.index = String(index);

    const title = document.createElement("span");
    title.className = "quick-switcher-title";
    title.textContent = result.title;
    title.title = result.title;
    const folder = document.createElement("span");
    folder.className = "quick-switcher-folder";
    folder.textContent = result.folder;
    folder.title = result.folder;
    option.append(title, folder);
    if (result.note.isPinned) {
      const pinned = document.createElement("span");
      pinned.className = "quick-switcher-pinned";
      pinned.textContent = "Pinned";
      option.append(pinned);
    }
    const format = document.createElement("span");
    format.className = "note-format-badge";
    format.textContent = result.format;
    option.append(format);
    return option;
  }

  function render(keepNoteId) {
    const { notes, folders, currentNoteId } = getState();
    const folderNames = new Map(folders.map(folder => [folder.id, folder.name]));
    const tokens = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    results = [];
    for (const note of notes) {
      const title = note.title || "Untitled Scratchpad";
      const folder = folderNames.get(note.folderId) ?? "Top level";
      const format = getNoteFormat(note);
      const titleKey = title.toLowerCase();
      const folderKey = folder.toLowerCase();
      const formatKey = format.toLowerCase();
      if (!tokens.every(token => titleKey.includes(token) || folderKey.includes(token) || formatKey.includes(token))) continue;
      const titleMatches = tokens.filter(token => titleKey.includes(token)).length;
      results.push({ note, title, folder, format, titleMatches });
    }
    results.sort((a, b) => b.titleMatches - a.titleMatches
      || Number(b.note.id === currentNoteId) - Number(a.note.id === currentNoteId)
      || b.note.updatedAt - a.note.updatedAt);
    const options = document.createDocumentFragment();
    results.forEach((result, index) => options.append(makeOption(result, index)));
    list.replaceChildren(options);
    selectedIndex = -1;
    const existingIndex = results.findIndex(({ note }) => note.id === keepNoteId);
    if (existingIndex === -1) list.scrollTop = 0;
    selectIndex(results.length ? Math.max(0, existingIndex) : -1, existingIndex >= 0);
    status.textContent = results.length === 0
      ? (notes.length ? "No matching scratchpads." : "No scratchpads in this collection.")
      : `${results.length} scratchpad${results.length === 1 ? "" : "s"} found.`;
  }

  function open(opener = document.activeElement) {
    previousFocus = opener;
    input.value = "";
    backdrop.style.display = "flex";
    backdrop.setAttribute("aria-hidden", "false");
    input.setAttribute("aria-expanded", "true");
    onVisibilityChange();
    render();
    input.focus({ preventScroll: true });
  }

  function close({ restoreFocus = true } = {}) {
    if (!isOpen()) return;
    const opener = previousFocus;
    previousFocus = null;
    backdrop.style.display = "none";
    backdrop.setAttribute("aria-hidden", "true");
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    list.replaceChildren();
    results = [];
    selectedIndex = -1;
    onVisibilityChange();
    if (restoreFocus && opener.isConnected) opener.focus({ preventScroll: true });
  }

  function activate(index, toSecondary) {
    const result = results[index];
    if (!result) return;
    const message = onSelect(result.note.id, toSecondary);
    if (message) status.textContent = message;
  }

  input.addEventListener("input", () => render());
  closeButton.addEventListener("click", () => close());
  list.addEventListener("click", event => {
    const option = event.target.closest("[role='option']");
    if (option) activate(Number(option.dataset.index), event.metaKey || event.ctrlKey);
  });
  backdrop.addEventListener("click", event => {
    if (event.target === backdrop) close();
  });
  backdrop.addEventListener("contextmenu", event => event.stopPropagation());
  dialog.addEventListener("keydown", event => {
    if (event.isComposing) {
      event.stopPropagation();
      return;
    }
    if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
      trapModalFocus(event, dialog);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if (event.target === input && !event.altKey && !event.shiftKey) {
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        activate(selectedIndex, event.metaKey || event.ctrlKey);
      } else if (!event.ctrlKey && !event.metaKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        if (results.length) {
          const step = event.key === "ArrowDown" ? 1 : -1;
          selectIndex((selectedIndex + step + results.length) % results.length);
        }
      }
    }
  });

  return {
    open, close, isOpen,
    refresh() {
      if (isOpen()) render(results[selectedIndex]?.note.id);
    }
  };
}
