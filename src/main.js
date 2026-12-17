// SPDX-License-Identifier: GPL-3.0-or-later

import {
  LOCAL_NOTES_KEY,
  LOCAL_NOTES_BACKUP_KEY,
  createLocalCollectionStorage,
  createPreferences,
  parseLocalNotes,
  persistFoldersLocally,
  persistNotesLocally,
  readStoredNotes,
  readTrash
} from "./storage.js";
import { trashSummary, restoredNote, persistNotesAndTrashLocally, emptyTrashLocally } from "./trash.js";
import { createTrashUi } from "./trash-ui.js";
import { parseBackup, serializeBackup, replaceLocalCollection, recoverLocalRestore } from "./collection-backup.js";
import { createUpdateUi } from "./updates.js";
import { createMcpWriter, createNoteRevisionTracker, createFolderRevisionTracker } from "./mcp-writes.js";
import { renderMarkdown, resolveLinkAction, sanitizeMarkdownHtml } from "./markdown.js";
import { buildNoteHtml, htmlExportFilename, HTML_EXPORT_COLORS } from "./note-html-export.js";
import { printNoteDocument } from "./note-print.js";
import { getNotePreview } from "./note-preview.js";
import { createNoteFormatDetector } from "./note-format.js";
import { ACTIVE_TEXT_PROPERTIES, DERIVED_THEME_PROPERTIES, deriveThemeSurfaceColors, isValidColor } from "./theme-colors.js";
import { createCssColorResolver, createOpaqueColorParser, isColorDark } from "./css-color.js";
import { PRESET_THEMES } from "./preset-themes.js";
import { compareNoteText, emptyNoteComparison } from "./note-compare.js";
import { findTextMatches, MAX_FIND_MATCHES } from "./find.js";
import { getCursorPosition } from "./editor-position.js";
import { handleEditorTab } from "./editor-indent.js";
import { handleMarkdownAutocomplete } from "./editor-autocomplete.js";
import { handleEditorSmartKeydown, handleMarkdownPaste } from "./editor-smart.js";
import { applyEditorEdit } from "./editor-edit.js";
import { getMarkdownTemplateEdit } from "./markdown-insert.js";
import { highlightPreviewCode } from "./syntax-highlighting.js";
import { createNoteEditor, getNoteEditor } from "./note-editor.js";
import { createEditorRenderScheduler } from "./editor-render-scheduler.js";
import { WELCOME_NOTE_CONTENT, WELCOME_NOTE_TITLE } from "./welcome-note.js";
import {
  canMoveNote,
  getNoteMoveTargetIndex,
  insertNoteBelowPinned,
  isNotePinned,
  moveNoteInGroup,
  normalizePinnedNoteOrder,
  setNotePinned
} from "./note-order.js";
import {
  UNFILED_SECTION_ID,
  groupNotesByFolder,
  isFolderNameAvailable,
  isReservedFolderName,
  moveFolder,
  normalizeFolderName,
  normalizeFolders,
  normalizeNoteFolderAssignments,
  noteSectionId,
  removeFolder,
  validFolderId
} from "./folders.js";
import {
  DEFAULT_EDITOR_LINE_SPACING,
  DEFAULT_EDITOR_LINE_NUMBERS,
  DEFAULT_EDITOR_ZOOM,
  DEFAULT_NOTE_PREVIEW_LINES,
  DEFAULT_SYNTAX_HIGHLIGHTING,
  MAX_EDITOR_LINE_SPACING,
  MAX_EDITOR_ZOOM,
  MAX_NOTE_PREVIEW_LINES,
  MIN_EDITOR_LINE_SPACING,
  MIN_EDITOR_ZOOM,
  MIN_NOTE_PREVIEW_LINES,
  normalizeEditorLineSpacing,
  normalizeEditorLineNumbers,
  normalizeEditorZoom,
  normalizeNotePreviewLines,
  normalizeSyntaxHighlighting,
  stepEditorLineSpacing,
  stepEditorZoom,
  stepNotePreviewLines
} from "./view-preferences.js";

// ----------------------------------------------------
// Scratchpad - Core Application Logic
// Handles state, events, markdown compiling, and theme
// ----------------------------------------------------

const { invoke } = window.__TAURI__ ? window.__TAURI__.core : { invoke: () => Promise.resolve() };
// Access the storage property inside the callers' error handling. The property
// itself can throw if this webview is denied access to persistent storage.
const appWindow = window;
const webStorage = {
  getItem: key => appWindow.localStorage.getItem(key),
  setItem: (key, value) => appWindow.localStorage.setItem(key, value),
  removeItem: key => appWindow.localStorage.removeItem(key)
};
const prefs = createPreferences(webStorage);
const localCollection = createLocalCollectionStorage(webStorage, window.__TAURI__ ? {
  saveCopy: content => invoke("archive_local_recovery", { content }),
  hasCopies: () => invoke("has_local_recovery_copies"),
  readCopies: () => invoke("read_local_recovery_copies")
} : null);
const collectionStorage = localCollection.storage;
let recoveryArchiveError = "";
let localRestoreError = "";
const restoreJournal = {
  begin: (values, content) => invoke("begin_local_restore", { values, content }),
  read: () => invoke("read_local_restore"),
  complete: () => invoke("complete_local_restore")
};

// Resolves any CSS colour an imported theme may use to sRGB, by asking the
// engine. Themes only change on demand, so the probe it uses costs nothing.
const resolveCssColor = createCssColorResolver(document);
const parseOpaqueThemeColor = createOpaqueColorParser(resolveCssColor);

// Select DOM elements
const appContainer = document.getElementById("app");
const sidebar = document.getElementById("sidebar");
const toggleSidebarBtn = document.getElementById("toggle-sidebar");
const newNoteBtn = document.getElementById("new-note-btn");
const newFolderBtn = document.getElementById("new-folder-btn");
const searchInput = document.getElementById("search-input");
const noteListContainer = document.getElementById("note-list-container");
const noteList = document.getElementById("note-list");
const noteTitleInput = document.getElementById("note-title");
const editorWrapper = document.getElementById("editor-wrapper");
const primaryEditor = createNoteEditor(document.getElementById("editor"), { label: "Scratchpad content" });
const previewWrapper = document.getElementById("preview-wrapper");
const markdownPreview = document.getElementById("markdown-preview");
const wordCharCount = document.getElementById("word-char-count");
const cursorPosition = document.getElementById("cursor-position");
const noteFormatStatus = document.getElementById("note-format-status");
const selectionCount = document.getElementById("selection-count");
const saveStatus = document.getElementById("save-status");
const mcpStatus = document.getElementById("mcp-status");
const themeToggleBtn = document.getElementById("theme-toggle");
const focusBtn = document.getElementById("focus-btn");
const splitNoteBtn = document.getElementById("split-note-btn");
const compareNotesBtn = document.getElementById("compare-notes-btn");
const compareNotesCount = document.getElementById("compare-notes-count");
const topbarLeft = document.getElementById("topbar-left");

const modeEditBtn = document.getElementById("mode-edit");
const modeSplitBtn = document.getElementById("mode-split");
const modePreviewBtn = document.getElementById("mode-preview");

const actionsBtn = document.getElementById("actions-btn");
const actionsDropdown = document.getElementById("actions-dropdown-content");
const copyMarkdownBtn = document.getElementById("copy-markdown");
const copyHtmlBtn = document.getElementById("copy-html");
const importBtn = document.getElementById("import-btn");
const exportBtn = document.getElementById("export-btn");
const exportHtmlBtn = document.getElementById("export-html-btn");
const printNoteBtn = document.getElementById("print-note-btn");
const dbConnectBtn = document.getElementById("db-connect-btn");
const dbDisconnectBtn = document.getElementById("db-disconnect-btn");
const workspaceMenuValue = document.getElementById("workspace-menu-value");
const mcpPermissionsSummary = document.getElementById("mcp-permissions-summary");
const agentAccessToggleBtn = document.getElementById("agent-access-toggle-btn");
const mcpPermissionInputs = [...document.querySelectorAll("[data-mcp-tool]")];
const mcpSelectAllInputs = [...document.querySelectorAll("[data-mcp-select-all]")];
const mcpPermissionStatus = document.getElementById("mcp-permission-status");
const agentAccessConfigBtn = document.getElementById("agent-access-config-btn");
const helpMenuBtn = document.getElementById("help-menu-btn");
const aboutMenuBtn = document.getElementById("about-menu-btn");
const viewSettings = document.getElementById("view-settings");
const zoomOutBtn = document.getElementById("zoom-out-btn");
const zoomResetBtn = document.getElementById("zoom-reset-btn");
const zoomInBtn = document.getElementById("zoom-in-btn");
const lineSpacingDecreaseBtn = document.getElementById("line-spacing-decrease-btn");
const lineSpacingValue = document.getElementById("line-spacing-value");
const lineSpacingIncreaseBtn = document.getElementById("line-spacing-increase-btn");
const previewLinesDecreaseBtn = document.getElementById("preview-lines-decrease-btn");
const previewLinesValue = document.getElementById("preview-lines-value");
const previewLinesIncreaseBtn = document.getElementById("preview-lines-increase-btn");
const syntaxHighlightingToggle = document.getElementById("syntax-highlighting-toggle");
const lineNumbersToggle = document.getElementById("line-numbers-toggle");

const panesContainer = document.getElementById("panes-container");
const primaryPaneWrapper = document.getElementById("primary-pane-wrapper");
const primaryPaneHeader = document.getElementById("primary-pane-header");
const secondaryPaneWrapper = document.getElementById("secondary-pane-wrapper");
const secondaryNoteSelect = document.getElementById("secondary-note-select");
const secondaryNoteTitle = document.getElementById("secondary-note-title");
const closeSecondaryBtn = document.getElementById("close-secondary-btn");
const secondaryEditorPane = document.getElementById("secondary-editor-pane");
const secondaryEditorWrapper = document.getElementById("secondary-editor-wrapper");
const secondaryEditor = createNoteEditor(document.getElementById("secondary-editor"), { label: "Secondary scratchpad content" });
const secondaryEditorDivider = document.getElementById("secondary-editor-divider");
const secondaryPreviewWrapper = document.getElementById("secondary-preview-wrapper");
const secondaryMarkdownPreview = document.getElementById("secondary-markdown-preview");

const findBar = document.getElementById("find-bar");
const findInput = document.getElementById("find-input");
const findCount = document.getElementById("find-count");
const findPrevBtn = document.getElementById("find-prev");
const findNextBtn = document.getElementById("find-next");
const findCloseBtn = document.getElementById("find-close");
const findToggleReplaceBtn = document.getElementById("find-toggle-replace");
const findCaseToggleBtn = document.getElementById("find-case-toggle");
const findExactToggleBtn = document.getElementById("find-exact-toggle");
const findRegexToggleBtn = document.getElementById("find-regex-toggle");
const findResultsToggleBtn = document.getElementById("find-results-toggle");
const findResultsPane = document.getElementById("find-results-pane");
const findResultsCloseBtn = document.getElementById("find-results-close");
const findAllNotesToggleBtn = document.getElementById("find-all-notes-toggle");
const findResultsSummary = document.getElementById("find-results-summary");
const findResultsList = document.getElementById("find-results-list");
const replaceRow = document.getElementById("replace-row");
const replaceInput = document.getElementById("replace-input");
const replaceOneBtn = document.getElementById("replace-one-btn");
const replaceAllBtn = document.getElementById("replace-all-btn");

const customContextMenu = document.getElementById("custom-context-menu");
const ctxCutBtn = document.getElementById("ctx-cut");
const ctxCopyBtn = document.getElementById("ctx-copy");
const ctxPasteBtn = document.getElementById("ctx-paste");
const ctxInsertDivider = document.getElementById("ctx-insert-divider");
const ctxInsertGroup = document.getElementById("ctx-insert-group");
const ctxInsertBtn = document.getElementById("ctx-insert");
const ctxInsertMenu = document.getElementById("ctx-insert-menu");
const ctxSelectAllBtn = document.getElementById("ctx-select-all");
const ctxFindBtn = document.getElementById("ctx-find");
const ctxOpenSideBtn = document.getElementById("ctx-open-side");
const ctxSidebarDivider = document.getElementById("ctx-sidebar-divider");
const ctxPinBtn = document.getElementById("ctx-pin-note");
const ctxMoveUpBtn = document.getElementById("ctx-move-up");
const ctxMoveDownBtn = document.getElementById("ctx-move-down");
const ctxMoveFolderGroup = document.getElementById("ctx-move-folder-group");
const ctxMoveFolderBtn = document.getElementById("ctx-move-folder");
const ctxMoveFolderMenu = document.getElementById("ctx-move-folder-menu");
const ctxDeleteNoteBtn = document.getElementById("ctx-delete-note");
const ctxDeleteNoteDivider = document.getElementById("ctx-delete-note-divider");
const ctxFolderNewNoteBtn = document.getElementById("ctx-folder-new-note");
const ctxFolderRenameBtn = document.getElementById("ctx-folder-rename");
const ctxFolderMoveUpBtn = document.getElementById("ctx-folder-move-up");
const ctxFolderMoveDownBtn = document.getElementById("ctx-folder-move-down");
const ctxFolderDeleteBtn = document.getElementById("ctx-folder-delete");
const ctxFolderDivider = document.getElementById("ctx-folder-divider");

const helpBtn = document.getElementById("help-btn");
const helpModalBackdrop = document.getElementById("help-modal-backdrop");
const helpModal = document.getElementById("help-modal");
const closeHelpBtn = document.getElementById("close-help-btn");
const tabShortcutsBtn = document.getElementById("tab-shortcuts-btn");
const tabGuideBtn = document.getElementById("tab-guide-btn");
const tabMarkdownBtn = document.getElementById("tab-markdown-btn");
const tabMcpBtn = document.getElementById("tab-mcp-btn");
const paneShortcuts = document.getElementById("pane-shortcuts");
const paneGuide = document.getElementById("pane-guide");
const paneMarkdown = document.getElementById("pane-markdown");
const paneMcp = document.getElementById("pane-mcp");
const splitDropOverlay = document.getElementById("split-drop-overlay");

const themePickerBtn = document.getElementById("theme-picker-btn");
const activeThemeMenuValue = document.getElementById("active-theme-menu-value");
const themeModalBackdrop = document.getElementById("theme-modal-backdrop");
const themeModal = document.getElementById("theme-modal");
const closeThemeBtn = document.getElementById("close-theme-btn");
const themeImportBtn = document.getElementById("theme-import-btn");
const themeExportBtn = document.getElementById("theme-export-btn");
const themeGrid = document.getElementById("theme-grid");
const aboutModalBackdrop = document.getElementById("about-modal-backdrop");
const aboutModal = document.getElementById("about-modal");
const closeAboutBtn = document.getElementById("close-about-btn");
const mcpConfigModalBackdrop = document.getElementById("mcp-config-modal-backdrop");
const mcpConfigModal = document.getElementById("mcp-config-modal");
const closeMcpConfigBtn = document.getElementById("close-mcp-config-btn");
const mcpConfigCommand = document.getElementById("mcp-config-command");
const mcpConfigArgs = document.getElementById("mcp-config-args");
const copyMcpCommandBtn = document.getElementById("copy-mcp-command-btn");
const copyMcpArgsBtn = document.getElementById("copy-mcp-args-btn");
const copyMcpExampleBtn = document.getElementById("copy-mcp-example-btn");
const mcpConfigExampleCode = document.getElementById("mcp-config-example-code");

const LEGACY_THEME_IDS = {
  "macintosh-system-7": "mac-os-9-platinum"
};

const COLLAPSED_FOLDERS_KEY = "scratchpad_collapsed_folders";
const LEGACY_WORKSPACE_KEY = "scratchpad_active_db";

// State
let notes = [];
let folders = [];
let trash = [];
let trashNeedsSave = false;
let activeNoteId = null;
let secondaryNoteId = null;
let activePane = "primary"; // "primary" or "secondary"
let isSplitNoteMode = false;
let isCompareMode = false;
let noteComparison = emptyNoteComparison();
let noteComparisonSource = null;
let noteComparisonRefreshTimer = null;
let isNoteComparisonPending = false;
let activeDbPath = null;
let currentLayoutMode = "edit"; // edit, split, preview
let isFocusMode = false;
let isHelpModalOpen = false;
let helpModalPreviousFocus = null;
let isThemeModalOpen = false;
let themeModalPreviousFocus = null;
let isAboutModalOpen = false;
let aboutModalPreviousFocus = null;
let isMcpConfigModalOpen = false;
let mcpConfigModalPreviousFocus = null;
let customThemes = [];
let storedCustomThemes = [];
let customThemeStorageUnreadable = false;
let unavailableCustomThemes = [];
let activeThemeId = "default-dark";
let findMatches = [];
let activeMatchIndex = -1;
let isFindBarOpen = false;
let isFindResultsOpen = false;
let isFindAllNotesMode = false;
let hasInvalidFindPattern = false;
let findMatchesTruncated = false;
// A user's regular expression can backtrack catastrophically, so regex
// searches wait for a pause in typing; literal searches stay immediate.
const REGEX_FIND_DEBOUNCE_MS = 150;
// Result rows are real buttons; past this many the pane only gets slower.
const MAX_FIND_RESULT_ROWS = 500;
let findInputTimer = null;
let contextMenuTarget = null;
let contextMenuNoteId = null;
let contextMenuFolderId = null;
let editingFolderId = null;
let isCreatingFolder = false;
let cancelSidebarDrag = null;
let sidebarRefreshPending = false;
const collapsedFolderIds = new Set();
let isMatchCaseMode = false;
let isExactMatchMode = false;
let isRegexMode = false;
let isReplaceOpen = false;
const noteSaveDebounceTimers = new Map();
let primaryPreviewDebounceTimer = null;
let secondaryPreviewDebounceTimer = null;
let highlightRedrawTimer = null;
let highlightSettledRedrawTimer = null;
let highlightResizeObserver = null;
let nativeWindowResizeUnlisten = null;
let nativeAboutUnlisten = null;
// Sidebar search scans every note's title and content, so it waits for a
// pause in typing; clearing the search applies at once.
const SIDEBAR_SEARCH_DEBOUNCE_MS = 150;
let sidebarSearchTimer = null;
let pageExited = false;
const pageExitReleases = new Set();

// Native listeners live in the backend until they are unlistened, and an
// observer keeps its targets until disconnected. Release them when the page
// goes away; one registered after that (its await outlived the page) is
// released at once.
function releaseOnPageExit(release) {
  if (typeof release !== "function") return release;
  if (pageExited) {
    try { release(); } catch (error) { console.error("Failed to release a listener", error); }
    return null;
  }
  pageExitReleases.add(release);
  return release;
}

function releasePageListeners() {
  pageExited = true;
  cancelSidebarDrag?.();
  for (const release of pageExitReleases) {
    try { release(); } catch (error) { console.error("Failed to release a listener", error); }
  }
  pageExitReleases.clear();
}
let dbSaveQueue = Promise.resolve();
const dirtyWorkspaceNotes = new Map();
let workspaceEditGeneration = 0;
let collectionSyncDirty = 0;
let workspaceSaveFailed = false;
let isClosing = false;
let localCollectionSaveFailed = false;
let notificationSequence = 0;
let activeNotification = null;
let currentEditorZoom = DEFAULT_EDITOR_ZOOM;
let editorLineSpacing = DEFAULT_EDITOR_LINE_SPACING;
let notePreviewLines = DEFAULT_NOTE_PREVIEW_LINES;
let syntaxHighlightingEnabled = DEFAULT_SYNTAX_HIGHLIGHTING;
let editorLineNumbersEnabled = DEFAULT_EDITOR_LINE_NUMBERS;
let previewHighlightsRendered = false;
let isMcpEnabled = false;
const MCP_READ_TOOLS = ["list_folders", "list_notes", "search_notes", "get_note", "list_trash"];
const MCP_WRITE_TOOLS = ["create_note", "create_folder", "append_to_note", "rename_note", "move_note", "rename_folder", "delete_note", "delete_folder"];
const defaultMcpPermissions = () => Object.fromEntries([...MCP_READ_TOOLS.map(tool => [tool, true]), ...MCP_WRITE_TOOLS.map(tool => [tool, false])]);
let mcpPermissions = defaultMcpPermissions();
let isMcpPermissionSaving = false;
const noteRevision = createNoteRevisionTracker(() => window.crypto.randomUUID());
const currentNoteRevision = note => noteRevision(note, mcpCollectionId);
const folderRevision = createFolderRevisionTracker(() => window.crypto.randomUUID());
const currentFolderRevision = folder => folderRevision(folder, mcpCollectionId);
let mcpWriteListener = null;
let mcpCollectionId = window.crypto.randomUUID();
let activeCollectionTransition = null;
let isCollectionReady = false;
let isWorkspaceSwitching = false;
let isClosePending = false;
let nativeQuitRequestId = null;
// Covers backup, restore, and clearing local data: all exclude edits/switches/close.
let isCollectionBackupBusy = false;

function enqueueWorkspaceOperation(operation) {
  const result = dbSaveQueue.then(operation);
  dbSaveQueue = result.catch(() => undefined);
  return result;
}

function markWorkspaceNoteDirty(noteId) {
  if (activeDbPath) dirtyWorkspaceNotes.set(noteId, ++workspaceEditGeneration);
}

function markWorkspaceCollectionDirty() {
  if (activeDbPath) collectionSyncDirty = ++workspaceEditGeneration;
}

function hasDirtyWorkspaceState() {
  return dirtyWorkspaceNotes.size > 0 || collectionSyncDirty !== 0;
}

function resetWorkspaceSaveTracking() {
  dirtyWorkspaceNotes.clear();
  collectionSyncDirty = 0;
  workspaceSaveFailed = false;
}

