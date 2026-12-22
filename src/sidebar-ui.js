// SPDX-License-Identifier: GPL-3.0-or-later

import { PINNED_SECTION_ID, UNFILED_SECTION_ID, groupNotesByFolder, noteSectionId } from "./folders.js";
import { isNotePinned } from "./note-order.js";
import { getNotePreview } from "./note-preview.js";

const SIDEBAR_SEARCH_DEBOUNCE_MS = 150;

function folderIconMarkup() {
  return `<svg class="note-folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M3 6.75A1.75 1.75 0 014.75 5h4l2 2h8.5A1.75 1.75 0 0121 8.75v8.5A1.75 1.75 0 0119.25 19H4.75A1.75 1.75 0 013 17.25V6.75z" />
  </svg>`;
}

export function createSidebarUi({
  noteList, sidebar, searchInput, splitDropOverlay, getState, getNoteFormat,
  isMutationBlocked, isRefreshBlocked, actions
}) {
  const document = noteList.ownerDocument;
  const window = document.defaultView;

  let cancelSidebarDrag = null;
  let searchTimer = null;
  let fullRefreshPending = false;
  let renderedQuery = "";
  let renderedActiveId = null;
  const dirtyNoteIds = new Set();
  const rows = new Map();
  const folderToggles = new Map();

  const normalizeQuery = (value) => value.trim().toLocaleLowerCase();
  const matches = (note, query) => !query || note.title.toLocaleLowerCase().includes(query) ||
    note.content.toLocaleLowerCase().includes(query);
  const hasPendingRefresh = () => fullRefreshPending || dirtyNoteIds.size > 0;

  function trackSidebarDrag(pointerId, { move, drop, cleanup }) {
    function finish(dropped) {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerCancel);
      window.removeEventListener("blur", onBlur);
      cancelSidebarDrag = null;
      cleanup(dropped);
    }

    function onPointerMove(event) {
      if (event.pointerId === pointerId) move(event);
    }

    function onPointerUp(event) {
      if (event.pointerId !== pointerId) return;
      finish(true);
      drop();
      // Let the click from this pointer sequence reach the original row first.
      if (hasPendingRefresh()) setTimeout(flushRefresh, 0);
    }

    function onPointerCancel(event) {
      if (event.pointerId === pointerId) onBlur();
    }

    function onBlur() {
      finish(false);
      flushRefresh();
    }

    cancelSidebarDrag = () => finish(false);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerCancel);
    window.addEventListener("blur", onBlur);
  }

  function createNoteRow(note, sectionId, state) {
    const item = document.createElement("li");
    item.className = "note-item";
    item.dataset.id = note.id;
    item.tabIndex = 0;
    item.innerHTML = `
      <div class="note-item-header">
        <span class="note-item-title"></span>
        <div class="note-item-actions">
          <button type="button" class="note-item-pin">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 17v5M5 17h14M15 3.5l5.5 5.5-3 1.5-4 4-1.5 3-5-5 3-1.5 4-4L15 3.5z" />
            </svg>
          </button>
          <button type="button" class="note-item-delete" title="Delete scratchpad">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>
      </div>
      <div class="note-item-snippet"></div>
      <div class="note-item-meta">
        <span class="note-item-date"></span>
        <span class="note-format-badge" aria-hidden="true"></span>
      </div>
    `;
    const row = {
      item,
      sectionId,
      title: item.querySelector(".note-item-title"),
      pin: item.querySelector(".note-item-pin"),
      remove: item.querySelector(".note-item-delete"),
      snippet: item.querySelector(".note-item-snippet"),
      date: item.querySelector(".note-item-date"),
      badge: item.querySelector(".note-format-badge")
    };
    rows.set(note.id, row);
    updateNoteRow(row, note, state);
    markActive(row, state.activeNoteId === note.id);
    return item;
  }

  function updateNoteRow({ item, title, pin, remove, snippet, date, badge }, note, { notePreviewLines, readOnly }) {
    const pinned = isNotePinned(note);
    const format = getNoteFormat(note);
    const pinAction = pinned ? "Unpin" : "Pin";
    item.classList.toggle("pinned", pinned);
    item.dataset.pinned = String(pinned);
    item.title = `Detected format: ${format}`;
    item.setAttribute("aria-label", `Open ${pinned ? "pinned " : ""}${note.title}, detected format ${format}`);
    title.textContent = note.title;
    pin.title = pinned ? "Unpin scratchpad" : "Pin scratchpad to top";
    pin.setAttribute("aria-label", `${pinAction} ${note.title}`);
    pin.setAttribute("aria-pressed", String(pinned));
    remove.setAttribute("aria-label", `Delete ${note.title}`);
    pin.disabled = remove.disabled = readOnly;
    snippet.textContent = getNotePreview(note, notePreviewLines, format);
    date.textContent = new Date(note.updatedAt).toLocaleDateString(undefined, {
      month: "short", day: "numeric", hour: "2-digit", minute: "2-digit"
    });
    badge.textContent = format;
  }

  function markActive(row, active) {
    if (!row) return;
    row.item.classList.toggle("active", active);
    if (active) row.item.setAttribute("aria-current", "true");
    else row.item.removeAttribute("aria-current");
  }

  function selectActive(noteId) {
    if (renderedActiveId !== noteId) {
      markActive(rows.get(renderedActiveId), false);
      renderedActiveId = noteId;
      markActive(rows.get(noteId), true);
    }
    if (normalizeQuery(searchInput.value) !== renderedQuery) requestRefresh();
  }

  function startNoteDrag(event, item, note) {
    const pointerId = event.pointerId;
    try {
      item.setPointerCapture(pointerId);
    } catch (err) {}

    const startX = event.clientX;
    const startY = event.clientY;
    let hasDragged = false;
    let dragAvatar = null;
    let dropTarget = null;
    let dropPosition = "bottom";
    let isOverSplitDropZone = false;
    let sidebarRight = 0;
    let highlighted = null;

    // Only the element currently marked as a drop target carries a marker
    // class, so moving it never sweeps every row in the sidebar.
    function setDropHighlight(element, ...classNames) {
      if (highlighted && highlighted !== element) {
        highlighted.classList.remove("drag-over-top", "drag-over-bottom", "drag-over-folder");
      }
      highlighted = element;
      if (!element) return;
      element.classList.remove("drag-over-top", "drag-over-bottom", "drag-over-folder");
      element.classList.add(...classNames);
    }

    function onPointerMove(moveEvent) {
      const dx = moveEvent.clientX - startX;
      const dy = moveEvent.clientY - startY;

      // 4px threshold to distinguish normal click from dragging
      if (!hasDragged && Math.hypot(dx, dy) > 4) {
        hasDragged = true;
        item.dataset.justDragged = "true";
        item.classList.add("dragging");

        dragAvatar = item.cloneNode(true);
        dragAvatar.className = "note-item drag-avatar";
        dragAvatar.style.width = `${item.offsetWidth}px`;
        dragAvatar.style.position = "fixed";
        dragAvatar.style.pointerEvents = "none";
        dragAvatar.style.zIndex = "9999";
        dragAvatar.style.opacity = "0.9";
        dragAvatar.style.left = `${moveEvent.clientX - 20}px`;
        dragAvatar.style.top = `${moveEvent.clientY - 20}px`;
        // The sidebar does not resize during a drag; measure it once.
        sidebarRight = sidebar.getBoundingClientRect().right;
        document.body.appendChild(dragAvatar);
      }

      if (hasDragged && dragAvatar) {
        // Read layout before writing anything, so each move costs at most one
        // layout. The avatar ignores pointer events, so it never hides the
        // element under the cursor from elementFromPoint.
        const isPastSidebar = moveEvent.clientX > (sidebarRight + 10);
        const elemBelow = isPastSidebar ? null : document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
        const targetItem = elemBelow ? elemBelow.closest(".note-item:not(.drag-avatar)") : null;
        const targetFolder = elemBelow ? elemBelow.closest(".note-folder-header[data-accept-notes='true']") : null;
        const { notes, folders } = getState();
        const targetNote = targetItem
          ? notes.find(candidate => candidate.id === targetItem.getAttribute("data-id"))
          : null;
        const isSameSection = targetNote && (
          noteSectionId(targetNote, folders) === noteSectionId(note, folders)
        );
        const canDropOnItem = Boolean(
          targetNote &&
          targetItem !== item &&
          (isSameSection || !isNotePinned(targetNote))
        );
        const targetRect = canDropOnItem ? targetItem.getBoundingClientRect() : null;

        dragAvatar.style.left = `${moveEvent.clientX - 20}px`;
        dragAvatar.style.top = `${moveEvent.clientY - 20}px`;

        if (isPastSidebar) {
          // Dragging over the editor workspace!
          setDropHighlight(null);
          dropTarget = null;
          isOverSplitDropZone = true;
          splitDropOverlay.style.display = "flex";
        } else {
          // Inside the sidebar list: Reordering mode
          isOverSplitDropZone = false;
          splitDropOverlay.style.display = "none";

          if (canDropOnItem) {
            dropTarget = targetItem;
            const isTop = (moveEvent.clientY - targetRect.top) < (targetRect.height / 2);
            dropPosition = isTop ? "top" : "bottom";
            setDropHighlight(targetItem, isTop ? "drag-over-top" : "drag-over-bottom");
          } else if (targetFolder) {
            dropTarget = targetFolder;
            dropPosition = "folder";
            setDropHighlight(targetFolder, "drag-over-folder");
          } else {
            setDropHighlight(null);
            dropTarget = null;
          }
        }
      }
    }

    function cleanupPointerDrag(dropped) {
      try {
        item.releasePointerCapture(pointerId);
      } catch (err) {}

      dragAvatar?.remove();
      splitDropOverlay.style.display = "none";
      item.classList.remove("dragging");
      setDropHighlight(null);
      if (dropped && item.dataset.justDragged) {
        setTimeout(() => { delete item.dataset.justDragged; }, 0);
      } else {
        delete item.dataset.justDragged;
      }
    }

    function onPointerUp() {
      if (!hasDragged || isMutationBlocked()) return;
      if (isOverSplitDropZone) {
        actions.openToSide(note.id);
      } else if (dropTarget && dropPosition === "folder") {
        const sectionId = dropTarget.dataset.sectionId;
        actions.moveNote(note.id, sectionId === UNFILED_SECTION_ID ? null : sectionId);
      } else if (dropTarget) {
        actions.reorderNote(note.id, dropTarget.dataset.id, dropPosition);
      }
    }

    trackSidebarDrag(pointerId, { move: onPointerMove, drop: onPointerUp, cleanup: cleanupPointerDrag });
  }

  function startFolderDrag(event, header, folderId) {
    const pointerId = event.pointerId;
    const startX = event.clientX;
    const startY = event.clientY;
    let hasDragged = false;
    let hasPointerCapture = false;
    let avatar = null;
    let targetHeader = null;

    function onPointerMove(moveEvent) {
      if (!hasDragged && Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) > 4) {
        hasDragged = true;
        try {
          header.setPointerCapture(pointerId);
          hasPointerCapture = true;
        } catch (error) {}
        header.dataset.justDragged = "true";
        header.classList.add("dragging");
        avatar = header.cloneNode(true);
        avatar.className = "note-folder-header drag-avatar";
        avatar.style.width = `${header.offsetWidth}px`;
        document.body.appendChild(avatar);
      }
      if (!hasDragged || !avatar) return;
      // Hit-test before moving the avatar (which ignores pointer events), and
      // move the marker class only when the target changes.
      const below = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
      avatar.style.left = `${moveEvent.clientX - 18}px`;
      avatar.style.top = `${moveEvent.clientY - 14}px`;
      const candidate = below?.closest(".note-folder-header[data-user-folder='true']");
      const nextTarget = candidate && candidate !== header ? candidate : null;
      if (nextTarget !== targetHeader) {
        targetHeader?.classList.remove("drag-over-folder");
        nextTarget?.classList.add("drag-over-folder");
        targetHeader = nextTarget;
      }
    }

    function cleanupPointerDrag(dropped) {
      if (hasPointerCapture) {
        try { header.releasePointerCapture(pointerId); } catch (error) {}
      }
      avatar?.remove();
      header.classList.remove("dragging");
      targetHeader?.classList.remove("drag-over-folder");
      if (dropped && hasDragged) {
        setTimeout(() => delete header.dataset.justDragged, 0);
      } else {
        delete header.dataset.justDragged;
      }
    }

    function onPointerUp() {
      if (hasDragged && targetHeader && !isMutationBlocked()) {
        actions.reorderFolder(folderId, targetHeader.dataset.sectionId);
      }
    }

    trackSidebarDrag(pointerId, { move: onPointerMove, drop: onPointerUp, cleanup: cleanupPointerDrag });
  }

  function renderFolderEditor(folder = null) {
    const section = document.createElement("li");
    section.className = "note-folder-section";
    const header = document.createElement("div");
    header.className = "note-folder-header";
    header.innerHTML = `${folderIconMarkup()}<input class="note-folder-input" maxlength="80" placeholder="Folder name">`;
    section.appendChild(header);
    noteList.appendChild(section);

    const input = header.querySelector("input");
    input.setAttribute("aria-label", folder ? "Rename folder" : "New folder name");
    input.value = folder?.name ?? "";
    const finish = () => actions.finishFolderEdit(input.value, folder?.id ?? null);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        finish();
      } else if (event.key === "Escape") {
        event.preventDefault();
        actions.cancelFolderEdit();
      }
    });
    input.addEventListener("blur", finish);
    queueMicrotask(() => {
      input.focus();
      input.select();
    });
  }

  function renderNoteSection({ id, name, sectionNotes }, state) {
    const collapsed = !renderedQuery && state.collapsedFolderIds.has(id);
    const section = document.createElement("li");
    section.className = `note-folder-section${collapsed ? " collapsed" : ""}`;
    section.dataset.sectionId = id;

    const header = document.createElement("div");
    header.className = "note-folder-header";
    header.dataset.sectionId = id;
    header.dataset.acceptNotes = "true";
    header.dataset.userFolder = "true";
    header.innerHTML = `<button class="note-folder-toggle" type="button">
      <span class="note-folder-chevron" aria-hidden="true">▾</span>
      ${folderIconMarkup()}
      <span class="note-folder-name"></span>
    </button>
    <span class="note-folder-count"></span>`;
    const toggle = header.querySelector("button");
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.setAttribute("aria-label", `${collapsed ? "Expand" : "Collapse"} ${name}`);
    toggle.querySelector(".note-folder-name").textContent = name;
    folderToggles.set(id, toggle);
    const count = header.querySelector(".note-folder-count");
    count.textContent = sectionNotes.length;
    count.setAttribute("aria-label", `${sectionNotes.length} ${sectionNotes.length === 1 ? "note" : "notes"}`);
    section.appendChild(header);

    const sectionList = document.createElement("ul");
    sectionList.className = "note-folder-notes";
    sectionList.setAttribute("aria-label", `${name} notes`);
    sectionNotes.forEach((note) => sectionList.appendChild(createNoteRow(note, id, state)));
    section.appendChild(sectionList);
    noteList.appendChild(section);
  }

  function requestRefresh(noteId) {
    if (noteId === undefined) fullRefreshPending = true;
    else dirtyNoteIds.add(noteId);
    flushRefresh();
  }

  function flushRefresh() {
    if (!hasPendingRefresh() || isRefreshBlocked() || cancelSidebarDrag) return;
    if (fullRefreshPending || normalizeQuery(searchInput.value) !== renderedQuery) {
      render(searchInput.value);
      return;
    }
    const state = getState();
    for (const id of dirtyNoteIds) {
      const note = state.notes.find((candidate) => candidate.id === id);
      const row = rows.get(id);
      // A search match entering/leaving or a note moving between sections can
      // change counts, headers, and dividers. Ordinary edits only patch the row.
      if (Boolean(note && matches(note, renderedQuery)) !== Boolean(row) ||
        (row && row.sectionId !== noteSectionId(note, state.folders))) {
        render(searchInput.value);
        return;
      }
      if (row) updateNoteRow(row, note, state);
    }
    dirtyNoteIds.clear();
  }

  function appendDivider(className) {
    const divider = document.createElement("li");
    divider.className = className;
    divider.setAttribute("aria-hidden", "true");
    noteList.appendChild(divider);
  }

  function render(filter = "") {
    // Structural changes replace the list and invalidate any drag targets.
    cancelSidebarDrag?.();
    fullRefreshPending = false;
    dirtyNoteIds.clear();
    clearTimeout(searchTimer);
    searchTimer = null;
    rows.clear();
    folderToggles.clear();
    noteList.replaceChildren();
    renderedQuery = normalizeQuery(filter);
    const state = getState();
    const { notes, folders, isCreatingFolder, editingFolderId } = state;
    renderedActiveId = state.activeNoteId;
    const { pinned, byFolder, topLevel } = groupNotesByFolder(notes.filter((note) => matches(note, renderedQuery)), folders);
    pinned.forEach((note) => noteList.appendChild(createNoteRow(note, PINNED_SECTION_ID, state)));
    if (pinned.length) appendDivider("pinned-notes-divider");
    if (isCreatingFolder) renderFolderEditor();

    let renderedFolders = 0;
    for (const folder of folders) {
      if (editingFolderId === folder.id) {
        renderFolderEditor(folder);
      } else {
        const sectionNotes = byFolder.get(folder.id);
        if (renderedQuery && !sectionNotes.length) continue;
        renderNoteSection({ id: folder.id, name: folder.name, sectionNotes }, state);
      }
      renderedFolders += 1;
    }
    if (renderedFolders && topLevel.length) appendDivider("top-level-notes-divider");
    topLevel.forEach((note) => noteList.appendChild(createNoteRow(note, UNFILED_SECTION_ID, state)));
  }

  function rowAt(target) {
    const item = target.closest(".note-item");
    return rows.get(item?.dataset.id)?.item === item ? item : null;
  }

  const listeners = new window.AbortController();
  const listenerOptions = { signal: listeners.signal };
  noteList.addEventListener("click", (event) => {
    const item = rowAt(event.target);
    if (item) {
      const { id } = item.dataset;
      if (event.target.closest(".note-item-pin")) {
        event.stopPropagation();
        actions.togglePinned(id);
      } else if (event.target.closest(".note-item-delete")) {
        actions.deleteNote(id, event);
      } else if (item.dataset.justDragged) {
        delete item.dataset.justDragged;
      } else {
        actions.selectNote(id);
      }
      return;
    }

    const toggle = event.target.closest(".note-folder-toggle");
    if (!toggle) return;
    const header = toggle.closest(".note-folder-header");
    if (header.dataset.justDragged) {
      delete header.dataset.justDragged;
      return;
    }
    const id = header.dataset.sectionId;
    actions.toggleFolder(id);
    folderToggles.get(id)?.focus({ preventScroll: true });
  }, listenerOptions);

  noteList.addEventListener("keydown", (event) => {
    if ((event.key === "Enter" || event.key === " ") && !event.target.closest("button")) {
      const item = rowAt(event.target);
      if (item) {
        event.preventDefault();
        item.click();
      }
    }
  }, listenerOptions);

  noteList.addEventListener("contextmenu", (event) => {
    const item = rowAt(event.target);
    const header = event.target.closest(".note-folder-header[data-user-folder='true']");
    if (item || header) {
      event.stopPropagation();
      actions.showContextMenu(event, item?.dataset.id, header?.dataset.sectionId);
    }
  }, listenerOptions);

  noteList.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || isMutationBlocked() || cancelSidebarDrag) return;
    const item = rowAt(event.target);
    if (item && !event.target.closest("button")) {
      const note = getState().notes.find((candidate) => candidate.id === item.dataset.id);
      if (note) startNoteDrag(event, item, note);
    } else {
      const header = event.target.closest(".note-folder-header[data-user-folder='true']");
      if (header) startFolderDrag(event, header, header.dataset.sectionId);
    }
  }, listenerOptions);

  // Search scans note titles and bodies, so wait for a pause in typing.
  searchInput.addEventListener("input", () => {
    clearTimeout(searchTimer);
    searchTimer = null;
    if (!searchInput.value.trim()) requestRefresh();
    else searchTimer = setTimeout(() => {
      searchTimer = null;
      requestRefresh();
    }, SIDEBAR_SEARCH_DEBOUNCE_MS);
  }, listenerOptions);

  function destroy() {
    listeners.abort();
    cancelSidebarDrag?.();
    clearTimeout(searchTimer);
  }

  return { render, requestRefresh, selectActive, destroy };
}