const mcpWriter = createMcpWriter({
  state: () => ({
    permissions: Object.fromEntries(Object.entries(mcpPermissions).map(([tool, allowed]) => [tool, isMcpEnabled && allowed])),
    switching: isCollectionMutationBlocked(),
    collectionId: mcpCollectionId, dbPath: activeDbPath, notes, folders, trash, editingFolderId
  }),
  uuid: () => window.crypto.randomUUID(),
  revision: currentNoteRevision,
  folderRevision: currentFolderRevision,
  applyNoteDeletion,
  applyFolderDeletion,
  deletionSaved: () => { if (noteSaveDebounceTimers.size === 0) setSavedState(); },
  applyNoteChange: (note, operation) => {
    notes = notes.map(existing => existing.id === note.id ? note : existing);
    markWorkspaceNoteDirty(note.id);
    triggerSavingState();
    scheduleMcpNoteUpdate(note.id);
    try {
      for (const [id, editor] of [[activeNoteId, primaryEditor], [secondaryNoteId, secondaryEditor]]) {
        if (id !== note.id || operation !== "append_to_note") continue;
        const { selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = editor;
        editor.updateFromAppend(note.content, { foldKey: noteFoldKey(note), format: getNoteFormat(note) });
        editor.setSelectionRange(selectionStart, selectionEnd, selectionDirection);
        editor.scrollTop = scrollTop;
        editor.scrollLeft = scrollLeft;
      }
      if (activeNoteId === note.id) {
        if (operation === "rename_note") noteTitleInput.value = note.title;
        updateMarkdownPreview();
        updateWordCharCount();
        primaryEditorRenderScheduler.schedule();
      }
      if (secondaryNoteId === note.id) {
        updateSecondaryMarkdownPreview();
        secondaryEditorRenderScheduler.schedule();
      }
      updateFormatStatus();
      populateSecondaryNoteSelect();
      if (isFindResultsOpen && isFindAllNotesMode) renderFindResults();
      if (isFindBarOpen) runFind({ preserveActive: true, selectActive: false });
      if (!isCreatingFolder && editingFolderId === null) renderNoteList(searchInput.value);
    } catch (error) {
      console.error("Could not render MCP note change", error);
    }
  },
  applyFolderChange: folder => {
    folders = folders.map(existing => existing.id === folder.id ? folder : existing);
    markWorkspaceCollectionDirty();
    triggerSavingState();
    scheduleMcpSnapshotUpdate();
    try {
      if (!isCreatingFolder && editingFolderId === null) renderNoteList(searchInput.value);
      populateSecondaryNoteSelect();
    } catch (error) {
      console.error("Could not render MCP folder rename", error);
    }
  },
  mutationSaveFailed: () => {
    if (!activeDbPath) localCollectionSaveFailed = true;
    setSaveFailedState();
  },
  mutationSaved: (id, revision, operation) => {
    const changingFolder = operation === "rename_folder";
    const item = (changingFolder ? folders : notes).find(item => item.id === id);
    if (item && (changingFolder ? currentFolderRevision(item) : currentNoteRevision(item)) === revision
      && noteSaveDebounceTimers.size === 0) setSavedState();
  },
  enqueue: enqueueWorkspaceOperation,
  persist: async (candidate, operation) => {
    if (candidate.dbPath) return persistWorkspace(candidate);

    if (trashNeedsSave || localCollectionSaveFailed) {
      // Edits and deletions already live in the collection. Finish saving that
      // collection before writing a staged creation and publishing it to the UI.
      if (!saveLocalCollection()) throw new Error("Could not save pending local collection changes");
      if (operation !== "create_note" && operation !== "create_folder") return;
    }

    const result = ["create_folder", "rename_folder", "delete_folder"].includes(operation)
      ? persistFoldersLocally(collectionStorage, candidate.folders)
      : persistNotesLocally(collectionStorage, candidate.notes);
    if (!result.ok) throw new Error("Could not save MCP write to local storage");
  },
  publish: ({ note, folder }) => {
    if (note) {
      // A user may remove its destination folder while persistence is in flight.
      note.folderId = validFolderId(note.folderId, folders);
      notes = insertNoteBelowPinned(notes, note);
    }
    if (folder) folders = [...folders, folder];
    try {
      // Let an in-progress sidebar rename/create finish without replacing its
      // input. That action's normal render will reveal the new items.
      if (!isCreatingFolder && editingFolderId === null) renderNoteList(searchInput.value);
      populateSecondaryNoteSelect();
    } catch (error) {
      // Persistence succeeded; a rendering failure must not make retries create
      // another item. Keep the saved result and live state authoritative.
      console.error("Could not render MCP creation", error);
    }
  },
  refresh: () => syncMcpSnapshot()
});
async function persistWorkspace(candidate) {
  // The queue serializes writes, but users can still edit while the native
  // write is in flight. Clear only changes included in this snapshot.
  const generation = workspaceEditGeneration;
  try {
    await invoke("save_workspace_db", {
      dbPath: candidate.dbPath, notes: candidate.notes.map(note => ({ ...note })),
      folders: candidate.folders.map(folder => ({ ...folder })), trash: structuredClone(candidate.trash)
    });
  } catch (error) {
    // A failed candidate that was never applied (for example a new MCP note)
    // only leaves unsaved changes if the live workspace was already dirty.
    if (hasDirtyWorkspaceState()) {
      workspaceSaveFailed = true;
      setSaveFailedState();
    }
    throw error;
  }
  for (const [noteId, editedAt] of dirtyWorkspaceNotes) {
    if (editedAt <= generation) dirtyWorkspaceNotes.delete(noteId);
  }
  if (collectionSyncDirty <= generation) collectionSyncDirty = 0;
  workspaceSaveFailed = false;
  trashNeedsSave = false;
  setSavedState();
}

const trashUi = createTrashUi({
  state: () => ({ entries: trash, collectionId: mcpCollectionId,
    error: isLocalRecoveryBlocked() ? "Local collection needs recovery before trash can be changed" : null }),
  restore: (id, collectionId) => enqueueWorkspaceOperation(async () => {
    checkTrashCollection(collectionId);
    const entry = trash.find(entry => entry.id === id);
    if (!entry) throw new Error("This note is no longer in the trash");
    const note = restoredNote(entry, notes, folders);
    const nextTrash = trash.filter(entry => entry.id !== id);
    await persistTrashState(insertNoteBelowPinned(notes, note), nextTrash);
    // Preserve edits made to other notes while persistence was in flight.
    const wasEmpty = notes.length === 0;
    note.folderId = validFolderId(note.folderId, folders);
    notes = insertNoteBelowPinned(notes, note);
    trash = nextTrash;
    if (wasEmpty) {
      activeNoteId = note.id;
      loadActiveNote();
    } else {
      populateSecondaryNoteSelect();
    }
    if (noteSaveDebounceTimers.size === 0) setSavedState();
    renderNoteList(searchInput.value);
    scheduleMcpSnapshotUpdate();
  }),
  empty: (ids, collectionId) => enqueueWorkspaceOperation(async () => {
    checkTrashCollection(collectionId);
    const selected = new Set(ids);
    const nextTrash = trash.filter(entry => !selected.has(entry.id));
    if (activeDbPath) await persistTrashState(notes, nextTrash);
    else {
      const result = emptyTrashLocally(collectionStorage, notes, nextTrash);
      if (!result.ok) { setSaveFailedState(); throw result.error; }
      trashNeedsSave = false;
      if (localCollectionSaveFailed && persistFoldersLocally(collectionStorage, folders).ok) {
        localCollectionSaveFailed = false;
      }
    }
    trash = nextTrash;
    if (noteSaveDebounceTimers.size === 0) setSavedState();
    scheduleMcpSnapshotUpdate();
  })
});

function checkTrashCollection(collectionId) {
  if (isLocalRecoveryBlocked()) throw new Error("Local collection needs recovery before trash can be changed");
  if (collectionId !== mcpCollectionId || isCollectionTransitionBusy()) {
    throw new Error("Collection changed or is switching; reopen Trash before continuing");
  }
}

async function persistTrashState(nextNotes, nextTrash) {
  try {
    if (activeDbPath) await persistWorkspace({ dbPath: activeDbPath, notes: nextNotes, folders, trash: nextTrash });
    else {
      const result = persistNotesAndTrashLocally(collectionStorage, nextNotes, nextTrash);
      if (!result.ok) throw result.error;
      if (localCollectionSaveFailed && persistFoldersLocally(collectionStorage, folders).ok) {
        localCollectionSaveFailed = false;
      }
    }
    trashNeedsSave = false;
  } catch (error) {
    if (!activeDbPath && trashNeedsSave) localCollectionSaveFailed = true;
    setSaveFailedState();
    throw error;
  }
}

function refreshTrashUi() { trashUi.refresh(); }

function applyNoteDeletion(note) {
  const entry = { id: window.crypto.randomUUID(), note: structuredClone(note), deletedAt: Date.now(),
    folderName: folders.find(folder => folder.id === note.folderId)?.name ?? null };
  trash = [...trash, entry];
  trashNeedsSave = true;
  markWorkspaceCollectionDirty();
  notes = notes.filter(existing => existing.id !== note.id);
  clearTimeout(noteSaveDebounceTimers.get(note.id));
  noteSaveDebounceTimers.delete(note.id);
  if (notes.length === 0) {
    notes = [{ id: `note_${window.crypto.randomUUID()}`, title: "Untitled Scratchpad", content: "",
      updatedAt: Date.now(), isTitleLocked: false, isPinned: false, folderId: null }];
  }
  const deletedPrimary = activeNoteId === note.id;
  if (deletedPrimary) activeNoteId = notes[0].id;
  triggerSavingState();
  try {
    refreshTrashUi();
    renderNoteList(searchInput.value);
    if (deletedPrimary) {
      loadActiveNote();
    } else {
      syncSecondaryNoteUi();
      if (isFindAllNotesMode) renderFindResults();
    }
  } catch (error) {
    console.error("Could not render note deletion", error);
  }
  scheduleMcpSnapshotUpdate();
  return trashSummary(entry);
}

function applyFolderDeletion(folder) {
  if (editingFolderId === folder.id) throw new Error("Folder is being edited; try again when the edit finishes");
  if (notes.some(note => note.folderId === folder.id)) throw new Error("Folder is not empty; move its notes before deleting it");
  folders = folders.filter(existing => existing.id !== folder.id);
  collapsedFolderIds.delete(folder.id);
  markWorkspaceCollectionDirty();
  triggerSavingState();
  try {
    persistCollapsedFolders();
    renderNoteList(searchInput.value);
    populateSecondaryNoteSelect();
  } catch (error) {
    console.error("Could not render folder deletion", error);
  }
  scheduleMcpSnapshotUpdate();
}

let mcpConnectionInfo = null;
let mcpSnapshotTimer = null;
const mcpNoteSnapshotTimers = new Map();

const editorRenderFrameOptions = {
  requestFrame: typeof window.requestAnimationFrame === "function"
    ? (callback) => window.requestAnimationFrame(callback)
    : undefined,
  cancelFrame: typeof window.cancelAnimationFrame === "function"
    ? (frameId) => window.cancelAnimationFrame(frameId)
    : undefined
};
const primaryEditorRenderScheduler = createEditorRenderScheduler(
  () => updateHighlights(),
  editorRenderFrameOptions
);
const secondaryEditorRenderScheduler = createEditorRenderScheduler(
  () => updateSecondaryEditor(),
  editorRenderFrameOptions
);

function applyPlatformShortcutLabels() {
  const platform = navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || "";
  if (/mac|iphone|ipad|ipod/i.test(platform)) return;

  document.querySelectorAll("[title]").forEach((element) => {
    const title = element.getAttribute("title");
    if (title?.includes("Cmd")) {
      element.setAttribute("title", title.replaceAll("Cmd", "Ctrl"));
    }
  });

  document.querySelectorAll("kbd, .shortcut-hint").forEach((element) => {
    if (element.textContent.includes("Cmd")) {
      element.textContent = element.textContent.replaceAll("Cmd", "Ctrl");
    }
  });

  const redoKeys = document.getElementById("redo-shortcut-keys");
  redoKeys.innerHTML = '<kbd>Ctrl</kbd><span class="key-plus">+</span><kbd>Y</kbd>';
  if (/linux/i.test(platform)) {
    redoKeys.innerHTML += '<span class="key-plus">or</span><kbd>Ctrl</kbd><span class="key-plus">+</span><kbd>Shift</kbd><span class="key-plus">+</span><kbd>Z</kbd>';
  }
}

// Reports the remembered workspace alongside whether it could be determined at
// all. "Read it, there is no workspace" and "could not read it" look identical
// from the path alone, and only the first is safe to act on: a preference that
// failed to read may still name a workspace that opens on a later launch.
async function loadRememberedWorkspacePath() {
  const legacyPath = prefs.get(LEGACY_WORKSPACE_KEY);
  const legacyReadable = legacyPath !== undefined;
  if (!window.__TAURI__) return { known: legacyReadable, path: legacyPath ?? null };

  try {
    const savedPath = await invoke("load_workspace_preference", legacyReadable
      ? { legacyPath } : { legacyStorageUnavailable: true });
    if (legacyReadable) prefs.remove(LEGACY_WORKSPACE_KEY);
    return { known: true, path: savedPath };
  } catch (err) {
    if (err?.kind === "workspace-unavailable" || err?.kind === "legacy-workspace-unavailable") {
      if (legacyReadable) prefs.remove(LEGACY_WORKSPACE_KEY);
      return { known: true, path: null, unavailable: true };
    }
    console.error("Failed to load native workspace preference", err);
    // Unknown even when a legacy path survives: the native preference takes
    // precedence over it and may name a different workspace.
    return { known: false, path: null };
  }
}

// Initialize app
async function init() {
  // 1. Localize shortcut labels and attach event listeners immediately.
  applyPlatformShortcutLabels();
  setSaveStatus("Loading notes…", "Scratchpad is loading the initial collection", false);
  refreshEditorAvailability();
  window.addEventListener("pagehide", releasePageListeners, { once: true });
  attachEventListeners();
  const updateChecker = createUpdateUi({
    document, invoke, storage: webStorage,
    closeAbout: closeAboutModal
  });
  releaseOnPageExit(() => updateChecker.dispose());
  await registerNativeAboutHandler();
  await registerCloseHandler();
  await registerWindowResizeHandler();

  // 2. Load the saved theme (Default Dark on first launch) and layout mode
  loadSavedThemes();
  loadViewPreferences();
  const savedLayoutMode = prefs.get("scratchpad_layout_mode");
  if (savedLayoutMode) {
    setLayoutMode(savedLayoutMode);
  }

  // 3. Always load the local-only collection first as guaranteed baseline
  await recoverInterruptedCollectionRestore();
  const localSnapshot = loadLocalCollection();
  if (!localCollection.blocked()) notes = normalizeNoteFolderAssignments(notes, folders);
  loadCollapsedFolders();
  adoptLegacyStashedNotes();

  // 4. Check if a native workspace preference is configured. Existing
  // localStorage preferences are migrated once for origin-independent startup.
  const rememberedWorkspace = await loadRememberedWorkspacePath();
  const dbPath = rememberedWorkspace.path;
  if (dbPath && window.__TAURI__) {
    try {
      // Load serially because both commands ensure/migrate the SQLite schema.
      // Two first-open migrations against the same older file must not race.
      const dbNotes = await invoke("load_db_notes", { dbPath });
      if (!Array.isArray(dbNotes)) {
        throw new Error("Workspace returned an unexpected notes response");
      }
      const dbFoldersResult = await invoke("load_db_folders", { dbPath });
      if (!Array.isArray(dbFoldersResult)) {
        throw new Error("Workspace returned an unexpected folders response");
      }
      const dbFolders = normalizeFolders(dbFoldersResult);
      const dbTrash = await loadWorkspaceTrash(dbPath);
      // Seeding deletes and rewrites the workspace's rows, so an unreadable
      // response must not be mistaken for an empty workspace.
      if (dbNotes.length > 0) {
        folders = dbFolders;
        notes = normalizePinnedNoteOrder(normalizeNoteFolderAssignments(dbNotes, folders));
      } else if (dbFolders.length > 0 || dbTrash.length > 0 || await invoke("workspace_collection_initialized", { dbPath })) {
        notes = [];
        folders = dbFolders;
      } else {
        // Seed a completely empty workspace with the active local collection.
        // Include the welcome note in the awaited transaction so a failed first
        // write falls back to local mode instead of exposing an unsaved workspace.
        const seedFolders = localCollection.blocked() ? [] : folders;
        const seedNotes = !localCollection.blocked() && notes.length > 0
          ? notes
          : [createNoteRecord(WELCOME_NOTE_TITLE, WELCOME_NOTE_CONTENT, null)];
        await invoke("save_workspace_db", {
          dbPath,
          notes: seedNotes,
          folders: seedFolders
        });
        notes = seedNotes;
        folders = seedFolders;
      }
      trash = dbTrash;
      trashNeedsSave = false;
      activeDbPath = dbPath;
      refreshTrashUi();
      updateDbUiState(true);
    } catch (err) {
      console.error("Failed to load workspace from SQLite DB on boot", err);
      activeDbPath = null;
      // `notes` still holds the local-only collection: it is only replaced once
      // the workspace has answered. Editing it here cannot be undone by the
      // workspace opening on a later launch.
      updateDbUiState(false);
      showNotification("Workspace unavailable; using local notes");
    }
  } else {
    updateDbUiState(false);
    if (rememberedWorkspace.unavailable) {
      showNotification("Workspace unavailable; using local notes");
    } else if (!rememberedWorkspace.known) {
      showNotification("Workspace settings unreadable; using local notes");
    }
  }

  // A close or quit requested during startup keeps the UI locked while pending.
  while (activeCollectionTransition) await activeCollectionTransition.done;
  isCollectionReady = true;

  // 5. Create a default note for an uninitialized local collection.
  if (notes.length === 0 && !activeDbPath && !isLocalRecoveryBlocked() && localSnapshot.raw[LOCAL_NOTES_KEY] === null) {
    createNote(WELCOME_NOTE_TITLE, WELCOME_NOTE_CONTENT);
  } else {
    // Select first note by default
    activeNoteId = notes[0]?.id ?? null;
  }

  // 6. Render UI
  renderNoteList();
  loadActiveNote();
  refreshLocalRecoveryUi();
  try {
    await localCollection.refreshArchives();
    refreshLocalRecoveryUi();
  } catch (error) {
    recoveryArchiveError = `Could not check recovery copies: ${error.message || error}`;
    refreshLocalRecoveryUi();
    document.getElementById("local-recovery-action-status").textContent = recoveryArchiveError;
  }
}

// ----------------------------------------------------
// Theme Handling
// ----------------------------------------------------
function setTheme(theme, persist) {
  const isDark = theme === "dark";
  
  if (isDark) {
    document.documentElement.classList.add("theme-dark");
    document.documentElement.classList.remove("theme-light");
    themeToggleBtn.querySelector(".btn-text").textContent = "Theme: Default Dark";
    activeThemeMenuValue.textContent = "Default Dark";
  } else {
    document.documentElement.classList.add("theme-light");
    document.documentElement.classList.remove("theme-dark");
    themeToggleBtn.querySelector(".btn-text").textContent = "Theme: Default Light";
    activeThemeMenuValue.textContent = "Default Light";
  }

  if (persist) prefs.set("color-scheme", theme);
}

// ----------------------------------------------------
// Note Management Logic
// ----------------------------------------------------
function createNoteRecord(title, content, folderId) {
  return {
    id: "note_" + Date.now() + "_" + Math.random().toString(36).substr(2, 9),
    title,
    content,
    updatedAt: Date.now(),
    isTitleLocked: title !== "Untitled Scratchpad" && title !== WELCOME_NOTE_TITLE,
    isPinned: false,
    folderId
  };
}

function createNote(title = "Untitled Scratchpad", content = "", folderId = undefined) {
  if (isCollectionMutationBlocked()) return;
  const activeNote = notes.find((note) => note.id === activeNoteId);
  const destinationFolderId = folderId === undefined
    ? (isNotePinned(activeNote) ? null : validFolderId(activeNote?.folderId, folders))
    : validFolderId(folderId, folders);
  const newNote = createNoteRecord(title, content, destinationFolderId);
  
  notes = insertNoteBelowPinned(notes, newNote);
  activeNoteId = newNote.id;
  const destinationSectionId = destinationFolderId || UNFILED_SECTION_ID;
  if (collapsedFolderIds.delete(destinationSectionId)) persistCollapsedFolders();
  searchInput.value = "";
  
  const saved = saveNotesToStorage({ syncWorkspace: true });
  renderNoteList();
  loadActiveNote();
  
  const activeItem = noteList.querySelector(`[data-id="${newNote.id}"]`);
  if (typeof activeItem?.scrollIntoView === "function") {
    activeItem.scrollIntoView({ block: "nearest" });
  }

  // A blank scratchpad has nothing to render, and Preview hides the editor, so
  // it would open on an empty pane with nowhere to type. Only that mode strands
  // the user: Split still shows an editor, and an import or the welcome note
  // arrives with content worth previewing, so both are left as they are.
  if (!content && currentLayoutMode === "preview") setLayoutMode("edit");
  primaryEditor.focus();
  return saved;
}

function deleteNote(id, event) {
  if (event) event.stopPropagation();
  if (isCollectionMutationBlocked()) return;
  const collectionId = mcpCollectionId;
  return enqueueWorkspaceOperation(async () => {
    checkTrashCollection(collectionId);
    const note = notes.find(note => note.id === id);
    if (!note) return;
    applyNoteDeletion(note);
    await persistTrashState(notes, trash);
    if (noteSaveDebounceTimers.size === 0) setSavedState();
  }).catch(error => {
    setSaveFailedState();
    showNotification(`Could not save deletion; your note remains recoverable: ${error.message || error}`);
  });
}

function loadActiveNote({ reloadSecondary = false } = {}) {
  clearTimeout(primaryPreviewDebounceTimer);
  const activeNote = notes.find(n => n.id === activeNoteId);
  if (!activeNote) {
    clearEmptyCollectionUi();
    syncSecondaryNoteUi(reloadSecondary);
    return;
  }

  cancelScheduledNoteComparison();

  noteTitleInput.value = activeNote.title;
  primaryEditor.loadDocument(activeNote.content, { foldKey: noteFoldKey(activeNote), format: getNoteFormat(activeNote) });
  syncSecondaryNoteUi(reloadSecondary);
  
  updateWordCharCount();
  updateMarkdownPreview();
  
  // Reset scrolling of editor & preview
  primaryEditor.scrollTop = 0;
  markdownPreview.scrollTop = 0;
  const compareStopped = syncCompareControl();
  if (isFindBarOpen) {
    runFind({ selectActive: false });
  } else {
    updateHighlights();
  }
  if (compareStopped) renderSecondaryEditor();
}

function noteFoldKey(note) {
  return JSON.stringify([activeDbPath, note.id]);
}

function clearEmptyCollectionUi() {
  clearTimeout(primaryPreviewDebounceTimer);
  clearTimeout(secondaryPreviewDebounceTimer);
  primaryEditorRenderScheduler.cancel();
  secondaryEditorRenderScheduler.cancel();
  cancelScheduledNoteComparison();
  resetNoteComparison();
  for (const element of [primaryEditor, noteTitleInput, secondaryEditor, secondaryNoteTitle]) element.value = "";
  findMatches = [];
  activeMatchIndex = -1;
  if (isFindBarOpen) runFind({ selectActive: false });
  updateWordCharCount();
  syncCompareControl();
  // Leave no collection preview behind after leaving a workspace.
  for (const element of [markdownPreview, secondaryMarkdownPreview]) element.replaceChildren();
  previewHighlightsRendered = false;
}

const getNoteFormat = createNoteFormatDetector();
const FORMAT_NAMES = { MD: "Markdown", TXT: "Plain Text" };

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
    if (sidebarRefreshPending) setTimeout(flushSidebarRefresh, 0);
  }

  function onPointerCancel(event) {
    if (event.pointerId === pointerId) onBlur();
  }

  function onBlur() {
    finish(false);
    flushSidebarRefresh();
  }

  cancelSidebarDrag = () => finish(false);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onPointerCancel);
  window.addEventListener("blur", onBlur);
}

function createNoteListItem(note) {
    const item = document.createElement("li");
    item.className = `note-item ${note.id === activeNoteId ? "active" : ""} ${isNotePinned(note) ? "pinned" : ""}`;
    item.setAttribute("data-id", note.id);
    item.setAttribute("data-pinned", String(isNotePinned(note)));
    item.tabIndex = 0;
    const format = getNoteFormat(note);
    item.title = `Detected format: ${format}`;
    item.setAttribute("aria-label", `Open ${isNotePinned(note) ? "pinned " : ""}${note.title}, detected format ${format}`);
    if (note.id === activeNoteId) item.setAttribute("aria-current", "true");
    
    const snippet = getNotePreview(note, notePreviewLines, format);
    
    const formattedDate = new Date(note.updatedAt).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    });

    item.innerHTML = `
      <div class="note-item-header">
        <span class="note-item-title">${escapeHTML(note.title)}</span>
        <div class="note-item-actions">
          <button class="note-item-pin" title="${isNotePinned(note) ? "Unpin scratchpad" : "Pin scratchpad to top"}" aria-label="${isNotePinned(note) ? "Unpin" : "Pin"} ${escapeHTML(note.title)}" aria-pressed="${String(isNotePinned(note))}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
              <path stroke-linecap="round" stroke-linejoin="round" d="M12 17v5M5 17h14M15 3.5l5.5 5.5-3 1.5-4 4-1.5 3-5-5 3-1.5 4-4L15 3.5z" />
            </svg>
          </button>
          <button class="note-item-delete" title="Delete scratchpad" aria-label="Delete ${escapeHTML(note.title)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="14" height="14">
              <path stroke-linecap="round" stroke-linejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </div>
      </div>
      <div class="note-item-snippet">${escapeHTML(snippet)}</div>
      <div class="note-item-meta">
        <span class="note-item-date">${formattedDate}</span>
        <span class="note-format-badge" aria-hidden="true">${format}</span>
      </div>
    `;
    item.querySelectorAll("button").forEach(button => { button.disabled = isLocalRecoveryBlocked(); });
    
    let isItemDragged = false;

    // Switch to selected note on click
    item.addEventListener("click", (e) => {
      if (isItemDragged) {
        isItemDragged = false;
        return;
      }
      if (isSplitNoteMode && activePane === "secondary") {
        openNoteInSecondaryPane(note.id);
      } else {
        activeNoteId = note.id;
        renderNoteList(searchInput.value);
        loadActiveNote();
      }
    });

    item.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && !e.target.closest("button")) {
        e.preventDefault();
        item.click();
      }
    });

    // Right click for context menu (Open to the side, move up/down)
    item.addEventListener("contextmenu", (e) => {
      e.stopPropagation();
      contextMenuNoteId = note.id;
      showContextMenu(e, note.id);
    });

    // Pointer-based drag and drop for rock-solid reordering in desktop webviews
    item.addEventListener("pointerdown", (e) => {
      if (isCollectionMutationBlocked() || cancelSidebarDrag) return;
      if (e.button !== 0 || e.target.closest("button")) return;
      
      const pointerId = e.pointerId;
      try {
        item.setPointerCapture(pointerId);
      } catch (err) {}

      const startX = e.clientX;
      const startY = e.clientY;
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
          isItemDragged = true;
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
          const targetNote = targetItem
            ? notes.find(candidate => candidate.id === targetItem.getAttribute("data-id"))
            : null;
          const isSameSection = targetNote && (
            noteSectionId(targetNote, folders) === noteSectionId(note, folders)
          );
          const canDropOnItem = Boolean(
            targetItem &&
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
        if (dropped && isItemDragged) {
          setTimeout(() => { isItemDragged = false; }, 0);
        } else {
          isItemDragged = false;
        }
      }

      function onPointerUp() {
        if (isCollectionMutationBlocked()) return;

        if (hasDragged && isOverSplitDropZone) {
          if (openNoteInSecondaryPane(note.id)) showNotification(`Opened "${note.title}" side-by-side`);
        } else if (hasDragged && dropTarget) {
          if (dropPosition === "folder") {
            const sectionId = dropTarget.dataset.sectionId;
            const folderId = sectionId === UNFILED_SECTION_ID ? null : sectionId;
            moveNoteToFolder(note.id, folderId);
          } else {
            const targetId = dropTarget.getAttribute("data-id");
            if (!targetId || targetId === note.id) return;
            const fromIndex = notes.findIndex(n => n.id === note.id);
            const toIndex = notes.findIndex(n => n.id === targetId);

            if (fromIndex !== -1 && toIndex !== -1) {
              const [draggedNote] = notes.splice(fromIndex, 1);
              const targetNote = notes.find(n => n.id === targetId);
              if (noteSectionId(draggedNote, folders) !== noteSectionId(targetNote, folders)) {
                draggedNote.folderId = validFolderId(targetNote?.folderId, folders);
                draggedNote.isPinned = false;
              }
              let targetIndex = notes.findIndex(n => n.id === targetId);
              if (dropPosition === "bottom") {
                targetIndex += 1;
              }
              notes.splice(targetIndex, 0, draggedNote);

              saveNotesToStorage({ syncWorkspace: true });
              renderNoteList(searchInput.value);
              populateSecondaryNoteSelect();
              showNotification("Notes reordered");
            }
          }
        }
      }

      trackSidebarDrag(pointerId, { move: onPointerMove, drop: onPointerUp, cleanup: cleanupPointerDrag });
    });
    
    item.querySelector(".note-item-pin").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleNotePinned(note.id);
    });

    // Delete listener
    item.querySelector(".note-item-delete").addEventListener("click", (e) => {
      deleteNote(note.id, e);
    });

    return item;
}

function folderIconMarkup() {
  return `<svg class="note-folder-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
    <path stroke-linecap="round" stroke-linejoin="round" d="M3 6.75A1.75 1.75 0 014.75 5h4l2 2h8.5A1.75 1.75 0 0121 8.75v8.5A1.75 1.75 0 0119.25 19H4.75A1.75 1.75 0 013 17.25V6.75z" />
  </svg>`;
}

function persistCollapsedFolders() {
  prefs.set(COLLAPSED_FOLDERS_KEY, JSON.stringify([...collapsedFolderIds]));
}

function toggleFolderCollapsed(sectionId) {
  if (collapsedFolderIds.has(sectionId)) {
    collapsedFolderIds.delete(sectionId);
  } else {
    collapsedFolderIds.add(sectionId);
  }
  persistCollapsedFolders();
  renderNoteList(searchInput.value);
  const matchingHeader = [...noteList.querySelectorAll(".note-folder-header")]
    .find((header) => header.dataset.sectionId === sectionId);
  matchingHeader?.querySelector(".note-folder-toggle")?.focus({ preventScroll: true });
}

function renderFolderEditor(folder = null) {
  const section = document.createElement("li");
  section.className = "note-folder-section";
  const header = document.createElement("div");
  header.className = "note-folder-header";
  header.innerHTML = `${folderIconMarkup()}<input class="note-folder-input" aria-label="${folder ? "Rename folder" : "New folder name"}" maxlength="80" value="${escapeHTML(folder?.name || "")}" placeholder="Folder name">`;
  section.appendChild(header);
  noteList.appendChild(section);

  const input = header.querySelector("input");
  const finish = () => finishFolderEdit(input.value, folder?.id || null);
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      finish();
    } else if (event.key === "Escape") {
      event.preventDefault();
      editingFolderId = null;
      isCreatingFolder = false;
      renderNoteList(searchInput.value);
    }
  });
  input.addEventListener("blur", finish);
  queueMicrotask(() => {
    input.focus();
    input.select();
  });
}

function finishFolderEdit(rawName, folderId) {
  if (isCollectionMutationBlocked()) return;
  if (!isCreatingFolder && editingFolderId === null) return;
  const name = normalizeFolderName(rawName);
  if (!name) {
    if (folderId) showNotification("Folder name cannot be empty");
    editingFolderId = null;
    isCreatingFolder = false;
    renderNoteList(searchInput.value);
    return;
  }
  if (!isFolderNameAvailable([...folders, ...mcpWriter.reservedFolders()], name, folderId)) {
    showNotification(isReservedFolderName(name)
      ? "That folder name is reserved by the sidebar"
      : "A folder with that name already exists");
    queueMicrotask(() => noteList.querySelector(".note-folder-input")?.focus());
    return;
  }

  if (folderId) {
    folders = folders.map((folder) => folder.id === folderId ? { ...folder, name } : folder);
    showNotification("Folder renamed");
  } else {
    folders = [...folders, {
      id: "folder_" + Date.now() + "_" + Math.random().toString(36).slice(2, 9),
      name
    }];
    showNotification("Folder created");
  }
  editingFolderId = null;
  isCreatingFolder = false;
  saveNotesToStorage({ syncWorkspace: true });
  renderNoteList(searchInput.value);
  populateSecondaryNoteSelect();
}

function finishPendingFolderEdit(action) {
  const input = noteList.querySelector(".note-folder-input");
  // A stale editor cannot commit into a recovery-locked collection. Discard
  // only its uncommitted UI state so read-only recovery never traps closing.
  if (!input || isLocalRecoveryBlocked()) {
    editingFolderId = null;
    isCreatingFolder = false;
    if (input) renderNoteList(searchInput.value);
    return true;
  }
  if (input) finishFolderEdit(input.value, editingFolderId);
  const finished = !isCreatingFolder && editingFolderId === null;
  if (!finished) {
    showNotification(`${action} cancelled; correct the folder name or press Escape to cancel the folder edit`);
    noteList.querySelector(".note-folder-input")?.focus();
  }
  return finished;
}

function startFolderCreation() {
  if (isCollectionMutationBlocked()) return;
  editingFolderId = null;
  isCreatingFolder = true;
  renderNoteList(searchInput.value);
}

function startFolderRename(folderId) {
  if (isCollectionMutationBlocked()) return;
  if (!folders.some((folder) => folder.id === folderId)) return;
  isCreatingFolder = false;
  editingFolderId = folderId;
  if (collapsedFolderIds.delete(folderId)) persistCollapsedFolders();
  renderNoteList(searchInput.value);
}

function deleteFolder(folderId) {
  if (isCollectionMutationBlocked()) return;
  const folder = folders.find((candidate) => candidate.id === folderId);
  if (!folder) return;
  const movedCount = notes.filter((note) => note.folderId === folderId).length;
  ({ folders, notes } = removeFolder(folders, notes, folderId));
  collapsedFolderIds.delete(folderId);
  persistCollapsedFolders();
  saveNotesToStorage({ syncWorkspace: true });
  renderNoteList(searchInput.value);
  populateSecondaryNoteSelect();
  showNotification(movedCount === 0
    ? `Deleted folder “${folder.name}”`
    : `Deleted folder “${folder.name}”; moved ${movedCount} note${movedCount === 1 ? "" : "s"} to the top level`);
}

function moveNoteToFolder(noteId, folderId) {
  if (isCollectionMutationBlocked()) return;
  const noteIndex = notes.findIndex((note) => note.id === noteId);
  if (noteIndex === -1) return;
  const destinationId = validFolderId(folderId, folders);
  const updatedNote = { ...notes[noteIndex], folderId: destinationId, isPinned: false };
  const remaining = notes.filter((_, index) => index !== noteIndex);
  const destinationNotes = remaining.filter((note) => (
    !isNotePinned(note) && validFolderId(note.folderId, folders) === destinationId
  ));
  const lastDestination = destinationNotes.at(-1);
  if (lastDestination) {
    const insertIndex = remaining.findIndex((note) => note.id === lastDestination.id) + 1;
    notes = [...remaining.slice(0, insertIndex), updatedNote, ...remaining.slice(insertIndex)];
  } else {
    notes = insertNoteBelowPinned(remaining, updatedNote);
  }
  if (collapsedFolderIds.delete(destinationId || UNFILED_SECTION_ID)) persistCollapsedFolders();
  saveNotesToStorage({ syncWorkspace: true });
  renderNoteList(searchInput.value);
  populateSecondaryNoteSelect();
  const folderName = folders.find((folder) => folder.id === destinationId)?.name || "the top level";
  showNotification(`Moved note to ${folderName}`);
}

function attachFolderDrag(header, folder) {
  header.addEventListener("pointerdown", (event) => {
    if (isCollectionMutationBlocked() || cancelSidebarDrag) return;
    if (event.button !== 0 || event.target.closest("input")) return;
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
      if (isCollectionMutationBlocked()) return;
      if (!hasDragged || !targetHeader) return;
      const fromIndex = folders.findIndex((candidate) => candidate.id === folder.id);
      const targetIndex = folders.findIndex((candidate) => candidate.id === targetHeader.dataset.sectionId);
      if (fromIndex === -1 || targetIndex === -1) return;
      const updated = [...folders];
      const [dragged] = updated.splice(fromIndex, 1);
      const adjustedTarget = updated.findIndex((candidate) => candidate.id === targetHeader.dataset.sectionId);
      updated.splice(adjustedTarget + (fromIndex < targetIndex ? 1 : 0), 0, dragged);
      folders = updated;
      saveNotesToStorage({ syncWorkspace: true });
      renderNoteList(searchInput.value);
      populateSecondaryNoteSelect();
      showNotification("Folders reordered");
    }

    trackSidebarDrag(pointerId, { move: onPointerMove, drop: onPointerUp, cleanup: cleanupPointerDrag });
  });
}

function renderNoteSection({ id, name, sectionNotes, folder = null, acceptNotes = false }, filterActive) {
  const collapsed = !filterActive && collapsedFolderIds.has(id);
  const section = document.createElement("li");
  section.className = `note-folder-section${collapsed ? " collapsed" : ""}`;
  section.dataset.sectionId = id;

  const header = document.createElement("div");
  header.className = "note-folder-header";
  header.dataset.sectionId = id;
  header.dataset.acceptNotes = String(acceptNotes);
  header.dataset.userFolder = String(Boolean(folder));
  header.innerHTML = `<button class="note-folder-toggle" type="button" aria-expanded="${String(!collapsed)}" aria-label="${collapsed ? "Expand" : "Collapse"} ${escapeHTML(name)}">
      <span class="note-folder-chevron" aria-hidden="true">▾</span>
      ${folderIconMarkup()}
      <span class="note-folder-name">${escapeHTML(name)}</span>
    </button>
    <span class="note-folder-count" aria-label="${sectionNotes.length} ${sectionNotes.length === 1 ? "note" : "notes"}">${sectionNotes.length}</span>`;
  header.querySelector("button").addEventListener("click", () => {
    if (header.dataset.justDragged === "true") {
      delete header.dataset.justDragged;
      return;
    }
    toggleFolderCollapsed(id);
  });
  if (folder) {
    header.addEventListener("contextmenu", (event) => {
      event.stopPropagation();
      showContextMenu(event, null, folder.id);
    });
    attachFolderDrag(header, folder);
  }
  section.appendChild(header);

  const sectionList = document.createElement("ul");
  sectionList.className = "note-folder-notes";
  sectionList.setAttribute("aria-label", `${name} notes`);
  sectionNotes.forEach((note) => sectionList.appendChild(createNoteListItem(note)));
  section.appendChild(sectionList);
  noteList.appendChild(section);
}

function requestSidebarRefresh() {
  sidebarRefreshPending = true;
  flushSidebarRefresh();
}

function flushSidebarRefresh() {
  if (!sidebarRefreshPending || pageExited || isCreatingFolder || editingFolderId !== null || cancelSidebarDrag) return;
  renderNoteList(searchInput.value);
}

function renderNoteList(filter = "") {
  // Explicit changes that rebuild the list invalidate any existing drag targets.
  cancelSidebarDrag?.();
  sidebarRefreshPending = false;
  // Any render uses the search text as it is now, so a pending debounced one
  // has nothing left to do.
  clearTimeout(sidebarSearchTimer);
  sidebarSearchTimer = null;
  noteList.innerHTML = "";
  const query = filter.trim().toLocaleLowerCase();
  const filteredNotes = notes.filter((note) => (
    !query || note.title.toLocaleLowerCase().includes(query) || note.content.toLocaleLowerCase().includes(query)
  ));

  const { pinned: pinnedNotes, byFolder, topLevel: topLevelNotes } = groupNotesByFolder(filteredNotes, folders);
  pinnedNotes.forEach((note) => noteList.appendChild(createNoteListItem(note)));
  if (pinnedNotes.length > 0) {
    const divider = document.createElement("li");
    divider.className = "pinned-notes-divider";
    divider.setAttribute("aria-hidden", "true");
    noteList.appendChild(divider);
  }

  if (isCreatingFolder) renderFolderEditor();

  let renderedFolderCount = 0;
  folders.forEach((folder) => {
    if (editingFolderId === folder.id) {
      renderFolderEditor(folder);
      renderedFolderCount += 1;
      return;
    }
    const sectionNotes = byFolder.get(folder.id);
    if (query && sectionNotes.length === 0) return;
    renderNoteSection({ id: folder.id, name: folder.name, sectionNotes, folder, acceptNotes: true }, Boolean(query));
    renderedFolderCount += 1;
  });

  if (renderedFolderCount > 0 && topLevelNotes.length > 0) {
    const divider = document.createElement("li");
    divider.className = "top-level-notes-divider";
    divider.setAttribute("aria-hidden", "true");
    noteList.appendChild(divider);
  }
  topLevelNotes.forEach((note) => noteList.appendChild(createNoteListItem(note)));
}

// A workspace owns its own storage. Local storage holds the local-only
// collection and nothing else, so a workspace session never writes over notes
// it does not contain.
function saveNotesToStorage({ noteId = activeNoteId, syncWorkspace = false } = {}) {
  if (!isCollectionReady) return Promise.resolve(false);
  if (isLocalRecoveryBlocked()) {
    setRecoveryRequiredState();
    return Promise.resolve(false);
  }
  if (syncWorkspace) {
    scheduleMcpSnapshotUpdate();
  } else {
    scheduleMcpNoteUpdate(noteId);
  }

  if (activeDbPath) {
    const dbPath = activeDbPath;
    const collectionId = mcpCollectionId;
    if (syncWorkspace) {
      markWorkspaceCollectionDirty();
      triggerSavingState({ preserveNotification: true });
    }
    return enqueueWorkspaceOperation(async () => {
      if (activeDbPath !== dbPath || mcpCollectionId !== collectionId) return true;
      try {
        // Decide at execution time. An earlier write may have failed after we
        // queued this save, or already committed the edit in a full snapshot.
        if (syncWorkspace || collectionSyncDirty || workspaceSaveFailed || trashNeedsSave) {
          await persistWorkspace({ dbPath, notes, folders, trash });
          return true;
        }
        const generation = dirtyWorkspaceNotes.get(noteId);
        const sortOrder = notes.findIndex(note => note.id === noteId);
        if (generation !== undefined && sortOrder !== -1) {
          await invoke("save_note_db", { dbPath, note: { ...notes[sortOrder] }, sortOrder });
          if (dirtyWorkspaceNotes.get(noteId) === generation) dirtyWorkspaceNotes.delete(noteId);
        }
        setSavedState();
        return true;
      } catch (err) {
        workspaceSaveFailed = true;
        console.error("Failed to save workspace to SQLite DB", err);
        setSaveFailedState();
        return false;
      }
    });
  }

  return Promise.resolve(saveLocalCollection());
}

function saveLocalCollection() {
  const localResult = persistLocalCollection();
  const previousSaveFailed = localCollectionSaveFailed;
  localCollectionSaveFailed = !localResult.ok;

  if (localResult.ok) {
    if (noteSaveDebounceTimers.size === 0) setSavedState({ preserveNotification: true });
  } else {
    console.error("Failed to save local workspace data", localResult.error);
    setSaveFailedState({ preserveNotification: true });
    if (!previousSaveFailed) {
      showNotification("Local save failed; free some disk space or connect a workspace");
    }
  }

  return localResult.ok;
}

function persistLocalCollection() {
  const noteResult = trashNeedsSave
    ? persistNotesAndTrashLocally(collectionStorage, notes, trash)
    : persistNotesLocally(collectionStorage, notes);
  const folderResult = persistFoldersLocally(collectionStorage, folders);
  const result = noteResult.ok ? folderResult : noteResult;
  if (result.ok) trashNeedsSave = false;
  return result;
}

function scheduleNoteSave(noteId, afterSave) {
  markWorkspaceNoteDirty(noteId);
  clearTimeout(noteSaveDebounceTimers.get(noteId));
  const timer = setTimeout(() => {
    noteSaveDebounceTimers.delete(noteId);
    saveNotesToStorage({ noteId });
    afterSave?.();
  }, 400);
  noteSaveDebounceTimers.set(noteId, timer);
}

function setSaveFailedState(options) {
  setSaveStatus("Save failed", "Scratchpad could not persist the latest changes", true, options);
}

// Asked only after a flush has failed, so a save that keeps failing cannot
// trap the user. Anything but an explicit discard choice keeps the edits.
async function confirmDiscardUnsavedChanges(action) {
  try {
    return await invoke("confirm_discard_unsaved", { action }) === true;
  } catch (error) {
    console.error("Could not ask whether to discard unsaved changes", error);
    return false;
  }
}

function clearPendingSaveTimers() {
  noteSaveDebounceTimers.forEach(timer => clearTimeout(timer));
  noteSaveDebounceTimers.clear();
}

async function flushPendingSaves() {
  clearPendingSaveTimers();
  // Recovery mode is read-only: there are no edits to flush. Allow closing and
  // opening another workspace without attempting to save the failed collection.
  if (isLocalRecoveryBlocked()) return true;
  return saveNotesToStorage({ syncWorkspace: true });
}

function persistLocalMirrorBeforePageExit() {
  // A workspace session has nothing to flush here, and writing would replace
  // the local-only collection with the workspace's notes.
  if (!isCollectionReady || activeDbPath || localCollection.blocked() || isCollectionBackupBusy) return;

  const result = persistLocalCollection();
  if (!result.ok) {
    console.error("Failed to flush local workspace data during page exit", result.error);
  }
}

async function registerCloseHandler() {
  const getCurrentWindow = window.__TAURI__?.window?.getCurrentWindow;
  if (typeof getCurrentWindow !== "function") return;

  try {
    const appWindow = getCurrentWindow();
    const unlistenClose = await appWindow.onCloseRequested(async (event) => {
      if (isClosing) return;

      event.preventDefault();
      if (isClosePending) return;
      if (activeCollectionTransition) {
        showNotification("Finish or cancel the collection operation before closing");
        return;
      }
      const shouldSave = isCollectionReady;
      const transition = beginCollectionTransition("close", "Close");
      if (!transition) return;
      await dbSaveQueue;
      const saved = !shouldSave || await flushPendingSaves();
      if (!saved) {
        setSaveFailedState();
        if (!await confirmDiscardUnsavedChanges("close")) {
          endCollectionTransition(transition);
          showNotification("Could not save the latest changes; close cancelled");
          return;
        }
      }

      isClosing = true;
      try {
        await appWindow.destroy();
      } catch (error) {
        isClosing = false;
        endCollectionTransition(transition);
        console.error("Failed to close Scratchpad after saving", error);
        showNotification("Could not close Scratchpad");
      }
    });
    releaseOnPageExit(unlistenClose);
    // AppKit waits for this request's explicit reply; it must not destroy the
    // window or veto a system logout/restart before persistence has finished.
    const listen = window.__TAURI__?.event?.listen;
    if (typeof listen === "function") {
      let nativeQuitTransition = null;
      const unlistenCancel = await listen("scratchpad-native-quit-cancelled", ({ payload: id }) => {
        if (nativeQuitRequestId !== id) return;
        nativeQuitRequestId = null;
        isClosing = false;
        if (nativeQuitTransition) endCollectionTransition(nativeQuitTransition);
        nativeQuitTransition = null;
      });
      const unlistenQuit = await listen("scratchpad-native-quit", async ({ payload: id }) => {
        if (typeof id !== "string" || !id) return;
        // An already pending close may itself be stalled. Leave the native
        // watchdog armed rather than immediately canceling every retry.
        if (isClosePending || isClosing) return;
        if (activeCollectionTransition) {
          showNotification("Finish or cancel the collection operation before quitting");
          await invoke("complete_native_quit", { requestId: id, saved: false });
          return;
        }
        const shouldSave = isCollectionReady;
        const transition = beginCollectionTransition("close", "Quit");
        if (!transition) {
          await invoke("complete_native_quit", { requestId: id, saved: false });
          return;
        }
        nativeQuitRequestId = id;
        nativeQuitTransition = transition;
        let approved = false, offerDiscard = false;
        try {
          await dbSaveQueue;
          if (nativeQuitRequestId !== id) return;
          const saved = !shouldSave || await flushPendingSaves();
          if (nativeQuitRequestId !== id) return;
          if (!saved) {
            setSaveFailedState();
            showNotification("Could not save the latest changes; quit cancelled");
            // Keep this transition through the discard choice below. Declining
            // the quit only stops the watchdog; detaching first stops the
            // cancellation event it triggers from releasing the lock early.
            offerDiscard = true;
            nativeQuitRequestId = null;
            nativeQuitTransition = null;
          }
          const accepted = await invoke("complete_native_quit", { requestId: id, saved });
          approved = saved && accepted; // Expired requests cannot quit later.
        } catch (error) {
          showNotification("Could not save the latest changes; quit cancelled");
          await invoke("complete_native_quit", { requestId: id, saved: false })
            .catch(replyError => console.error("Could not cancel native quit", replyError));
        } finally {
          if (nativeQuitRequestId === id && !approved) {
            nativeQuitRequestId = null;
            nativeQuitTransition = null;
            endCollectionTransition(transition);
          }
        }
        // The quit was already declined, so the native watchdog cannot prompt
        // over this choice. Destroying the main window exits the app.
        if (offerDiscard) {
          if (await confirmDiscardUnsavedChanges("quit")) {
            isClosing = true;
            try {
              await appWindow.destroy();
              return;
            } catch (error) {
              isClosing = false;
              console.error("Failed to quit Scratchpad without saving", error);
              showNotification("Could not quit Scratchpad");
            }
          }
          endCollectionTransition(transition);
        }
      });
      window.addEventListener("pagehide", () => { unlistenQuit(); unlistenCancel(); }, { once: true });
    }
  } catch (error) {
    console.error("Failed to register the close-save handler", error);
  }
}

async function registerWindowResizeHandler() {
  const getCurrentWindow = window.__TAURI__?.window?.getCurrentWindow;
  if (typeof getCurrentWindow !== "function") return;

  try {
    const appWindow = getCurrentWindow();
    if (typeof appWindow.onResized !== "function") return;

    nativeWindowResizeUnlisten = releaseOnPageExit(await appWindow.onResized(() => {
      scheduleFindHighlightRedraw(80);
    }));
  } catch (error) {
    console.error("Failed to register the native highlight resize handler", error);
  }
}

async function registerNativeAboutHandler() {
  const listen = window.__TAURI__?.event?.listen;
  if (typeof listen !== "function") return;

  try {
    nativeAboutUnlisten = releaseOnPageExit(await listen("scratchpad-open-about", openAboutModal));
  } catch (error) {
    console.error("Failed to register the native About menu handler", error);
  }
}

// ----------------------------------------------------
// UI Logic: Word counts, auto-saves, live previews
// ----------------------------------------------------
function updateAutomaticNoteTitle(note, titleInput) {
  if (note.isTitleLocked) return;
  const [firstLine] = note.content.trim().split("\n", 1);
  const title = firstLine.replace(/^#+\s+/, "").trim().slice(0, 30) || "Untitled Scratchpad";
  if (note.title === title) return;
  note.title = titleInput.value = title;
  const option = Array.from(secondaryNoteSelect.options).find(option => option.value === note.id);
  if (option) option.textContent = title;
}

function handleEditorInput() {
  if (isCollectionMutationBlocked()) { loadActiveNote(); return; }
  const activeNote = notes.find(n => n.id === activeNoteId);
  if (!activeNote) { loadActiveNote(); return; }

  activeNote.content = primaryEditor.value;
  activeNote.updatedAt = Date.now();
  scheduleMcpNoteUpdate(activeNote.id);
  updateCursorPositionForText(primaryEditor);
  scheduleNoteComparisonRefresh();
  if (isFindBarOpen) {
    runFind({ preserveActive: true, selectActive: false });
  } else {
    primaryEditorRenderScheduler.schedule();
  }

  updateAutomaticNoteTitle(activeNote, noteTitleInput);

  // Visual auto-save feedback
  triggerSavingState();

  // Save notes locally
  scheduleNoteSave(activeNote.id, requestSidebarRefresh);

  // Live markdown compilation
  clearTimeout(primaryPreviewDebounceTimer);
  primaryPreviewDebounceTimer = setTimeout(() => {
    updateMarkdownPreview();
    if (activePane === "primary") updateWordCharCountForText(primaryEditor);
  }, 150);
}

function handleTitleInput() {
  if (isCollectionMutationBlocked()) { loadActiveNote(); return; }
  const activeNote = notes.find(n => n.id === activeNoteId);
  if (!activeNote) { loadActiveNote(); return; }

  activeNote.title = noteTitleInput.value.trim() || "Untitled Scratchpad";
  activeNote.isTitleLocked = true; // User edited manually, lock auto-renaming
  activeNote.updatedAt = Date.now();
  scheduleMcpNoteUpdate(activeNote.id);

  if (isFindResultsOpen && isFindAllNotesMode) {
    renderFindResults();
  }

  triggerSavingState();
  
  scheduleNoteSave(activeNote.id, () => {
    requestSidebarRefresh();
    populateSecondaryNoteSelect();
  });
}

function setSaveStatus(textContent, title, unsaved, { preserveNotification = false } = {}) {
  if (preserveNotification && activeNotification?.message === saveStatus.textContent) {
    activeNotification.restoreState = { textContent, title, className: unsaved ? "unsaved" : "" };
    return;
  }
  saveStatus.textContent = textContent;
  saveStatus.title = title;
  saveStatus.classList.toggle("unsaved", unsaved);
}

function triggerSavingState(options) {
  if (!activeDbPath && localCollectionSaveFailed) {
    setSaveFailedState(options);
  } else {
    setSaveStatus("Saving...", "Scratchpad is saving the latest changes", true, options);
  }
}

function setSavedState(options = { preserveNotification: Boolean(activeDbPath) }) {
  if (isLocalRecoveryBlocked()) { setRecoveryRequiredState(); return; }
  if (activeDbPath) {
    if (workspaceSaveFailed) { setSaveFailedState(); return; }
    if (hasDirtyWorkspaceState()) { triggerSavingState(options); return; }
    const fileName = activeDbPath.split(/[/\\]/).pop();
    setSaveStatus(`Saved (${fileName})`, `Workspace: ${activeDbPath}`, false, options);
  } else if (localCollectionSaveFailed) {
    setSaveFailedState(options);
  } else {
    setSaveStatus("Saved", "Saved to local webview storage", false, options);
  }
}

function updateWordCharCount() {
  updateWordCharCountForText(isSplitNoteMode && activePane === "secondary" ? secondaryEditor : primaryEditor);
}

function updateMarkdownPreview() {
  if (currentLayoutMode === "edit" || isSplitNoteMode) return; // don't render if not visible or in dual-note split mode

  const rawText = primaryEditor.value;
  
  if (window.marked) {
    try {
      let html = "";
      if (typeof window.marked.parse === "function") {
        html = renderMarkdown(rawText, "*Empty scratchpad*");
      } else if (typeof window.marked === "function") {
        html = sanitizeMarkdownHtml(window.marked(rawText || "*Empty scratchpad*"));
      } else {
        throw new Error("window.marked is neither a function nor contains a parse function");
      }
      markdownPreview.innerHTML = html;
      highlightPreviewCode(markdownPreview, window.hljs, syntaxHighlightingEnabled);
    } catch (e) {
      console.error("Marked parser error:", e);
      markdownPreview.innerHTML = `<div style="color: #ef4444; border: 1px solid rgba(239, 68, 68, 0.2); background: rgba(239, 68, 68, 0.05); padding: 12px; border-radius: 8px; margin-bottom: 16px; font-size: 0.9rem;">
        <strong>Markdown Parsing Error:</strong> ${escapeHTML(e.message)}
      </div>` + escapeHTML(rawText).replace(/\n/g, "<br>").replace(/ /g, "&nbsp;");
    }
  } else {
    // Fallback if marked is offline / missing - render as plaintext with line breaks preserved
    console.warn("window.marked is not defined! Rendering as plain text.");
    markdownPreview.innerHTML = `<div style="color: #eab308; border: 1px solid rgba(234, 179, 8, 0.2); background: rgba(234, 179, 8, 0.05); padding: 12px; border-radius: 8px; margin-bottom: 16px; font-size: 0.9rem;">
      <strong>Notice:</strong> Markdown parser not loaded. Displaying as formatted text.
    </div>` + escapeHTML(rawText).replace(/\n/g, "<br>").replace(/  /g, "&nbsp;&nbsp;");
  }

  updatePreviewHighlights();
}

// ----------------------------------------------------
// UI Layout Modes (Edit, Split, Preview, Focus)
// ----------------------------------------------------
function setLayoutMode(mode) {
  currentLayoutMode = mode;
  prefs.set("scratchpad_layout_mode", mode);

  // Manage UI classes
  appContainer.classList.remove("mode-split", "mode-preview");
  modeEditBtn.classList.remove("active");
  modeSplitBtn.classList.remove("active");
  modePreviewBtn.classList.remove("active");
  modeEditBtn.setAttribute("aria-pressed", String(mode === "edit"));
  modeSplitBtn.setAttribute("aria-pressed", String(mode === "split"));
  modePreviewBtn.setAttribute("aria-pressed", String(mode === "preview"));

  if (mode === "split") {
    appContainer.classList.add("mode-split");
    modeSplitBtn.classList.add("active");
    updateMarkdownPreview();
  } else if (mode === "preview") {
    appContainer.classList.add("mode-preview");
    modePreviewBtn.classList.add("active");
    updateMarkdownPreview();
  } else {
    modeEditBtn.classList.add("active");
  }

  scheduleFindHighlightRedraw();
}

function applyEditorZoom(value, { persist = true } = {}) {
  currentEditorZoom = normalizeEditorZoom(value);
  document.documentElement.style.setProperty("--editor-font-size", `${currentEditorZoom}rem`);
  zoomResetBtn.textContent = `${Math.round(currentEditorZoom * 100)}%`;
  zoomOutBtn.disabled = currentEditorZoom <= MIN_EDITOR_ZOOM;
  zoomInBtn.disabled = currentEditorZoom >= MAX_EDITOR_ZOOM;

  if (persist) {
    prefs.set("scratchpad_editor_zoom", String(currentEditorZoom));
  }
  scheduleFindHighlightRedraw(80);
}

function applyEditorLineSpacing(value, { persist = true } = {}) {
  editorLineSpacing = normalizeEditorLineSpacing(value);
  document.documentElement.style.setProperty("--editor-line-height", String(editorLineSpacing));
  lineSpacingValue.textContent = `${editorLineSpacing.toFixed(1)}×`;
  lineSpacingDecreaseBtn.disabled = editorLineSpacing <= MIN_EDITOR_LINE_SPACING;
  lineSpacingIncreaseBtn.disabled = editorLineSpacing >= MAX_EDITOR_LINE_SPACING;

  if (persist) {
    prefs.set("scratchpad_editor_line_spacing", String(editorLineSpacing));
  }
  scheduleFindHighlightRedraw(80);
}

function applyNotePreviewLines(value, { persist = true, render = true } = {}) {
  notePreviewLines = normalizeNotePreviewLines(value);
  document.documentElement.style.setProperty("--note-preview-lines", String(notePreviewLines));
  previewLinesValue.textContent = String(notePreviewLines);
  previewLinesDecreaseBtn.disabled = notePreviewLines <= MIN_NOTE_PREVIEW_LINES;
  previewLinesIncreaseBtn.disabled = notePreviewLines >= MAX_NOTE_PREVIEW_LINES;

  if (persist) {
    prefs.set("scratchpad_note_preview_lines", String(notePreviewLines));
  }
  if (render) {
    renderNoteList(searchInput.value);
  }
}

function updateSecondaryEditor() {
  if (isCompareMode) {
    redrawComparisonEditors();
    return;
  }

  renderSecondaryEditor();
}

function renderSecondaryEditor() {
  secondaryEditorRenderScheduler.cancel();
  const comparison = visibleNoteComparison();
  const note = notes.find(note => note.id === secondaryNoteId);
  secondaryEditor.setPresentation({
    format: note ? getNoteFormat(note) : "TXT",
    syntaxEnabled: syntaxHighlightingEnabled,
    lineNumbers: editorLineNumbersEnabled,
    compare: isCompareMode,
    decorations: isCompareMode ? comparison.rightDecorations : [],
    changedLines: isCompareMode ? comparison.rightChangedLines : [],
    changeType: "added"
  });
}

function applyEditorLineNumbers(value, { persist = true, render = true } = {}) {
  editorLineNumbersEnabled = normalizeEditorLineNumbers(value);
  document.documentElement.classList.toggle("editor-line-numbers-enabled", editorLineNumbersEnabled);
  lineNumbersToggle.textContent = editorLineNumbersEnabled ? "On" : "Off";
  lineNumbersToggle.setAttribute("aria-pressed", String(editorLineNumbersEnabled));

  if (persist) {
    prefs.set("scratchpad_editor_line_numbers", String(editorLineNumbersEnabled));
  }
  if (render) {
    renderPrimaryEditor();
    renderSecondaryEditor();
  }
}

function applySyntaxHighlighting(value, { persist = true, render = true } = {}) {
  syntaxHighlightingEnabled = normalizeSyntaxHighlighting(value);
  document.documentElement.classList.toggle("syntax-highlighting-enabled", syntaxHighlightingEnabled);
  syntaxHighlightingToggle.textContent = syntaxHighlightingEnabled ? "On" : "Off";
  syntaxHighlightingToggle.setAttribute("aria-pressed", String(syntaxHighlightingEnabled));

  if (persist) {
    prefs.set("scratchpad_syntax_highlighting", String(syntaxHighlightingEnabled));
  }
  if (render) {
    updateHighlights();
    updateSecondaryEditor();
    updateMarkdownPreview();
    updateSecondaryMarkdownPreview();
  }
  updateFormatStatus();
}

function loadViewPreferences() {
  applyEditorZoom(prefs.get("scratchpad_editor_zoom") ?? DEFAULT_EDITOR_ZOOM, {
    persist: false
  });
  applyEditorLineSpacing(
    prefs.get("scratchpad_editor_line_spacing") ?? DEFAULT_EDITOR_LINE_SPACING,
    { persist: false }
  );
  applyNotePreviewLines(
    prefs.get("scratchpad_note_preview_lines") ?? DEFAULT_NOTE_PREVIEW_LINES,
    { persist: false, render: false }
  );
  applySyntaxHighlighting(
    prefs.get("scratchpad_syntax_highlighting") ?? DEFAULT_SYNTAX_HIGHLIGHTING,
    { persist: false, render: false }
  );
  applyEditorLineNumbers(
    prefs.get("scratchpad_editor_line_numbers") ?? DEFAULT_EDITOR_LINE_NUMBERS,
    { persist: false }
  );
}

function toggleSidebar() {
  sidebar.classList.toggle("collapsed");
  toggleSidebarBtn.setAttribute("aria-expanded", String(!sidebar.classList.contains("collapsed")));
  scheduleFindHighlightRedraw(250);
}

function toggleFocusMode() {
  isFocusMode = !isFocusMode;
  focusBtn.setAttribute("aria-pressed", String(isFocusMode));
  if (isFocusMode) {
    appContainer.classList.add("focus-mode");
    sidebar.classList.add("collapsed");
    toggleSidebarBtn.setAttribute("aria-expanded", "false");
  } else {
    appContainer.classList.remove("focus-mode");
    sidebar.classList.remove("collapsed");
    toggleSidebarBtn.setAttribute("aria-expanded", "true");
  }
  scheduleFindHighlightRedraw(250);
}

// ----------------------------------------------------
// Scratchpad menu actions
// ----------------------------------------------------
function toggleActionsDropdown(show) {
  if (show === undefined) {
    actionsDropdown.classList.toggle("show");
  } else if (show) {
    actionsDropdown.classList.add("show");
  } else {
    actionsDropdown.classList.remove("show");
  }
  actionsBtn.setAttribute("aria-expanded", String(actionsDropdown.classList.contains("show")));
}

function currentMcpCollectionName() {
  if (!activeDbPath) return "Local notes";
  return activeDbPath.split(/[/\\]/).pop() || "Scratchpad workspace";
}

function mcpSnapshotArguments() {
  return {
    collectionName: currentMcpCollectionName(),
    collectionId: mcpCollectionId,
    noteRevisions: Object.fromEntries(notes.map(note => [note.id, currentNoteRevision(note)])),
    folderRevisions: Object.fromEntries(folders.map(folder => [folder.id, currentFolderRevision(folder)])),
    trash: trash.map(trashSummary),
    notes: notes.map(note => ({ ...note })),
    folders: folders.map(folder => ({ ...folder }))
  };
}

async function syncMcpSnapshot() {
  if (!isMcpEnabled || !window.__TAURI__) return;
  await invoke("update_mcp_snapshot", mcpSnapshotArguments());
}

async function syncMcpNote(noteId) {
  if (!isMcpEnabled || !window.__TAURI__) return;
  const note = notes.find(candidate => candidate.id === noteId);
  if (!note) return;
  await invoke("update_mcp_note", { note: { ...note }, revision: currentNoteRevision(note), collectionId: mcpCollectionId });
}

function scheduleMcpSnapshotUpdate() {
  if (!isMcpEnabled || !window.__TAURI__) return;
  cancelScheduledMcpSnapshotUpdates();
  mcpSnapshotTimer = setTimeout(() => {
    mcpSnapshotTimer = null;
    syncMcpSnapshot().catch(error => {
      console.error("Failed to update the MCP note snapshot", error);
    });
  }, 50);
}

function scheduleMcpNoteUpdate(noteId) {
  if (!isMcpEnabled || !window.__TAURI__ || !noteId) return;
  clearTimeout(mcpNoteSnapshotTimers.get(noteId));
  const timer = setTimeout(() => {
    mcpNoteSnapshotTimers.delete(noteId);
    syncMcpNote(noteId).catch(error => {
      console.error("Failed to update a note in the MCP snapshot", error);
    });
  }, 50);
  mcpNoteSnapshotTimers.set(noteId, timer);
}

function cancelScheduledMcpSnapshotUpdates() {
  clearTimeout(mcpSnapshotTimer);
  mcpSnapshotTimer = null;
  mcpNoteSnapshotTimers.forEach(timer => clearTimeout(timer));
  mcpNoteSnapshotTimers.clear();
}

function updateMcpUiState() {
  mcpStatus.hidden = !isMcpEnabled;
  const readCount = MCP_READ_TOOLS.filter(tool => mcpPermissions[tool]).length;
  const writeCount = MCP_WRITE_TOOLS.filter(tool => mcpPermissions[tool]).length;
  mcpPermissionsSummary.textContent = isMcpEnabled ? `${readCount} read · ${writeCount} write functions enabled` : "Off";
  mcpStatus.title = `MCP listening: ${mcpPermissionsSummary.textContent.toLowerCase()}`;
  agentAccessToggleBtn.textContent = isMcpEnabled ? "On" : "Off";
  agentAccessToggleBtn.setAttribute("aria-pressed", String(isMcpEnabled));
  for (const input of mcpPermissionInputs) {
    input.checked = mcpPermissions[input.dataset.mcpTool];
    input.disabled = !isMcpEnabled || isMcpPermissionSaving;
  }
  for (const input of mcpSelectAllInputs) {
    const tools = input.dataset.mcpSelectAll === "read" ? MCP_READ_TOOLS : MCP_WRITE_TOOLS;
    const count = tools.filter(tool => mcpPermissions[tool]).length;
    input.checked = count === tools.length;
    input.indeterminate = count > 0 && count < tools.length;
    input.disabled = !isMcpEnabled || isMcpPermissionSaving;
  }
}

async function changeMcpPermissions(next) {
  if (!isMcpEnabled || isMcpPermissionSaving) { updateMcpUiState(); return; }
  const previous = mcpPermissions;
  isMcpPermissionSaving = true;
  agentAccessToggleBtn.disabled = true;
  // Revoke immediately so queued writes cannot begin during the native update.
  // New grants take effect only after the backend confirms them.
  mcpPermissions = Object.fromEntries(Object.keys(previous).map(tool => [tool, previous[tool] && next[tool]]));
  updateMcpUiState();
  mcpPermissionStatus.textContent = "Saving permissions…";
  try {
    if (MCP_WRITE_TOOLS.some(tool => next[tool])) await ensureMcpWriteListener();
    await invoke("set_mcp_permissions", { tools: Object.keys(next).filter(tool => next[tool]) });
    mcpPermissions = next;
    mcpPermissionStatus.textContent = "Permissions saved";
  } catch (error) {
    mcpPermissions = previous;
    mcpPermissionStatus.textContent = `Could not save permissions: ${error.message || error}`;
  } finally {
    isMcpPermissionSaving = false;
    agentAccessToggleBtn.disabled = false;
    updateMcpUiState();
  }
}

async function ensureMcpWriteListener() {
  if (mcpWriteListener) return;
  mcpWriteListener = await window.__TAURI__.event.listen("mcp-write-request", async ({ payload }) => {
    let result;
    try {
      result = await mcpWriter.request(payload.operation, payload.arguments);
    } catch (error) {
      result = { ok: false, error: String(error.message || error) };
    }
    try {
      await invoke("complete_mcp_write", { ticket: payload.ticket, result });
    } catch (error) {
      console.error("Could not deliver MCP write result; client can retry its requestId", error);
    }
  });
  releaseOnPageExit(mcpWriteListener);
}

async function toggleMcpAccess() {
  if (!window.__TAURI__) {
    showNotification("Agent access is only available in the desktop app");
    return;
  }

  agentAccessToggleBtn.disabled = true;
  agentAccessConfigBtn.disabled = true;
  const previousPermissions = mcpPermissions;
  const disabling = isMcpEnabled;
  try {
    if (isMcpEnabled) {
      if (isMcpConfigModalOpen) closeMcpConfigModal();
      mcpPermissions = Object.fromEntries(Object.keys(mcpPermissions).map(tool => [tool, false]));
      await dbSaveQueue;
      await invoke("stop_mcp_server");
      cancelScheduledMcpSnapshotUpdates();
      isMcpEnabled = false;
      mcpConnectionInfo = null;
      updateMcpUiState();
      showNotification("Agent access disabled");
      return;
    }

    // Seed the native server before it begins accepting connections. The
    // editor remains the authority, so this includes changes not yet saved.
    await invoke("update_mcp_snapshot", mcpSnapshotArguments());
    const connection = await invoke("start_mcp_server");
    if (!connection?.command || !Array.isArray(connection?.args) || !connection.args.length) {
      throw new Error("Scratchpad returned incomplete MCP connection details");
    }
    mcpConnectionInfo = connection;
    mcpPermissions = defaultMcpPermissions();
    isMcpEnabled = true;
    try {
      await syncMcpSnapshot();
    } catch (error) {
      console.error("Failed to refresh the MCP note snapshot after startup", error);
    }
    updateMcpUiState();
    showNotification("Agent access enabled — reads only until you allow write functions in MCP Configuration");
  } catch (error) {
    if (disabling) mcpPermissions = previousPermissions;
    updateMcpUiState();
    console.error("Could not change MCP agent access", error);
    showNotification(disabling
      ? "Could not disable agent access"
      : `Could not enable agent access: ${error}`);
  } finally {
    agentAccessToggleBtn.disabled = false;
    agentAccessConfigBtn.disabled = false;
  }
}

async function openMcpConfigModal() {
  mcpPermissionStatus.textContent = isMcpEnabled ? "" : "Agent access is off. Enable it from the actions menu to change function permissions.";
  updateMcpUiState();
  mcpConfigModalPreviousFocus = actionsDropdown.contains(document.activeElement)
    ? actionsBtn
    : document.activeElement;
  isMcpConfigModalOpen = true;
  mcpConfigModalBackdrop.style.display = "flex";
  mcpConfigModalBackdrop.setAttribute("aria-hidden", "false");
  closeMcpConfigBtn.focus({ preventScroll: true });
  const copyButtons = [copyMcpCommandBtn, copyMcpArgsBtn, copyMcpExampleBtn];
  copyButtons.forEach(button => { button.disabled = true; });
  try {
    if (!mcpConnectionInfo) mcpConnectionInfo = await invoke("get_mcp_connection_info");
    if (!isMcpConfigModalOpen) return;
    if (!mcpConnectionInfo?.command || !Array.isArray(mcpConnectionInfo.args) || !mcpConnectionInfo.args.length) {
      throw new Error("Connection details are unavailable");
    }
    mcpConfigCommand.value = mcpConnectionInfo.command;
    mcpConfigArgs.value = mcpConnectionInfo.args.join(" ");
    mcpConfigExampleCode.textContent = JSON.stringify({
      mcpServers: { scratchpad: { command: mcpConnectionInfo.command, args: mcpConnectionInfo.args } }
    }, null, 2);
    copyButtons.forEach(button => { button.disabled = false; });
  } catch (error) {
    if (isMcpConfigModalOpen) mcpPermissionStatus.textContent = `Could not load MCP configuration: ${error.message || error}`;
  }
}

function closeMcpConfigModal() {
  isMcpConfigModalOpen = false;
  mcpConfigModalBackdrop.style.display = "none";
  mcpConfigModalBackdrop.setAttribute("aria-hidden", "true");
  mcpConfigCommand.value = "";
  mcpConfigArgs.value = "";
  mcpConfigExampleCode.textContent = "";
  if (mcpConfigModalPreviousFocus && mcpConfigModalPreviousFocus.isConnected) {
    mcpConfigModalPreviousFocus.focus({ preventScroll: true });
  }
  mcpConfigModalPreviousFocus = null;
}

function copyMcpConfigValue(value, label) {
  navigator.clipboard.writeText(value).then(() => {
    showNotification(`${label} copied`);
  }).catch(error => {
    console.error(`Failed to copy MCP ${label.toLowerCase()}`, error);
    showNotification(`Could not copy ${label.toLowerCase()}`);
  });
}

function copyMarkdownToClipboard() {
  const text = primaryEditor.value;
  navigator.clipboard.writeText(text).then(() => {
    showNotification("Markdown copied to clipboard!");
  }).catch(err => {
    console.error("Failed to copy", err);
  });
}

function copyHtmlToClipboard() {
  // Render temporary markdown if in full edit mode
  let html = markdownPreview.innerHTML;
  if (currentLayoutMode === "edit" && window.marked) {
    html = renderMarkdown(primaryEditor.value);
  }
  
  navigator.clipboard.writeText(html).then(() => {
    showNotification("HTML preview copied to clipboard!");
  }).catch(err => {
    console.error("Failed to copy", err);
  });
}

async function recoverInterruptedCollectionRestore() {
  if (!window.__TAURI__) return;
  try {
    const recovered = await recoverLocalRestore(webStorage, restoreJournal);
    localRestoreError = "";
    localCollection.setRestoreBlocked(false);
    if (recovered) showNotification("Interrupted local collection change rolled back; your previous collection was recovered");
  } catch (error) {
    localRestoreError = String(error.message || error);
    localCollection.setRestoreBlocked(true);
  }
}

function backupChoice(message, confirmLabel = null) {
  const status = document.getElementById("collection-backup-status");
  const cancel = document.getElementById("collection-restore-cancel");
  const confirm = document.getElementById("collection-restore-confirm");
  status.textContent = message;
  document.getElementById("collection-backup-preflight").hidden = !confirmLabel;
  cancel.textContent = confirmLabel ? "Cancel" : "Close";
  cancel.disabled = false;
  confirm.hidden = !confirmLabel;
  confirm.textContent = confirmLabel || "Replace collection";
  cancel.focus();
  return new Promise(resolve => {
    const done = choice => {
      cancel.onclick = confirm.onclick = null;
      cancel.disabled = true;
      confirm.hidden = true;
      resolve(choice);
    };
    cancel.onclick = () => done(false);
    confirm.onclick = () => done(true);
  });
}

async function collectionBackupAction(restoring) {
  if (isCollectionTransitionBusy()) return;
  if (isLocalRecoveryBlocked()) {
    showNotification("Recover unreadable collection data before backing up or restoring");
    return;
  }
  if (!window.__TAURI__) {
    showNotification("Collection backup and restore are available in the desktop app");
    return;
  }
  const transition = beginCollectionTransition("backup", restoring ? "Restore" : "Backup");
  if (!transition) return;
  const pendingNotes = [...noteSaveDebounceTimers.keys()];
  let didFlush = false;
  let localRestoreStarted = false;
  const backdrop = document.getElementById("collection-backup-backdrop");
  const modal = document.getElementById("collection-backup-modal");
  const status = document.getElementById("collection-backup-status");
  const safety = document.getElementById("collection-backup-safety");
  const cancel = document.getElementById("collection-restore-cancel");
  const previousFocus = actionsBtn;
  const destination = activeDbPath ? `Workspace file: ${activeDbPath}` : "Local notes (stored in this app)";
  document.getElementById("collection-backup-target").textContent = `${restoring ? "Restore destination" : "Backup source"}: ${destination}\nIncludes notes, folders, and trash.`;
  backdrop.style.display = "flex";
  backdrop.setAttribute("aria-hidden", "false");
  document.getElementById("collection-backup-heading").textContent = restoring ? "Restore collection" : "Back up collection";
  safety.hidden = true;
  safety.textContent = "";
  document.getElementById("collection-backup-preflight").hidden = false;
  cancel.disabled = true;
  document.getElementById("collection-restore-confirm").hidden = true;
  status.textContent = restoring ? "Choose a collection backup…" : "Saving pending edits…";
  modal.focus();
  clearPendingSaveTimers();
  trashUi.close();
  const blockKeys = event => {
    if (event.key === "Tab") trapModalFocus(event, modal);
    if (event.key === "Escape") { event.preventDefault(); if (!cancel.disabled) cancel.click(); }
    if (!modal.contains(event.target)) event.preventDefault();
    event.stopImmediatePropagation(); // Do not run app-wide editing shortcuts behind the dialog.
  };
  const blockClicks = event => {
    if (!modal.contains(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  document.addEventListener("keydown", blockKeys, true);
  document.addEventListener("click", blockClicks, true);
  try {
    await dbSaveQueue;
    let candidate;
    if (restoring) {
      const content = await invoke("read_collection_backup");
      if (content == null) return;
      candidate = parseBackup(content);
      const summary = value => `${value.notes.length} notes, ${value.folders.length} folders, ${value.trash.length} trash entries`;
      if (!await backupChoice(`Replace ${destination}?\n\nCurrent: ${summary({ notes, folders, trash })}.\nBackup: ${summary(candidate)}.\n\nThis replaces the whole collection; it does not merge.\n\nA verified safety backup of your current collection will be retained before replacement.`, "Replace collection")) return;
    }
    status.textContent = "Saving pending edits…";
    didFlush = true;
    if (!await flushPendingSaves()) throw new Error("Pending edits could not be saved; operation stopped");
    setSavedState();
    const safetyContent = serializeBackup({ notes, folders, trash });
    if (!restoring) {
      const path = await invoke("save_collection_backup", { content: safetyContent });
      if (path == null) return;
      if (typeof path !== "string" || !path.trim()) throw new Error("Backup file was not confirmed");
      await backupChoice(`Collection backup saved and verified:\n${path}\n\nSource: ${destination}`);
      return;
    }
    status.textContent = "Preserving your current collection and restoring…";
    const recordSafety = path => {
      if (typeof path !== "string" || !path.trim()) throw new Error("Safety backup file was not confirmed; restore stopped");
      safety.hidden = false;
      safety.textContent = `Your previous collection is preserved in: ${path}`;
      return path;
    };
    if (activeDbPath) {
      recordSafety(await invoke("preserve_collection_backup", { content: safetyContent }));
      await persistWorkspace({ dbPath: activeDbPath, ...candidate });
    } else {
      localRestoreStarted = true;
      await replaceLocalCollection(webStorage, candidate, {
        ...restoreJournal,
        begin: async (values, content) => recordSafety(await restoreJournal.begin(values, content))
      }, safetyContent);
      localCollection.load();
    }
    ({ notes, folders, trash } = candidate);
    trashNeedsSave = false;
    activeNoteId = notes[0]?.id ?? null;
    secondaryNoteId = null;
    searchInput.value = "";
    renderNoteList();
    loadActiveNote({ reloadSecondary: true });
    refreshTrashUi();
    mcpCollectionId = window.crypto.randomUUID();
    cancelScheduledMcpSnapshotUpdates();
    await syncMcpSnapshot().catch(error => console.error("Could not publish restored collection", error));
    setSavedState();
    await backupChoice(`Collection restored.\n\nDestination: ${destination}\n\nThe previous collection's safety backup is retained; keep it until you have checked your restored notes.`);
  } catch (error) {
    // If even rollback failed, retry the durable checkpoint and keep local data
    // locked if it still cannot be recovered. Never autosave a partial restore.
    if (localRestoreStarted) {
      localCollection.setRestoreBlocked(true);
      await recoverInterruptedCollectionRestore();
      loadLocalCollection();
      activeNoteId = notes[0]?.id ?? null;
      renderNoteList();
      loadActiveNote({ reloadSecondary: true });
      mcpCollectionId = window.crypto.randomUUID();
      cancelScheduledMcpSnapshotUpdates();
      await syncMcpSnapshot().catch(snapshotError => console.error("Could not publish recovered collection", snapshotError));
    }
    await backupChoice(`${restoring ? "Restore" : "Backup"} failed: ${error.message || error}`);
  } finally {
    document.removeEventListener("keydown", blockKeys, true);
    document.removeEventListener("click", blockClicks, true);
    backdrop.style.display = "none";
    backdrop.setAttribute("aria-hidden", "true");
    endCollectionTransition(transition);
    refreshLocalRecoveryUi();
    previousFocus.focus();
    // Resume only edits which were already scheduled before opening the dialog.
    if (!didFlush && !isLocalRecoveryBlocked()) pendingNotes.forEach(id => scheduleNoteSave(id));
  }
}

async function clearLocalCollectionAction() {
  if (isCollectionTransitionBusy()) return;
  if (activeDbPath) {
    showNotification("Return to local notes before clearing the local collection; workspaces are not cleared");
    return;
  }
  if (!window.__TAURI__) {
    showNotification("Clearing the local collection requires the desktop app and a verified safety backup");
    return;
  }
  if (localCollection.blocked()) {
    showNotification("Recover unreadable local data before clearing the collection");
    return;
  }
  const transition = beginCollectionTransition("backup", "Clear");
  if (!transition) return;
  const collectionId = mcpCollectionId;
  const pendingNotes = [...noteSaveDebounceTimers.keys()];
  let didFlush = false, replacementStarted = false, showResult = false, resolveChoice = null;
  const backdrop = document.getElementById("local-clear-backdrop");
  const modal = document.getElementById("local-clear-modal");
  const status = document.getElementById("local-clear-status");
  const instructions = document.getElementById("local-clear-instructions");
  const input = document.getElementById("local-clear-confirmation");
  const safety = document.getElementById("local-clear-safety");
  const cancel = document.getElementById("local-clear-cancel");
  const confirm = document.getElementById("local-clear-confirm");
  const choose = choice => {
    if (!resolveChoice || cancel.disabled || (choice && (confirm.hidden || confirm.disabled || input.disabled || input.value !== "DELETE"))) return;
    const resolve = resolveChoice;
    resolveChoice = null;
    input.disabled = cancel.disabled = confirm.disabled = true;
    resolve(choice);
  };
  const awaitChoice = () => new Promise(resolve => { resolveChoice = resolve; });
  const updateConfirmation = () => { confirm.disabled = !resolveChoice || input.value !== "DELETE"; };
  const blockKeys = event => {
    if (event.key === "Tab") trapModalFocus(event, modal);
    if (event.key === "Escape") { event.preventDefault(); if (!cancel.disabled) cancel.click(); }
    if (!modal.contains(event.target)) event.preventDefault();
    event.stopImmediatePropagation();
  };
  const blockClicks = event => {
    if (!modal.contains(event.target)) { event.preventDefault(); event.stopImmediatePropagation(); }
  };
  const requireLocal = () => {
    if (activeDbPath || collectionId !== mcpCollectionId || localCollection.blocked()) {
      throw new Error("Local collection changed or needs recovery; no clearing was started");
    }
    // A failed legacy-key removal must not re-import old notes after a clear/restart.
    if (readStoredNotes(webStorage.getItem(LOCAL_NOTES_BACKUP_KEY))) {
      throw new Error("Previously set-aside notes still need migration; restart the app before clearing");
    }
  };
  const reloadView = async () => {
    loadLocalCollection();
    activeNoteId = notes[0]?.id ?? null;
    secondaryNoteId = null;
    searchInput.value = "";
    renderNoteList();
    loadActiveNote({ reloadSecondary: true });
    refreshTrashUi();
    mcpCollectionId = window.crypto.randomUUID();
    cancelScheduledMcpSnapshotUpdates();
    await syncMcpSnapshot().catch(error => console.error("Could not publish local collection after clearing", error));
  };
  backdrop.style.display = "flex";
  backdrop.setAttribute("aria-hidden", "false");
  instructions.hidden = false;
  safety.hidden = true;
  safety.textContent = input.value = "";
  input.disabled = false;
  cancel.textContent = "Cancel";
  cancel.disabled = confirm.disabled = true;
  confirm.hidden = false;
  const count = (items, singular, plural = `${singular}s`) => `${items.length} ${items.length === 1 ? singular : plural}`;
  status.textContent = `Clear Local notes?\n\n${count(notes, "note")}, ${count(folders, "folder")}, ${count(trash, "trash entry", "trash entries")} will be removed.`;
  refreshEditorAvailability();
  clearPendingSaveTimers();
  trashUi.close();
  input.addEventListener("input", updateConfirmation);
  cancel.onclick = () => choose(false);
  confirm.onclick = () => choose(true);
  document.addEventListener("keydown", blockKeys, true);
  document.addEventListener("click", blockClicks, true);
  modal.focus();
  try {
    await dbSaveQueue;
    requireLocal();
    cancel.disabled = false;
    const choice = awaitChoice();
    modal.focus(); // Keep the scope/counts visible; never initially focus the destructive button.
    if (!await choice) return;
    requireLocal();
    status.textContent = "Saving pending edits and preserving your local collection…";
    didFlush = true;
    if (!await flushPendingSaves()) throw new Error("Pending edits could not be saved; clearing stopped");
    requireLocal();
    const safetyContent = serializeBackup({ notes, folders, trash });
    replacementStarted = true;
    await replaceLocalCollection(webStorage, { notes: [], folders: [], trash: [] }, {
      ...restoreJournal,
      begin: async (values, content) => {
        const path = await restoreJournal.begin(values, content);
        if (typeof path !== "string" || !path.trim()) throw new Error("Safety backup was not confirmed; clearing stopped");
        safety.hidden = false;
        safety.textContent = `Your previous local collection is preserved in:\n${path}\n\nUse Restore Collection… to restore this safety backup. Keep it private; it is not encrypted.`;
      }
    }, safetyContent);
    await reloadView();
    setSavedState();
    status.textContent = "Local notes, folders, and trash cleared. Workspace files, preferences, themes, and existing backup/recovery copies were not changed.";
    showResult = true;
  } catch (error) {
    status.textContent = `Could not clear local collection: ${error.message || error}`;
    showResult = true;
    if (replacementStarted) {
      localCollection.setRestoreBlocked(true);
      await recoverInterruptedCollectionRestore();
      await reloadView();
    }
  } finally {
    if (showResult) {
      instructions.hidden = true;
      confirm.hidden = true;
      input.value = "";
      cancel.textContent = "Close";
      cancel.disabled = false;
      const closed = awaitChoice();
      cancel.focus();
      await closed;
    }
    resolveChoice = null;
    input.removeEventListener("input", updateConfirmation);
    cancel.onclick = confirm.onclick = null;
    document.removeEventListener("keydown", blockKeys, true);
    document.removeEventListener("click", blockClicks, true);
    backdrop.style.display = "none";
    backdrop.setAttribute("aria-hidden", "true");
    endCollectionTransition(transition);
    refreshLocalRecoveryUi();
    actionsBtn.focus();
    if (!didFlush && !isLocalRecoveryBlocked()) pendingNotes.forEach(id => scheduleNoteSave(id));
  }
}

function selectedNoteSnapshot() {
  const secondary = isSplitNoteMode && activePane === "secondary";
  const note = notes.find(n => n.id === (secondary ? secondaryNoteId : activeNoteId));
  return note ? { title: note.title, content: (secondary ? secondaryEditor : primaryEditor).value } : null;
}

async function printNote() {
  if (printNoteBtn.disabled || isCollectionTransitionBusy()) return;
  const snapshot = selectedNoteSnapshot();
  if (!snapshot) { showNotification("Select a note to print"); return; }
  printNoteBtn.disabled = true;
  try {
    // Print with the document's light defaults even when the app theme is dark.
    if (window.__TAURI__) {
      await invoke("open_note_print", { ...snapshot, syntaxHighlighting: syntaxHighlightingEnabled });
    } else {
      const html = buildNoteHtml({ ...snapshot, syntaxHighlighting: syntaxHighlightingEnabled });
      await printNoteDocument(html);
    }
    // The system dialog does not tell us whether paper was printed. Cancel is
    // quiet, and the note's saved/unsaved status is never changed by printing.
  } catch (error) {
    showNotification("Could not print note: " + error);
  } finally {
    printNoteBtn.disabled = false;
  }
}

async function exportAsHtmlFile() {
  if (exportHtmlBtn.disabled) return;
  const snapshot = selectedNoteSnapshot();
  if (!snapshot) { showNotification("Select a note to export"); return; }
  // Capture the note before opening a picker; no persistence or preview timing
  // is required, and switching/editing later cannot change this export.
  const { title, content } = snapshot;
  exportHtmlBtn.disabled = true;
  try {
    const style = window.getComputedStyle(document.documentElement);
    const colors = Object.fromEntries(Object.keys(HTML_EXPORT_COLORS)
      .map(property => [property, resolveCssColor(style.getPropertyValue(property))]));
    const html = buildNoteHtml({ title, content, colors, syntaxHighlighting: syntaxHighlightingEnabled });
    const defaultName = htmlExportFilename(title);
    if (window.__TAURI__) {
      await invoke("save_html_file_native", { content: html, defaultName });
      showNotification("HTML file saved successfully");
    } else {
      const url = URL.createObjectURL(new Blob([html], { type: "text/html;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = defaultName;
      link.hidden = true;
      document.body.appendChild(link);
      try { link.click(); } finally {
        link.remove();
        // Give the browser time to consume the download before releasing it.
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      showNotification(`Exported as ${defaultName}`);
    }
  } catch (error) {
    if (String(error) !== "Cancelled") showNotification("HTML export failed: " + error);
  } finally {
    exportHtmlBtn.disabled = false;
  }
}

function exportAsMarkdownFile() {
  const activeNote = notes.find(n => n.id === activeNoteId);
  if (!activeNote) return;

  const content = activeNote.content;
  const fileName = activeNote.title.toLowerCase().replace(/[^a-z0-9]+/g, "-") + ".md";
  
  if (window.__TAURI__) {
    // Show a saving state
    saveStatus.textContent = "Exporting...";
    invoke("save_file_native", { content: content, defaultName: fileName })
      .then((path) => {
        showNotification("Saved successfully");
      })
      .catch((err) => {
        if (err !== "Cancelled") {
          showNotification("Export failed: " + err);
        } else {
          setSavedState(); // Restore Saved indicator
        }
      });
  } else {
    // Safe web-based blob download fallback compatible across systems
    const blob = new Blob([content], { type: "text/markdown;charset=utf-8;" });
    const link = document.createElement("a");
    if (link.download !== undefined) {
      const url = URL.createObjectURL(blob);
      link.setAttribute("href", url);
      link.setAttribute("download", fileName);
      link.style.visibility = "hidden";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      // The download reads the URL after click() returns; release it shortly after.
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      showNotification(`Exported as ${fileName}`);
    }
  }
}

function importFile() {
  if (isCollectionMutationBlocked()) return;
  const collectionId = mcpCollectionId;
  const publish = async (title, content) => {
    // An import finishing during a cancelled switch still belongs to this
    // collection. Wait for the outcome before checking its identity.
    if (activeCollectionTransition?.kind === "switch") await activeCollectionTransition.done;
    if (collectionId !== mcpCollectionId || isCollectionMutationBlocked()) {
      showNotification("Collection changed or is busy; import cancelled");
      return;
    }
    createNote(title, content);
    showNotification("Imported: " + title);
  };
  if (window.__TAURI__) {
    invoke("import_file_native")
      .then((file) => {
        if (file) return publish(file.title, file.content);
      })
      .catch((err) => {
        alert("Import failed: " + err);
        showNotification("Import failed");
      });
  } else {
    // Safe web-based file reader fallback compatible across browser environments
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = (e) => {
      const file = e.target.files[0];
      if (!file) return;
      
      const reader = new FileReader();
      reader.onload = async (evt) => {
        const lastDot = file.name.lastIndexOf('.');
        const title = (lastDot > 0) ? file.name.substring(0, lastDot) : file.name;
        await publish(title, evt.target.result);
      };
      reader.onerror = () => {
        alert(`Unsupported File Format: The file "${file.name}" could not be read as text.`);
      };
      reader.readAsText(file);
    };
    input.click();
  }
}

function showNotification(msg) {
  const sequence = ++notificationSequence;
  const restoreState = activeNotification && saveStatus.textContent === activeNotification.message
    ? activeNotification.restoreState
    : {
        textContent: saveStatus.textContent,
        className: saveStatus.className,
        title: saveStatus.title
      };

  activeNotification = { sequence, message: msg, restoreState };
  
  saveStatus.textContent = msg;
  saveStatus.className = ""; // clear unsaved indicator during alert
  
  setTimeout(() => {
    dismissNotification(msg, sequence);
  }, 2000);
}

function dismissNotification(message, sequence = null) {
  if (!activeNotification || activeNotification.message !== message) return;
  if (sequence !== null && activeNotification.sequence !== sequence) return;

  const { restoreState } = activeNotification;
  activeNotification = null;
  notificationSequence += 1;

  if (saveStatus.textContent !== message) return;
  saveStatus.textContent = restoreState.textContent;
  saveStatus.className = restoreState.className;
  saveStatus.title = restoreState.title;
}

// ----------------------------------------------------
// Event Listeners
// ----------------------------------------------------
function attachEventListeners() {
  // inert/readOnly block native interaction. Capture handlers also exclude
  // shortcuts, sidebar actions and events already queued when a transition
  // starts; asynchronous mutation entry points check the same flags below.
  const blockTransitionInput = event => {
    if (!isCollectionTransitionBusy() || !appContainer.contains(event.target)
      || event.target.closest?.('[role="dialog"]')) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ["click", "dblclick", "contextmenu", "keydown", "beforeinput", "paste", "drop", "pointerdown"]) {
    document.addEventListener(type, blockTransitionInput, true);
  }
  document.getElementById("local-recovery-export-btn").addEventListener("click", exportLocalRecovery);
  document.getElementById("local-recovery-retry-btn").addEventListener("click", () => recoverLocalCollection());
  document.getElementById("local-recovery-replace-btn").addEventListener("click", () => {
    document.getElementById("local-recovery-confirmation").hidden = false;
    document.getElementById("local-recovery-cancel-btn").focus();
  });
  document.getElementById("local-recovery-cancel-btn").addEventListener("click", () => {
    document.getElementById("local-recovery-confirmation").hidden = true;
    document.getElementById("local-recovery-replace-btn").focus();
  });
  document.getElementById("local-recovery-confirm-btn").addEventListener("click", () => recoverLocalCollection(true));

  // Editor and Title inputs
  primaryEditor.addEventListener("input", handleEditorInput);
  primaryEditor.addEventListener("keydown", event => { if (!primaryEditor.readOnly) handleEditorTab(event, primaryEditor); });
  primaryEditor.addEventListener("keydown", event => { if (!primaryEditor.readOnly) handleMarkdownAutocomplete(event, primaryEditor); });
  primaryEditor.addEventListener("keydown", event => { if (!primaryEditor.readOnly) handleEditorSmartKeydown(event, primaryEditor); });
  primaryEditor.addEventListener("paste", event => { if (!primaryEditor.readOnly) handleMarkdownPaste(event, primaryEditor); });
  primaryEditor.addEventListener("select", updateWordCharCount);
  primaryEditor.addEventListener("mouseup", updateWordCharCount);
  primaryEditor.addEventListener("keyup", updateWordCharCount);
  noteTitleInput.addEventListener("input", handleTitleInput);

  window.addEventListener("resize", () => scheduleFindHighlightRedraw(80));
  if (typeof window.ResizeObserver === "function") {
    highlightResizeObserver = new window.ResizeObserver(() => {
      scheduleFindHighlightRedraw(80);
    });
    highlightResizeObserver.observe(editorWrapper);
    highlightResizeObserver.observe(previewWrapper);
    const observer = highlightResizeObserver;
    releaseOnPageExit(() => observer.disconnect());
  }

  // Sidebar toggle
  toggleSidebarBtn.addEventListener("click", toggleSidebar);

  // New note button
  newNoteBtn.addEventListener("click", () => createNote());

  // Double-clicking the empty space below the list creates a scratchpad, the way
  // double-clicking empty tab-bar space does in the editors people arrive from.
  // Only the container and the list itself are empty space: every other element
  // under the pointer is a note, a folder header, or the folder-name input, and
  // those own their double-clicks (selecting a folder name to rename it, say).
  noteListContainer.addEventListener("dblclick", (event) => {
    if (event.target !== noteListContainer && event.target !== noteList) return;
    createNote();
  });
  newFolderBtn.addEventListener("click", startFolderCreation);

  // Search filter
  searchInput.addEventListener("input", (e) => {
    clearTimeout(sidebarSearchTimer);
    sidebarSearchTimer = null;
    if (!e.target.value.trim()) {
      requestSidebarRefresh();
      return;
    }
    sidebarSearchTimer = setTimeout(() => {
      sidebarSearchTimer = null;
      requestSidebarRefresh();
    }, SIDEBAR_SEARCH_DEBOUNCE_MS);
  });

  // Layout mode controls
  modeEditBtn.addEventListener("click", () => setLayoutMode("edit"));
  modeSplitBtn.addEventListener("click", () => setLayoutMode("split"));
  modePreviewBtn.addEventListener("click", () => setLayoutMode("preview"));

  // Markdown preview links
  markdownPreview.addEventListener("click", handlePreviewLinkClick);
  secondaryMarkdownPreview.addEventListener("click", handlePreviewLinkClick);

  // Focus toggle
  focusBtn.addEventListener("click", toggleFocusMode);

  // Help & Reference Modal
  helpBtn.addEventListener("click", () => openHelpModal());
  helpMenuBtn.addEventListener("click", () => {
    toggleActionsDropdown(false);
    actionsBtn.focus({ preventScroll: true });
    openHelpModal();
  });
  closeHelpBtn.addEventListener("click", closeHelpModal);
  helpModalBackdrop.addEventListener("click", (e) => {
    if (e.target === helpModalBackdrop) closeHelpModal();
  });
  tabShortcutsBtn.addEventListener("click", () => switchHelpTab("shortcuts"));
  tabGuideBtn.addEventListener("click", () => switchHelpTab("guide"));
  tabMarkdownBtn.addEventListener("click", () => switchHelpTab("markdown"));
  tabMcpBtn.addEventListener("click", () => switchHelpTab("mcp"));

  // About Modal
  aboutMenuBtn.addEventListener("click", () => {
    toggleActionsDropdown(false);
    actionsBtn.focus({ preventScroll: true });
    openAboutModal();
  });
  closeAboutBtn.addEventListener("click", closeAboutModal);
  aboutModalBackdrop.addEventListener("click", (e) => {
    if (e.target === aboutModalBackdrop) closeAboutModal();
  });
  aboutModal.addEventListener("click", handlePreviewLinkClick);

  // MCP Configuration Modal
  for (const input of mcpPermissionInputs) {
    input.addEventListener("change", () => changeMcpPermissions({ ...mcpPermissions, [input.dataset.mcpTool]: input.checked }));
  }
  for (const input of mcpSelectAllInputs) {
    input.addEventListener("change", () => {
      const tools = input.dataset.mcpSelectAll === "read" ? MCP_READ_TOOLS : MCP_WRITE_TOOLS;
      changeMcpPermissions({ ...mcpPermissions, ...Object.fromEntries(tools.map(tool => [tool, input.checked])) });
    });
  }
  agentAccessConfigBtn.addEventListener("click", () => {
    toggleActionsDropdown(false);
    actionsBtn.focus({ preventScroll: true });
    openMcpConfigModal();
  });
  closeMcpConfigBtn.addEventListener("click", closeMcpConfigModal);
  mcpConfigModalBackdrop.addEventListener("click", (e) => {
    if (e.target === mcpConfigModalBackdrop) closeMcpConfigModal();
  });
  copyMcpCommandBtn.addEventListener("click", () => {
    copyMcpConfigValue(mcpConfigCommand.value, "MCP command");
  });
  copyMcpArgsBtn.addEventListener("click", () => {
    copyMcpConfigValue(mcpConfigArgs.value, "MCP argument");
  });
  copyMcpExampleBtn.addEventListener("click", () => {
    copyMcpConfigValue(mcpConfigExampleCode.textContent, "Configuration example");
  });

  // Split Note toggle
  splitNoteBtn.addEventListener("click", () => toggleSplitNoteMode());
  compareNotesBtn.addEventListener("click", () => setCompareMode());
  closeSecondaryBtn.addEventListener("click", () => toggleSplitNoteMode(false));
  secondaryNoteSelect.addEventListener("change", (e) => selectSecondaryNote(e.target.value));
  secondaryEditor.addEventListener("input", handleSecondaryEditorInput);
  secondaryEditor.addEventListener("keydown", event => { if (!secondaryEditor.readOnly) handleEditorTab(event, secondaryEditor); });
  secondaryEditor.addEventListener("keydown", event => { if (!secondaryEditor.readOnly) handleMarkdownAutocomplete(event, secondaryEditor); });
  secondaryEditor.addEventListener("keydown", event => { if (!secondaryEditor.readOnly) handleEditorSmartKeydown(event, secondaryEditor); });
  secondaryEditor.addEventListener("paste", event => { if (!secondaryEditor.readOnly) handleMarkdownPaste(event, secondaryEditor); });
  secondaryEditor.addEventListener("select", () => updateWordCharCountForText(secondaryEditor));
  secondaryEditor.addEventListener("mouseup", () => updateWordCharCountForText(secondaryEditor));
  secondaryEditor.addEventListener("keyup", () => updateWordCharCountForText(secondaryEditor));
  secondaryEditor.addEventListener("focus", () => setActivePane("secondary"));
  primaryEditor.addEventListener("focus", () => setActivePane("primary"));
  secondaryNoteTitle.addEventListener("focus", () => setActivePane("secondary"));
  noteTitleInput.addEventListener("focus", () => setActivePane("primary"));
  secondaryNoteTitle.addEventListener("input", handleSecondaryTitleInput);

  // Theme selector button in sidebar footer
  themeToggleBtn.addEventListener("click", openThemeModal);

  // Theme Picker Modal
  themePickerBtn.addEventListener("click", () => {
    toggleActionsDropdown(false);
    openThemeModal();
  });
  closeThemeBtn.addEventListener("click", closeThemeModal);
  themeModalBackdrop.addEventListener("click", (e) => {
    if (e.target === themeModalBackdrop) closeThemeModal();
  });
  themeImportBtn.addEventListener("click", importThemeFile);
  themeExportBtn.addEventListener("click", exportCurrentTheme);

  // Actions menu
  actionsBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleActionsDropdown();
  });

  document.addEventListener("click", () => {
    toggleActionsDropdown(false);
  });

  viewSettings.addEventListener("click", (e) => e.stopPropagation());
  zoomOutBtn.addEventListener("click", () => applyEditorZoom(stepEditorZoom(currentEditorZoom, -1)));
  zoomResetBtn.addEventListener("click", () => applyEditorZoom(DEFAULT_EDITOR_ZOOM));
  zoomInBtn.addEventListener("click", () => applyEditorZoom(stepEditorZoom(currentEditorZoom, 1)));
  lineSpacingDecreaseBtn.addEventListener("click", () => {
    applyEditorLineSpacing(stepEditorLineSpacing(editorLineSpacing, -1));
  });
  lineSpacingValue.addEventListener("click", () => {
    applyEditorLineSpacing(DEFAULT_EDITOR_LINE_SPACING);
  });
  lineSpacingIncreaseBtn.addEventListener("click", () => {
    applyEditorLineSpacing(stepEditorLineSpacing(editorLineSpacing, 1));
  });
  previewLinesDecreaseBtn.addEventListener("click", () => {
    applyNotePreviewLines(stepNotePreviewLines(notePreviewLines, -1));
  });
  previewLinesValue.addEventListener("click", () => {
    applyNotePreviewLines(DEFAULT_NOTE_PREVIEW_LINES);
  });
  previewLinesIncreaseBtn.addEventListener("click", () => {
    applyNotePreviewLines(stepNotePreviewLines(notePreviewLines, 1));
  });
  syntaxHighlightingToggle.addEventListener("click", () => {
    applySyntaxHighlighting(!syntaxHighlightingEnabled);
  });
  lineNumbersToggle.addEventListener("click", () => {
    applyEditorLineNumbers(!editorLineNumbersEnabled);
  });

  copyMarkdownBtn.addEventListener("click", copyMarkdownToClipboard);
  copyHtmlBtn.addEventListener("click", copyHtmlToClipboard);
  importBtn.addEventListener("click", importFile);
  exportBtn.addEventListener("click", exportAsMarkdownFile);
  exportHtmlBtn.addEventListener("click", exportAsHtmlFile);
  printNoteBtn.addEventListener("click", printNote);
  document.getElementById("collection-backup-btn").addEventListener("click", () => collectionBackupAction(false));
  document.getElementById("collection-restore-btn").addEventListener("click", () => collectionBackupAction(true));
  document.getElementById("local-clear-btn").addEventListener("click", clearLocalCollectionAction);
  dbConnectBtn.addEventListener("click", connectDatabase);
  dbDisconnectBtn.addEventListener("click", disconnectDatabase);
  agentAccessToggleBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    toggleMcpAccess();
  });

  // Custom Context Menu Events
  document.addEventListener("contextmenu", showContextMenu);
  document.addEventListener("click", hideContextMenu);
  window.addEventListener("blur", hideContextMenu);
  window.addEventListener("pagehide", persistLocalMirrorBeforePageExit);

  ctxCutBtn.addEventListener("click", handleContextCut);
  ctxCopyBtn.addEventListener("click", handleContextCopy);
  ctxPasteBtn.addEventListener("click", handleContextPaste);
  ctxInsertBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const isOpen = ctxInsertGroup.classList.toggle("open");
    ctxInsertBtn.setAttribute("aria-expanded", String(isOpen));
    if (isOpen) ctxInsertMenu.querySelector("button")?.focus();
  });
  ctxInsertMenu.addEventListener("click", (event) => {
    const item = event.target.closest("[data-markdown-template]");
    if (item) handleContextInsert(item.dataset.markdownTemplate);
  });
  ctxInsertMenu.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    ctxInsertGroup.classList.remove("open");
    ctxInsertBtn.setAttribute("aria-expanded", "false");
    ctxInsertBtn.focus();
  });
  ctxSelectAllBtn.addEventListener("click", handleContextSelectAll);
  ctxFindBtn.addEventListener("click", handleContextFind);
  ctxOpenSideBtn.addEventListener("click", () => {
    hideContextMenu();
    if (contextMenuNoteId) {
      openNoteInSecondaryPane(contextMenuNoteId);
    }
  });
  ctxPinBtn.addEventListener("click", () => {
    hideContextMenu();
    if (contextMenuNoteId) {
      toggleNotePinned(contextMenuNoteId);
    }
  });
  ctxDeleteNoteBtn.addEventListener("click", () => {
    const noteId = contextMenuNoteId;
    hideContextMenu();
    if (noteId) deleteNote(noteId);
  });
  ctxMoveUpBtn.addEventListener("click", () => {
    hideContextMenu();
    if (contextMenuNoteId) {
      moveNoteUp(contextMenuNoteId);
    }
  });
  ctxMoveDownBtn.addEventListener("click", () => {
    hideContextMenu();
    if (contextMenuNoteId) {
      moveNoteDown(contextMenuNoteId);
    }
  });
  ctxMoveFolderBtn.addEventListener("click", (event) => {
    event.stopPropagation();
    const isOpen = ctxMoveFolderGroup.classList.toggle("open");
    ctxMoveFolderBtn.setAttribute("aria-expanded", String(isOpen));
    if (isOpen) ctxMoveFolderMenu.querySelector("button:not([disabled])")?.focus();
  });
  ctxMoveFolderMenu.addEventListener("click", (event) => {
    const item = event.target.closest("[data-folder-id]");
    if (!item || item.disabled || !contextMenuNoteId) return;
    const folderId = item.dataset.folderId === UNFILED_SECTION_ID ? null : item.dataset.folderId;
    hideContextMenu();
    moveNoteToFolder(contextMenuNoteId, folderId);
  });
  ctxMoveFolderMenu.addEventListener("keydown", (event) => {
    if (event.key !== "ArrowLeft" && event.key !== "Escape") return;
    event.preventDefault();
    event.stopPropagation();
    ctxMoveFolderGroup.classList.remove("open");
    ctxMoveFolderBtn.setAttribute("aria-expanded", "false");
    ctxMoveFolderBtn.focus();
  });
  ctxFolderNewNoteBtn.addEventListener("click", () => {
    const folderId = contextMenuFolderId;
    hideContextMenu();
    if (folderId) createNote("Untitled Scratchpad", "", folderId);
  });
  ctxFolderRenameBtn.addEventListener("click", () => {
    const folderId = contextMenuFolderId;
    hideContextMenu();
    if (folderId) startFolderRename(folderId);
  });
  ctxFolderMoveUpBtn.addEventListener("click", () => {
    if (isCollectionMutationBlocked()) return;
    const folderId = contextMenuFolderId;
    hideContextMenu();
    if (!folderId) return;
    folders = moveFolder(folders, folderId, -1);
    saveNotesToStorage({ syncWorkspace: true });
    renderNoteList(searchInput.value);
    populateSecondaryNoteSelect();
    showNotification("Folder moved up");
  });
  ctxFolderMoveDownBtn.addEventListener("click", () => {
    if (isCollectionMutationBlocked()) return;
    const folderId = contextMenuFolderId;
    hideContextMenu();
    if (!folderId) return;
    folders = moveFolder(folders, folderId, 1);
    saveNotesToStorage({ syncWorkspace: true });
    renderNoteList(searchInput.value);
    populateSecondaryNoteSelect();
    showNotification("Folder moved down");
  });
  ctxFolderDeleteBtn.addEventListener("click", () => {
    const folderId = contextMenuFolderId;
    hideContextMenu();
    if (folderId) deleteFolder(folderId);
  });

  // Find & Replace Widget events
  findInput.addEventListener("input", scheduleFind);
  findInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.shiftKey) {
        findPrev();
      } else {
        findNext();
      }
    }
    if (e.key === "Escape") {
      e.preventDefault();
      hideFindBar();
    }
  });
  findPrevBtn.addEventListener("click", findPrev);
  findNextBtn.addEventListener("click", findNext);
  findCloseBtn.addEventListener("click", hideFindBar);
  findResultsToggleBtn.addEventListener("click", () => toggleFindResults());
  findResultsCloseBtn.addEventListener("click", () => {
    toggleFindResults(false);
    findInput.focus();
  });
  findAllNotesToggleBtn.addEventListener("click", toggleFindAllNotesMode);
  findResultsList.addEventListener("click", handleFindResultClick);
  findResultsList.addEventListener("keydown", handleFindResultKeydown);
  findToggleReplaceBtn.addEventListener("click", () => toggleReplace());
  findCaseToggleBtn.addEventListener("click", toggleMatchCaseMode);
  findExactToggleBtn.addEventListener("click", toggleExactMatchMode);
  findRegexToggleBtn.addEventListener("click", toggleRegexMode);
  
  replaceInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      replaceOne();
    }
    if (e.key === "Escape") {
      e.preventDefault();
      hideFindBar();
    }
  });
  replaceOneBtn.addEventListener("click", replaceOne);
  replaceAllBtn.addEventListener("click", replaceAll);

  // Shortcuts
  document.addEventListener("keydown", (e) => {
    const isMeta = e.metaKey || e.ctrlKey;
    const isShift = e.shiftKey;

    if (isMeta && !isShift && !e.altKey && e.key.toLowerCase() === "p") {
      e.preventDefault(); // Never let the webview print the app chrome.
      if (!isThemeModalOpen && !isHelpModalOpen && !isAboutModalOpen && !isMcpConfigModalOpen &&
          !document.querySelector('[role="dialog"][aria-hidden="false"]')) printNote();
      return;
    }

    if (isThemeModalOpen && e.key === "Tab" && !isMeta && !e.altKey) {
      const focusable = [...themeModal.querySelectorAll("button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])")]
        .filter((element) => element.offsetParent !== null);
      if (focusable.length > 0) {
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if ((isShift && document.activeElement === first) || (!isShift && document.activeElement === last)) {
          e.preventDefault();
          (isShift ? last : first).focus();
        }
      }
    }

    if (isHelpModalOpen && e.key === "Tab" && !isMeta && !e.altKey) {
      e.preventDefault();
      cycleHelpTab(isShift);
      return;
    }

    if (isAboutModalOpen && e.key === "Tab" && !isMeta && !e.altKey) {
      trapModalFocus(e, aboutModal);
      return;
    }

    if (isMcpConfigModalOpen && e.key === "Tab" && !isMeta && !e.altKey) {
      trapModalFocus(e, mcpConfigModal);
      return;
    }

    if (isMeta && !e.altKey && (e.key === "+" || e.key === "=")) {
      e.preventDefault();
      applyEditorZoom(stepEditorZoom(currentEditorZoom, 1));
      return;
    }
    if (isMeta && !e.altKey && (e.key === "-" || e.key === "_")) {
      e.preventDefault();
      applyEditorZoom(stepEditorZoom(currentEditorZoom, -1));
      return;
    }
    if (isMeta && !e.altKey && e.key === "0") {
      e.preventDefault();
      applyEditorZoom(DEFAULT_EDITOR_ZOOM);
      return;
    }

    // Disable browser inspect shortcuts and accidental page reloads (F12, Cmd+Opt+I, Ctrl+Shift+I, Cmd+R)
    if (
      e.key === "F12" ||
      (isMeta && e.altKey && e.key.toLowerCase() === "i") ||
      (isMeta && isShift && e.key.toLowerCase() === "i") ||
      (isMeta && e.key.toLowerCase() === "r")
    ) {
      e.preventDefault();
    }

    if (isMeta && e.key === "b") {
      e.preventDefault();
      toggleSidebar();
    }
    if (isMeta && e.key === "n") {
      e.preventDefault();
      createNote();
    }
    if (isMeta && e.key === "f") {
      e.preventDefault();
      toggleFindBar();
    }
    if (isMeta && e.key === "h") {
      e.preventDefault();
      toggleFindBar(true);
    }
    if (e.altKey && e.key.toLowerCase() === "r" && isFindBarOpen) {
      e.preventDefault();
      toggleRegexMode();
    }
    if (e.altKey && e.key.toLowerCase() === "c" && isFindBarOpen) {
      e.preventDefault();
      toggleMatchCaseMode();
    }
    if (e.altKey && e.key.toLowerCase() === "w" && isFindBarOpen) {
      e.preventDefault();
      toggleExactMatchMode();
    }
    if (isMeta && (e.key === "\\" || e.key === "|")) {
      e.preventDefault();
      toggleSplitNoteMode();
    }
    if ((isMeta && (e.key === "/" || e.key === "?")) || e.key === "F1") {
      e.preventDefault();
      toggleHelpModal();
    }
    if (e.altKey && e.key === "ArrowUp") {
      e.preventDefault();
      moveNoteUp();
    }
    if (e.altKey && e.key === "ArrowDown") {
      e.preventDefault();
      moveNoteDown();
    }
    if (isMeta && isShift && e.key.toLowerCase() === "f") {
      e.preventDefault();
      toggleFocusMode();
    }
    if (e.key === "Escape") {
      if (isMcpConfigModalOpen) {
        e.preventDefault();
        closeMcpConfigModal();
      } else if (isAboutModalOpen) {
        e.preventDefault();
        closeAboutModal();
      } else if (isThemeModalOpen) {
        e.preventDefault();
        closeThemeModal();
      } else if (isHelpModalOpen) {
        e.preventDefault();
        closeHelpModal();
      } else if (isFindBarOpen) {
        e.preventDefault();
        hideFindBar();
      } else if (isFocusMode) {
        toggleFocusMode();
      }
    }
  });

  // Sync scrolling of Edit & Preview in Split mode
  primaryEditor.addEventListener("scroll", () => {

    if (currentLayoutMode !== "split") return;
    
    const editScrollHeight = primaryEditor.scrollHeight - primaryEditor.clientHeight;
    if (editScrollHeight <= 0) return;
    
    const percentage = primaryEditor.scrollTop / editScrollHeight;
    const previewScrollHeight = markdownPreview.scrollHeight - markdownPreview.clientHeight;
    
    markdownPreview.scrollTop = percentage * previewScrollHeight;
  });

  secondaryEditor.addEventListener("scroll", () => {

    if (currentLayoutMode !== "split") return;
    
    const editScrollHeight = secondaryEditor.scrollHeight - secondaryEditor.clientHeight;
    if (editScrollHeight <= 0) return;
    
    const percentage = secondaryEditor.scrollTop / editScrollHeight;
    const previewScrollHeight = secondaryMarkdownPreview.scrollHeight - secondaryMarkdownPreview.clientHeight;
    
    secondaryMarkdownPreview.scrollTop = percentage * previewScrollHeight;
  });
}

// ----------------------------------------------------
// Utilities
// ----------------------------------------------------
// Sanitized Markdown links carry target="_blank", but the desktop webview has
// no default handling for it, so clicking one would otherwise do nothing. Send
// external links to the user's browser; everything else stays put.
function handlePreviewLinkClick(event) {
  const link = event.target.closest("a[href]");
  if (!link) return;

  event.preventDefault();
  const action = resolveLinkAction(link.getAttribute("href"));
  if (action.kind !== "external") return;

  if (!window.__TAURI__) {
    window.open(action.url, "_blank", "noopener,noreferrer");
    return;
  }

  invoke("plugin:opener|open_url", { url: action.url }).catch(error => {
    console.error("Failed to open a link in the browser", error);
    showNotification("Could not open that link");
  });
}

function escapeHTML(str) {
  // Error messages and other untyped values may be missing or non-strings.
  return String(str ?? "").replace(/[&<>'"]/g, 
    tag => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      "'": '&#39;',
      '"': '&quot;'
    }[tag] || tag)
  );
}

// Local recovery is independent of the open workspace: a healthy workspace can
// still be used while the damaged local collection remains untouched.
function isLocalRecoveryBlocked() {
  return !activeDbPath && localCollection.blocked();
}

function isCollectionTransitionBusy() {
  return !isCollectionReady || isCollectionBackupBusy || isWorkspaceSwitching || isClosePending;
}

function isCollectionMutationBlocked() {
  return isLocalRecoveryBlocked() || isCollectionTransitionBusy();
}

function setCollectionTransitionFlag(kind, value) {
  if (kind === "switch") isWorkspaceSwitching = value;
  else if (kind === "close") isClosePending = value;
  else if (kind === "backup") isCollectionBackupBusy = value;
  else throw new Error("Unknown collection transition");
}

function beginCollectionTransition(kind, action) {
  if (activeCollectionTransition || (!isCollectionReady && kind !== "close") || !finishPendingFolderEdit(action)) return null;
  let complete;
  const done = new Promise(resolve => { complete = resolve; });
  const transition = { kind, done, complete };
  activeCollectionTransition = transition;
  setCollectionTransitionFlag(kind, true);
  refreshCollectionTransitionUi();
  return transition;
}

function endCollectionTransition(transition) {
  if (activeCollectionTransition !== transition) return;
  setCollectionTransitionFlag(transition.kind, false);
  activeCollectionTransition = null;
  refreshCollectionTransitionUi();
  transition.complete();
}

function refreshCollectionTransitionUi() {
  hideContextMenu();
  refreshEditorAvailability();
}

function loadLocalCollection(saved = localCollection.load()) {
  notes = normalizePinnedNoteOrder(saved.notes);
  folders = normalizeFolders(saved.folders);
  trash = saved.trash;
  trashNeedsSave = false;
  localCollectionSaveFailed = false;
  refreshTrashUi();
  return saved;
}

function setRecoveryRequiredState() {
  saveStatus.textContent = "Recovery required";
  saveStatus.title = "Local collection is read-only; original saved data has not been replaced";
  saveStatus.classList.add("unsaved");
}

function refreshEditorAvailability() {
  // All collection operations, including backup and native quit, share this
  // single UI writer. Modal controls live outside #app and remain operable.
  appContainer.inert = isCollectionTransitionBusy();
  const locked = isCollectionMutationBlocked();
  const hasPrimaryNote = notes.some(note => note.id === activeNoteId);
  const hasSecondaryNote = secondaryNoteId !== activeNoteId && notes.some(note => note.id === secondaryNoteId);
  primaryEditor.readOnly = noteTitleInput.readOnly = locked || !hasPrimaryNote;
  secondaryEditor.readOnly = secondaryNoteTitle.readOnly = locked || !hasSecondaryNote;
  primaryEditor.placeholder = hasPrimaryNote ? "Type something here... Supports Markdown formatting."
    : "Create or select a note to start writing.";
  noteTitleInput.placeholder = hasPrimaryNote ? "Untitled Scratchpad" : "No note selected";
  secondaryEditor.placeholder = hasSecondaryNote ? "Type something here... Supports Markdown formatting."
    : "Choose a different scratchpad to use this pane.";
  secondaryNoteTitle.placeholder = hasSecondaryNote ? "Untitled Scratchpad" : "No note selected";
  document.getElementById("empty-collection-prompt").hidden = hasPrimaryNote || isLocalRecoveryBlocked();
}

function refreshLocalRecoveryUi() {
  const blocked = isLocalRecoveryBlocked();
  const banner = document.getElementById("local-recovery-banner");
  const needsRecovery = localCollection.blocked();
  banner.hidden = !needsRecovery && !localCollection.hasArchive() && !recoveryArchiveError;
  document.getElementById("local-recovery-message").textContent = localRestoreError
    ? `Interrupted collection restore could not be recovered: ${localRestoreError}. Local data is read-only. Retry reading to recover the checkpoint; safety copies are in the app data directory's collection-backups folder.`
    : needsRecovery
    ? `Local notes, folders, or trash could not be read. The original saved data has not been replaced. ${activeDbPath
      ? "Your workspace is usable; disconnect to retry or replace local data."
      : "This collection is read-only. Export the preserved data for manual recovery, or retry reading it."}`
    : recoveryArchiveError ? "Preserved recovery files could not be checked. Use Export preserved data to retry reading them."
      : "A recovery copy of previously unreadable local data is preserved. Export it for manual recovery.";
  document.getElementById("local-recovery-retry-btn").hidden = !blocked;
  document.getElementById("local-recovery-replace-btn").hidden = !blocked;
  document.getElementById("local-recovery-replace-btn").disabled = !localCollection.canReplace();
  document.getElementById("local-recovery-replace-btn").title = localCollection.canReplace() ? "" : "Automatic replacement is available in the desktop app; export for manual recovery";
  document.getElementById("local-recovery-confirmation").hidden = true;
  refreshEditorAvailability();
  const clearButton = document.getElementById("local-clear-btn");
  clearButton.hidden = Boolean(activeDbPath);
  clearButton.disabled = Boolean(activeDbPath) || needsRecovery || !window.__TAURI__;
  clearButton.title = activeDbPath ? "Return to local notes before clearing; workspace files are never cleared"
    : needsRecovery ? "Recover unreadable local data before clearing"
      : !window.__TAURI__ ? "Clearing requires a verified safety backup in the desktop app" : "Clear only local notes, folders, and trash";
  document.getElementById("local-clear-menu-scope").textContent = activeDbPath
    ? "Return to local notes to clear. Workspace files are never cleared."
    : needsRecovery ? "Recover unreadable local data before clearing."
      : !window.__TAURI__ ? "Clearing requires the desktop app and a verified safety backup."
        : "Clears only local notes, folders, and trash.";
  for (const element of [newNoteBtn, newFolderBtn, importBtn, replaceOneBtn, replaceAllBtn,
    ctxInsertBtn, ctxPinBtn, ctxMoveUpBtn, ctxMoveDownBtn, ctxMoveFolderBtn, ctxDeleteNoteBtn,
    ctxFolderNewNoteBtn, ctxFolderRenameBtn, ctxFolderMoveUpBtn, ctxFolderMoveDownBtn, ctxFolderDeleteBtn]) element.disabled = blocked;
  refreshTrashUi();
  if (blocked) setRecoveryRequiredState();
}

async function exportLocalRecovery() {
  const button = document.getElementById("local-recovery-export-btn");
  button.disabled = true;
  const status = document.getElementById("local-recovery-action-status");
  status.textContent = "";
  try {
    const content = await localCollection.recoveryData();
    recoveryArchiveError = "";
    refreshLocalRecoveryUi();
    const defaultName = "scratchpad-local-recovery.json";
    if (window.__TAURI__) {
      await invoke("save_recovery_file_native", { content, defaultName });
      status.textContent = "Recovery data exported. The local collection has not been changed.";
    } else {
      const url = URL.createObjectURL(new Blob([content], { type: "application/json;charset=utf-8" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = defaultName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      status.textContent = "Recovery download requested. The local collection has not been changed.";
    }
  } catch (error) {
    status.textContent = String(error) === "Cancelled" ? "Export cancelled; data remains preserved."
      : `Could not export recovery data: ${error.message || error}`;
  } finally {
    button.disabled = false;
  }
}

async function recoverLocalCollection(replace = false) {
  if (isCollectionTransitionBusy()) return;
  if (localRestoreError && !replace) {
    if (activeDbPath) return;
    const transition = beginCollectionTransition("switch", "Recovery");
    if (!transition) return;
    try {
      await dbSaveQueue;
      await recoverInterruptedCollectionRestore();
      loadLocalCollection();
      renderNoteList();
      activeNoteId = notes[0]?.id ?? null;
      loadActiveNote({ reloadSecondary: true });
      mcpCollectionId = window.crypto.randomUUID();
      cancelScheduledMcpSnapshotUpdates();
      await syncMcpSnapshot().catch(error => console.error("Could not publish recovered collection", error));
    } finally {
      endCollectionTransition(transition);
      refreshLocalRecoveryUi();
    }
    return;
  }
  if (!isLocalRecoveryBlocked()) return;
  const collectionId = mcpCollectionId;
  const status = document.getElementById("local-recovery-action-status");
  try {
    await enqueueWorkspaceOperation(async () => {
      if (collectionId !== mcpCollectionId || !isLocalRecoveryBlocked() || isCollectionTransitionBusy()) {
        throw new Error("Collection changed; return to local notes before continuing");
      }
      const saved = replace ? await localCollection.replaceUnreadable(() => {
        if (collectionId !== mcpCollectionId || isCollectionTransitionBusy() || activeDbPath) {
          throw new Error("Collection changed or is closing; data remains protected");
        }
      }) : localCollection.load();
      loadLocalCollection(saved);
      if (!localCollection.blocked()) {
        notes = normalizeNoteFolderAssignments(notes, folders);
        adoptLegacyStashedNotes();
      }
      activeNoteId = notes[0]?.id ?? null;
      secondaryNoteId = null;
      primaryEditor.value = "";
      noteTitleInput.value = "";
      let initializedSaved = true;
      if (!notes.length && !localCollection.blocked()) {
        initializedSaved = await createNote(WELCOME_NOTE_TITLE, WELCOME_NOTE_CONTENT);
      }
      renderNoteList(searchInput.value);
      loadActiveNote({ reloadSecondary: true });
      refreshLocalRecoveryUi();
      if (!localCollection.blocked()) {
        if (!initializedSaved) setSaveFailedState();
        else setSavedState();
      }
      scheduleMcpSnapshotUpdate();
    });
    status.textContent = localCollection.blocked() ? "Local data is still unreadable and remains protected."
      : replace ? "Unreadable values replaced. Their original recovery copy remains available to export."
        : "Local data loaded successfully.";
  } catch (error) {
    status.textContent = `Could not recover local data: ${error.message || error}`;
  }
}

async function loadWorkspaceTrash(dbPath) {
  const result = await invoke("load_db_trash", { dbPath });
  if (!Array.isArray(result)) throw new Error("Workspace returned an unexpected trash response");
  return readTrash(JSON.stringify(result));
}

function loadCollapsedFolders() {
  try {
    const saved = JSON.parse(prefs.get(COLLAPSED_FOLDERS_KEY) || "[]");
    if (Array.isArray(saved)) {
      saved.filter((id) => typeof id === "string").forEach((id) => collapsedFolderIds.add(id));
    }
  } catch (error) {
    console.error("Failed to load collapsed folders", error);
  }
}

// Notes set aside by an earlier build of this branch, when local storage was
// shared between the local-only collection and the active workspace. Folded
// back in once so nothing is stranded; can be dropped after a release carries
// the current storage layout.
function adoptLegacyStashedNotes() {
  if (localCollection.blocked()) return false;
  let stashed;
  try {
    stashed = parseLocalNotes(webStorage.getItem(LOCAL_NOTES_BACKUP_KEY));
  } catch (error) {
    console.error("Failed to read previously set-aside notes", error);
    return false;
  }
  if (stashed.length === 0) return false;

  const byId = new Map(stashed.map(note => [note.id, note]));
  notes.forEach(note => {
    const held = byId.get(note.id);
    if (!held || (note.updatedAt || 0) >= (held.updatedAt || 0)) byId.set(note.id, note);
  });
  const mergedNotes = normalizePinnedNoteOrder(normalizeNoteFolderAssignments([...byId.values()], folders));

  const merged = persistNotesLocally(collectionStorage, mergedNotes);
  if (!merged.ok) {
    console.error("Failed to fold previously set-aside notes back in", merged.error);
    return false;
  }
  notes = mergedNotes;

  try {
    webStorage.removeItem(LOCAL_NOTES_BACKUP_KEY);
  } catch (error) {
    console.error("Failed to clear previously set-aside notes", error);
  }
  return true;
}

function updateDbUiState(isConnected) {
  if (isConnected && activeDbPath) {
    dbConnectBtn.style.display = "none";
    dbDisconnectBtn.style.display = "block";
    
    const fileName = activeDbPath.split(/[/\\]/).pop();
    workspaceMenuValue.textContent = fileName;
    workspaceMenuValue.title = activeDbPath;
    document.getElementById("collection-menu-heading").textContent = "Workspace";
    document.getElementById("collection-menu-scope").textContent = "Backup and restore apply to this workspace collection. Local notes stay separate.";
  } else {
    dbConnectBtn.style.display = "block";
    dbDisconnectBtn.style.display = "none";
    workspaceMenuValue.textContent = "Local notes";
    workspaceMenuValue.title = "Local notes, folders, and trash stored in this app";
    document.getElementById("collection-menu-heading").textContent = "Collection";
    document.getElementById("collection-menu-scope").textContent = "Backup and restore apply to Local notes. Workspace files stay separate.";
    
  }
  const location = activeDbPath ? `workspace file:\n${activeDbPath}` : "Local notes, stored in this app";
  document.getElementById("collection-backup-btn").title = `Back up the notes, folders, and trash in ${location}.`;
  document.getElementById("collection-restore-btn").title = `Replace the notes, folders, and trash in ${location} with a backup. This does not merge collections.`;
  setSavedState();
  refreshLocalRecoveryUi();
}

async function switchMcpCollection(operation, action) {
  const transition = beginCollectionTransition("switch", action);
  if (!transition) return;
  trashUi.close();
  let changed = false;
  let previousPath = activeDbPath;
  try {
    await dbSaveQueue;
    previousPath = activeDbPath;
    changed = await operation();
  } finally {
    if (changed || activeDbPath !== previousPath) {
      mcpCollectionId = window.crypto.randomUUID();
      cancelScheduledMcpSnapshotUpdates();
    }
    try {
      await syncMcpSnapshot();
    } catch (error) {
      console.error("Failed to update the MCP note snapshot after switching collections", error);
    } finally {
      endCollectionTransition(transition);
    }
  }
}

function connectDatabase() { return switchMcpCollection(connectDatabaseImpl, "Connect"); }
function disconnectDatabase() { return switchMcpCollection(disconnectDatabaseImpl, "Disconnect"); }

async function connectDatabaseImpl() {
  if (!window.__TAURI__) {
    showNotification("Workspaces are only available in the desktop app");
    return;
  }

  const localSaved = await flushPendingSaves();
  if (!localSaved && !await confirmDiscardUnsavedChanges("open-workspace")) {
    showNotification("Could not save local notes; workspace not opened");
    return;
  }

  let path;
  try {
    path = await invoke("select_db_file");
  } catch (err) {
    showNotification("Database selection failed: " + err);
    return;
  }
  if (!path) return;

  const localNotes = !localCollection.blocked() && notes.length > 0 ? notes.map((note) => ({ ...note })) : null;
  const localFolders = localCollection.blocked() ? [] : folders.map((folder) => ({ ...folder }));

  // Load into a local until the switch is known to be safe, so a failure here
  // leaves the active collection untouched.
  let workspaceNotes;
  let workspaceFolders;
  let workspaceTrash;
  let workspaceInitialized = false;
  try {
    workspaceNotes = await invoke("load_db_notes", { dbPath: path });
    if (!Array.isArray(workspaceNotes)) {
      throw new Error("Workspace returned an unexpected notes response");
    }
    workspaceFolders = await invoke("load_db_folders", { dbPath: path });
    if (!Array.isArray(workspaceFolders)) {
      throw new Error("Workspace returned an unexpected folders response");
    }
    workspaceFolders = normalizeFolders(workspaceFolders);
    workspaceTrash = await loadWorkspaceTrash(path);
    if (!workspaceNotes.length && !workspaceFolders.length && !workspaceTrash.length) {
      workspaceInitialized = await invoke("workspace_collection_initialized", { dbPath: path });
    }
  } catch (err) {
    console.error("Failed to read SQLite database", err);
    showNotification("Could not open workspace; using local notes");
    return;
  }

  // Seeding deletes and rewrites the workspace's rows, so an unreadable
  // response must not be mistaken for an empty workspace.
  let nextNotes = [];
  let nextFolders = workspaceFolders;

  // The local-only collection stays where it is. Nothing needs setting aside,
  // because a workspace session no longer writes to local storage at all.
  if (workspaceNotes.length > 0) {
    nextNotes = normalizePinnedNoteOrder(normalizeNoteFolderAssignments(workspaceNotes, nextFolders));
  } else if (workspaceFolders.length > 0 || workspaceTrash.length > 0 || workspaceInitialized) {
    nextNotes = [];
  } else if (localNotes) {
    // Seed an empty workspace with the notes already in the app.
    nextFolders = localFolders;
    nextNotes = normalizePinnedNoteOrder(normalizeNoteFolderAssignments(localNotes, nextFolders));
    try {
      await invoke("save_workspace_db", { dbPath: path, notes: nextNotes, folders: nextFolders });
    } catch (err) {
      console.error("Failed to seed SQLite workspace", err);
      showNotification("Could not initialize workspace; using local notes");
      return;
    }
  } else {
    nextFolders = [];
  }

  activeDbPath = path;
  resetWorkspaceSaveTracking();
  notes = nextNotes;
  folders = nextFolders;
  trash = workspaceTrash;
  trashNeedsSave = false;
  refreshTrashUi();

  let preferenceSaved = true;
  try {
    await invoke("set_last_workspace", { dbPath: path });
    prefs.remove(LEGACY_WORKSPACE_KEY);
  } catch (err) {
    preferenceSaved = false;
    console.error("Failed to remember workspace", err);
  }

  updateDbUiState(true);
  activeNoteId = notes[0]?.id ?? null;
  renderNoteList();
  loadActiveNote({ reloadSecondary: true });
  scheduleMcpSnapshotUpdate();

  showNotification(preferenceSaved
    ? "Workspace connected!"
    : "Workspace connected, but could not be remembered");
  return true;
}

async function disconnectDatabaseImpl() {
  if (!activeDbPath) return false;
  const workspaceSaved = await flushPendingSaves();
  if (!workspaceSaved && !await confirmDiscardUnsavedChanges("return-local")) {
    showNotification("Could not save workspace; disconnect cancelled");
    return;
  }

  activeDbPath = null;
  resetWorkspaceSaveTracking();
  prefs.remove(LEGACY_WORKSPACE_KEY);

  // The local-only collection was never written over while the workspace was
  // connected, so it is simply still there.
  const localSnapshot = loadLocalCollection();
  if (!localCollection.blocked()) notes = normalizeNoteFolderAssignments(notes, folders);

  let initializedSaved = true;
  if (notes.length === 0 && !localCollection.blocked() && localSnapshot.raw[LOCAL_NOTES_KEY] === null) {
    // This is transition-owned initialization, not a user mutation. Keep the
    // public createNote guard closed until the whole collection switch ends.
    notes = [createNoteRecord("Untitled Scratchpad", "", null)];
    initializedSaved = await saveNotesToStorage({ syncWorkspace: true });
  }
  activeNoteId = notes[0]?.id ?? null;
  primaryEditor.value = noteTitleInput.value = "";
  renderNoteList();
  loadActiveNote({ reloadSecondary: true });
  scheduleMcpSnapshotUpdate();
  
  updateDbUiState(false);
  try {
    if (window.__TAURI__) {
      await invoke("set_last_workspace", { dbPath: null });
    }
    showNotification("Workspace disconnected; using local notes");
  } catch (err) {
    console.error("Failed to forget workspace", err);
    showNotification("Disconnected, but the workspace preference could not be cleared");
  }
  if (!initializedSaved) {
    setSaveFailedState();
    showNotification("Workspace disconnected, but the initial local note could not be saved");
  }
  return true;
}

// Find & Replace Widget functions
function toggleFindBar(openReplace = false) {
  if (isFindBarOpen) {
    if (openReplace && !isReplaceOpen) {
      toggleReplace(true);
    } else if (!openReplace) {
      hideFindBar();
    }
  } else {
    isFindBarOpen = true;
    findBar.style.display = "flex";
    
    if (openReplace) {
      toggleReplace(true);
    }
    
    // Check if there is selected text in the editor, prefill the find input
    const selection = primaryEditor.value.substring(primaryEditor.selectionStart, primaryEditor.selectionEnd);
    if (selection) {
      findInput.value = selection;
    }
    
    if (openReplace && isReplaceOpen) {
      replaceInput.focus();
      replaceInput.select();
    } else {
      findInput.focus();
      findInput.select();
    }
    runFind();
  }
}

function hideFindBar() {
  isFindBarOpen = false;
  clearTimeout(findInputTimer);
  findInputTimer = null;
  findMatchesTruncated = false;
  clearTimeout(highlightRedrawTimer);
  clearTimeout(highlightSettledRedrawTimer);
  highlightRedrawTimer = null;
  highlightSettledRedrawTimer = null;
  toggleFindResults(false);
  findBar.style.display = "none";
  findMatches = [];
  activeMatchIndex = -1;
  hasInvalidFindPattern = false;
  findInput.value = "";
  replaceInput.value = "";
  toggleReplace(false);
  updateFindCount();
  updateHighlights();
  primaryEditor.focus();
}

function toggleReplace(forceState) {
  isReplaceOpen = typeof forceState === "boolean" ? forceState : !isReplaceOpen;
  replaceRow.style.display = isReplaceOpen ? "flex" : "none";
  findToggleReplaceBtn.classList.toggle("expanded", isReplaceOpen);
  findToggleReplaceBtn.setAttribute("aria-expanded", String(isReplaceOpen));
  if (isReplaceOpen) {
    replaceInput.focus();
  }
}

function toggleRegexMode() {
  isRegexMode = !isRegexMode;
  findRegexToggleBtn.classList.toggle("active", isRegexMode);
  findRegexToggleBtn.setAttribute("aria-pressed", String(isRegexMode));
  runFind();
}

function toggleMatchCaseMode() {
  isMatchCaseMode = !isMatchCaseMode;
  findCaseToggleBtn.classList.toggle("active", isMatchCaseMode);
  findCaseToggleBtn.setAttribute("aria-pressed", String(isMatchCaseMode));
  runFind();
}

function toggleExactMatchMode() {
  isExactMatchMode = !isExactMatchMode;
  findExactToggleBtn.classList.toggle("active", isExactMatchMode);
  findExactToggleBtn.setAttribute("aria-pressed", String(isExactMatchMode));
  runFind();
}

function getFindOptions() {
  return {
    useRegex: isRegexMode,
    matchCase: isMatchCaseMode,
    exactMatch: isExactMatchMode
  };
}

// Navigation and replacement act on the pattern as typed, not on a stale
// result still waiting for the regex debounce.
function flushPendingFind() {
  if (findInputTimer !== null) runFind();
}

function scheduleFind() {
  clearTimeout(findInputTimer);
  findInputTimer = null;
  if (!isRegexMode) {
    runFind();
    return;
  }
  findInputTimer = setTimeout(() => {
    findInputTimer = null;
    if (isFindBarOpen) runFind();
  }, REGEX_FIND_DEBOUNCE_MS);
}

function runFind({ preserveActive = false, selectActive = true } = {}) {
  clearTimeout(findInputTimer);
  findInputTimer = null;
  const query = findInput.value;
  const previousActiveIndex = activeMatchIndex;
  findInput.classList.remove("invalid-regex");

  const result = findTextMatches(primaryEditor.value, query, getFindOptions());
  findMatches = result.matches;
  findMatchesTruncated = result.truncated;
  hasInvalidFindPattern = result.invalidPattern;

  if (hasInvalidFindPattern) {
    activeMatchIndex = -1;
    findInput.classList.add("invalid-regex");
    updateFindCount("Invalid");
    updateFindResultsToggle();
    updateHighlights();
    renderFindResults();
    return;
  }

  if (findMatches.length > 0) {
    activeMatchIndex = preserveActive && previousActiveIndex >= 0
      ? Math.min(previousActiveIndex, findMatches.length - 1)
      : 0;

    if (selectActive) {
      selectMatch(activeMatchIndex, false); // Do not steal focus from search input
    } else {
      updateFindCount();
      updateHighlights();
      renderFindResults();
    }
  } else {
    activeMatchIndex = -1;
    updateFindCount();
    updateHighlights();
    renderFindResults();
  }

  updateFindResultsToggle();
}

function selectMatch(index, focusEditor = false) {
  if (index < 0 || index >= findMatches.length) return;
  activeMatchIndex = index;
  const match = findMatches[index];
  
  const editorIsVisible = currentLayoutMode !== "preview" || isSplitNoteMode;
  if (focusEditor && editorIsVisible) {
    primaryEditor.focus();
  }
  primaryEditor.revealRange(match.start, match.end);
  primaryEditor.setSelectionRange(match.start, match.end);
  updateCursorPositionForText(primaryEditor);

  updateFindCount();
  updateHighlights();
  scrollActiveMatchIntoView(match);
  renderFindResults();
}

function scrollActiveMatchIntoView(match) {
  primaryEditor.scrollToRange(match.start, match.end);

  if (currentLayoutMode !== "edit" && !isSplitNoteMode) {
    const previewHighlight = markdownPreview.querySelector("mark.active-match");
    previewHighlight?.scrollIntoView?.({ block: "center", inline: "nearest" });
  }
}

function findNext() {
  flushPendingFind();
  if (findMatches.length === 0) return;
  const nextIndex = (activeMatchIndex + 1) % findMatches.length;
  selectMatch(nextIndex);
}

function findPrev() {
  flushPendingFind();
  if (findMatches.length === 0) return;
  const prevIndex = (activeMatchIndex - 1 + findMatches.length) % findMatches.length;
  selectMatch(prevIndex);
}

function applyFindReplacement(edit) {
  if (isCollectionMutationBlocked()) return;
  const previouslyFocused = document.activeElement;
  primaryEditor.focus({ preventScroll: true });
  applyEditorEdit(primaryEditor, edit);

  if (previouslyFocused && previouslyFocused !== primaryEditor.contentDOM) {
    previouslyFocused.focus?.({ preventScroll: true });
  }
}

function replaceOne() {
  flushPendingFind();
  if (findMatches.length === 0 || activeMatchIndex < 0) return;
  const match = findMatches[activeMatchIndex];
  const replaceText = replaceInput.value;
  const text = primaryEditor.value;
  
  let replacement = replaceText;
  if (isRegexMode) {
    try {
      const regex = new RegExp(findInput.value, isMatchCaseMode ? "" : "i");
      replacement = match.text.replace(regex, replaceText);
    } catch (e) {}
  }
  
  const newContent = text.substring(0, match.start) + replacement + text.substring(match.end);
  const targetIndex = activeMatchIndex;
  const selectionAfterReplacement = match.start + replacement.length;
  applyFindReplacement({
    value: newContent,
    selectionStart: selectionAfterReplacement,
    selectionEnd: selectionAfterReplacement
  });

  // The edit's input event refreshes findMatches through handleEditorInput.
  // Keep advancing from the match the user just replaced.
  if (findMatches.length > 0) {
    selectMatch(Math.min(targetIndex, findMatches.length - 1), false);
  }
}

function replaceAll() {
  flushPendingFind();
  if (findMatches.length === 0) return;
  const query = findInput.value;
  const replaceText = replaceInput.value;
  const text = primaryEditor.value;
  const totalMatches = findMatches.length;
  
  let newContent = text;
  let replacementRegex = null;
  if (isRegexMode) {
    try {
      replacementRegex = new RegExp(query, isMatchCaseMode ? "" : "i");
    } catch (e) {
      return;
    }
  }

  for (let index = findMatches.length - 1; index >= 0; index -= 1) {
    const match = findMatches[index];
    const replacement = replacementRegex
      ? match.text.replace(replacementRegex, replaceText)
      : replaceText;
    newContent = newContent.substring(0, match.start) +
      replacement +
      newContent.substring(match.end);
  }

  applyFindReplacement({
    value: newContent,
    selectionStart: newContent.length,
    selectionEnd: newContent.length
  });

  showNotification(`Replaced ${totalMatches} occurrences`);
  if (findMatches.length > 0) {
    selectMatch(0, false);
  }
}

function updateFindCount(customText) {
  if (customText) {
    findCount.textContent = customText;
  } else if (findMatches.length === 0) {
    findCount.textContent = "0 of 0";
  } else {
    const total = findMatchesTruncated ? `${findMatches.length}+` : String(findMatches.length);
    findCount.textContent = `${activeMatchIndex + 1} of ${total}`;
  }
}

function updateFindResultsToggle() {
  findResultsToggleBtn.disabled = !findInput.value || hasInvalidFindPattern;
}

function toggleFindResults(forceState) {
  const shouldOpen = typeof forceState === "boolean" ? forceState : !isFindResultsOpen;
  if (shouldOpen && (!findInput.value || hasInvalidFindPattern)) return;

  if (shouldOpen && isSplitNoteMode) {
    const previousFocus = document.activeElement;
    toggleSplitNoteMode(false);
    previousFocus?.focus?.({ preventScroll: true });
  }

  isFindResultsOpen = shouldOpen;
  panesContainer.classList.toggle("find-results-mode", shouldOpen);
  findResultsPane.style.display = shouldOpen ? "flex" : "none";
  findResultsToggleBtn.classList.toggle("active", shouldOpen);
  findResultsToggleBtn.setAttribute("aria-expanded", String(shouldOpen));

  if (shouldOpen) {
    renderFindResults();
  } else {
    findResultsList.replaceChildren();
  }

  scheduleFindHighlightRedraw(220);
}

function toggleFindAllNotesMode() {
  isFindAllNotesMode = !isFindAllNotesMode;
  findAllNotesToggleBtn.classList.toggle("active", isFindAllNotesMode);
  findAllNotesToggleBtn.setAttribute("aria-pressed", String(isFindAllNotesMode));
  renderFindResults();
}

function getFindResultEntries() {
  if (!isFindAllNotesMode) {
    const activeNote = notes.find((note) => note.id === activeNoteId);
    if (!activeNote) return { entries: [], truncated: false };
    return {
      entries: findMatches.map((match, matchIndex) => ({ activeNote, match, matchIndex })),
      truncated: findMatchesTruncated
    };
  }

  // Across all notes, stop once the overall match limit is reached. A search
  // with nothing left to collect still reports whether a further match exists.
  const entries = [];
  for (const note of notes) {
    const result = findTextMatches(note.content || "", findInput.value, {
      ...getFindOptions(),
      maxMatches: MAX_FIND_MATCHES - entries.length
    });
    result.matches.forEach((match, matchIndex) => entries.push({ activeNote: note, match, matchIndex }));
    if (result.truncated) return { entries, truncated: true };
  }
  return { entries, truncated: false };
}

function renderFindResults() {
  if (!isFindResultsOpen) return;

  const { entries: resultEntries, truncated: matchesTruncated } = getFindResultEntries();
  const matchTotal = `${resultEntries.length}${matchesTruncated ? "+" : ""}`;
  const matchLabel = resultEntries.length === 1 ? "match" : "matches";
  let summary = `${matchTotal} ${matchLabel}`;
  if (isFindAllNotesMode && resultEntries.length > 0) {
    const noteCount = new Set(resultEntries.map(({ activeNote }) => activeNote.id)).size;
    const noteLabel = noteCount === 1 ? "note" : "notes";
    summary += ` in ${noteCount} ${noteLabel}`;
  }
  if (resultEntries.length > MAX_FIND_RESULT_ROWS) summary += `, showing the first ${MAX_FIND_RESULT_ROWS}`;
  findResultsSummary.textContent = summary;
  findResultsList.replaceChildren();

  let emptyMessage = "";
  if (!findInput.value) {
    emptyMessage = "Enter a search term to see every match.";
  } else if (hasInvalidFindPattern) {
    emptyMessage = "Fix the regular expression to show results.";
  } else if (resultEntries.length === 0) {
    emptyMessage = isFindAllNotesMode
      ? "No matches in any scratchpad."
      : "No matches in this scratchpad.";
  }

  if (emptyMessage) {
    const item = document.createElement("li");
    item.className = "find-results-empty";
    item.textContent = emptyMessage;
    findResultsList.appendChild(item);
    return;
  }

  const fragment = document.createDocumentFragment();
  const rows = resultEntries.slice(0, MAX_FIND_RESULT_ROWS);
  const hasActiveEntry = rows.some(({ activeNote, matchIndex }) =>
    activeNote.id === activeNoteId && matchIndex === activeMatchIndex
  );

  rows.forEach(({ activeNote, match, matchIndex }, index) => {
    const item = document.createElement("li");
    item.className = "find-result-item";

    const button = document.createElement("button");
    button.type = "button";
    button.className = "find-result-button";
    button.dataset.noteId = activeNote.id;
    button.dataset.matchIndex = String(matchIndex);
    button.dataset.matchStart = String(match.start);
    button.dataset.matchEnd = String(match.end);
    const isActive = activeNote.id === activeNoteId && matchIndex === activeMatchIndex;
    button.tabIndex = isActive || (!hasActiveEntry && index === 0) ? 0 : -1;
    const noteContext = isFindAllNotesMode ? `${activeNote.title}, ` : "";
    button.setAttribute(
      "aria-label",
      `Match ${index + 1} of ${matchTotal}, ${noteContext}line ${match.line}, column ${match.column}: ${match.snippet}`
    );

    if (isActive) {
      button.classList.add("active");
      button.setAttribute("aria-current", "true");
    }

    const location = document.createElement("span");
    location.className = "find-result-location";
    location.textContent = `Line ${match.line}`;
    location.title = `Line ${match.line}, column ${match.column}`;

    const snippet = document.createElement("span");
    snippet.className = "find-result-snippet";
    snippet.textContent = match.snippet;
    snippet.title = match.snippet;

    const content = document.createElement("span");
    content.className = "find-result-content";
    if (isFindAllNotesMode) {
      const noteTitle = document.createElement("span");
      noteTitle.className = "find-result-note";
      noteTitle.textContent = activeNote.title;
      noteTitle.title = activeNote.title;
      content.appendChild(noteTitle);
    }
    content.appendChild(snippet);

    button.append(location, content);
    item.appendChild(button);
    fragment.appendChild(item);
  });

  findResultsList.appendChild(fragment);
  const activeResult = findResultsList.querySelector("[aria-current='true']");
  activeResult?.scrollIntoView?.({ block: "nearest" });
}

function handleFindResultClick(event) {
  const button = event.target.closest(".find-result-button");
  if (!button) return;
  activateFindResult(button, true);
}

function activateFindResult(button, focusEditor) {
  const noteId = button.dataset.noteId;
  const matchStart = Number(button.dataset.matchStart);
  const matchEnd = Number(button.dataset.matchEnd);

  if (noteId !== activeNoteId) {
    activeNoteId = noteId;
    renderNoteList(searchInput.value);
    loadActiveNote();
  }

  const matchIndex = findMatches.findIndex(
    (match) => match.start === matchStart && match.end === matchEnd
  );
  if (matchIndex >= 0) selectMatch(matchIndex, focusEditor);
}

function handleFindResultKeydown(event) {
  const button = event.target.closest(".find-result-button");
  const buttons = [...findResultsList.querySelectorAll(".find-result-button")];
  if (!button || buttons.length === 0) return;

  const currentIndex = buttons.indexOf(button);
  let targetIndex = currentIndex;

  if (event.key === "ArrowDown") {
    targetIndex = (currentIndex + 1) % buttons.length;
  } else if (event.key === "ArrowUp") {
    targetIndex = (currentIndex - 1 + buttons.length) % buttons.length;
  } else if (event.key === "Home") {
    targetIndex = 0;
  } else if (event.key === "End") {
    targetIndex = buttons.length - 1;
  } else {
    return;
  }

  event.preventDefault();
  const target = buttons[targetIndex];
  const noteId = target.dataset.noteId;
  const matchStart = target.dataset.matchStart;
  activateFindResult(target, false);
  [...findResultsList.querySelectorAll(".find-result-button")]
    .find((result) => result.dataset.noteId === noteId && result.dataset.matchStart === matchStart)
    ?.focus();
}

function clearPreviewHighlights() {
  if (!previewHighlightsRendered) return;

  markdownPreview.querySelectorAll("mark.find-preview-match").forEach((highlight) => {
    highlight.replaceWith(document.createTextNode(highlight.textContent));
  });
  markdownPreview.normalize();
  previewHighlightsRendered = false;
}

function updatePreviewHighlights() {
  clearPreviewHighlights();

  if (
    currentLayoutMode === "edit" ||
    isSplitNoteMode ||
    !isFindBarOpen ||
    !findInput.value ||
    hasInvalidFindPattern ||
    findMatches.length === 0
  ) {
    return;
  }

  const textNodes = [];
  const walker = document.createTreeWalker(
    markdownPreview,
    window.NodeFilter.SHOW_TEXT
  );
  let node;
  while ((node = walker.nextNode())) textNodes.push(node);

  let previewMatchIndex = 0;
  textNodes.forEach((textNode) => {
    const remaining = MAX_FIND_MATCHES - previewMatchIndex;
    if (remaining <= 0) return;
    const nodeMatches = findTextMatches(
      textNode.nodeValue,
      findInput.value,
      { ...getFindOptions(), maxMatches: remaining }
    ).matches
      .map((match) => ({ ...match, previewIndex: previewMatchIndex++ }));

    for (let index = nodeMatches.length - 1; index >= 0; index -= 1) {
      const match = nodeMatches[index];
      textNode.splitText(match.end);
      const matchedText = textNode.splitText(match.start);
      const highlight = document.createElement("mark");

      highlight.className = "find-preview-match";
      highlight.dataset.findIndex = String(match.previewIndex);
      highlight.textContent = matchedText.nodeValue;
      if (match.previewIndex === activeMatchIndex) {
        highlight.classList.add("active-match");
      }

      matchedText.replaceWith(highlight);
      previewHighlightsRendered = true;
    }
  });
}

function scheduleFindHighlightRedraw(delay = 0) {
  if (!isFindBarOpen) return;

  clearTimeout(highlightRedrawTimer);
  clearTimeout(highlightSettledRedrawTimer);

  highlightRedrawTimer = setTimeout(() => redrawFindHighlights(), delay);
  // A packaged webview can report the new dimensions before native layout and
  // paint have completely settled. Redraw once promptly and once after that
  // transition window so highlights cannot retain the intermediate wrapping.
  highlightSettledRedrawTimer = setTimeout(
    () => redrawFindHighlights(),
    Math.max(delay + 80, 260)
  );
}

function redrawFindHighlights() {
  if (!isFindBarOpen) return;

  const redraw = () => {
    if (!isFindBarOpen) return;
    updateHighlights();
    if (activeMatchIndex >= 0 && activeMatchIndex < findMatches.length) {
      scrollActiveMatchIntoView(findMatches[activeMatchIndex]);
    }
  };

  if (typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(redraw);
  } else {
    redraw();
  }
}

function updateHighlights() {
  if (isCompareMode) {
    redrawComparisonEditors();
    return;
  }

  renderPrimaryEditor();
}

function renderPrimaryEditor() {
  primaryEditorRenderScheduler.cancel();
  const comparison = visibleNoteComparison();
  const note = notes.find(note => note.id === activeNoteId);
  updatePreviewHighlights();
  primaryEditor.setPresentation({
    format: note ? getNoteFormat(note) : "TXT",
    syntaxEnabled: syntaxHighlightingEnabled,
    lineNumbers: editorLineNumbersEnabled,
    compare: isCompareMode,
    matches: isFindBarOpen && findInput.value ? findMatches : [],
    activeMatchIndex,
    decorations: isCompareMode ? comparison.leftDecorations : [],
    changedLines: isCompareMode ? comparison.leftChangedLines : [],
    changeType: "removed"
  });
}

// ----------------------------------------------------
// Custom Context Menu Logic
// ----------------------------------------------------
function setFolderContextVisibility(visible) {
  const display = visible ? "flex" : "none";
  ctxFolderNewNoteBtn.style.display = display;
  ctxFolderRenameBtn.style.display = display;
  ctxFolderMoveUpBtn.style.display = display;
  ctxFolderMoveDownBtn.style.display = display;
  ctxFolderDeleteBtn.style.display = display;
  ctxFolderDivider.style.display = visible ? "block" : "none";
}

function populateMoveFolderMenu(note) {
  ctxMoveFolderMenu.innerHTML = "";
  const destinations = [
    { id: UNFILED_SECTION_ID, name: "Top Level" },
    ...folders
  ];
  destinations.forEach((folder) => {
    const destinationId = folder.id === UNFILED_SECTION_ID ? null : folder.id;
    const button = document.createElement("button");
    button.className = "context-menu-item";
    button.type = "button";
    button.setAttribute("role", "menuitem");
    button.dataset.folderId = folder.id;
    button.textContent = folder.name;
    button.disabled = isLocalRecoveryBlocked() || (!isNotePinned(note) && validFolderId(note.folderId, folders) === destinationId);
    ctxMoveFolderMenu.appendChild(button);
  });
}

function showContextMenu(e, noteId = null, folderId = null) {
  e.preventDefault();
  let hasInsertMenu = false;
  contextMenuFolderId = folderId;
  setFolderContextVisibility(Boolean(folderId));
  ctxDeleteNoteBtn.style.display = noteId ? "flex" : "none";
  ctxDeleteNoteDivider.style.display = noteId ? "block" : "none";
  
  if (noteId) {
    contextMenuNoteId = noteId;
    ctxOpenSideBtn.style.display = "flex";
    ctxSidebarDivider.style.display = "block";
    ctxPinBtn.style.display = "flex";
    ctxMoveUpBtn.style.display = "flex";
    ctxMoveDownBtn.style.display = "flex";
    ctxMoveFolderGroup.style.display = folders.length > 0 ? "block" : "none";
    
    const noteIndex = notes.findIndex(n => n.id === noteId);
    const note = notes[noteIndex];
    ctxPinBtn.querySelector("span").textContent = isNotePinned(note) ? "Unpin from Top" : "Pin to Top";
    ctxMoveUpBtn.disabled = isLocalRecoveryBlocked() || !canMoveNote(notes, noteIndex, -1);
    ctxMoveDownBtn.disabled = isLocalRecoveryBlocked() || !canMoveNote(notes, noteIndex, 1);
    populateMoveFolderMenu(note);
    
    ctxCutBtn.style.display = "none";
    ctxCopyBtn.style.display = "none";
    ctxPasteBtn.style.display = "none";
    ctxSelectAllBtn.style.display = "none";
    ctxFindBtn.style.display = "none";
    ctxInsertDivider.style.display = "none";
    ctxInsertGroup.style.display = "none";
  } else if (folderId) {
    contextMenuNoteId = null;
    const folderIndex = folders.findIndex((folder) => folder.id === folderId);
    ctxFolderMoveUpBtn.disabled = isLocalRecoveryBlocked() || folderIndex <= 0;
    ctxFolderMoveDownBtn.disabled = isLocalRecoveryBlocked() || folderIndex === -1 || folderIndex >= folders.length - 1;

    ctxOpenSideBtn.style.display = "none";
    ctxSidebarDivider.style.display = "none";
    ctxPinBtn.style.display = "none";
    ctxMoveUpBtn.style.display = "none";
    ctxMoveDownBtn.style.display = "none";
    ctxMoveFolderGroup.style.display = "none";
    ctxCutBtn.style.display = "none";
    ctxCopyBtn.style.display = "none";
    ctxPasteBtn.style.display = "none";
    ctxSelectAllBtn.style.display = "none";
    ctxFindBtn.style.display = "none";
    ctxInsertDivider.style.display = "none";
    ctxInsertGroup.style.display = "none";
  } else {
    contextMenuNoteId = null;
    contextMenuFolderId = null;
    setFolderContextVisibility(false);
    ctxOpenSideBtn.style.display = "none";
    ctxSidebarDivider.style.display = "none";
    ctxPinBtn.style.display = "none";
    ctxMoveUpBtn.style.display = "none";
    ctxMoveDownBtn.style.display = "none";
    ctxMoveFolderGroup.style.display = "none";
    
    ctxCutBtn.style.display = "flex";
    ctxCopyBtn.style.display = "flex";
    ctxPasteBtn.style.display = "flex";
    ctxSelectAllBtn.style.display = "flex";
    ctxFindBtn.style.display = "flex";
    
    const element = e.target.closest(".note-editor, input[type='text'], .markdown-preview");
    const target = getNoteEditor(element) ?? element;
    if (!target) {
      hideContextMenu();
      return;
    }
    
    contextMenuTarget = target;
    hasInsertMenu = target === primaryEditor || target === secondaryEditor;
    ctxInsertDivider.style.display = hasInsertMenu ? "block" : "none";
    ctxInsertGroup.style.display = hasInsertMenu ? "block" : "none";
    
    let hasSelection = false;
    if (target === primaryEditor || target === secondaryEditor || target.tagName === "INPUT") {
      hasSelection = target.selectionStart !== target.selectionEnd;
    } else {
      hasSelection = Boolean(window.getSelection().toString());
    }
    
    ctxCutBtn.disabled = target.readOnly || !hasSelection;
    ctxCopyBtn.disabled = !hasSelection;
    ctxPasteBtn.disabled = Boolean(target.readOnly);
  }
  
  const menuWidth = 180;
  const menuHeight = noteId ? (folders.length > 0 ? 260 : 220) : (folderId ? 210 : (hasInsertMenu ? 285 : 220));
  const submenuWidth = 175;
  let x = e.clientX;
  let y = e.clientY;
  
  if (x + menuWidth > window.innerWidth) {
    x = window.innerWidth - menuWidth - 8;
  }
  if (y + menuHeight > window.innerHeight) {
    y = window.innerHeight - menuHeight - 8;
  }
  
  customContextMenu.style.left = `${Math.max(8, x)}px`;
  customContextMenu.style.top = `${Math.max(8, y)}px`;
  customContextMenu.classList.toggle(
    "submenu-opens-left",
    x + menuWidth + submenuWidth + 8 > window.innerWidth
  );
  customContextMenu.classList.toggle("submenu-opens-up", e.clientY > window.innerHeight / 2);
  customContextMenu.style.display = "flex";
}

function hideContextMenu() {
  customContextMenu.style.display = "none";
  ctxInsertGroup.classList.remove("open");
  ctxInsertBtn.setAttribute("aria-expanded", "false");
  ctxMoveFolderGroup.classList.remove("open");
  ctxMoveFolderBtn.setAttribute("aria-expanded", "false");
}

function handleContextInsert(templateName) {
  if (isCollectionMutationBlocked()) return;
  const target = contextMenuTarget;
  if (target !== primaryEditor && target !== secondaryEditor) return;

  const edit = getMarkdownTemplateEdit(
    target.value,
    target.selectionStart,
    target.selectionEnd,
    templateName
  );
  if (!edit) return;

  hideContextMenu();
  target.focus({ preventScroll: true });
  applyEditorEdit(target, edit);
}

function applyContextEdit(target, edit) {
  target.focus({ preventScroll: true });
  if (target === primaryEditor || target === secondaryEditor) {
    applyEditorEdit(target, edit);
  } else {
    target.value = edit.value;
    target.setSelectionRange(edit.selectionStart, edit.selectionEnd);
    target.dispatchEvent(new Event("input"));
  }
}

async function handleContextCut() {
  const target = contextMenuTarget;
  if (!target || target.readOnly) return;
  hideContextMenu();
  
  if (target === primaryEditor || target === secondaryEditor || target.tagName === "INPUT") {
    const start = target.selectionStart;
    const end = target.selectionEnd;
    const source = target.value;
    const version = target.documentVersion;
    const text = source.substring(start, end);
    if (text) {
      await navigator.clipboard.writeText(text);
      if (target.readOnly || target.value !== source || target.documentVersion !== version) return;
      applyContextEdit(target, {
        value: source.substring(0, start) + source.substring(end),
        selectionStart: start, selectionEnd: start
      });
    }
  }
}

async function handleContextCopy() {
  if (!contextMenuTarget) return;
  hideContextMenu();
  
  let text = "";
  if (contextMenuTarget === primaryEditor || contextMenuTarget === secondaryEditor || contextMenuTarget.tagName === "INPUT") {
    text = contextMenuTarget.value.substring(contextMenuTarget.selectionStart, contextMenuTarget.selectionEnd);
  } else {
    text = window.getSelection().toString();
  }
  
  if (text) {
    await navigator.clipboard.writeText(text);
  }
}

async function handleContextPaste() {
  const target = contextMenuTarget;
  if (!target || target.readOnly) return;
  const source = target.value;
  const version = target.documentVersion;
  const start = target.selectionStart;
  const end = target.selectionEnd;
  hideContextMenu();
  
  try {
    const text = await navigator.clipboard.readText();
    if (target.readOnly || target.value !== source || target.documentVersion !== version) return;
    if (text && (target === primaryEditor || target === secondaryEditor || target.tagName === "INPUT")) {
      applyContextEdit(target, {
        value: source.substring(0, start) + text + source.substring(end),
        selectionStart: start + text.length, selectionEnd: start + text.length
      });
    }
  } catch (err) {
    console.error("Paste failed", err);
  }
}

function handleContextSelectAll() {
  if (!contextMenuTarget) return;
  hideContextMenu();
  
  if (contextMenuTarget === primaryEditor || contextMenuTarget === secondaryEditor || contextMenuTarget.tagName === "INPUT") {
    contextMenuTarget.select();
  }
}

function handleContextFind() {
  hideContextMenu();
  toggleFindBar();
}

// ----------------------------------------------------
// Dual-Note Split View Functions
// ----------------------------------------------------
function canCompareVisibleNotes() {
  return Boolean(
    isSplitNoteMode &&
    activeNoteId &&
    secondaryNoteId &&
    activeNoteId !== secondaryNoteId &&
    typeof window.Diff?.diffLines === "function" &&
    typeof window.Diff?.diffWordsWithSpace === "function"
  );
}

function comparisonSummary() {
  if (isNoteComparisonPending) return "Updating comparison…";
  if (noteComparison.changedLineCount === 0) return "No differences";
  return `${noteComparison.changedLineCount} changed line${noteComparison.changedLineCount === 1 ? "" : "s"}`;
}

function syncCompareControl() {
  const available = canCompareVisibleNotes();
  const compareWasActive = isCompareMode;

  if (!available && isCompareMode) {
    isCompareMode = false;
    resetNoteComparison();
  }

  appContainer.classList.toggle("compare-mode", isCompareMode);
  compareNotesBtn.classList.toggle("active", isCompareMode);
  compareNotesBtn.setAttribute("aria-pressed", String(isCompareMode));
  compareNotesBtn.disabled = !available;
  compareNotesCount.hidden = !isCompareMode;

  if (!available) {
    const reason = isSplitNoteMode && !secondaryNoteId
      ? "Choose a different note to compare"
      : "Note comparison is unavailable";
    compareNotesBtn.title = reason;
    compareNotesBtn.setAttribute("aria-label", reason);
    return compareWasActive && !isCompareMode;
  }

  if (isCompareMode) {
    const summary = comparisonSummary();
    compareNotesCount.textContent = summary;
    compareNotesBtn.title = `Stop comparing notes (${summary.toLowerCase()})`;
    compareNotesBtn.setAttribute("aria-label", `Stop comparing notes, ${summary.toLowerCase()}`);
  } else {
    compareNotesCount.textContent = "";
    compareNotesBtn.title = "Compare note contents";
    compareNotesBtn.setAttribute("aria-label", "Compare note contents");
  }

  return compareWasActive && !isCompareMode;
}

const NOTE_COMPARISON_DEBOUNCE_MS = 150;

function visibleNoteComparison() {
  return isNoteComparisonPending ? emptyNoteComparison() : noteComparison;
}

function noteComparisonMatches(leftText, rightText) {
  return noteComparisonSource?.leftText === leftText &&
    noteComparisonSource?.rightText === rightText;
}

function cancelScheduledNoteComparison() {
  if (noteComparisonRefreshTimer !== null) {
    clearTimeout(noteComparisonRefreshTimer);
    noteComparisonRefreshTimer = null;
  }
  isNoteComparisonPending = false;
}

function resetNoteComparison() {
  cancelScheduledNoteComparison();
  noteComparison = emptyNoteComparison();
  noteComparisonSource = null;
}

function scheduleNoteComparisonRefresh() {
  if (!isCompareMode) return;

  const leftText = primaryEditor.value;
  const rightText = secondaryEditor.value;
  if (noteComparisonMatches(leftText, rightText)) {
    cancelScheduledNoteComparison();
    syncCompareControl();
    return;
  }

  if (noteComparisonRefreshTimer !== null) {
    clearTimeout(noteComparisonRefreshTimer);
  }
  isNoteComparisonPending = true;
  syncCompareControl();
  noteComparisonRefreshTimer = setTimeout(() => {
    noteComparisonRefreshTimer = null;
    isNoteComparisonPending = false;
    if (isCompareMode) redrawComparisonEditors({ forceComparison: true });
  }, NOTE_COMPARISON_DEBOUNCE_MS);
}

function redrawComparisonEditors({ forceComparison = false } = {}) {
  syncCompareControl();
  if (isCompareMode) {
    const leftText = primaryEditor.value;
    const rightText = secondaryEditor.value;
    if (noteComparisonMatches(leftText, rightText)) {
      cancelScheduledNoteComparison();
    } else if (forceComparison || !isNoteComparisonPending) {
      cancelScheduledNoteComparison();
      noteComparison = compareNoteText(leftText, rightText, window.Diff);
      noteComparisonSource = { leftText, rightText };
    }
    syncCompareControl();
  }

  renderPrimaryEditor();
  renderSecondaryEditor();
}

function setCompareMode(forceState, { render = true } = {}) {
  const shouldEnable = typeof forceState === "boolean" ? forceState : !isCompareMode;
  if (shouldEnable && !canCompareVisibleNotes()) {
    syncCompareControl();
    return;
  }

  isCompareMode = shouldEnable;
  if (!isCompareMode) resetNoteComparison();
  syncCompareControl();

  if (render) redrawComparisonEditors();
}

function setDualPaneHeaderLayout(enabled) {
  if (enabled) {
    primaryPaneHeader.appendChild(noteTitleInput);
    primaryPaneHeader.style.display = "flex";
    return;
  }

  topbarLeft.appendChild(noteTitleInput);
  primaryPaneHeader.style.display = "none";
}

function toggleSplitNoteMode(forceState) {
  const shouldOpen = typeof forceState === "boolean" ? forceState : !isSplitNoteMode;
  if (shouldOpen && isFindResultsOpen) {
    toggleFindResults(false);
  }

  isSplitNoteMode = shouldOpen;
  splitNoteBtn.setAttribute("aria-pressed", String(isSplitNoteMode));
  
  if (isSplitNoteMode) {
    setDualPaneHeaderLayout(true);
    appContainer.classList.add("dual-note-active");
    panesContainer.classList.add("dual-split-mode");
    secondaryPaneWrapper.style.display = "flex";
    splitNoteBtn.classList.add("active");
    compareNotesBtn.hidden = false;
    
    syncSecondaryNoteUi(true);
    showNotification("Dual-Note Split View enabled");
  } else {
    setCompareMode(false);
    setDualPaneHeaderLayout(false);
    dismissNotification("Dual-Note Split View enabled");
    appContainer.classList.remove("dual-note-active");
    panesContainer.classList.remove("dual-split-mode");
    secondaryPaneWrapper.style.display = "none";
    splitNoteBtn.classList.remove("active");
    compareNotesBtn.hidden = true;
    clearTimeout(secondaryPreviewDebounceTimer);
    setActivePane("primary");
    updateMarkdownPreview();
    primaryEditor.focus();
  }

  scheduleFindHighlightRedraw(220);
}

function selectSecondaryNote(noteId) {
  if (noteId === activeNoteId || !notes.some(note => note.id === noteId)) {
    secondaryNoteSelect.value = secondaryNoteId ?? "";
    return false;
  }
  if (noteId === secondaryNoteId) return true;
  secondaryNoteId = noteId;
  if (isSplitNoteMode) {
    populateSecondaryNoteSelect();
    loadSecondaryNote();
  }
  return true;
}

function openNoteInSecondaryPane(noteId) {
  if (!selectSecondaryNote(noteId)) {
    showNotification("Choose a different scratchpad to open side-by-side");
    return false;
  }
  if (!isSplitNoteMode) toggleSplitNoteMode(true);
  setActivePane("secondary");
  secondaryEditor.focus();
  return true;
}

function populateSecondaryNoteSelect() {
  secondaryNoteSelect.innerHTML = "";
  if (secondaryNoteId === null) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = notes.some(note => note.id !== activeNoteId) ? "Choose a scratchpad" : "No other scratchpad";
    placeholder.disabled = placeholder.selected = true;
    secondaryNoteSelect.appendChild(placeholder);
  }
  const appendOption = (note, parent = secondaryNoteSelect) => {
    const opt = document.createElement("option");
    opt.value = note.id;
    opt.textContent = note.title || "Untitled Scratchpad";
    opt.disabled = note.id === activeNoteId;
    opt.selected = note.id === secondaryNoteId;
    parent.appendChild(opt);
  };

  if (folders.length === 0) {
    notes.forEach((note) => appendOption(note));
    return;
  }

  const appendGroup = (label, groupNotes) => {
    if (groupNotes.length === 0) return;
    const group = document.createElement("optgroup");
    group.label = label;
    groupNotes.forEach((note) => appendOption(note, group));
    secondaryNoteSelect.appendChild(group);
  };
  const { pinned, byFolder, topLevel } = groupNotesByFolder(notes, folders);
  pinned.forEach((note) => appendOption(note));
  folders.forEach((folder) => appendGroup(folder.name, byFolder.get(folder.id)));
  topLevel.forEach((note) => appendOption(note));
}

function syncSecondaryNoteUi(reload = false) {
  const previous = secondaryNoteId;
  if (secondaryNoteId === activeNoteId || !notes.some(note => note.id === secondaryNoteId)) {
    secondaryNoteId = notes.find(note => note.id !== activeNoteId)?.id ?? null;
  }
  populateSecondaryNoteSelect();
  if (isSplitNoteMode && (reload || previous !== secondaryNoteId)) loadSecondaryNote();
  else refreshEditorAvailability();
}

function loadSecondaryNote() {
  clearTimeout(secondaryPreviewDebounceTimer);
  refreshEditorAvailability();
  cancelScheduledNoteComparison();
  const note = notes.find(n => n.id === secondaryNoteId);
  if (note) {
    secondaryNoteTitle.value = note.title;
    secondaryEditor.loadDocument(note.content, { foldKey: noteFoldKey(note), format: getNoteFormat(note) });
    updateSecondaryMarkdownPreview();
  } else {
    secondaryEditor.value = secondaryNoteTitle.value = "";
    secondaryMarkdownPreview.replaceChildren();
  }

  secondaryNoteSelect.value = note?.id ?? "";
  const compareStopped = syncCompareControl();
  updateSecondaryEditor();
  if (compareStopped) renderPrimaryEditor();
  updateWordCharCount();
}

function handleSecondaryEditorInput() {
  if (!isSplitNoteMode || secondaryNoteId === activeNoteId || isCollectionMutationBlocked()) { loadSecondaryNote(); return; }
  const note = notes.find(n => n.id === secondaryNoteId);
  if (!note) { loadSecondaryNote(); return; }

  note.content = secondaryEditor.value;
  note.updatedAt = Date.now();
  scheduleMcpNoteUpdate(note.id);
  updateCursorPositionForText(secondaryEditor);
  scheduleNoteComparisonRefresh();
  secondaryEditorRenderScheduler.schedule();

  updateAutomaticNoteTitle(note, secondaryNoteTitle);

  triggerSavingState();

  scheduleNoteSave(note.id, requestSidebarRefresh);

  clearTimeout(secondaryPreviewDebounceTimer);
  secondaryPreviewDebounceTimer = setTimeout(() => {
    updateSecondaryMarkdownPreview();
    if (activePane === "secondary") {
      updateWordCharCountForText(secondaryEditor);
    }
  }, 150);
}

function handleSecondaryTitleInput() {
  if (!isSplitNoteMode || secondaryNoteId === activeNoteId || isCollectionMutationBlocked()) { loadSecondaryNote(); return; }
  const note = notes.find(n => n.id === secondaryNoteId);
  if (!note) { loadSecondaryNote(); return; }

  note.title = secondaryNoteTitle.value.trim() || "Untitled Scratchpad";
  note.isTitleLocked = true;
  note.updatedAt = Date.now();
  scheduleMcpNoteUpdate(note.id);

  triggerSavingState();

  scheduleNoteSave(note.id, () => {
    requestSidebarRefresh();
    populateSecondaryNoteSelect();
  });
}

function updateSecondaryMarkdownPreview() {
  if (currentLayoutMode === "edit") return;
  if (window.marked) {
    secondaryMarkdownPreview.innerHTML = renderMarkdown(secondaryEditor.value);
    highlightPreviewCode(secondaryMarkdownPreview, window.hljs, syntaxHighlightingEnabled);
  }
}

function setActivePane(pane) {
  activePane = pane;
  if (pane === "secondary") {
    primaryPaneWrapper.classList.remove("active-pane");
    secondaryPaneWrapper.classList.add("active-pane");
    updateWordCharCountForText(secondaryEditor);
  } else {
    primaryPaneWrapper.classList.add("active-pane");
    secondaryPaneWrapper.classList.remove("active-pane");
    updateWordCharCountForText(primaryEditor);
  }
}

function countWords(text) {
  let count = 0;
  for (const _ of text.matchAll(/\S+/g)) count += 1;
  return count;
}

// Selection changes (every click, arrow key and keyup) refresh the status bar,
// so a document's totals are reused until its content changes.
const documentStatsCache = new WeakMap();
function getDocumentStats(el) {
  const version = el.documentVersion;
  const cached = documentStatsCache.get(el);
  if (version !== undefined && cached?.version === version) return cached;
  const text = el.value || "";
  const stats = { version, words: countWords(text), characters: text.length };
  documentStatsCache.set(el, stats);
  return stats;
}

function updateWordCharCountForText(el) {
  const { words: totalWords, characters: totalChars } = getDocumentStats(el);
  
  wordCharCount.textContent = `${totalWords} word${totalWords !== 1 ? 's' : ''} • ${totalChars} character${totalChars !== 1 ? 's' : ''}`;
  updateCursorPositionForText(el);
  updateFormatStatus();

  const start = el.selectionStart;
  const end = el.selectionEnd;
  
  if (start !== end && start !== undefined && end !== undefined) {
    const selectedText = el.view
      ? el.view.state.sliceDoc(start, end)
      : (el.value || "").substring(start, end);
    const selectedWords = countWords(selectedText);
    const selectedChars = selectedText.length;
    
    selectionCount.textContent = `${selectedWords} word${selectedWords !== 1 ? 's' : ''} • ${selectedChars} character${selectedChars !== 1 ? 's' : ''} selected`;
    selectionCount.style.display = "inline-block";
  } else {
    selectionCount.style.display = "none";
  }
}

function updateCursorPositionForText(el) {
  const start = el.selectionStart ?? 0;
  const end = el.selectionEnd ?? start;
  const direction = el.selectionDirection || "none";
  // The editor finds the line in its document tree; a plain textarea falls back
  // to scanning its text.
  const position = typeof el.lineColumnAt === "function"
    ? el.lineColumnAt(start !== end && direction === "backward" ? start : end)
    : getCursorPosition(el.value || "", start, end, direction);

  cursorPosition.textContent = `Ln ${position.line}, Col ${position.column}`;
  cursorPosition.title = `Line ${position.line}, column ${position.column}`;
}

// Show the detected format of the note in the active pane, so it is clear
// which colors the editor applies and when highlighting is turned off.
function updateFormatStatus() {
  const noteId = isSplitNoteMode && activePane === "secondary" ? secondaryNoteId : activeNoteId;
  const note = notes.find(n => n.id === noteId);
  noteFormatStatus.hidden = !note;
  if (!note) return;
  const format = getNoteFormat(note);
  const name = FORMAT_NAMES[format] ?? format;
  const highlightingOff = !syntaxHighlightingEnabled && format !== "TXT";
  noteFormatStatus.textContent = highlightingOff ? `${name} • highlighting off` : name;
  noteFormatStatus.title = highlightingOff
    ? `Detected format: ${name}. Syntax highlighting is off (Scratchpad menu → Appearance).`
    : `Detected format: ${name}`;
}

function moveNoteUp(noteId) {
  if (isCollectionMutationBlocked()) return;
  const targetId = noteId || activeNoteId;
  const index = notes.findIndex(n => n.id === targetId);
  if (getNoteMoveTargetIndex(notes, index, -1) === -1) return;
  notes = moveNoteInGroup(notes, targetId, -1);
  
  saveNotesToStorage({ syncWorkspace: true });
  renderNoteList(searchInput.value);
  populateSecondaryNoteSelect();
  showNotification("Note moved up");
}

function moveNoteDown(noteId) {
  if (isCollectionMutationBlocked()) return;
  const targetId = noteId || activeNoteId;
  const index = notes.findIndex(n => n.id === targetId);
  if (getNoteMoveTargetIndex(notes, index, 1) === -1) return;
  notes = moveNoteInGroup(notes, targetId, 1);
  
  saveNotesToStorage({ syncWorkspace: true });
  renderNoteList(searchInput.value);
  populateSecondaryNoteSelect();
  showNotification("Note moved down");
}

function toggleNotePinned(noteId) {
  if (isCollectionMutationBlocked()) return;
  const note = notes.find(candidate => candidate.id === noteId);
  if (!note) return;

  const willPin = !isNotePinned(note);
  notes = setNotePinned(notes, noteId, willPin);
  if (!willPin) {
    const destinationSectionId = validFolderId(note.folderId, folders) || UNFILED_SECTION_ID;
    if (collapsedFolderIds.delete(destinationSectionId)) persistCollapsedFolders();
  }

  saveNotesToStorage({ syncWorkspace: true });
  renderNoteList(searchInput.value);
  populateSecondaryNoteSelect();
  showNotification(willPin ? "Note pinned to top" : "Note unpinned");
}

// ----------------------------------------------------
// Help & Reference Modal Logic
// ----------------------------------------------------
function openHelpModal(defaultTab = "guide") {
  helpModalPreviousFocus = document.activeElement;
  isHelpModalOpen = true;
  helpModalBackdrop.style.display = "flex";
  helpModalBackdrop.setAttribute("aria-hidden", "false");
  helpBtn.setAttribute("aria-expanded", "true");
  switchHelpTab(defaultTab, true);
}

function closeHelpModal() {
  isHelpModalOpen = false;
  helpModalBackdrop.style.display = "none";
  helpModalBackdrop.setAttribute("aria-hidden", "true");
  helpBtn.setAttribute("aria-expanded", "false");
  if (helpModalPreviousFocus && helpModalPreviousFocus.isConnected) {
    helpModalPreviousFocus.focus({ preventScroll: true });
  }
  helpModalPreviousFocus = null;
}

function toggleHelpModal() {
  if (isHelpModalOpen) {
    closeHelpModal();
  } else {
    openHelpModal();
  }
}

function switchHelpTab(tabName, focusTab = false) {
  const helpTopics = {
    guide: { button: tabGuideBtn, pane: paneGuide },
    shortcuts: { button: tabShortcutsBtn, pane: paneShortcuts },
    markdown: { button: tabMarkdownBtn, pane: paneMarkdown },
    mcp: { button: tabMcpBtn, pane: paneMcp }
  };
  const activeTopic = helpTopics[tabName] || helpTopics.guide;

  Object.values(helpTopics).forEach(({ button, pane }) => {
    const isActive = button === activeTopic.button;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-selected", String(isActive));
    button.tabIndex = isActive ? 0 : -1;
    pane.classList.toggle("active", isActive);
    pane.setAttribute("aria-hidden", String(!isActive));
  });

  if (focusTab) {
    activeTopic.button.focus({ preventScroll: true });
  }
}

function cycleHelpTab(backwards = false) {
  const tabs = ["guide", "shortcuts", "markdown", "mcp"];
  const currentTab = tabs.find(tabName =>
    document.getElementById(`tab-${tabName}-btn`).classList.contains("active")
  ) || "guide";
  const currentIndex = tabs.indexOf(currentTab);
  const direction = backwards ? -1 : 1;
  const nextIndex = (currentIndex + direction + tabs.length) % tabs.length;
  switchHelpTab(tabs[nextIndex], true);
}

// ----------------------------------------------------
// About Modal Logic
// ----------------------------------------------------
function openAboutModal() {
  if (isAboutModalOpen) return;
  aboutModalPreviousFocus = document.activeElement;
  isAboutModalOpen = true;
  aboutModalBackdrop.style.display = "flex";
  aboutModalBackdrop.setAttribute("aria-hidden", "false");
  closeAboutBtn.focus({ preventScroll: true });
}

function closeAboutModal() {
  isAboutModalOpen = false;
  aboutModalBackdrop.style.display = "none";
  aboutModalBackdrop.setAttribute("aria-hidden", "true");
  if (aboutModalPreviousFocus && aboutModalPreviousFocus.isConnected) {
    aboutModalPreviousFocus.focus({ preventScroll: true });
  }
  aboutModalPreviousFocus = null;
}

function trapModalFocus(event, modal) {
  const focusable = [...modal.querySelectorAll(
    "button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex='-1'])"
  )].filter((element) => !element.closest("[hidden]") &&
    (!element.closest("details:not([open])") || element.tagName === "SUMMARY"));
  if (focusable.length === 0) return;

  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if ((event.shiftKey && document.activeElement === first) ||
      (!event.shiftKey && document.activeElement === last)) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  }
}

// ----------------------------------------------------
// Color Themes & Palette Engine
// ----------------------------------------------------
function openThemeModal() {
  themeModalPreviousFocus = actionsDropdown.contains(document.activeElement)
    ? actionsBtn
    : document.activeElement;
  isThemeModalOpen = true;
  themeModalBackdrop.style.display = "flex";
  themeModalBackdrop.setAttribute("aria-hidden", "false");
  themeToggleBtn.setAttribute("aria-expanded", "true");
  themePickerBtn.setAttribute("aria-expanded", "true");
  renderThemeGrid();
  closeThemeBtn.focus({ preventScroll: true });
}

function closeThemeModal() {
  isThemeModalOpen = false;
  themeModalBackdrop.style.display = "none";
  themeModalBackdrop.setAttribute("aria-hidden", "true");
  themeToggleBtn.setAttribute("aria-expanded", "false");
  themePickerBtn.setAttribute("aria-expanded", "false");
  if (themeModalPreviousFocus && themeModalPreviousFocus.isConnected) {
    themeModalPreviousFocus.focus({ preventScroll: true });
  }
  themeModalPreviousFocus = null;
}

function loadSavedThemes() {
  const savedThemes = prefs.get("scratchpad_custom_themes");
  customThemeStorageUnreadable = savedThemes === undefined;
  try {
    if (savedThemes) {
      const parsedThemes = JSON.parse(savedThemes);
      if (Array.isArray(parsedThemes)) {
        storedCustomThemes = parsedThemes;
        refreshCustomThemes();
      }
    }
  } catch (e) {}

  const storedThemeId = prefs.get("scratchpad_active_theme");
  const savedThemeId = typeof storedThemeId === "string" && Object.hasOwn(LEGACY_THEME_IDS, storedThemeId)
    ? LEGACY_THEME_IDS[storedThemeId] : storedThemeId;
  const themeExists = [...PRESET_THEMES, ...customThemes]
    .some((theme) => theme.id === savedThemeId);

  // A fallback theme is temporary if a stored selection could not be loaded.
  const persist = storedThemeId !== undefined && (themeExists || !customThemeStorageUnreadable);
  applyTheme(themeExists ? savedThemeId : "default-dark", { persist });
}

function applyTheme(themeId, { persist = true } = {}) {
  activeThemeId = themeId;
  if (persist) prefs.set("scratchpad_active_theme", themeId);

  const root = document.documentElement;
  const themeBtnText = document.getElementById("theme-btn-text");

  if (themeId === "default-dark") {
    clearCustomThemeStyles();
    setTheme("dark", persist);
    if (themeBtnText) themeBtnText.textContent = "Theme: Default Dark";
    renderThemeGrid();
    return;
  }
  if (themeId === "default-light") {
    clearCustomThemeStyles();
    setTheme("light", persist);
    if (themeBtnText) themeBtnText.textContent = "Theme: Default Light";
    renderThemeGrid();
    return;
  }

  const allThemes = [...PRESET_THEMES, ...customThemes];
  const theme = allThemes.find(t => t.id === themeId);
  if (!theme) return;

  if (theme.uiStyle) {
    root.dataset.themeStyle = theme.uiStyle;
  } else {
    delete root.dataset.themeStyle;
  }

  // Drop anything derived for the previous theme first. A theme whose colours
  // can only be partly measured sets only part of the list, and a stale
  // --text-on-active from a dark theme is exactly how near-white text ends up
  // on a pale row.
  DERIVED_THEME_PROPERTIES.forEach(prop => root.style.removeProperty(prop));

  const isDark = isColorDark(theme.background, resolveCssColor);
  if (isDark) {
    document.documentElement.classList.add("theme-dark");
    document.documentElement.classList.remove("theme-light");
  } else {
    document.documentElement.classList.add("theme-light");
    document.documentElement.classList.remove("theme-dark");
  }

  root.style.setProperty("--bg-app", theme.background);
  root.style.setProperty("--editor-bg", theme.background);
  root.style.setProperty("--editor-text", theme.foreground);
  root.style.setProperty("--preview-bg", theme.background);
  root.style.setProperty("--preview-text", theme.foreground);
  root.style.setProperty("--bg-sidebar", theme.sidebar || theme.background);
  root.style.setProperty("--sidebar-bg", theme.sidebar || theme.background);
  root.style.setProperty("--statusbar-bg", theme.sidebar || theme.background);
  root.style.setProperty("--topbar-bg", theme.sidebar || theme.background);
  root.style.setProperty("--dropdown-bg", theme.sidebar || theme.background);
  root.style.setProperty("--border-color", theme.border || "rgba(128,128,128,0.2)");
  root.style.setProperty("--text-primary", theme.foreground);
  root.style.setProperty("--accent-color", theme.accent || "#3b82f6");
  root.style.setProperty("--accent-hover", theme.accent || "#3b82f6");
  root.style.setProperty("--bg-note-active", theme.selection || "rgba(59,130,246,0.15)");
  root.style.setProperty("--border-note-active", theme.accent || "#3b82f6");

  // Sidebar text tones are derived from the theme rather than inherited from
  // the built-in palette, so preview snippets stay readable on every theme.
  // This runs last so it can also refine --bg-note-active; themes whose colours
  // aren't parseable keep the plain values set above.
  const derived = deriveThemeSurfaceColors(theme, parseOpaqueThemeColor) || {};
  Object.entries(derived).forEach(([prop, value]) => root.style.setProperty(prop, value));

  // The active row rebinds its text to the on-active tones whether or not we
  // could measure them, so anything left underived is pinned to the theme's own
  // foreground. That keeps the row at the contrast its author chose instead of
  // resolving to a built-in palette picked by a light/dark guess that cannot
  // read this theme's colours either.
  ACTIVE_TEXT_PROPERTIES
    .filter(prop => !derived[prop])
    .forEach(prop => root.style.setProperty(prop, theme.foreground));

  if (themeBtnText) {
    themeBtnText.textContent = `Theme: ${theme.name}`;
  }
  activeThemeMenuValue.textContent = theme.name;

  renderThemeGrid();
}

function clearCustomThemeStyles() {
  const root = document.documentElement;
  const props = [
    "--bg-app", "--editor-bg", "--editor-text", "--preview-bg", "--preview-text",
    "--bg-sidebar", "--sidebar-bg", "--statusbar-bg", "--topbar-bg", "--dropdown-bg",
    "--border-color", "--text-primary", "--accent-color", "--accent-hover",
    "--border-note-active",
    ...DERIVED_THEME_PROPERTIES
  ];
  props.forEach(p => root.style.removeProperty(p));
  delete root.dataset.themeStyle;
}

function customThemeName(name, fallback) {
  return typeof name === "string" && name.trim() ? name.trim() : fallback;
}

function customThemeId(id, index) {
  return typeof id === "string" && id ? id : `custom_saved_${index}`;
}

function firstThemeColor(...values) {
  return values.find(isValidColor)?.trim();
}

function normalizeCustomTheme(theme, index = 0, fallbackName = `Custom Theme ${index + 1}`) {
  if (!theme || typeof theme !== "object" || Array.isArray(theme)) return null;
  const colors = theme.colors || theme;
  if (typeof colors !== "object" || Array.isArray(colors)) return null;
  const background = firstThemeColor(colors.background, colors["editor.background"], colors.bg, colors.editor_bg);
  const foreground = firstThemeColor(colors.foreground, colors["editor.foreground"], colors.fg, colors.editor_text);
  if (!background || !foreground) return null;

  return {
    id: customThemeId(theme.id, index),
    name: customThemeName(theme.name, fallbackName),
    background,
    foreground,
    sidebar: firstThemeColor(colors.sidebar, colors["sideBar.background"], colors["sidebar.background"],
      colors.sidebar_bg, colors["activityBar.background"], colors["activitybar.background"]) || background,
    accent: firstThemeColor(colors.accent, colors.cursor, colors["activityBar.foreground"],
      colors["activitybar.foreground"], colors["editorCursor.foreground"], colors["editorcursor.foreground"]) || "#3b82f6",
    border: firstThemeColor(colors.border, colors["panel.border"], colors["sideBar.border"], colors["sidebar.border"]) || "rgba(128,128,128,0.2)",
    selection: firstThemeColor(colors.selection, colors["editor.selectionBackground"], colors["editor.selectionbackground"],
      colors["list.activeSelectionBackground"], colors["list.activeselectionbackground"]) || "rgba(59,130,246,0.2)",
    isCustom: true
  };
}

function refreshCustomThemes() {
  customThemes = [];
  unavailableCustomThemes = [];
  storedCustomThemes.forEach((original, index) => {
    const theme = normalizeCustomTheme(original, index);
    if (theme) {
      customThemes.push(theme);
      // Keep generated IDs stable across later imports/deletions. Loading
      // never rewrites storage, and original color/name fields stay intact.
      if (original.id !== theme.id) storedCustomThemes[index] = { ...original, id: theme.id };
    } else {
      unavailableCustomThemes.push({ original, name: customThemeName(original?.name, `Custom Theme ${index + 1}`) });
    }
  });
}

function saveCustomThemes(themes) {
  // Preserve original records, including unsupported optional colors, until
  // the user explicitly replaces or deletes that particular theme.
  if (customThemeStorageUnreadable || !prefs.set("scratchpad_custom_themes", JSON.stringify(themes))) return false;
  storedCustomThemes = themes;
  refreshCustomThemes();
  return true;
}

async function promptImportError(title, message) {
  if (window.__TAURI__) {
    try {
      await invoke("show_alert_dialog", { title, message });
      return;
    } catch (e) {}
  }
  alert(`${title}\n\n${message}`);
}

function renderThemeGrid() {
  if (!themeGrid) return;
  themeGrid.innerHTML = "";
  document.getElementById("theme-recovery-notice").hidden = unavailableCustomThemes.length === 0;

  const allThemes = [...PRESET_THEMES, ...customThemes];

  allThemes.forEach(theme => {
    const card = document.createElement("div");
    card.className = `theme-card ${theme.id === activeThemeId ? "active" : ""}`;
    card.tabIndex = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-label", `Use ${theme.name} theme`);
    card.setAttribute("aria-pressed", String(theme.id === activeThemeId));
    
    card.innerHTML = `
      <div class="theme-card-header">
        <span class="theme-card-name">${escapeHTML(theme.name)}</span>
        ${theme.id === activeThemeId ? '<span class="theme-card-badge">Active</span>' : ''}
      </div>
      <div class="theme-card-preview" style="background-color: ${theme.background};">
        <div class="theme-preview-sidebar" style="background-color: ${theme.sidebar || theme.background}; border-right: 1px solid ${theme.border || 'rgba(128,128,128,0.2)'};">
          <div class="theme-preview-line" style="background-color: ${theme.accent}; width: 60%;"></div>
          <div class="theme-preview-line" style="background-color: ${theme.foreground}; opacity: 0.5;"></div>
          <div class="theme-preview-line" style="background-color: ${theme.foreground}; opacity: 0.3;"></div>
        </div>
        <div class="theme-preview-editor" style="background-color: ${theme.background};">
          <div class="theme-preview-accent" style="background-color: ${theme.accent};"></div>
          <div class="theme-preview-line" style="background-color: ${theme.foreground}; opacity: 0.8; width: 90%;"></div>
          <div class="theme-preview-line" style="background-color: ${theme.foreground}; opacity: 0.5; width: 70%;"></div>
        </div>
      </div>
      ${theme.isCustom ? `
        <button class="theme-card-delete" title="Delete custom theme" aria-label="Delete ${escapeHTML(theme.name)} theme">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" width="12" height="12">
            <path stroke-linecap="round" stroke-linejoin="round" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      ` : ''}
    `;

    card.addEventListener("click", () => {
      applyTheme(theme.id);
    });

    card.addEventListener("keydown", (event) => {
      if ((event.key === "Enter" || event.key === " ") && !event.target.closest(".theme-card-delete")) {
        event.preventDefault();
        applyTheme(theme.id);
      }
    });

    if (theme.isCustom) {
      const delBtn = card.querySelector(".theme-card-delete");
      if (delBtn) {
        delBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          deleteCustomTheme(theme.id);
        });
      }
    }

    themeGrid.appendChild(card);
  });

  unavailableCustomThemes.forEach(({ original, name }) => {
    const card = document.createElement("div");
    card.className = "theme-card theme-card-unavailable";
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", `${name} theme needs updating`);
    const heading = document.createElement("span");
    heading.className = "theme-card-name";
    heading.textContent = name;
    const message = document.createElement("p");
    message.className = "theme-recovery-message";
    message.textContent = "Needs updating. Export the original theme to edit its colors and reimport it.";
    const button = document.createElement("button");
    button.type = "button";
    button.className = "theme-action-btn theme-recover-export";
    button.textContent = "Export original";
    button.setAttribute("aria-label", `Export original ${name} theme`);
    button.addEventListener("click", () => exportThemeData(original, name));
    card.append(heading, message, button);
    // Unsupported colors are never used in CSS or preview markup.
    themeGrid.appendChild(card);
  });
}

function deleteCustomTheme(themeId) {
  const remaining = storedCustomThemes.filter((theme, index) => customThemeId(theme?.id, index) !== themeId);
  if (!saveCustomThemes(remaining)) {
    showNotification("Could not save custom themes");
    return;
  }
  if (activeThemeId === themeId) {
    applyTheme("default-dark");
  } else {
    renderThemeGrid();
  }
}

async function importThemeFile() {
  try {
    let fileContent = "";
    let fileName = "";

    if (window.__TAURI__) {
      const selected = await invoke("import_file_native");
      if (!selected || !selected.content) return;
      fileContent = selected.content;
      fileName = selected.title || "imported_theme.json";
    } else {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".json,.toml,.yaml,.yml,.conf,.txt";
      input.onchange = async (e) => {
        const file = e.target.files[0];
        if (!file) return;
        fileName = file.name;
        fileContent = await file.text();
        await processImportedTheme(fileContent, fileName);
      };
      input.click();
      return;
    }

    await processImportedTheme(fileContent, fileName);
  } catch (err) {
    console.error("Theme import failed:", err);
    await promptImportError("Theme Import Error", `Failed to read theme file: ${err}`);
  }
}

async function processImportedTheme(content, fileName) {
  if (!content || !content.trim()) {
    await promptImportError(
      "Theme Import Error",
      `The file "${fileName}" is empty.`
    );
    return;
  }

  const result = parseThemeContent(content, fileName);
  if (!result.success) {
    await promptImportError(
      "Invalid Theme File",
      `Could not import "${fileName}".\n\nReason: ${result.error}\n\nUse a JSON or TOML/key-value theme with explicit colors for "background" and "foreground": hex, fixed named colors, RGB/HSL/HWB, Lab/LCH, Oklab/OkLCh, or color(…). CSS variables, system colors, calculations, and other expressions are not supported.`
    );
    return;
  }

  const theme = result.theme;
  const existingIdx = storedCustomThemes.findIndex((saved, index) =>
    customThemeId(saved?.id, index) === theme.id
    || customThemeName(saved?.name, `Custom Theme ${index + 1}`).toLowerCase() === theme.name.toLowerCase());
  const updated = [...storedCustomThemes];
  if (existingIdx !== -1) updated[existingIdx] = theme;
  else updated.push(theme);

  if (!saveCustomThemes(updated)) {
    await promptImportError("Theme Import Error", customThemeStorageUnreadable
      ? "Could not read saved themes. Restart Scratchpad to retry before importing."
      : "Could not save the imported theme.");
    return;
  }
  applyTheme(theme.id);
}

function parseThemeContent(content, fileName) {
  const cleanName = fileName.replace(/\.[^/.]+$/, "").replace(/[-_]/g, " ").trim() || "Imported Theme";
  let data;
  try {
    data = JSON.parse(content);
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      return { success: false, error: "Root JSON must be a theme object" };
    }
  } catch (error) {
    // Simple TOML / key-value / Alacritty / Ghostty style.
    data = {};
    for (const line of content.split("\n")) {
      const match = line.trim().match(/^([a-zA-Z0-9_.-]+)\s*[:=]\s*(?:"([^"]*)"|'([^']*)'|(#[0-9a-fA-F]+|[^#]*?))\s*(?:#.*)?$/);
      if (match) data[match[1].toLowerCase()] = (match[2] ?? match[3] ?? match[4]).trim();
    }
  }

  const theme = normalizeCustomTheme({ ...data, id: "custom_" + Date.now() }, 0, cleanName);
  return theme ? { success: true, theme } : {
    success: false,
    error: "Missing or unsupported background/foreground colors; provide at least one supported value for each"
  };
}

function exportCurrentTheme() {
  const allThemes = [...PRESET_THEMES, ...customThemes];
  const active = allThemes.find(t => t.id === activeThemeId) || PRESET_THEMES[0];

  const exportData = {
    name: active.name,
    background: active.background,
    foreground: active.foreground,
    sidebar: active.sidebar,
    accent: active.accent,
    border: active.border,
    selection: active.selection
  };

  exportThemeData(exportData, active.name);
}

function exportThemeData(data, name) {
  const jsonStr = JSON.stringify(data, null, 2);
  const blob = new Blob([jsonStr], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${name.toLowerCase().replace(/\s+/g, "-")}-theme.json`;
  a.click();
  // Revoking in the same task can cancel the download before it reads the URL.
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Boot up!
function startApp() {
  init().catch((error) => {
    console.error("Scratchpad failed to initialize", error);
    if (saveStatus) {
      saveStatus.textContent = "Startup error";
      saveStatus.title = String(error);
    }
  });
}

if (document.readyState === "loading") {
  window.addEventListener("DOMContentLoaded", startApp, { once: true });
} else {
  startApp();
}
