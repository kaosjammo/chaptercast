"use strict";

const status = document.getElementById("connection-status");
const button = document.getElementById("check-connection");
const retryConnection = document.getElementById("retry-connection");
const importConnection = document.getElementById("import-connection");
const importReconnect = document.getElementById("import-reconnect");
const importConnectionStatus = document.getElementById("import-connection-status");
const playerReconnect = document.getElementById("player-reconnect");
const playerConnection = document.getElementById("player-connection");
const playerConnectionStatus = document.getElementById("player-connection-status");
let serverAvailable = navigator.onLine;
let confirmedConnection = 0;
let connectionFocusOrigin = null;
let notionPending = false;
let viewRevision = 0;
let activitySpotlightId = null;
const views = ["library", "generate", "activity"];
const readingLists = {library: "library-list", activity: "queue-list"};
const readingPositions = new Map();
let positionBeforeNavigation = null;
let pendingReadingView = null;
function resetWorkspaceScroll() {
  document.getElementById("workspace").scrollTop = 0;
  window.scrollTo(0, 0);
}
function showView(name, focus = false, {restoreReading = false, keepTabFocus = false} = {}) {
  const previous = views.find(view => !document.getElementById(`view-${view}`).hidden);
  const changed = previous !== name;
  if (changed && readingLists[previous]) {
    const position = readReadingPosition(previous) || positionBeforeNavigation;
    if (position) readingPositions.set(previous, position);
    else if (pendingReadingView !== previous) readingPositions.delete(previous);
  }
  if (changed || !restoreReading) {
    positionBeforeNavigation = null;
    pendingReadingView = null;
  }
  for (const view of views) {
    const active = view === name;
    document.getElementById(`view-${view}`).hidden = !active;
    const tab = document.getElementById(`tab-${view}`);
    tab.setAttribute("aria-selected", String(active));
    tab.tabIndex = active ? 0 : -1;
  }
  if (changed) {
    viewRevision += 1;
    if (name !== "activity") activitySpotlightId = null;
    clearPlayerReturn();
    resetWorkspaceScroll();
    syncWorkspaceLayout();
    if (name === "library") syncContinueListening();
  }
  if (name === "activity") completedNarration = null;
  else if (changed) stopActivitySample();
  syncActivityBanner();
  document.getElementById("help").open = false;
  const tab = document.getElementById(`tab-${name}`);
  if (focus) tab.focus({preventScroll: true});
  if (name === "activity" && changed) applyActivityFilters();
  if (changed && restoreReading && readingPositions.has(name)) {
    pendingReadingView = name;
    if (!keepTabFocus || !pageScrollLayout() || document.documentElement.hasAttribute("data-sticky-reading")) {
      restoreReadingPosition(name);
      if (tab === document.activeElement && tab.getBoundingClientRect().top < 0) focusVisibleWorkspaceContent(null);
    }
  }
}
for (const [index, name] of views.entries()) {
  const tab = document.getElementById(`tab-${name}`);
  tab.addEventListener("click", () => {
    if (name === "library" && tab.getAttribute("aria-selected") === "true") {
      pendingReadingView = null;
      resetWorkspaceScroll();
    }
    showView(name, false, {restoreReading: true});
  });
  tab.addEventListener("keydown", event => {
    let next;
    if (event.key === "ArrowRight") next = (index + 1) % views.length;
    if (event.key === "ArrowLeft") next = (index + views.length - 1) % views.length;
    if (event.key === "Home") next = 0;
    if (event.key === "End") next = views.length - 1;
    if (next !== undefined) {
      event.preventDefault();
      showView(views[next], true, {restoreReading: true, keepTabFocus: true});
    }
  });
}
document.addEventListener("blur", event => {
  const view = views.find(name => !document.getElementById(`view-${name}`).hidden);
  if (!readingLists[view] || pendingReadingView === view) return;
  const fromTab = event.target.matches?.('nav [role="tab"]');
  const toTab = event.relatedTarget?.matches?.('nav [role="tab"]');
  // Focusing a tab can scroll a short workspace to the top before it opens.
  if (toTab && !fromTab) positionBeforeNavigation = readReadingPosition(view);
  else if (fromTab && !toTab) positionBeforeNavigation = null;
}, true);
document.getElementById("workspace").addEventListener("focusin", ({target}) => {
  if (!pendingReadingView) return;
  const view = pendingReadingView;
  pendingReadingView = null;
  const panel = document.getElementById(`view-${view}`);
  if (target === panel || target === workspaceScroll) {
    restoreReadingPosition(view);
    focusVisibleWorkspaceContent(null);
  }
});
const libraryJump = document.getElementById("library-jump");
libraryJump.addEventListener("click", event => {
  event.preventDefault();
  showView("library");
  focusLibraryHeading();
});
document.getElementById("activity-library").addEventListener("click", event => {
  event.preventDefault();
  openLibrarySearch(activityQuery.value.trim());
});
function focusLibraryHeading() {
  const heading = document.getElementById("library-heading");
  heading.focus({preventScroll: true});
  heading.scrollIntoView({block: "start"});
}
const showActivity = document.getElementById("show-activity");
showActivity.addEventListener("click", () => {
  const id = bannerActivityJobId;
  showView("activity");
  if (!followActivityJob(id, true)) document.getElementById("tab-activity").focus();
});
showActivity.addEventListener("blur", () => syncActivityBanner());
const playCompletedNarration = document.getElementById("play-completed-narration");
const narrationBanner = document.getElementById("active-progress");
const narrationTitleMore = document.getElementById("narration-title-more");
const narrationTitles = Array.from(narrationBanner.querySelectorAll(".narration-banner-title"));
narrationBanner.addEventListener("focusout", event => {
  if (!narrationBanner.contains(event.relatedTarget)) queueMicrotask(syncActivityBanner);
});
playCompletedNarration.addEventListener("click", () => {
  const job = bannerRecording;
  if (!job || playCompletedNarration.hidden || playCompletedNarration.disabled) return;
  const chapter = {id: job.chapter_id, title: job.title};
  if (playCompletedNarration.hasAttribute("data-local-player-action")) openPlayer(chapter, job);
  else playFromLibrary(chapter, job, false);
});
document.getElementById("import-first-use").addEventListener("click", event => {
  showView("generate");
  const heading = document.getElementById("import-heading");
  const availableHeight = workspaceViewportBottom() - workspaceViewportTop() - 16;
  const sourceFirst = !event.detail && importSource === "text"
    && chapterText.getBoundingClientRect().bottom - heading.getBoundingClientRect().top > availableHeight;
  if (event.detail || sourceFirst) {
    const target = sourceFirst ? source : heading;
    target.focus({preventScroll: true});
    requestAnimationFrame(() => {
      if (document.activeElement !== target) return;
      const choicesFit = source.getBoundingClientRect().bottom - heading.getBoundingClientRect().top <= availableHeight;
      revealImportRange(sourceFirst && !choicesFit ? source : heading, source);
    });
    return;
  }
  const target = importSource === "upload" && !epubFields.hidden ? chapterSelect : importSourceFields[importSource];
  target.focus({preventScroll: true});
  target.labels[0].scrollIntoView({block: "start"});
});
document.getElementById("listen-empty").addEventListener("click", () => {
  showView("library");
  const [chapter] = chapterCards.values();
  const firstUseHeading = notionEntry.querySelector(".first-use-heading");
  const target = chapterCards.size === 1 && !libraryList.hidden ? chapter.title
    : firstUseHeading.getClientRects().length ? firstUseHeading : null;
  if (!target) {
    focusLibraryHeading();
    return;
  }
  target.focus({preventScroll: true});
  target.scrollIntoView({block: "nearest"});
});
const help = document.getElementById("help");
help.addEventListener("focusout", event => { if (event.relatedTarget && !help.contains(event.relatedTarget)) help.open = false; });
document.addEventListener("click", event => { if (!help.contains(event.target)) help.open = false; });
help.addEventListener("keydown", event => { if (event.key === "Escape") { help.open = false; help.querySelector("summary").focus(); } });
// Updates never reload a playing page or discard a draft automatically.
let hadShellController = !!navigator.serviceWorker?.controller;
navigator.serviceWorker?.addEventListener("controllerchange", () => {
  if (hadShellController) document.getElementById("shell-update").hidden = false;
  hadShellController = !!navigator.serviceWorker.controller;
});
document.getElementById("reload-shell").addEventListener("click", () => { savePosition(true); location.reload(); });
function connectionState(available, {confirmed = true} = {}) {
  const wasAvailable = serverAvailable;
  serverAvailable = available && navigator.onLine;
  if (confirmed && serverAvailable) confirmedConnection += 1;
  if (confirmed || !serverAvailable) {
    const message = serverAvailable ? "Connected to ChapterCast."
      : navigator.onLine ? "Could not reach ChapterCast. Check that the local server is running."
      : "Device is offline. Reconnect to the network and check again.";
    if (status.textContent !== message) status.textContent = message;
  }
  if (wasAvailable && !serverAvailable) scheduleLibraryPoll();
  if (wasAvailable !== serverAvailable && importRetryAdvice.parentElement === importStatus) {
    importRetryAdvice.textContent = importRetryInstruction();
  }
  const focused = document.activeElement;
  const downloadTrigger = !serverAvailable && focused?.matches("[data-download-url]")
    ? document.querySelector(`[data-download-toggle][aria-controls="${CSS.escape(focused.parentElement.id)}"]`) : null;
  const restoreConnectionFocus = serverAvailable && (focused === retryConnection || focused === importReconnect);
  document.getElementById("offline-banner").hidden = serverAvailable;
  importConnection.hidden = serverAvailable;
  if (!serverAvailable) importConnectionStatus.textContent = "Reconnect to import.";
  document.body.toggleAttribute("data-offline", !serverAvailable);
  const playbackConnectionMessage = serverAvailable ? "" : navigator.onLine
    ? "ChapterCast is disconnected. Reconnect to resume."
    : "Device is offline. Reconnect to resume.";
  if (playerConnectionStatus.textContent !== playbackConnectionMessage) playerConnectionStatus.textContent = playbackConnectionMessage;
  playerFormatOffline.hidden = serverAvailable;
  if (serverAvailable) rate.removeAttribute("aria-describedby");
  else rate.setAttribute("aria-describedby", playerFormatOffline.id);
  updatePlaybackLabels();
  for (const control of document.querySelectorAll("[data-server-action]")) syncServerControl(control);
  for (const link of document.querySelectorAll("[data-download-url]")) syncDownloadLink(link);
  updateTransportAvailability();
  if (!serverAvailable) {
    if (downloadTrigger && !downloadTrigger.disabled && downloadTrigger.getClientRects().length) downloadTrigger.focus();
    else if (focused?.classList.contains("chapter-text-download")) focused.closest(".chapter-copy")?.querySelector("h3")?.focus();
    else if (focused === previewSubmit || focused === previewRetry || (focused?.matches("[data-download-url]") && narrationDialog.contains(focused))) {
      voiceCancel.setAttribute("aria-describedby", "voice-offline-note");
      voiceCancel.focus();
    } else if (focused === deleteConfirm) {
      deleteDismiss.setAttribute("aria-describedby", "delete-offline-note");
      (deleting ? deleteStatus : deleteDismiss).focus();
    } else if (selected && focused === format) rate.focus();
    else if (selected && focused?.disabled && playerSection.contains(focused) && focused !== toggle) revealFullPlayer();
  }
  if (!serverAvailable && focused?.disabled && focused.matches("[data-server-action]")
      && focused.closest('[role="tabpanel"]:not([hidden])')) {
    focusConnectionRecovery(focused);
  }
  const sample = document.getElementById("voice-preview");
  sample.hidden = !serverAvailable || previewPlaybackFailed || !sample.hasAttribute("src");
  if (!serverAvailable) {
    sample.pause();
    stopActivitySample();
  }
  const offline = document.getElementById("offline-status");
  const message = serverAvailable ? "" : "ChapterCast is disconnected.";
  if (offline.textContent !== message) offline.textContent = message;
  if (restoreConnectionFocus) {
    const tab = document.querySelector('[role="tab"][aria-selected="true"]');
    const targetId = {"tab-library": "refresh-library", "tab-generate": "import-submit"}[tab.id];
    const target = targetId ? document.getElementById(targetId) : tab;
    const origin = connectionFocusOrigin;
    const canRestore = origin && !origin.disabled && origin.getClientRects().length;
    const destination = canRestore ? origin : target.disabled ? tab : target;
    if (destination === submit) {
      submit.focus({preventScroll: true});
      revealImportAction();
    } else destination.focus();
  }
  if (serverAvailable) {
    connectionFocusOrigin = null;
    voiceCancel.removeAttribute("aria-describedby");
    deleteDismiss.removeAttribute("aria-describedby");
  }
}
function focusConnectionRecovery(origin) {
  connectionFocusOrigin = origin;
  if (origin === submit) {
    syncWorkspaceLayout();
    if (importReconnect.getClientRects().length) {
      importReconnect.focus({preventScroll: true});
      revealImportConnection();
      return;
    }
  }
  retryConnection.focus();
}
function revealImportConnection() {
  requestAnimationFrame(() => {
    if (document.activeElement !== importReconnect) return;
    syncImportFeedbackPlayer();
    const top = workspaceViewportTop() + 6;
    const bottom = workspaceViewportBottom() - 6;
    const start = importConnection.getBoundingClientRect().top;
    const end = submit.getBoundingClientRect().bottom;
    if (end - start > bottom - top) {
      importReconnect.scrollIntoView({block: "center"});
    } else {
      const scroller = pageScrollLayout() ? document.scrollingElement : workspaceScroll;
      scroller.scrollBy(0, start < top ? start - top : Math.max(0, end - bottom));
    }
  });
}
function syncServerControl(control) {
  const canClose = (control.hasAttribute("data-download-toggle") || control.hasAttribute("data-opening-lines-toggle"))
    && control.getAttribute("aria-expanded") === "true";
  const canOpenPlayer = control.hasAttribute("data-local-player-action");
  control.disabled = control.hasAttribute("data-action-unavailable") || (!serverAvailable && !canClose && !canOpenPlayer);
}
function setServerAction(control, unavailable = false) {
  control.setAttribute("data-server-action", "");
  control.toggleAttribute("data-action-unavailable", unavailable);
  syncServerControl(control);
}
function syncDownloadLink(link) {
  if (serverAvailable) {
    link.setAttribute("href", link.dataset.downloadUrl);
    link.removeAttribute("aria-disabled");
  } else {
    link.removeAttribute("href");
    link.setAttribute("aria-disabled", "true");
  }
}
function transportUnavailable(media) {
  return !serverAvailable && (media.paused || media.ended || !!media.error);
}
function updateTransportAvailability() {
  const disabled = transportUnavailable(player);
  const focused = document.activeElement;
  toggle.disabled = disabled;
  quickToggle.disabled = disabled;
  playerConnection.hidden = !disabled;
  if (disabled && !playerConnectionStatus.textContent) playerConnectionStatus.textContent = "Reconnect to resume playback.";
  if ((disabled && focused === toggle) || (!disabled && focused === playerReconnect)) revealFullPlayer();
  else if (selected) syncQuickPlayer();
  if (disabled && focused === quickToggle) document.getElementById("quick-player-open").focus();
}
function syncNotionActions() {
  for (const control of [notionSubmit, notionRetry]) {
    if (notionPending) control.setAttribute("aria-disabled", "true");
    else control.removeAttribute("aria-disabled");
  }
}
window.addEventListener("offline", () => {
  connectionState(false);
  refreshLibrary();
});
window.addEventListener("online", () => {
  failedLibraryQuery = null;
  checkConnection();
  refreshLibrary();
});

async function prepareShell() {
  const shellStatus = document.getElementById("shell-status");
  if (!("serviceWorker" in navigator) || !window.isSecureContext) {
    shellStatus.textContent = "Offline interface unavailable here. Use HTTPS for installation and the offline shell.";
    return;
  }
  try {
    await navigator.serviceWorker.register("/sw.js", {scope: "/", updateViaCache: "none"});
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Offline shell timed out")), 15000);
      navigator.serviceWorker.ready.then(value => { clearTimeout(timeout); resolve(value); }, error => { clearTimeout(timeout); reject(error); });
    });
    shellStatus.textContent = "App interface ready for offline use.";
  } catch {
    shellStatus.textContent = "Could not prepare the offline interface. Reconnect and reload to try again.";
  }
}
prepareShell();

let connectionCheck = null;
const connectionButtons = [button, retryConnection, importReconnect, playerReconnect];
async function checkConnection() {
  connectionCheck?.abort();
  const controller = new AbortController();
  connectionCheck = controller;
  const confirmationAtStart = confirmedConnection;
  for (const control of connectionButtons) control.setAttribute("aria-disabled", "true");
  if (!playerConnection.hidden) playerConnectionStatus.textContent = "Checking connection…";
  const offlineStatus = document.getElementById("offline-status");
  if (!serverAvailable) offlineStatus.textContent = "Checking connection…";
  if (!importConnection.hidden) importConnectionStatus.textContent = "Checking connection…";
  status.textContent = "Checking connection…";
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    const response = await fetch("/health", {
      cache: "no-store",
      signal: controller.signal,
    });
    if (!navigator.onLine || !response.ok || (await response.json()).status !== "ok") {
      throw new Error("Health check failed");
    }
    if (connectionCheck !== controller) return;
    connectionState(true);
  } catch {
    if (connectionCheck !== controller || (serverAvailable && confirmedConnection !== confirmationAtStart)) return;
    connectionState(false);
    offlineStatus.textContent = navigator.onLine
      ? "Could not connect. Check that the ChapterCast server is running."
      : "Device is offline. Reconnect to the network and check again.";
    importConnectionStatus.textContent = navigator.onLine
      ? "Check that the ChapterCast server is running."
      : "Device is offline. Reconnect and check again.";
    revealImportConnection();
  } finally {
    clearTimeout(timeout);
    if (connectionCheck === controller) {
      connectionCheck = null;
      for (const control of connectionButtons) control.removeAttribute("aria-disabled");
    }
  }
}

button.addEventListener("click", () => {
  if (!connectionCheck) checkConnection();
});
async function retryServerConnection() {
  if (connectionCheck) return;
  await checkConnection();
  if (serverAvailable) refreshLibrary(true);
}
retryConnection.addEventListener("click", retryServerConnection);
importReconnect.addEventListener("click", () => {
  connectionFocusOrigin = submit;
  retryServerConnection();
});
playerReconnect.addEventListener("click", retryServerConnection);

const form = document.getElementById("import-form");
const source = document.getElementById("import-source");
const importStatus = document.getElementById("import-status");
const importRetryAdvice = document.createElement("span");
const importUnconfirmed = "ChapterCast could not confirm the save. Keep this draft open. ";
function importRetryInstruction() {
  return serverAvailable ? "Choose Retry import." : "Check the connection, then choose Retry import.";
}
const submit = document.getElementById("import-submit");
const saveTextDraft = document.getElementById("save-text-draft");
const saveTextDraftStatus = document.getElementById("save-text-draft-status");
const saveTextDraftActions = saveTextDraft.parentElement;
const draftConflictActions = document.getElementById("draft-conflict-actions");
const draftUpdate = document.getElementById("draft-update");
const draftUpdateStatus = document.getElementById("draft-update-status");
const loadLatestTextDraft = document.getElementById("load-latest-text-draft");
const reviewTextDraft = document.getElementById("review-text-draft");
const replaceTextDraft = document.getElementById("replace-text-draft");
const draftReplaceConfirmation = document.getElementById("draft-replace-confirmation");
const discardImportDraft = document.getElementById("discard-import-draft");
const undoImportDiscard = document.getElementById("undo-import-discard");
const importDraftActions = discardImportDraft.parentElement;
const importView = document.getElementById("view-generate");
const importFeedback = document.getElementById("import-feedback");
const importTitle = document.getElementById("import-title");
const chapterText = document.getElementById("chapter-text");
const chapterUrl = document.getElementById("chapter-url");
const chapterTextError = document.getElementById("chapter-text-error");
const fileInput = document.getElementById("chapter-file");
const chapterFileError = document.getElementById("chapter-file-error");
const chapterFileName = document.querySelector("#chapter-file-name bdi");
const chapterSelect = document.getElementById("epub-chapter");
const excludeNotes = document.getElementById("exclude-notes");
const notesLabel = document.getElementById("notes-label");
const notesHint = document.getElementById("notes-hint");
const retainedImportDrafts = document.getElementById("retained-import-drafts");
const retainedDraftActions = retainedImportDrafts.querySelectorAll("[data-import-draft]");
const importSourceFields = {text: chapterText, url: chapterUrl, upload: fileInput};
const epubFields = document.getElementById("epub-fields");
const pdfHint = document.getElementById("pdf-hint");
const fallback = document.getElementById("import-fallback");
const fallbackPaste = document.getElementById("fallback-paste");
const fallbackUpload = document.getElementById("fallback-upload");
let epubUpload = null;
let uploadSelectionRevision = 0;
let importDraftRevision = 0;
let importSource = source.value;
const sourceSettings = {};
const savedTextDraftKey = "chaptercast-saved-text-draft";
let savedTextDraft = readSavedTextDraft();
let latestSavedTextDraft = savedTextDraft;
let savedTextDraftWasCleared = false;
let replacementTextDraft = null;
let showDraftActionAtTitle = false;
let textDraftBusy = false;
let savedTextDraftError = "";
if (savedTextDraft) fillSavedTextDraft(savedTextDraft);
const sourceEdits = {text: 0, upload: 0, url: 0};
let importPending = false;
const discardedImports = new Map();
const importJournal = "chaptercast-unconfirmed-imports";
const unsettledImports = readImportJournal();
const recoveryKeys = new Set([...unsettledImports.values()].filter(item => !item.dismissed).map(item => item.key));
const recoveredChapters = new Map();
let presentedRecovery = null;
let checkingReceipts = false;

function bindImportNotice(prefix, onDismiss) {
  const panel = document.getElementById(`${prefix}-outcome`);
  const message = document.getElementById(`${prefix}-outcome-message`);
  const detail = document.getElementById(`${prefix}-outcome-detail`);
  const open = document.getElementById(`${prefix}-outcome-open`);
  const announcement = document.getElementById(`${prefix}-announcement`);
  let action = null;
  function clear() {
    panel.hidden = true;
    announcement.textContent = "";
    action = null;
  }
  open.addEventListener("click", () => {
    const activate = action;
    clear();
    activate?.();
  });
  document.getElementById(`${prefix}-outcome-dismiss`).addEventListener("click", () => {
    document.querySelector('[role="tab"][aria-selected="true"]').focus({preventScroll: true});
    clear();
    onDismiss?.();
  });
  return {
    clear,
    matches: candidate => !!candidate && action === candidate,
    show(heading, description, actionLabel, activate, {attention = false} = {}) {
      message.textContent = heading;
      detail.textContent = description;
      open.textContent = actionLabel;
      panel.toggleAttribute("data-attention", attention);
      action = activate;
      panel.hidden = false;
      announcement.textContent = `${heading} ${description} ${actionLabel}.`;
    },
  };
}
const chapterImportNotice = bindImportNotice("import");
const notionImportNotice = bindImportNotice("notion");
const recoveredImportNotice = bindImportNotice("recovered-import", () => {
  const entry = unsettledImports.get(presentedRecovery);
  if (entry) {
    entry.dismissed = true;
    storeImportJournal();
  }
  recoveredChapters.delete(presentedRecovery);
  presentedRecovery = null;
  showRecoveredChapter();
});

function readImportJournal() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(importJournal));
    if (Array.isArray(saved)) return new Map(saved.filter(item =>
      item && /^[a-f0-9]{32}$/.test(item.key) && (item.fingerprint === null || /^[a-f0-9]{64}$/.test(item.fingerprint))
    ).map(item => [item.key, item]));
  } catch { /* Import still works when browser storage is unavailable. */ }
  return new Map();
}
function storeImportJournal() {
  try {
    if (!unsettledImports.size) sessionStorage.removeItem(importJournal);
    else sessionStorage.setItem(importJournal, JSON.stringify([...unsettledImports.values()].map(
      ({key, fingerprint, dismissed}) => ({key, fingerprint, dismissed}))));
  } catch { /* Keep the in-memory retry available. */ }
}
function forgetImport(key) {
  if (unsettledImports.delete(key)) storeImportJournal();
  recoveryKeys.delete(key);
  recoveredChapters.delete(key);
  if (presentedRecovery === key) {
    presentedRecovery = null;
    recoveredImportNotice.clear();
    showRecoveredChapter();
  }
}
function showRecoveredChapter() {
  if (presentedRecovery !== null || !recoveredChapters.size) return;
  const chapter = recoveredChapters.values().next().value;
  presentedRecovery = chapter.key;
  recoveredImportNotice.show("Earlier import saved.", chapter.title, "Open chapter", () => {
    const draft = currentImportDraft();
    const revision = importDraftRevision;
    const request = describeImport(draft);
    const receipt = unsettledImports.get(chapter.key);
    if (request && receipt?.fingerprint) {
      importFingerprint(request).then(fingerprint => {
        if (fingerprint === receipt.fingerprint && revision === importDraftRevision) clearSubmittedDraft(draft.source);
      });
    }
    forgetImport(chapter.key);
    openImportedChapter(chapter);
  });
}
async function checkRecoveredImports() {
  if (!serverAvailable || !recoveryKeys.size || checkingReceipts) return;
  checkingReceipts = true;
  // Receipts are tab-local opaque IDs. Keep them out of URLs and server access logs.
  const keys = [...recoveryKeys];
  try {
    for (let from = 0; from < keys.length; from += 100) {
      const response = await fetch("/api/import/receipts", {
        method: "POST", cache: "no-store", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({keys: keys.slice(from, from + 100)}), signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) return;
      for (const chapter of (await response.json()).chapters) {
        if (recoveryKeys.delete(chapter.key)) recoveredChapters.set(chapter.key, chapter);
      }
      showRecoveredChapter();
    }
  } catch { /* Check again when the Library next reconnects or refreshes. */ }
  finally { checkingReceipts = false; }
}

function setImportFieldError(field, error, message) {
  error.textContent = message;
  error.hidden = !message;
  if (message) field.setAttribute("aria-invalid", "true");
  else field.removeAttribute("aria-invalid");
  syncImportFeedbackPlayer();
}
function setChapterTextError(message = "") {
  setImportFieldError(chapterText, chapterTextError, message);
}
function setChapterFileError(message = "") {
  setImportFieldError(fileInput, chapterFileError, message);
}
function focusImportFeedback(target) {
  target.focus({preventScroll: true});
  if (target === chapterText || target === fileInput) {
    syncImportFeedbackPlayer();
    target.labels[0].scrollIntoView({block: "start"});
  } else importFeedback.scrollIntoView({block: "nearest"});
}
function reviewImport(target) {
  showView("generate");
  focusImportFeedback(target);
}
async function openLibraryChapter(chapter, {message, showNarration = false} = {}) {
  resetLibrarySearch();
  showView("library");
  focusLibraryHeading();
  const heading = document.activeElement;
  await refreshLibrary(true, chapter.id);
  if (document.getElementById("view-library").hidden || document.activeElement !== heading) return;
  const card = chapterCards.get(chapter.id);
  if (!card || libraryList.hidden) return false;
  const revealNarration = showNarration && card.ready && !card.newRecording.hidden;
  if (revealNarration) card.setHistoryOpen(true);
  if (message) {
    libraryStatus.removeAttribute("data-unfiltered-count");
    libraryStatus.textContent = message;
  }
  card.title.focus({preventScroll: true});
  card.item.scrollIntoView({block: revealNarration ? "start" : "nearest"});
  return true;
}
function openLibrarySearch(query) {
  showView("library");
  setLibrarySearchOpen(true);
  libraryQueryInput.value = query.slice(0, 200);
  librarySearchClear.hidden = !libraryQueryInput.value;
  libraryQueryInput.focus({preventScroll: true});
  revealSearchFeedback(libraryQueryInput);
  applyLibrarySearch();
}
async function openImportedChapter(chapter) {
  if (!notionComposer.hidden && notionAccessCopy.hidden) setNotionExpanded(false);
  if (await openLibraryChapter(chapter, {message: "Chapter imported."}) === false) {
    chapterImportNotice.show("Chapter saved.", chapter.title, "Search by title", () => {
      openLibrarySearch(chapter.title);
    });
  }
}

function chooseSource(value, carrySettings = false) {
  importDraftRevision += 1;
  if (value !== importSource) {
    const previous = {title: importTitle.value, excludeNotes: excludeNotes.checked};
    sourceSettings[importSource] = previous;
    const retained = sourceSettings[value];
    const canCarry = carrySettings && !retained?.title && !retained?.excludeNotes && !importSourceFields[value].value;
    const settings = canCarry ? previous : retained;
    importTitle.value = settings?.title || "";
    excludeNotes.checked = settings?.excludeNotes || false;
    importSource = value;
  }
  // Keep the upload result tied to its file while the listener uses another source.
  if (value !== "upload" && chapterImportNotice.matches(epubUpload?.open)) chapterImportNotice.clear();
  source.value = value;
  for (const name of ["text", "upload", "url"]) {
    const fields = document.getElementById(`${name}-fields`);
    fields.hidden = value !== name;
    for (const control of fields.querySelectorAll("input, select, textarea")) control.disabled = fields.hidden;
  }
  fallback.hidden = true;
  importStatus.textContent = "";
  setChapterTextError();
  setChapterFileError();
  syncImportSubmitLabel();
}
let retryLabelTimer;
function warnUnsavedImport(event) {
  event.preventDefault();
  event.returnValue = "Unsaved chapter import.";
}
function readSavedTextDraft() {
  const draft = readStorage(savedTextDraftKey, "");
  return typeof draft?.title === "string" && typeof draft.text === "string" && typeof draft.excludeNotes === "boolean"
    ? draft : null;
}
function fillSavedTextDraft(draft) {
  chapterText.value = draft.text;
  if (importSource === "text") {
    importTitle.value = draft.title;
    excludeNotes.checked = draft.excludeNotes;
  } else {
    sourceSettings.text = {title: draft.title, excludeNotes: draft.excludeNotes};
  }
}
function textDraftForStorage() {
  const settings = importSource === "text" ? {title: importTitle.value, excludeNotes: excludeNotes.checked} : sourceSettings.text;
  return {title: settings?.title ?? "", text: chapterText.value, excludeNotes: settings?.excludeNotes ?? false};
}
function sameTextDraft(left, right) {
  return !!left && !!right && left.title === right.title && left.text === right.text && left.excludeNotes === right.excludeNotes;
}
function isUnchangedTextDraft(draft) {
  return savedTextDraft ? sameTextDraft(savedTextDraft, draft) : !draft.title && !draft.text && !draft.excludeNotes;
}
function hasTextDraftContent(draft) {
  return !!(draft.title.trim() || draft.text.trim());
}
function wouldEraseSavedText(draft, saved) {
  return !!saved?.text.trim() && !draft.text.trim();
}
function blocksTextDraftSave(draft, latest) {
  return !savedTextDraftWasCleared && !sameTextDraft(savedTextDraft, latest) && wouldEraseSavedText(draft, latest);
}
function erasedSavedTextDraftField(draft) {
  if (!sameTextDraft(savedTextDraft, latestSavedTextDraft)) return null;
  if (wouldEraseSavedText(draft, savedTextDraft)) return chapterText;
  return hasTextDraftContent(draft) ? null : importTitle;
}
function loadableTextDraft(draft, latest) {
  if (savedTextDraftWasCleared || !latest || sameTextDraft(savedTextDraft, latest) || sameTextDraft(draft, latest)) return null;
  const baseline = savedTextDraft ?? {title: "", text: "", excludeNotes: false};
  const loaded = {...latest};
  const recoveringText = wouldEraseSavedText(draft, latest);
  if (!hasTextDraftContent(draft) || recoveringText) {
    if (draft.title !== baseline.title && (draft.title.trim() || recoveringText)) loaded.title = draft.title;
    if (draft.excludeNotes !== baseline.excludeNotes) loaded.excludeNotes = draft.excludeNotes;
    return loaded;
  }
  for (const field of ["title", "text", "excludeNotes"]) {
    if (draft[field] === baseline[field]) continue;
    if (latest[field] !== baseline[field] && latest[field] !== draft[field]) return null;
    loaded[field] = draft[field];
  }
  return loaded;
}
function showSavedTextDraftStatus(message) {
  if (saveTextDraftStatus.textContent !== message) saveTextDraftStatus.textContent = message;
  saveTextDraftStatus.hidden = !message || importSource !== "text";
}
function revealImportRange(first, last) {
  const top = workspaceViewportTop() + 8;
  const bottom = workspaceViewportBottom() - 8;
  const start = first.getBoundingClientRect().top;
  const end = last.getBoundingClientRect().bottom;
  const offset = start < top ? start - top : Math.min(start - top, Math.max(0, end - bottom));
  if (offset) (pageScrollLayout() ? document.scrollingElement : workspaceScroll).scrollBy(0, offset);
}
function revealDraftUpdate() {
  requestAnimationFrame(() => {
    const focus = document.activeElement;
    const editor = draftUpdate.parentElement === form ? importTitle : chapterText;
    if (draftUpdate.hidden || importView.hidden || (focus !== editor && !draftUpdate.contains(focus))) return;
    const visibleTop = workspaceViewportTop() + 8;
    const visibleBottom = workspaceViewportBottom() - 8;
    const field = editor.getBoundingClientRect();
    const labelTop = editor.labels[0].getBoundingClientRect().top;
    const noticeBottom = draftUpdate.getBoundingClientRect().bottom;
    const minimumScroll = noticeBottom - visibleBottom;
    const maximumScroll = labelTop - visibleTop;
    const offset = minimumScroll > maximumScroll
      ? Math.max(0, Math.min(minimumScroll, field.bottom - visibleTop - 44))
      : minimumScroll > 0 ? minimumScroll : Math.min(0, maximumScroll);
    if (offset) (pageScrollLayout() ? document.scrollingElement : workspaceScroll).scrollBy(0, offset);
  });
}
async function withSavedTextDraftLock(operation) {
  return navigator.locks ? navigator.locks.request(savedTextDraftKey, operation) : operation();
}
async function persistTextDraft(replacement = null) {
  if (saveTextDraft.hidden || importPending || textDraftBusy || saveTextDraft.getAttribute("aria-disabled") === "true") return;
  const draft = textDraftForStorage();
  if (new TextEncoder().encode(draft.text).length > 1024 * 1024) {
    showSavedTextDraftStatus("Shorten this draft to 1 MiB of text before saving it in this browser.");
    return;
  }
  const focusAtActivation = document.activeElement;
  textDraftBusy = true;
  savedTextDraftError = "";
  syncImportSubmitLabel();
  try {
    await withSavedTextDraftLock(() => {
      const latest = readSavedTextDraft();
      latestSavedTextDraft = latest;
      if ((replacement && !sameTextDraft(replacement, latest)) || blocksTextDraftSave(draft, latest)) {
        replacementTextDraft = null;
        return;
      }
      if (latest && !sameTextDraft(savedTextDraft, latest) && !sameTextDraft(draft, latest)
          && !sameTextDraft(replacement, latest)) {
        replacementTextDraft = loadableTextDraft(draft, latest) ? null : latest;
        return;
      }
      localStorage.setItem(savedTextDraftKey, JSON.stringify(draft));
      latestSavedTextDraft = savedTextDraft = draft;
      savedTextDraftWasCleared = false;
      replacementTextDraft = null;
    });
  } catch {
    savedTextDraftError = "This browser could not save the draft. Your text is still in the editor.";
  } finally {
    textDraftBusy = false;
    syncImportSubmitLabel();
    if (!replacement && document.activeElement === focusAtActivation && draftReplaceConfirmation.getClientRects().length) {
      replaceTextDraft.focus({preventScroll: true});
    }
  }
}
// Moving focus to the confirmation must not turn a held activation key into a second decision.
for (const button of [saveTextDraft, replaceTextDraft]) {
  button.addEventListener("keydown", event => {
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  });
}
saveTextDraft.addEventListener("click", () => persistTextDraft());
loadLatestTextDraft.addEventListener("click", () => {
  if (importPending || textDraftBusy || importSource !== "text") return;
  const draft = textDraftForStorage();
  latestSavedTextDraft = readSavedTextDraft();
  const loaded = loadableTextDraft(draft, latestSavedTextDraft);
  if (loaded) {
    markImportDraftChanged();
    savedTextDraft = latestSavedTextDraft;
    replacementTextDraft = null;
    savedTextDraftError = "";
    fillSavedTextDraft(loaded);
    setChapterTextError();
    chapterText.focus();
  }
  syncImportSubmitLabel();
});
replaceTextDraft.addEventListener("click", () => {
  if (!draftReplaceConfirmation.hidden && replacementTextDraft) persistTextDraft(replacementTextDraft);
});
replaceTextDraft.addEventListener("focus", () => {
  requestAnimationFrame(() => {
    if (document.activeElement === replaceTextDraft) revealImportRange(draftReplaceConfirmation, reviewTextDraft);
  });
});
window.addEventListener("storage", event => {
  if (event.key !== savedTextDraftKey && event.key !== null) return;
  if (event.storageArea && event.storageArea !== localStorage) return;
  latestSavedTextDraft = readSavedTextDraft();
  if (savedTextDraft && (event.newValue === null || !latestSavedTextDraft)) savedTextDraftWasCleared = true;
  if (!sameTextDraft(replacementTextDraft, latestSavedTextDraft)) replacementTextDraft = null;
  savedTextDraftError = "";
  syncImportSubmitLabel();
});
function syncImportDraftWarning(draft) {
  const textDraft = textDraftForStorage();
  const textIsSaved = sameTextDraft(latestSavedTextDraft, textDraft);
  if (textIsSaved) {
    savedTextDraft = latestSavedTextDraft;
    savedTextDraftWasCleared = false;
  }
  const sourceDrafts = {text: hasTextDraftContent(textDraft), url: draft.url, upload: draft.file};
  const hasContent = name => name === "text" ? sourceDrafts.text
    : !!(sourceDrafts[name] || (name === draft.source ? draft.title : sourceSettings[name]?.title.trim()));
  const ownsSavedCopy = sameTextDraft(savedTextDraft, latestSavedTextDraft);
  const hasDraft = name => hasContent(name) || (name === "text" && ownsSavedCopy);
  const missingBody = wouldEraseSavedText(textDraft, latestSavedTextDraft);
  const textIsUnchanged = isUnchangedTextDraft(textDraft);
  const conflictingDraft = latestSavedTextDraft && !sameTextDraft(savedTextDraft, latestSavedTextDraft) && !textIsSaved;
  const loadableDraft = conflictingDraft ? loadableTextDraft(textDraft, latestSavedTextDraft) : null;
  const newerDraftAvailable = !!loadableDraft;
  if (!sourceDrafts.text || newerDraftAvailable) replacementTextDraft = null;
  const showDraftActions = draft.source === "text" && sourceDrafts.text && !blocksTextDraftSave(textDraft, latestSavedTextDraft);
  const showInlineSave = showDraftActions && savedTextDraftWasCleared;
  const saveLabel = textIsSaved ? "Draft saved" : ownsSavedCopy && missingBody ? "Save title only" : "Save draft";
  if (saveTextDraft.textContent !== saveLabel) saveTextDraft.textContent = saveLabel;
  saveTextDraft.setAttribute("aria-disabled", String(textIsSaved || importPending || textDraftBusy));
  const hideConflict = !conflictingDraft || draft.source !== "text";
  const hideLoad = hideConflict || !newerDraftAvailable;
  const keepsLocalEdits = !hideLoad && !sameTextDraft(loadableDraft, latestSavedTextDraft);
  const hideReview = hideConflict || (!hideLoad && !keepsLocalEdits);
  const hideReplace = hideReview || !sameTextDraft(replacementTextDraft, latestSavedTextDraft);
  const erasedField = draft.source === "text" ? erasedSavedTextDraftField(textDraft) : null;
  const discardedDraft = discardedImports.get(draft.source);
  const showUndo = !!discardedDraft && !hasDraft(draft.source);
  const undoField = showUndo ? discardedDraft.erasedField : null;
  const hideUpdate = hideLoad && !showInlineSave && !erasedField && !undoField;
  const focus = document.activeElement;
  const showNewAction = showInlineSave ? saveTextDraft.parentElement !== draftUpdate : !hideLoad && loadLatestTextDraft.hidden;
  if (hideLoad && !showInlineSave) showDraftActionAtTitle = false;
  else if (focus === importTitle || focus === chapterText || draftUpdate.hidden || showNewAction) {
    showDraftActionAtTitle = focus === importTitle;
  }
  const updateField = erasedField || undoField || (showDraftActionAtTitle ? importTitle : chapterText);
  const moveUpdate = (updateField === importTitle) !== (draftUpdate.parentElement === form);
  const showUpdate = (draftUpdate.hidden || moveUpdate || showNewAction) && !hideUpdate;
  if (moveUpdate) {
    if (updateField === importTitle) retainedImportDrafts.before(draftUpdate);
    else chapterTextError.after(draftUpdate);
    if (draftUpdate.contains(focus)) focus.focus({preventScroll: true});
  }
  draftConflictActions.hidden = hideReview;
  draftUpdate.hidden = hideUpdate;
  loadLatestTextDraft.hidden = hideLoad;
  const saveParent = showInlineSave ? draftUpdate : saveTextDraftActions;
  if (saveTextDraft.parentElement !== saveParent) {
    if (showInlineSave) saveParent.append(saveTextDraft);
    else saveParent.prepend(saveTextDraft);
    if (focus === saveTextDraft) saveTextDraft.focus({preventScroll: true});
  }
  saveTextDraft.setAttribute("aria-describedby", (showInlineSave ? draftUpdateStatus : saveTextDraftStatus).id);
  const discardParent = erasedField ? draftUpdate : importDraftActions;
  if (discardImportDraft.parentElement !== discardParent) {
    if (erasedField) discardParent.append(discardImportDraft);
    else discardParent.insertBefore(discardImportDraft, submit.nextSibling);
    if (focus === discardImportDraft) discardImportDraft.focus({preventScroll: true});
  }
  const undoParent = undoField ? draftUpdate : importDraftActions;
  if (undoImportDiscard.parentElement !== undoParent) {
    undoParent.append(undoImportDiscard);
    if (focus === undoImportDiscard) undoImportDiscard.focus({preventScroll: true});
  }
  if (erasedField) discardImportDraft.setAttribute("aria-describedby", draftUpdateStatus.id);
  else discardImportDraft.removeAttribute("aria-describedby");
  if (undoField) undoImportDiscard.setAttribute("aria-describedby", draftUpdateStatus.id);
  else undoImportDiscard.removeAttribute("aria-describedby");
  const updateMessage = erasedField ? savedTextDraftError || "The saved copy is still in this browser."
    : undoField ? "Draft discarded."
    : showInlineSave ? savedTextDraftError || "This copy is unsaved."
    : hideLoad ? "" : keepsLocalEdits ? "Loading keeps your edits."
    : missingBody && sourceDrafts.text && !textIsUnchanged ? "A newer draft includes chapter text."
    : savedTextDraft ? "A newer draft was saved in another tab." : "A draft was saved in another tab.";
  if (draftUpdateStatus.textContent !== updateMessage) draftUpdateStatus.textContent = updateMessage;
  if (!hideLoad && focus === saveTextDraft) loadLatestTextDraft.focus({preventScroll: true});
  saveTextDraft.hidden = !showDraftActions || !!newerDraftAvailable;
  if ((hideLoad && focus === loadLatestTextDraft) || (hideReview && focus === reviewTextDraft)
      || (hideReplace && focus === replaceTextDraft)) {
    const target = !hideLoad ? loadLatestTextDraft : saveTextDraft.hidden ? chapterText : saveTextDraft;
    target.focus({preventScroll: true});
    if (focus === replaceTextDraft) requestAnimationFrame(() => {
      if (document.activeElement !== target) return;
      const first = draftUpdate.contains(target) ? draftUpdate : target;
      const last = first === saveTextDraft && !saveTextDraftStatus.hidden ? saveTextDraftStatus : first;
      revealImportRange(first, last);
    });
  }
  loadLatestTextDraft.setAttribute("aria-disabled", String(importPending || textDraftBusy));
  reviewTextDraft.hidden = hideReview;
  draftReplaceConfirmation.hidden = hideReplace;
  replaceTextDraft.setAttribute("aria-disabled", String(importPending || textDraftBusy));
  showSavedTextDraftStatus(erasedField || showInlineSave ? "" : savedTextDraftError || (newerDraftAvailable ? "" : textIsSaved ? "Draft saved in this browser."
    : conflictingDraft ? "Another tab saved a different draft. Your edits are still here."
    : savedTextDraft && hasDraft("text") ? "Draft changes are unsaved." : ""));
  if (showUpdate) revealDraftUpdate();
  discardImportDraft.hidden = !hasDraft(draft.source);
  discardImportDraft.disabled = importPending || (draft.source === "text" && textDraftBusy);
  undoImportDiscard.hidden = !showUndo;
  undoImportDiscard.disabled = importPending;
  for (const action of retainedDraftActions) {
    const name = action.dataset.importDraft;
    action.hidden = name === draft.source || (!hasDraft(name) && !discardedImports.has(name));
  }
  retainedImportDrafts.hidden = [...retainedDraftActions].every(action => action.hidden);
  const textNeedsProtection = !textIsSaved && (!textIsUnchanged || savedTextDraftWasCleared);
  if (textDraftBusy || Object.keys(sourceDrafts).some(name => hasDraft(name) && (name !== "text" || textNeedsProtection))) {
    window.addEventListener("beforeunload", warnUnsavedImport);
  } else window.removeEventListener("beforeunload", warnUnsavedImport);
}
function syncImportSubmitLabel() {
  clearTimeout(retryLabelTimer);
  const draft = currentImportDraft();
  const filename = draft.file?.name || "No file selected";
  if (chapterFileName.textContent !== filename) chapterFileName.textContent = filename;
  syncImportDraftWarning(draft);
  const epubNotes = draft.source === "upload" && (!draft.file || draft.file.name.toLowerCase().endsWith(".epub"));
  const notes = epubNotes ? "Skip author notes and footnotes" : "Skip author notes";
  const hint = epubNotes ? "Skips marked EPUB notes and paragraphs labelled “A/N:” or “Author’s Note:”."
    : "Skips paragraphs marked “A/N:” or “Author’s Note:”.";
  if (notesLabel.textContent !== notes) notesLabel.textContent = notes;
  if (notesHint.textContent !== hint) notesHint.textContent = hint;
  const request = unsettledImports.size ? describeImport(draft) : null;
  const match = request && matchImport(request);
  submit.textContent = match ? "Retry import" : draft.selection ? "Import selected chapter" : "Import chapter";
  if (request && !match && [...unsettledImports.values()].some(entry => !entry.path && entry.fingerprint)) {
    const revision = importDraftRevision;
    retryLabelTimer = setTimeout(async () => {
      const fingerprint = await importFingerprint(request);
      if (revision === importDraftRevision && matchImport(request, fingerprint)) submit.textContent = "Retry import";
    }, 120);
  }
}
function markImportDraftChanged({keepUndo = false} = {}) {
  if (!keepUndo && discardedImports.delete(importSource)) {
    if (importStatus.textContent === "Draft discarded.") importStatus.textContent = "";
  }
  importDraftRevision += 1;
  sourceEdits[importSource] += 1;
}
form.addEventListener("input", event => {
  if (event.target === source) return;
  if (event.target === chapterSelect) importStatus.textContent = "";
  const changedNotes = event.target === excludeNotes;
  const discardedDraft = discardedImports.get(importSource);
  if (changedNotes && discardedDraft) discardedDraft.exclude_notes = excludeNotes.checked;
  markImportDraftChanged({keepUndo: changedNotes});
  syncImportSubmitLabel();
});
function revealImportAction() {
  requestAnimationFrame(() => {
    if (document.activeElement !== submit) return;
    syncQuickPlayer();
    revealImportRange(submit, submit);
  });
}
submit.addEventListener("focus", () => {
  if (submit.matches(":focus-visible")) revealImportAction();
});
form.addEventListener("focusin", ({target}) => {
  if (target !== importTitle && target !== chapterText) return;
  if (loadLatestTextDraft.hidden && saveTextDraft.parentElement !== draftUpdate) return;
  if (showDraftActionAtTitle !== (target === importTitle)) syncImportSubmitLabel();
});
discardImportDraft.addEventListener("click", async () => {
  markImportDraftChanged();
  const discardedSource = importSource;
  const erasedField = discardedSource === "text" ? erasedSavedTextDraftField(textDraftForStorage()) : null;
  const snapshot = {
    ...currentImportDraft(), title: importTitle.value, url: chapterUrl.value,
    epubOptions: [...chapterSelect.options].map(option => option.cloneNode(true)),
    erasedField,
  };
  if (erasedField === importTitle) snapshot.title = savedTextDraft.title;
  if (erasedField === chapterText) snapshot.text = savedTextDraft.text;
  const revision = importDraftRevision;
  if (!await clearSubmittedDraft(discardedSource)) return;
  discardedImports.set(discardedSource, snapshot);
  syncImportSubmitLabel();
  if (revision !== importDraftRevision) return;
  setChapterTextError();
  setChapterFileError();
  fallback.hidden = true;
  importStatus.textContent = erasedField ? "" : "Draft discarded.";
  undoImportDiscard.focus({preventScroll: !!erasedField});
  if (erasedField) revealDraftUpdate();
});
undoImportDiscard.addEventListener("click", () => {
  const draft = discardedImports.get(importSource);
  if (!draft || importPending) return;
  markImportDraftChanged();
  importTitle.value = draft.title;
  excludeNotes.checked = draft.exclude_notes;
  let restoredFile = true;
  if (draft.source === "text") chapterText.value = draft.text;
  if (draft.source === "url") chapterUrl.value = draft.url;
  if (draft.source === "upload" && draft.file) {
    try {
      const files = new DataTransfer();
      files.items.add(draft.file);
      fileInput.files = files.files;
      restoredFile = fileInput.files.length === 1;
    } catch { restoredFile = false; }
    if (restoredFile && draft.selection) {
      epubUpload = {...draft.selection, file: fileInput.files[0]};
      chapterSelect.replaceChildren(...draft.epubOptions);
      chapterSelect.value = draft.chapterId;
      showEpubFields(true);
    }
  }
  syncImportSubmitLabel();
  importStatus.textContent = restoredFile ? "Draft restored." : "Title and settings restored. Choose the file again.";
  (draft.erasedField || importSourceFields[importSource]).focus();
});
for (const action of retainedDraftActions) {
  action.addEventListener("click", () => {
    const name = action.dataset.importDraft;
    chooseSource(name);
    if (!undoImportDiscard.hidden) undoImportDiscard.focus();
    else if (name === "upload" && epubUpload?.file === fileInput.files[0]) chapterSelect.focus();
    else importSourceFields[name].focus();
  });
}
chapterText.addEventListener("input", () => setChapterTextError());
chapterUrl.addEventListener("input", () => {
  if (!fallback.hidden && importSource === "url") {
    fallback.hidden = true;
    importStatus.textContent = "";
  }
});
source.addEventListener("change", () => chooseSource(source.value));
function showEpubFields(show) {
  epubFields.hidden = !show;
  pdfHint.hidden = show;
  fileInput.setAttribute("aria-describedby", show ? "chapter-file-error chapter-file-name file-limit" : "chapter-file-error chapter-file-name file-limit pdf-hint");
}
function resetEpubUpload() {
  if (chapterImportNotice.matches(epubUpload?.open)) chapterImportNotice.clear();
  uploadSelectionRevision += 1;
  epubUpload = null;
  showEpubFields(false);
  chapterSelect.replaceChildren();
}
fileInput.addEventListener("change", () => {
  markImportDraftChanged();
  resetEpubUpload();
  setChapterFileError();
  syncImportSubmitLabel();
  fallback.hidden = true;
  importStatus.textContent = "";
});
fallbackPaste.addEventListener("click", () => {
  chooseSource("text", true);
  document.getElementById("chapter-text").focus();
});
fallbackUpload.addEventListener("click", () => {
  chooseSource("upload", true);
  fileInput.focus();
});

async function importRequest(path, init, {reportConnectionLoss = true, allowNonJsonError = false} = {}) {
  if (!navigator.onLine) {
    throw Object.assign(new Error("Offline. This action needs the server and has not been queued for retry."), {code: "offline"});
  }
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 30000);
  let response, data;
  try {
    response = await fetch(path, {...init, cache: "no-store", signal: controller.signal});
    if (!response.ok && allowNonJsonError) data = await response.json().catch(() => null);
    else data = response.status === 204 ? null : await response.json();
  } catch {
    if (reportConnectionLoss) connectionState(false);
    throw Object.assign(new Error("Could not reach ChapterCast. Check the connection and try again."), {code: "connection_lost"});
  } finally {
    clearTimeout(timeout);
  }
  if (!response.ok) {
    if (response.status === 503 && !data?.code && reportConnectionLoss) {
      connectionState(false);
      throw Object.assign(new Error("Could not reach ChapterCast. Check the connection and try again."), {code: "connection_lost"});
    }
    const error = new Error(data?.message || "Request failed.");
    error.code = data?.code;
    error.status = response.status;
    throw error;
  }
  connectionState(true);
  return data;
}

function currentImportDraft() {
  const file = fileInput.files[0];
  return {
    source: importSource, title: importTitle.value.trim() || null,
    exclude_notes: excludeNotes.checked,
    text: chapterText.value, url: chapterUrl.value.trim(), file,
    selection: source.value === "upload" && epubUpload?.file === file ? epubUpload : null,
    chapterId: chapterSelect.value,
  };
}
function describeImport(draft) {
  const {title, exclude_notes} = draft;
  const json = (path, data) => ({path: `/api/import/${path}`, init: {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(data),
  }});
  if (draft.source === "text") return json("text", {title, exclude_notes, text: draft.text});
  if (draft.source === "url") return json("url", {title, exclude_notes, url: draft.url});
  if (draft.selection) return json("epub", {title, exclude_notes, upload_id: draft.selection.id, chapter_id: draft.chapterId});
  if (!draft.file) return null;
  const metadata = JSON.stringify({filename: draft.file.name, title, exclude_notes});
  return {path: "/api/import/upload", upload: {file: draft.file, metadata}, init: {
    method: "POST", headers: {"Content-Type": "application/vnd.chaptercast.upload"},
    body: new Blob([metadata, "\n", draft.file]),
  }};
}
async function clearSubmittedDraft(submittedSource) {
  if (submittedSource === "text" && savedTextDraft) {
    const baseline = savedTextDraft;
    const revision = sourceEdits.text;
    textDraftBusy = true;
    syncImportSubmitLabel();
    try {
      const cleared = await withSavedTextDraftLock(() => {
        if (revision !== sourceEdits.text) return false;
        if (sameTextDraft(baseline, readSavedTextDraft())) localStorage.removeItem(savedTextDraftKey);
        latestSavedTextDraft = readSavedTextDraft();
        savedTextDraft = null;
        savedTextDraftWasCleared = false;
        replacementTextDraft = null;
        savedTextDraftError = "";
        return true;
      });
      if (!cleared || revision !== sourceEdits.text) return false;
    } catch {
      savedTextDraftError = "This browser could not remove its saved draft.";
      return false;
    } finally {
      textDraftBusy = false;
      syncImportSubmitLabel();
    }
  }
  delete sourceSettings[submittedSource];
  if (submittedSource === importSource) {
    importTitle.value = "";
    excludeNotes.checked = false;
  }
  if (submittedSource === "text") chapterText.value = "";
  if (submittedSource === "url") chapterUrl.value = "";
  if (submittedSource === "upload") {
    fileInput.value = "";
    resetEpubUpload();
  }
  syncImportSubmitLabel();
  return true;
}
function importHex(bytes) {
  return [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("");
}
async function importFingerprint({path, init}) {
  if (!crypto.subtle) return null;
  try {
    const encode = new TextEncoder();
    const body = typeof init.body === "string" ? encode.encode(init.body) : await init.body.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-256", body);
    return importHex(new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(`${path}\n${importHex(new Uint8Array(digest))}`))));
  } catch { return null; }
}
function matchImport({path, init, upload}, fingerprint) {
  return [...unsettledImports.values()].find(draft => {
    const sameUpload = upload && draft.upload?.file === upload.file && draft.upload.metadata === upload.metadata;
    return (draft.path === path && (draft.body === init.body || sameUpload)) || (fingerprint && draft.fingerprint === fingerprint);
  });
}
async function saveChapterImport(request) {
  const {path, init, upload} = request;
  const fingerprint = await importFingerprint(request);
  const prior = matchImport(request, fingerprint);
  const key = prior?.key || importHex(crypto.getRandomValues(new Uint8Array(16)));
  // Store the opaque receipt and its request fingerprint before sending. Draft content stays in the editor.
  unsettledImports.set(key, {path, body: init.body, upload, key, fingerprint, dismissed: prior?.dismissed});
  storeImportJournal();
  try {
    const result = await importRequest(path, {...init, headers: {...init.headers, "Idempotency-Key": key,
      "X-ChapterCast-Import-For-Narration": "1"}});
    forgetImport(key);
    return result;
  } catch (error) {
    if (["import_request_changed", "import_removed", "ffn_blocked", "ao3_blocked", "ao3_unavailable", "missing_upload"].includes(error.code)
        || (!prior && (error.code === "offline" || error.status >= 400 && error.status < 500))) {
      forgetImport(key);
    }
    throw error;
  }
}

const notionForm = document.getElementById("notion-form");
const notionEntry = document.getElementById("notion-entry");
const notionComposer = document.getElementById("notion-composer");
const notionDisclosure = document.getElementById("notion-disclosure");
const firstUseImport = document.getElementById("import-first-use");
const notionUrl = document.getElementById("notion-url");
const notionSubmit = document.getElementById("notion-submit");
const notionStatus = document.getElementById("notion-status");
const notionAccessCopy = document.getElementById("notion-access-copy");
const notionSetup = document.getElementById("notion-setup");
const narrationUnavailable = "Narration is unavailable on the ChapterCast server. No narration was submitted.";
const notionResult = document.getElementById("notion-result");
const notionTitle = document.getElementById("notion-title");
const notionLabel = document.getElementById("notion-progress-label");
const notionProgress = document.getElementById("notion-progress");
const notionPlay = document.getElementById("notion-play");
const notionRetry = document.getElementById("notion-retry");
let notionSelection = null;
let libraryHasChapters;
let keepFirstUse = false;

// Only the authorised Tailscale owner sees the browser sign-in action.
{
  const connect = document.getElementById("notion-connect");
  const picker = document.getElementById("page-picker");
  let check = 0;
  async function updateConnection() {
    const attempt = ++check;
    try {
      const response = await fetch("/api/import/notion/status", {cache: "no-store", redirect: "error"});
      if (!response.ok) return;
      const state = await response.json();
      if (attempt !== check) return;
      const oauth = state.oauth === true;
      const waiting = oauth && !state.configured;
      const moveFocus = waiting && (notionForm.contains(document.activeElement) || picker.contains(document.activeElement));
      connect.hidden = !oauth;
      connect.textContent = state.configured ? "Manage Notion connection" : "Connect to Notion";
      connect.classList.toggle("connected", Boolean(state.configured));
      document.getElementById("notion-access-hint").hidden = oauth;
      notionForm.hidden = waiting;
      picker.hidden = waiting;
      if (waiting) {
        picker.open = false;
        document.getElementById("page-query").value = "";
        document.getElementById("page-query").dispatchEvent(new Event("input"));
      }
      if (moveFocus) connect.focus();
    } catch {
      // Preserve the last known state during a network interruption.
    }
  }
  window.addEventListener("pageshow", updateConnection);
  notionDisclosure.addEventListener("click", () => {
    if (!notionComposer.hidden) {
      if (notionForm.hidden) connect.focus();
      updateConnection();
    }
  });
  window.addEventListener("focus", () => { if (!notionComposer.hidden) updateConnection(); });
}

function setNotionExpanded(expanded) {
  notionDisclosure.setAttribute("aria-expanded", String(expanded));
  syncNotionDisclosure();
  if (expanded) notionImportNotice.clear();
}
function syncNotionDisclosure() {
  const expanded = notionDisclosure.getAttribute("aria-expanded") === "true";
  // Keep the onboarding layout until the composer closes, even if it creates the first chapter.
  keepFirstUse = expanded && (keepFirstUse || libraryHasChapters === false);
  const firstUse = !libraryHasChapters || keepFirstUse;
  if (!firstUse && document.activeElement === firstUseImport) notionDisclosure.focus({preventScroll: true});
  firstUseImport.hidden = !firstUse;
  notionComposer.hidden = !expanded;
  notionEntry.toggleAttribute("data-first-use", firstUse);
  syncActivityBanner();
}
notionDisclosure.addEventListener("click", () => {
  const expanded = notionDisclosure.getAttribute("aria-expanded") !== "true";
  setNotionExpanded(expanded);
  if (expanded) notionUrl.focus();
});
function openImportDestination(fragment) {
  if (fragment === "#notion-url") {
    showView("library");
    setNotionExpanded(true);
    notionUrl.focus();
    return;
  }
  const name = {"#chapter-file": "upload", "#chapter-url": "url"}[fragment];
  if (!name && fragment !== "#import-heading") return;
  showView("generate");
  if (name) {
    if (name !== importSource) chooseSource(name);
    importSourceFields[name].focus();
  }
}
for (const id of ["import-upload", "import-fanfiction", "import-notion"]) {
  const link = document.getElementById(id);
  link.addEventListener("click", event => {
    if (event.button || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    openImportDestination(link.hash);
  });
}
notionComposer.addEventListener("focusin", () => notionDisclosure.setAttribute("aria-expanded", "true"));

function clearNotionResult() {
  if (notionResult.contains(document.activeElement)) notionUrl.focus();
  notionSelection = null;
  notionResult.hidden = true;
  notionComposer.removeAttribute("data-recording-selected");
}

function renderNotionJob(job) {
  notionSelection.job = job;
  const active = job.status === "queued" || job.status === "running";
  const ready = job.status === "completed" && job.outputs.length > 0;
  const retiringFocus = (!ready && document.activeElement === notionPlay)
    || ((active || ready) && document.activeElement === notionRetry);
  let label = "Audio unavailable";
  if (job.status === "queued") label = "Queued for narration";
  if (job.status === "running") label = job.progress === 1 ? "Finalising audio" : `Creating audio · ${Math.floor(job.progress * 100)}%`;
  if (job.status === "cancelled") label = "Narration cancelled";
  notionProgress.hidden = !active;
  notionProgress.value = job.progress;
  notionPlay.hidden = !ready;
  notionRetry.hidden = active || ready;
  if (ready) updateNotionPlayback();
  else {
    notionComposer.removeAttribute("data-recording-selected");
    if (notionLabel.textContent !== label) notionLabel.textContent = label;
  }
  if (retiringFocus) notionTitle.focus();
}
notionPlay.addEventListener("click", () => {
  if (notionPlay.hasAttribute("data-local-player-action")) openFullPlayer(notionPlay);
  else playFromLibrary(notionSelection.chapter, notionSelection.job);
});
notionRetry.addEventListener("click", () => createNotionAudio(notionSelection.link));
notionUrl.addEventListener("input", () => {
  notionUrl.removeAttribute("aria-invalid");
  notionAccessCopy.hidden = false;
  if (!notionPending) notionStatus.textContent = "";
});
notionForm.addEventListener("submit", event => {
  event.preventDefault();
  createNotionAudio(notionUrl.value.trim());
});
async function createNotionAudio(link) {
  if (notionSubmit.disabled || notionPending) return;
  const originControl = document.activeElement;
  const initialField = notionUrl.value.trim();
  notionImportNotice.clear();
  notionPending = true;
  syncNotionActions();
  notionSetup.hidden = true;
  notionAccessCopy.hidden = false;
  notionStatus.textContent = "Reading your Notion page…";
  try {
    const result = await importRequest("/api/import/notion", {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({url: link, ...narrationPreferences}),
    });
    notionSelection = {...result, link};
    if (notionUrl.value.trim() === link) {
      notionUrl.value = "";
    }
    notionStatus.textContent = "";
    notionTitle.textContent = notionSelection.chapter.title;
    notionResult.hidden = false;
    renderNotionJob(notionSelection.job);
    refreshLibrary(true);
  } catch (error) {
    const displayedLink = notionUrl.value.trim();
    const matchingLink = displayedLink === link;
    const showRecovery = matchingLink || (!initialField && !displayedLink);
    const needsSetup = error.code === "backend_unavailable";
    notionSetup.hidden = !needsSetup;
    notionAccessCopy.hidden = showRecovery;
    if (needsSetup) notionStatus.textContent = narrationUnavailable;
    else notionStatus.textContent = showRecovery ? error.message : "The previous Notion request failed.";
    if (matchingLink && error.code === "invalid_notion_link") notionUrl.setAttribute("aria-invalid", "true");
    if (notionComposer.hidden || document.getElementById("view-library").hidden) {
      notionImportNotice.show("Notion needs attention.", notionStatus.textContent,
        needsSetup ? "Set up narration" : "Review Notion link", () => {
        showView("library");
        setNotionExpanded(true);
        (needsSetup ? notionSetup : notionUrl).focus();
        if (needsSetup) openNarrationSetup(notionSetup);
      }, {attention: true});
    } else if (matchingLink && (document.activeElement === notionSubmit || document.activeElement === notionRetry
      || (document.activeElement === document.body && notionComposer.contains(originControl)))) {
      notionUrl.focus();
    }
  } finally {
    notionPending = false;
    syncNotionActions();
  }
}

form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (submit.disabled || importPending || (importSource === "text" && textDraftBusy)) return;
  chapterImportNotice.clear();
  fallback.hidden = true;
  const draft = currentImportDraft();
  const {source: submittedSource, text: submittedText, file: submittedFile, title} = draft;
  if (submittedSource === "text" && !submittedText.trim()) {
    importStatus.textContent = "";
    setChapterTextError("Paste chapter text before importing.");
    focusImportFeedback(chapterText);
    return;
  }
  setChapterTextError();
  if (submittedSource === "upload" && !draft.selection) {
    const txt = submittedFile?.name.toLowerCase().endsWith(".txt");
    const limit = txt ? 1 : 10;
    const message = !submittedFile ? "Choose a PDF, TXT or EPUB file."
      : submittedFile.size > limit * 1024 * 1024 ? `Choose a file no larger than ${limit} MiB.` : "";
    setChapterFileError(message);
    if (message) {
      importStatus.textContent = "";
      focusImportFeedback(fileInput);
      return;
    }
  }
  const submitFocus = document.activeElement;
  const submittedRevision = importDraftRevision;
  const submittedSourceEdits = sourceEdits[submittedSource];
  const submittedView = viewRevision;
  const submittedUpload = uploadSelectionRevision;
  const canHandoff = () => !importView.hidden && submittedView === viewRevision && submittedRevision === importDraftRevision
    && [document.body, submit, submitFocus].includes(document.activeElement);
  importPending = true;
  saveTextDraft.setAttribute("aria-disabled", "true");
  discardImportDraft.disabled = true;
  undoImportDiscard.disabled = true;
  submit.setAttribute("aria-disabled", "true");
  importStatus.textContent = "Importing…";
  try {
    const result = await saveChapterImport(describeImport(draft));
    if (result.status === "select_chapter") {
      if (submittedUpload !== uploadSelectionRevision || fileInput.files[0] !== submittedFile) return;
      chapterSelect.replaceChildren(...result.chapters.map((chapter) => {
        const option = document.createElement("option");
        option.value = chapter.id;
        option.textContent = chapter.title;
        return option;
      }));
      showEpubFields(true);
      const selectChapter = () => {
        showView("generate");
        if (importSource !== "upload") chooseSource("upload");
        importStatus.textContent = "EPUB uploaded. Choose a chapter, then import it.";
        chapterSelect.focus();
      };
      epubUpload = {id: result.upload_id, file: submittedFile, open: selectChapter};
      if (importSource === "upload") importStatus.textContent = "EPUB uploaded. Choose a chapter, then import it.";
      if (canHandoff()) selectChapter();
      else chapterImportNotice.show("EPUB uploaded.", submittedFile.name, "Choose chapter", selectChapter);
      return;
    }
    if (submittedSourceEdits === sourceEdits[submittedSource]) await clearSubmittedDraft(submittedSource);
    importStatus.textContent = "";
    if (canHandoff()) {
      await openImportedChapter(result);
    } else {
      chapterImportNotice.show("Chapter imported.", result.title, "Open chapter", () => openImportedChapter(result));
      refreshLibrary(true);
    }
  } catch (error) {
    const unconfirmed = error.code === "connection_lost";
    const message = unconfirmed ? importUnconfirmed + importRetryInstruction()
      : error.message || "Could not reach the server. Try again.";
    const sameDraft = submittedRevision === importDraftRevision;
    if (error.code === "missing_upload" && draft.selection && epubUpload === draft.selection) resetEpubUpload();
    const textError = submittedSource === "text"
      && ["empty_text", "invalid_text", "too_large", "narration_too_large"].includes(error.code);
    const urlFallback = ["ffn_blocked", "ao3_blocked", "ao3_unavailable"].includes(error.code);
    const pasteAvailable = ["unreadable_pdf", "pdf_no_text", "pdf_needs_ocr", "pdf_unavailable", "pdf_timeout"].includes(error.code);
    fallback.hidden = !sameDraft || (!urlFallback && !pasteAvailable);
    fallbackUpload.hidden = !urlFallback;
    const target = sameDraft && textError ? chapterText : fallback.hidden ? importFeedback : fallbackPaste;
    if (!sameDraft || target === chapterText) importStatus.textContent = "";
    else if (unconfirmed) {
      importRetryAdvice.textContent = importRetryInstruction();
      importStatus.replaceChildren(importUnconfirmed, importRetryAdvice);
    } else importStatus.textContent = message;
    if (target === chapterText) setChapterTextError(message);
    if (!serverAvailable && sameDraft && !importView.hidden && submittedView === viewRevision
        && [retryConnection, importReconnect].includes(document.activeElement)) return;
    if (canHandoff()) {
      focusImportFeedback(target);
    } else {
      const sourceLabel = {text: "Pasted text", url: "Fanfiction link", upload: submittedFile?.name || "File upload"};
      chapterImportNotice.show("Import needs attention.", title || sourceLabel[submittedSource], "Review import", () => {
        if (submittedRevision !== importDraftRevision) {
          importStatus.textContent = `Previous import: ${message}`;
          reviewImport(importFeedback);
        } else {
          reviewImport(target);
        }
      }, {attention: true});
    }
  } finally {
    importPending = false;
    submit.removeAttribute("aria-disabled");
    syncImportSubmitLabel();
  }
});

const generationStatus = document.getElementById("generation-status");
const quotaRecovery = document.getElementById("quota-recovery");
const quotaRecoveryTitle = document.getElementById("quota-recovery-title");
let quotaRecoveryChapter = null;
document.getElementById("quota-recovery-open").addEventListener("click", async () => {
  const chapter = quotaRecoveryChapter;
  if (!chapter) return;
  if (await openLibraryChapter(chapter, {showNarration: true}) === false) openLibrarySearch(chapter.title);
});
const activitySetup = document.getElementById("activity-setup");
const workerStatus = document.getElementById("worker-status");
let activitySetupNeeded = false;
function syncActivitySetup() {
  activitySetup.hidden = !activitySetupNeeded && !workerStatus.hasAttribute("data-unavailable");
}
const narrationAnnouncement = document.getElementById("narration-announcement");
const playReusedRecording = document.getElementById("reuse-recording-play");
let reusedRecording = null;
let generationFeedbackRevision = 0;
function clearReusedRecording() {
  reusedRecording = null;
  playReusedRecording.hidden = true;
}
playReusedRecording.addEventListener("click", () => {
  if (reusedRecording && serverAvailable) playFromLibrary(reusedRecording.chapter, reusedRecording.job);
});
const previewSubmit = document.getElementById("preview-submit");
const voiceCancel = document.getElementById("voice-cancel");
const previewAudio = document.getElementById("voice-preview");
const previewStatus = document.getElementById("preview-status");
const previewRetry = document.getElementById("preview-retry");
const previewSetup = document.getElementById("preview-setup");
const narrationSetupDialog = document.getElementById("narration-setup-dialog");
const setupReason = document.getElementById("setup-reason");
const setupHardware = document.getElementById("setup-hardware");
const setupModels = document.getElementById("setup-models");
const setupAccess = document.getElementById("setup-access");
const setupStatus = document.getElementById("setup-status");
const setupProgress = document.getElementById("setup-progress");
const setupInstall = document.getElementById("setup-install");
const setupClose = document.getElementById("setup-close");
let setupSnapshot, setupChoice, setupOpener, setupTimer, setupRequested;
let setupBusy = false;
let setupRevision = 0;
const setupRunning = () => ["runtime", "download", "verify"].includes(setupSnapshot?.setup.phase);
const modelBytes = bytes => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GiB` : `${Math.ceil(bytes / 1024 ** 2)} MiB`;

function setSetupStatus(message) {
  if (setupStatus.textContent !== message) setupStatus.textContent = message;
}
function openNarrationSetup(trigger) {
  if (narrationSetupDialog.open) return;
  setupOpener = trigger;
  narrationSetupDialog.showModal();
  if (!setupSnapshot) setSetupStatus("Reading this computer’s specs…");
  loadNarrationSetup();
}
for (const trigger of document.querySelectorAll("[data-narration-setup]")) {
  trigger.addEventListener("click", () => openNarrationSetup(trigger));
}
narrationSetupDialog.addEventListener("close", () => {
  clearTimeout(setupTimer);
  setupRevision += 1;
  if (!setupOpener?.getClientRects().length) {
    const destination = !document.getElementById("view-activity").hidden ? "queue-heading" : "library-voice";
    document.getElementById(destination).focus({preventScroll: true});
  }
});

function renderNarrationSetup(data) {
  setupSnapshot = data;
  const {hardware, models, recommended, reason, can_install: canInstall, setup} = data;
  const running = setupRunning();
  if (running) setupChoice = setup.model;
  setupChoice ||= recommended || models.find(model => model.installed)?.id || null;
  if (setupRequested && setup.phase === "ready" && setup.model === setupRequested) {
    setupRequested = null;
    useSetupModel(models.find(model => model.id === setup.model));
  }
  setupReason.textContent = reason;
  const specs = [
    ["CPU", `${hardware.cpu} · ${hardware.logical_cpus} logical CPUs`],
    ["Memory", hardware.ram_bytes ? modelBytes(hardware.ram_bytes) : "Unavailable"],
    ["Disk free", modelBytes(hardware.free_bytes)],
  ];
  for (const gpu of hardware.gpus) specs.push(["GPU", `${gpu.name}${gpu.memory_mib ? ` · ${modelBytes(gpu.memory_mib * 1024 ** 2)}` : ""}`]);
  setupHardware.replaceChildren(...specs.flatMap(([term, detail]) => [element("dt", term), element("dd", detail)]));
  setupHardware.hidden = false;
  const choices = JSON.stringify(models.map(({id,label,description,bytes,space_bytes,installed,reinstall,blocker}) =>
    [id,label,description,bytes,space_bytes,installed,reinstall,blocker,id === recommended]));
  if (choices !== setupModels.dataset.choices) {
    setupModels.dataset.choices = choices;
    const oldChoice = setupModels.contains(document.activeElement) ? document.activeElement.value : null;
    setupModels.replaceChildren(element("legend", "Local model"), ...models.map(model => {
      const label = element("label", "", "setup-choice");
      const radio = element("input");
      radio.type = "radio";
      radio.name = "narration-model";
      radio.value = model.id;
      const words = element("span");
      const title = element("strong", model.label);
      if (model.id === recommended) title.append(" ", element("small", "Recommended", "setup-recommendation"));
      const detail = model.installed ? "Installed" : `${modelBytes(model.bytes)} model · ${modelBytes(model.space_bytes)} free space needed`;
      words.append(title, element("small", model.description), element("small", detail));
      if (model.reinstall) words.append(element("small", "Reinstall for this computer’s Python runtime."));
      if (model.blocker && !model.installed) words.append(element("small", model.blocker));
      label.append(radio, words);
      return label;
    }));
    if (oldChoice) [...setupModels.querySelectorAll("input")].find(input => input.value === oldChoice)?.focus();
  }
  setupModels.hidden = false;
  for (const input of setupModels.querySelectorAll("input")) {
    const model = models.find(item => item.id === input.value);
    input.checked = setupChoice === input.value;
    input.disabled = setupBusy || running || (!model.installed && !!model.blocker);
  }
  const selected = models.find(item => item.id === setupChoice);
  setupAccess.hidden = canInstall;
  if (!canInstall) setupAccess.textContent = "Open ChapterCast on the server computer to install a model.";
  setupInstall.hidden = !selected;
  setupInstall.disabled = setupBusy || running || !selected || (!selected.installed && (!canInstall || !!selected.blocker));
  const verb = selected?.installed ? "Use" : selected?.reinstall ? "Reinstall" : "Install";
  setupInstall.textContent = running ? "Installing…" : selected ? `${verb} ${selected.label}` : "Install model";
  setupProgress.hidden = !running;
  let message = setup.message;
  if (setup.phase === "download") {
    const total = models.find(item => item.id === setup.model)?.bytes || 1;
    setupProgress.max = total;
    setupProgress.value = setup.bytes;
    message = `${message} ${modelBytes(setup.bytes)} of ${modelBytes(total)}`;
  } else setupProgress.removeAttribute("value");
  setSetupStatus(message || "");
}
function useSetupModel(model) {
  if (!model) return;
  const voice = model.voices.includes(narrationPreferences.voice) ? narrationPreferences.voice : model.voices[0];
  const settings = {...narrationPreferences, voice};
  applyNarrationPreferences(settings);
  writeStorage(narrationStorageKey, settings, "");
  resetVoicePreview();
  voiceSetting.value = voice;
  refreshLibrary(true);
}
async function loadNarrationSetup() {
  clearTimeout(setupTimer);
  const revision = ++setupRevision;
  try {
    const data = await importRequest("/api/narration/setup", {}, {reportConnectionLoss: false});
    if (revision === setupRevision && narrationSetupDialog.open) renderNarrationSetup(data);
  } catch (error) {
    if (revision === setupRevision && narrationSetupDialog.open) setSetupStatus(error.message);
  } finally {
    if (revision === setupRevision && narrationSetupDialog.open && setupRunning()) {
      setupTimer = setTimeout(loadNarrationSetup, 900);
    }
  }
}
setupModels.addEventListener("change", event => {
  if (event.target.name !== "narration-model") return;
  setupChoice = event.target.value;
  renderNarrationSetup(setupSnapshot);
});
setupInstall.addEventListener("click", async () => {
  const model = setupSnapshot?.models.find(item => item.id === setupChoice);
  if (!model || setupBusy || setupRunning()) return;
  if (model.installed) {
    useSetupModel(model);
    setSetupStatus(`${model.label} is selected for new narration.`);
    return;
  }
  setupBusy = true;
  setupRequested = model.id;
  setupRevision += 1;
  clearTimeout(setupTimer);
  setupInstall.disabled = true;
  setSetupStatus("Starting narration setup…");
  try {
    const data = await importRequest("/api/narration/setup", {
      method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({model: model.id}),
    }, {reportConnectionLoss: false});
    setupBusy = false;
    renderNarrationSetup(data);
    if (narrationSetupDialog.open) {
      setupClose.focus({preventScroll: true});
      loadNarrationSetup();
    }
  } catch (error) {
    setupBusy = false;
    renderNarrationSetup(setupSnapshot);
    setSetupStatus(error.message);
  }
});
const libraryList = document.getElementById("library-list");
const importCharacterLimits = document.querySelectorAll("[data-narration-character-limit]");
const continuePanel = document.getElementById("continue-listening");
const continueHeading = document.getElementById("continue-listening-heading");
const continueTitle = document.getElementById("continue-listening-title");
const continueFile = document.getElementById("continue-listening-file");
const continueIdentity = document.getElementById("continue-listening-identity");
const continueTime = document.getElementById("continue-listening-time");
const continueVoice = document.getElementById("continue-listening-voice");
const continuePlay = document.getElementById("continue-listening-play");
const continueTitleMore = document.getElementById("continue-title-more");
const libraryVoice = document.getElementById("library-voice");
let continueRecording = null;
let continueLookup = null;
let readyBeyondPage = null;
continuePlay.addEventListener("click", () => {
  if (continueRecording && !continuePlay.disabled) {
    playFromLibrary(continueRecording.chapter, continueRecording.job);
  }
});
function syncContinueTitleDisclosure() {
  if (continuePanel.hidden || continueTitle.hasAttribute("data-expanded")) return;
  const truncated = continueTitle.scrollHeight > continueTitle.clientHeight + 1
    || (!continueFile.hidden && continueFile.scrollWidth > continueFile.clientWidth + 1);
  if (!truncated && document.activeElement === continueTitleMore) continuePlay.focus({preventScroll: true});
  continueTitleMore.hidden = !truncated;
}
function expandContinueTitle(expanded) {
  continueTitle.toggleAttribute("data-expanded", expanded);
  continueFile.toggleAttribute("data-expanded", expanded);
  continueTitleMore.setAttribute("aria-expanded", String(expanded));
  const name = continueFile.hidden ? "full title" : "full details";
  continueTitleMore.textContent = expanded ? `Hide ${name}` : name[0].toUpperCase() + name.slice(1);
  syncContinueTitleDisclosure();
}
continueTitleMore.addEventListener("click", () => {
  expandContinueTitle(!continueTitle.hasAttribute("data-expanded"));
  continueTitleMore.scrollIntoView({block: "nearest"});
});
const continueTitleLayout = new ResizeObserver(syncContinueTitleDisclosure);
continueTitleLayout.observe(continueTitle);
continueTitleLayout.observe(continueFile);
const libraryStatus = document.getElementById("library-status");
const libraryPageStatus = document.getElementById("library-page-status");
const libraryPagination = document.getElementById("library-pagination");
const librarySearch = document.getElementById("library-search");
const librarySearchToggle = document.getElementById("library-search-toggle");
const libraryQueryInput = document.getElementById("library-query");
const librarySearchClear = document.getElementById("library-search-clear");
const libraryNoResults = document.getElementById("library-no-results");
const librarySearchProblem = document.getElementById("library-search-problem");
const librarySearchError = document.getElementById("library-search-error");
const librarySearchRetry = document.getElementById("library-search-retry");
const queueList = document.getElementById("queue-list");
const activityRefreshProblem = document.getElementById("activity-refresh-problem");
const activityRefreshStatus = document.getElementById("activity-refresh-status");
const activityRefreshRetry = document.getElementById("activity-refresh-retry");
let activityLoaded = false;
let activityRefreshFailed = false;
const refreshButton = document.getElementById("refresh-library");
let libraryOffset = 0;
let libraryQuery = "";
let renderedLibraryQuery = "";
let librarySearchTimer;
let librarySearchPending = false;
let failedLibraryQuery = null;
let libraryBusy = false;
let libraryPending = null;
let libraryRevision = 0;
let libraryPageRequest = null;
let pollTimer;
let activeJob = null;
let completedNarration = null;
let bannerRecording = null;
let bannerActivityJobId = null;
let cleanupPending = false;
let activityNotice = null;
let previewJob = null;
let previewLoaded = null;
let previewReadyStatus = "";
let previewPlaybackFailed = false;
let previewPlaybackRetry = null;
let previewLoadAttempt = 0;
const chapterCards = new Map();
const queueCards = new Map();
const activityFilters = document.getElementById("activity-filters");
const activityQuery = document.getElementById("activity-query");
const activityFilter = document.getElementById("activity-filter");
const activityFilterStatus = document.getElementById("activity-filter-status");
const hideRevealedActivity = document.getElementById("activity-hide-revealed");
let activityFilterRevision = 0;
let activityFollowRevision = null;
function changeActivityFilters() {
  activityFilterRevision += 1;
  applyActivityFilters();
}
activityQuery.addEventListener("input", changeActivityFilters);
activityFilter.addEventListener("change", changeActivityFilters);
hideRevealedActivity.addEventListener("click", () => {
  activityFollowRevision = null;
  activityFilter.focus();
  applyActivityFilters();
});

function revealActivityJob(id, focus) {
  const card = queueCards.get(id);
  if (!card) return false;
  if (focus) {
    card.title.focus({preventScroll: true});
    card.item.scrollIntoView({block: "nearest"});
  }
  return true;
}

function followActivityJob(id, focus) {
  activitySpotlightId = id;
  activityFollowRevision = activityFilterRevision;
  applyActivityFilters();
  return revealActivityJob(id, focus);
}

function activitySearchText(text) {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function narrationSearchId(query) {
  return /^#\d+$/.test(query) ? query.slice(1).replace(/^0+(?=\d)/, "") : null;
}

function matchesActivityQuery(job, query) {
  const id = narrationSearchId(query);
  return id === null ? activitySearchText(job.title).includes(query) : String(job.id) === id;
}
function activityCategory(job) {
  if (["running", "queued"].includes(job.status)) return "active";
  return job.status === "completed" && job.outputs.length ? "ready" : "attempts";
}
function applyActivityFilters() {
  if (!queueCards.size && activityFilters.contains(document.activeElement)) document.getElementById("queue-heading").focus();
  activityFilters.hidden = !queueCards.size;
  const query = activitySearchText(activityQuery.value.trim());
  const filter = activityFilter.value;
  let matches = 0;
  let followed = false;
  for (const card of queueCards.values()) {
    const match = matchesActivityQuery(card.job, query) && (!filter || filter === activityCategory(card.job));
    const following = activityFollowRevision === activityFilterRevision && activitySpotlightId === card.job.id;
    const visible = match || following;
    if (!visible && card.item.contains(document.activeElement)) {
      (filter && !query ? activityFilter : activityQuery).focus();
    }
    card.item.hidden = !visible;
    if (match) matches += 1;
    else if (following) followed = true;
  }
  let summary = !queueCards.size || (!query && !filter) ? "" : matches === 0 ? "No matches in recent activity."
    : `${matches} matching ${matches === 1 ? "entry" : "entries"}.`;
  if (followed) summary = matches ? summary + " Also showing the narration you opened."
    : "Showing the narration you opened. No other entries match these filters.";
  if (activityFilterStatus.textContent !== summary) activityFilterStatus.textContent = summary;
  if (!followed && document.activeElement === hideRevealedActivity) activityFilter.focus({preventScroll: true});
  hideRevealedActivity.hidden = !followed;
}

function narrationProgress(job) {
  const state = job.status === "queued" ? "Queued" : job.progress === 1 ? "Finalising audio"
    : `Creating audio · ${Math.floor(job.progress * 100)}%`;
  return activityRefreshFailed ? `Last update · ${state}` : state;
}
function syncNarrationTitleDisclosure() {
  if (narrationBanner.hidden) return;
  const visibleTitles = narrationTitles.filter(title => title.getClientRects().length);
  const expanded = narrationBanner.hasAttribute("data-titles-expanded");
  const truncated = visibleTitles.some(title => getComputedStyle(title).webkitLineClamp !== "none"
    && title.scrollHeight > title.clientHeight + 1);
  const label = visibleTitles.length > 1 ? "titles" : "title";
  const message = expanded ? `Hide ${label}` : `Full ${label}`;
  if (narrationTitleMore.textContent !== message) narrationTitleMore.textContent = message;
  if (!expanded && !truncated && document.activeElement === narrationTitleMore) {
    (playCompletedNarration.hidden ? showActivity : playCompletedNarration).focus({preventScroll: true});
  }
  narrationTitleMore.hidden = !expanded && !truncated;
}
narrationTitleMore.addEventListener("click", () => {
  const expanded = narrationBanner.toggleAttribute("data-titles-expanded");
  narrationTitleMore.setAttribute("aria-expanded", String(expanded));
  syncNarrationTitleDisclosure();
  narrationTitleMore.scrollIntoView({block: "nearest"});
});
new ResizeObserver(syncNarrationTitleDisclosure).observe(narrationBanner);
function syncActivityBanner() {
  const inNotion = job => !notionComposer.hidden && !notionResult.hidden
    && !document.getElementById("view-library").hidden && notionSelection?.job.id === job?.id;
  const running = inNotion(activeJob) ? null : activeJob;
  const focused = document.activeElement;
  const keepRecording = bannerRecording && (focused === playCompletedNarration || focused === narrationTitleMore);
  const previous = keepRecording ? queueCards.get(bannerRecording.id)?.job : null;
  // Polling must not retarget a focused Play action or its visible title.
  if (keepRecording && !previous?.outputs.length) {
    document.querySelector('[role="tab"][aria-selected="true"]').focus({preventScroll: true});
  }
  const latest = previous?.outputs.length ? previous : completedNarration;
  const ready = inNotion(latest) ? null : latest;
  const job = ready || running;
  const banner = narrationBanner;
  banner.hidden = !job || !document.getElementById("view-activity").hidden;
  bannerRecording = banner.hidden ? null : ready;
  bannerActivityJobId = banner.hidden ? null : (running || job).id;
  if (banner.hidden) {
    banner.removeAttribute("data-titles-expanded");
    narrationTitleMore.setAttribute("aria-expanded", "false");
    return;
  }
  const complete = job.status === "completed";
  const chapter = {id: job.chapter_id, title: job.title};
  const playback = complete ? playbackPresentation(chapter, job) : null;
  // Keep the existing action in place if narration completes while a listener has it focused.
  showActivity.hidden = complete && document.activeElement !== showActivity;
  playCompletedNarration.hidden = !complete;
  if (playback && !playCompletedNarration.hidden) {
    updatePlaybackButton(playCompletedNarration, job.title, playback);
  }
  const state = complete ? playback.status || "Ready to play" : narrationProgress(job);
  banner.toggleAttribute("data-completed", complete);
  const following = document.getElementById("active-narration-following");
  following.hidden = !complete || !running;
  const labels = {
    "active-title": job.title,
    "active-state": state,
    "active-following-title": following.hidden ? "" : running.title,
    "active-following-state": following.hidden ? "" : narrationProgress(running),
  };
  for (const [id, message] of Object.entries(labels)) {
    const label = document.getElementById(id);
    if (label.textContent !== message) label.textContent = message;
  }
  const progress = document.getElementById("active-bar");
  document.getElementById("active-narration-progress").hidden = !running;
  progress.hidden = !running;
  progress.setAttribute("aria-labelledby", following.hidden ? "active-label" : following.id);
  if (running) progress.value = running.progress;
  syncNarrationTitleDisclosure();
}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function action(text, handler) {
  const node = element("button", text);
  node.type = "button";
  node.addEventListener("click", handler);
  return node;
}
function uiIcon(name) {
  const namespace = "http://www.w3.org/2000/svg";
  const icon = document.createElementNS(namespace, "svg");
  const symbol = document.createElementNS(namespace, "use");
  icon.setAttribute("class", "icon");
  icon.setAttribute("aria-hidden", "true");
  symbol.setAttribute("href", `#icon-${name}`);
  icon.append(symbol);
  return icon;
}
const VOICE_NAMES = {bf_emma: "Emma", bf_isabella: "Isabella", bm_george: "George", bm_lewis: "Lewis", piper_northern: "Northern English"};
function narrationSummary({voice, speed}) {
  const name = VOICE_NAMES[voice] || voice;
  return Number.isFinite(speed) ? `${name} · ${speed}×` : name;
}
function jobDescription(job, completedStatus = "Ready to play", {includeVoice = true, superseded = false} = {}) {
  if (!job) return "Imported · Ready to generate";
  const settings = includeVoice && job.voice ? ` · ${narrationSummary(job)} narration` : "";
  if (job.status === "completed" && !job.outputs.length) {
    return `${superseded ? "Earlier audio unavailable." : "Audio unavailable. Generate again."}${settings}`;
  }
  if (job.status === "running" || job.status === "queued") {
    if (job.status === "queued") return `Queued for narration${settings}`;
    if (job.total_chunks > 0 && job.completed_chunks === job.total_chunks) return `Finalising audio${settings}`;
    return `Creating audio · ${Math.floor(job.progress * 100)}%${settings}`;
  }
  if (job.status === "completed") return `${completedStatus}${settings}`;
  if (job.status === "cancelled") return `${job.deletable ? "Cancelled" : "Cancelled · Cleaning up"}${settings}`;
  const reason = job.error && job.error !== "generation_failed" ? ` (${job.error.replaceAll("_", " ")})` : "";
  const failure = job.preview ? superseded ? "Earlier voice sample failed" : "Voice sample failed"
    : superseded ? "Earlier narration failed" : "Narration failed";
  return `${failure}${reason}.${superseded ? "" : " Try generating again."}${settings}`;
}
function downloadLinks(container, job) {
  const links = job.outputs.map(output => {
    const formatName = output.format.toUpperCase();
    const size = output.byte_size >= 1048576 ? `${(output.byte_size / 1048576).toFixed(1)} MiB`
      : output.byte_size >= 1024 ? `${Math.round(output.byte_size / 1024)} KiB` : `${output.byte_size} B`;
    const link = element("a", undefined, "download-link");
    const filename = element("span", `Download ${formatName}`);
    const filesize = element("span", size, "download-size");
    link.append(uiIcon("download"), filename, filesize);
    link.setAttribute("aria-label", `Download ${formatName} (${size})`);
    link.dataset.downloadUrl = output.url;
    link.setAttribute("role", "link");
    syncDownloadLink(link);
    // The server owns the safe, title-based filename in Content-Disposition.
    link.setAttribute("download", "");
    return link;
  });
  if (links.length && (container.classList.contains("download-formats") || container.id === "player-downloads")) {
    links.unshift(element("p", "Reconnect to download.", "offline-download-note"));
  }
  container.replaceChildren(...links);
}
function downloadDisclosure(id) {
  const panel = element("div", undefined, "actions download-formats");
  panel.id = id;
  const button = action("Download", event => {
    const opening = panel.hidden;
    if (!opening && !serverAvailable) {
      close();
      return;
    }
    setOpen(opening);
    if (opening) revealDisclosure(panel, event);
  });
  button.classList.add("quiet", "download-action");
  button.setAttribute("aria-controls", id);
  button.setAttribute("data-download-toggle", "");
  function setOpen(open) {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));
    setServerAction(button);
  }
  function close() {
    setOpen(false);
    if (serverAvailable) restoreActionFocus(button);
    else focusConnectionRecovery(button);
  }
  function closeOnEscape(event) {
    if (event.key !== "Escape" || panel.hidden) return;
    event.preventDefault();
    event.stopPropagation();
    close();
  }
  panel.addEventListener("keydown", closeOnEscape);
  button.addEventListener("keydown", closeOnEscape);
  setOpen(false);
  return {button, panel, setOpen};
}
const narrationDialog = document.getElementById("narration-dialog");
const voiceSetting = document.getElementById("voice");
const speedSetting = document.getElementById("speed");
const narrationStorageKey = "chaptercast-narration-preferences";
const defaultNarration = draftNarrationSettings();
let narrationPreferences = storedNarrationPreferences() || defaultNarration;
syncNarrationSummary();
function draftNarrationSettings() { return {voice: voiceSetting.value, speed: Number(speedSetting.value)}; }
function syncAvailableVoices(available) {
  document.getElementById("piper-voices").hidden = !available.includes("piper_northern");
  for (const option of voiceSetting.options) option.disabled = available.length > 0 && !available.includes(option.value);
  if (available.length && !available.includes(narrationPreferences.voice)) {
    applyNarrationPreferences({...narrationPreferences, voice: available[0]});
    voiceSetting.value = narrationPreferences.voice;
  }
}

function storedNarrationPreferences() {
  const saved = readStorage(narrationStorageKey, "");
  if (saved && [...voiceSetting.options].some(option => option.value === saved.voice)
      && Number.isFinite(saved.speed) && saved.speed >= 0.5 && saved.speed <= 2
      && Math.abs(saved.speed * 20 - Math.round(saved.speed * 20)) < 1e-8) {
    return {voice: saved.voice, speed: saved.speed};
  }
  return null;
}
function syncNarrationSummary() {
  const summary = narrationSummary(narrationPreferences);
  document.getElementById("voice-selection").textContent = summary;
  document.getElementById("notion-voice-selection").textContent = summary;
  document.getElementById("library-voice-selection").textContent = summary;
  const label = `Default voice for new narration – ${summary}`;
  libraryVoice.setAttribute("aria-label", label);
  libraryVoice.title = label;
  const importVoice = document.getElementById("voice-settings");
  importVoice.setAttribute("aria-label", label);
  importVoice.title = label;
}
function applyNarrationPreferences(settings) {
  if (narrationPreferences.voice === settings.voice && narrationPreferences.speed === settings.speed) return;
  narrationPreferences = settings;
  syncNarrationSummary();
}
window.addEventListener("storage", event => {
  if (event.storageArea === localStorage && (event.key === narrationStorageKey || event.key === null)) {
    applyNarrationPreferences(storedNarrationPreferences() || defaultNarration);
  }
});
function matchesVoiceDraft(settings) {
  const draft = draftNarrationSettings();
  return settings.voice === draft.voice && Number(settings.speed) === draft.speed;
}
function resetVoicePreview() {
  previewSubmit.hidden = false;
  if ([previewRetry, previewAudio].includes(document.activeElement)) {
    (previewSubmit.disabled ? voiceCancel : previewSubmit).focus();
  }
  previewPlaybackFailed = false;
  previewPlaybackRetry = null;
  previewRetry.hidden = true;
  previewRetry.removeAttribute("aria-disabled");
  if (previewLoaded !== null) {
    previewAudio.pause();
    previewAudio.removeAttribute("src");
    previewAudio.load();
    clearChapterCastMediaSession(previewAudio);
    previewLoaded = null;
  }
  previewAudio.hidden = true;
  previewSetup.hidden = true;
  previewStatus.textContent = "";
  document.getElementById("generation-downloads").replaceChildren();
}
function renderVoicePreview(job) {
  const loaded = previewLoaded === job.id;
  const description = jobDescription({...job, preview: true});
  const playing = loaded && !previewAudio.paused && !previewAudio.ended;
  const message = playing ? "Playing sample." : description;
  if (previewSetup.hidden && !(loaded && (previewPlaybackFailed || previewPlaybackRetry))
      && previewStatus.textContent !== message) previewStatus.textContent = message;
  if (job.status === "completed" && job.outputs.length && previewLoaded !== job.id) {
    previewReadyStatus = description;
    previewLoaded = job.id;
    previewAudio.src = streamUrl(preferredOutput(job));
    previewAudio.hidden = !serverAvailable;
    downloadLinks(document.getElementById("generation-downloads"), job);
  }
}
function reportPreviewPlaybackFailure() {
  if (previewLoaded === null) return;
  previewPlaybackFailed = true;
  const message = "Sample audio could not load. Retry playback or download another format.";
  if (previewStatus.textContent !== message) previewStatus.textContent = message;
  previewRetry.hidden = false;
  setServerAction(previewRetry);
  if ([previewSubmit, previewAudio].includes(document.activeElement)) {
    (previewRetry.disabled ? voiceCancel : previewRetry).focus({preventScroll: true});
  }
  previewSubmit.hidden = true;
  previewAudio.hidden = true;
}
async function retryVoicePreview() {
  if (!serverAvailable || !previewPlaybackFailed || previewPlaybackRetry) return;
  const attempt = {};
  previewPlaybackRetry = attempt;
  previewRetry.setAttribute("aria-disabled", "true");
  previewStatus.textContent = "Retrying sample playback…";
  const source = new URL(previewAudio.src);
  source.searchParams.set("retry", String(++previewLoadAttempt));
  previewAudio.src = source.href;
  try {
    await previewAudio.play();
    if (previewPlaybackRetry !== attempt) return;
    previewPlaybackFailed = false;
    previewSubmit.hidden = false;
    previewAudio.hidden = !serverAvailable;
    if (document.activeElement === previewRetry) {
      previewAudio.focus();
      if (document.activeElement === previewRetry) previewSubmit.focus();
    }
    previewRetry.hidden = true;
    previewStatus.textContent = "Playing sample.";
  } catch {
    if (previewPlaybackRetry === attempt) reportPreviewPlaybackFailure();
  } finally {
    if (previewPlaybackRetry === attempt) {
      previewPlaybackRetry = null;
      previewRetry.removeAttribute("aria-disabled");
    }
  }
}
previewRetry.addEventListener("click", retryVoicePreview);
for (const control of [voiceSetting, speedSetting]) control.addEventListener("input", resetVoicePreview);
function openNarrationSettings() {
  if (!matchesVoiceDraft(narrationPreferences)) resetVoicePreview();
  voiceSetting.value = narrationPreferences.voice;
  speedSetting.value = String(narrationPreferences.speed);
  narrationDialog.showModal();
}
for (const id of ["notion-voice", "voice-settings", "library-voice"]) {
  document.getElementById(id).addEventListener("click", openNarrationSettings);
}
voiceCancel.addEventListener("click", () => narrationDialog.close());
narrationDialog.addEventListener("close", () => previewAudio.pause());
async function generateAudio(path, extra, preview, {
  settings = preview ? draftNarrationSettings() : narrationPreferences,
  chapter = chapterCards.get(extra.chapter_id)?.chapter,
} = {}) {
  const sample = path === "/api/jobs/preview";
  const feedbackRevision = preview ? null : ++generationFeedbackRevision;
  const enterActivity = !preview && document.getElementById("view-activity").hidden;
  if (enterActivity) showView("activity", true);
  const submissionView = viewRevision;
  const submissionFilters = activityFilterRevision;
  const canFollow = () => !preview && feedbackRevision === generationFeedbackRevision && submissionView === viewRevision
    && submissionFilters === activityFilterRevision;
  const target = preview ? previewStatus : generationStatus;
  if (preview) {
    previewSubmit.setAttribute("aria-disabled", "true");
    previewSetup.hidden = true;
  } else {
    activityNotice = null;
    activitySetupNeeded = false;
    syncActivitySetup();
    clearReusedRecording();
    quotaRecoveryChapter = null;
    quotaRecovery.hidden = true;
  }
  let submissionStarted = false;
  target.textContent = "Checking local narration…";
  try {
    const worker = await importRequest("/api/jobs/worker", {});
    if (!worker.backend_ready) throw Object.assign(new Error(), {code: "backend_unavailable"});
    target.textContent = sample ? "Submitting voice sample…" : "Submitting local narration…";
    submissionStarted = true;
    const job = await importRequest(path, {
      method: "POST", headers: {"Content-Type": "application/json"},
      body: JSON.stringify({...extra, formats: ["opus", "m4a"], ...settings}),
    });
    if (preview) {
      previewJob = job.id;
      if (matchesVoiceDraft(settings)) {
        if (previewLoaded !== job.id) resetVoicePreview();
        renderVoicePreview(job);
      }
    } else if (feedbackRevision === generationFeedbackRevision) {
      if (chapter && job.status === "completed" && job.outputs.length) {
        reusedRecording = {chapter, job};
        target.textContent = `Existing recording #${job.id} ready · ${chapter.title}`;
        playReusedRecording.hidden = false;
        setServerAction(playReusedRecording);
        playReusedRecording.setAttribute("aria-label", `Play existing recording ${job.id} of ${chapter.title}`);
      } else if (sample && job.status === "completed" && job.outputs.length) {
        target.textContent = "Voice sample ready to listen.";
      } else {
        target.textContent = sample ? "Voice sample requested." : "Narration requested.";
        activityNotice = {id: job.id, kind: "submitted"};
      }
    }
    if (canFollow()) {
      activitySpotlightId = job.id;
      activityFollowRevision = null;
    }
    await refreshLibrary(true);
    if (canFollow()) {
      const focus = enterActivity && document.activeElement === document.getElementById("tab-activity");
      followActivityJob(job.id, focus);
    }
  } catch (error) {
    if (preview ? matchesVoiceDraft(settings) : feedbackRevision === generationFeedbackRevision) {
      if (error.code === "backend_unavailable") {
        target.textContent = narrationUnavailable;
        if (preview) previewSetup.hidden = false;
        else {
          activitySetupNeeded = true;
          syncActivitySetup();
        }
      } else if (submissionStarted && error.code === "connection_lost") {
        const nextStep = sample ? "Check Activity for the voice sample before retrying."
          : "Refresh the Library before retrying.";
        target.textContent = `The connection dropped before ChapterCast confirmed the request. ${nextStep}`;
      } else target.textContent = error.message;
      if (!preview && error.status === 429) {
        if (chapter) {
          quotaRecoveryChapter = chapter;
          quotaRecoveryTitle.textContent = chapter.title;
          quotaRecovery.hidden = false;
        }
        await refreshLibrary(true);
      }
    }
  } finally {
    if (preview) previewSubmit.removeAttribute("aria-disabled");
  }
}
const narrationForm = document.getElementById("preview-form");
previewSubmit.addEventListener("click", () => {
  if (previewPlaybackFailed || previewSubmit.getAttribute("aria-disabled") === "true") return;
  if (narrationForm.reportValidity()) generateAudio("/api/jobs/preview", {}, true);
});
narrationForm.addEventListener("submit", event => {
  event.preventDefault();
  applyNarrationPreferences(draftNarrationSettings());
  writeStorage(narrationStorageKey, narrationPreferences, "");
  narrationDialog.close();
});

let cancellationHandoff = null;
async function cancelJob(id, opener) {
  let handoff;
  if (document.getElementById("view-activity").hidden) {
    const movingFocus = opener === document.activeElement;
    showView("activity");
    const tab = document.getElementById("tab-activity");
    if (!followActivityJob(id, movingFocus) && movingFocus) tab.focus();
    handoff = {id, view: viewRevision, filters: activityFilterRevision,
      focusFallback: movingFocus && document.activeElement === tab};
    cancellationHandoff = handoff;
  }
  if (activitySpotlightId !== id) activityFollowRevision = null;
  activitySpotlightId = id;
  activityNotice = null;
  const feedbackRevision = ++generationFeedbackRevision;
  clearReusedRecording();
  try {
    const job = await importRequest(`/api/jobs/${id}/cancel`, {method: "POST"});
    if (feedbackRevision === generationFeedbackRevision) {
      if (job.status === "cancelled") {
        generationStatus.textContent = `Cancellation requested for attempt #${id}.`;
        activityNotice = {id, kind: "cancelling"};
      } else {
        generationStatus.textContent = `Narration #${id} had already ended before cancellation.`;
      }
    }
    await refreshLibrary(true);
  } catch (error) {
    if (feedbackRevision === generationFeedbackRevision) generationStatus.textContent = error.message;
  } finally {
    if (cancellationHandoff === handoff) cancellationHandoff = null;
  }
}
const deleteDialog = document.getElementById("delete-dialog");
const deleteHeading = document.getElementById("delete-heading");
const deleteConfirm = document.getElementById("delete-confirm");
const deleteCheck = document.getElementById("delete-check");
const deleteDismiss = document.getElementById("delete-dismiss");
const deleteStatus = document.getElementById("delete-status");
const deleteScrollNotice = document.getElementById("delete-scroll-notice");
const deleteDecisionIdentity = document.getElementById("delete-decision-identity");
const deleteOpeningLines = openingLines(document.getElementById("delete-opening-lines"),
  document.getElementById("delete-opening-excerpt"));
let pendingDelete = null;
let deleting = false;
let deleteOpener = null;
function restoreActionFocus(opener) {
  const fallback = document.querySelector('nav [aria-selected="true"]');
  const available = opener?.getClientRects().length && !opener.matches(":disabled");
  (available ? opener : fallback).focus();
}
function isNarrationAttempt(job) {
  return job.status === "cancelled" || job.status === "failed";
}
function nearbyDeleteFocusTargets(opener) {
  const entry = opener?.closest("#queue-list > li, .generation-list li");
  if (!entry) return [];
  const activity = entry.parentElement === queueList;
  const label = activity ? "h3" : ".job-description";
  const nearby = [];
  for (let next = entry.nextElementSibling, previous = entry.previousElementSibling; next || previous;) {
    if (next) nearby.push(next.querySelector(label));
    if (previous) nearby.push(previous.querySelector(label));
    next = next?.nextElementSibling;
    previous = previous?.previousElementSibling;
  }
  const fallback = activity ? document.getElementById("queue-heading")
    : entry.closest("#library-list > li")?.querySelector(".chapter-copy h3");
  return [...nearby, fallback];
}
function nearbyChapterFocusTargets(opener) {
  const row = opener.closest("#library-list > li");
  return [row?.nextElementSibling?.querySelector("h3"), row?.previousElementSibling?.querySelector("h3"),
    document.getElementById("library-heading")];
}
function syncDeleteScrollContext() {
  deleteScrollNotice.hidden = true;
  deleteDecisionIdentity.hidden = true;
  const needsScroll = deleteDialog.scrollHeight > deleteDialog.clientHeight + 1;
  deleteScrollNotice.hidden = deleteDecisionIdentity.hidden = !needsScroll;
  if (needsScroll) {
    const label = deleteDecisionIdentity.lastElementChild;
    const fits = labelFits(label, deleteDecisionIdentity.clientWidth);
    label.textContent = trailingTitleText(label.dataset.fullTitle, fits);
    deleteConfirm.setAttribute("aria-describedby", deleteDecisionIdentity.id);
    deleteDismiss.setAttribute("aria-describedby", deleteDecisionIdentity.id);
  } else {
    deleteConfirm.removeAttribute("aria-describedby");
    deleteDismiss.removeAttribute("aria-describedby");
  }
  return needsScroll;
}
function confirmDelete(job, chapter, opener) {
  if (!job.deletable || deleteDialog.open) return;
  const attempt = isNarrationAttempt(job);
  const name = attempt ? "attempt" : "recording";
  const identity = attempt ? `${job.status === "cancelled" ? "Cancelled" : "Failed"} narration attempt` : "Recording";
  const shared = job.linked_chapters > 1 && job.outputs.length
    ? ` This audio is shared by ${job.linked_chapters} imported chapters and will be removed from all of them.` : "";
  showDeleteDialog(chapter, opener, {
    job, heading: attempt ? `Remove ${job.status} attempt?` : "Delete this recording?",
    name, verb: attempt ? "Remove" : "Delete",
    details: `${identity} #${job.id} · ${VOICE_NAMES[job.voice] || "previous voice"} · ${job.speed || 1}× narration`,
    impact: attempt ? "This removes the history entry. Chapter text and other recordings will stay."
      : `Server audio and its progress will be deleted.${shared} Chapter text, other recordings and your downloads will stay.`,
    decisionPrefix: `${attempt ? "Attempt" : "Recording"} #${job.id} · `,
  });
}
function confirmChapterRemoval(chapter, opener) {
  if (deleteDialog.open) return;
  showDeleteDialog(chapter, opener, {
    heading: "Remove chapter?", name: "chapter", verb: "Remove",
    impact: "This permanently deletes saved text and recordings used only by this chapter. Shared recordings and downloads stay.",
  });
}
function showDeleteDialog(chapter, opener, {job, heading, name, verb, details = "", impact, decisionPrefix = ""}) {
  pendingDelete = {job, chapter, name, verb};
  deleteOpener = opener;
  deleteHeading.textContent = heading;
  document.getElementById("delete-description").textContent = chapter.title;
  const chapterDetail = document.getElementById("delete-chapter-identity");
  chapterDetail.textContent = chapterIdentityText(chapter);
  chapterDetail.hidden = !chapterDetail.textContent;
  deleteOpeningLines.setChapter(chapter, chapterDetail.id);
  const recordingDetails = document.getElementById("delete-recording-details");
  recordingDetails.textContent = details;
  recordingDetails.hidden = !details;
  document.getElementById("delete-impact").textContent = impact;
  deleteConfirm.textContent = `${verb} ${name}`;
  deleteDismiss.textContent = `Keep ${name}`;
  const [fullDecisionIdentity, decisionNumber, decisionTitle] = deleteDecisionIdentity.children;
  decisionNumber.textContent = decisionPrefix;
  decisionTitle.dataset.fullTitle = chapter.title;
  fullDecisionIdentity.textContent = decisionNumber.textContent + chapter.title;
  document.getElementById("delete-offline-note").textContent = `Reconnect to ${verb.toLowerCase()} this ${name}.`;
  deleteStatus.textContent = "";
  deleteCheck.hidden = true;
  setServerAction(deleteConfirm);
  deleteDialog.showModal();
  const needsScroll = syncDeleteScrollContext();
  deleteDialog.scrollTop = 0;
  const startingFocus = needsScroll ? deleteHeading : deleteDismiss;
  startingFocus.focus({preventScroll: true});
}
window.addEventListener("resize", () => { if (deleteDialog.open) syncDeleteScrollContext(); });
deleteDismiss.addEventListener("click", () => { if (!deleting) deleteDialog.close(); });
deleteDialog.addEventListener("cancel", event => { if (deleting) event.preventDefault(); });
deleteDialog.addEventListener("close", () => {
  pendingDelete = null;
  deleteOpeningLines.setChapter(null);
  restoreActionFocus(deleteOpener);
});
deleteConfirm.addEventListener("click", () => checkOrDelete(false));
deleteCheck.addEventListener("click", () => checkOrDelete(true));
async function checkOrDelete(checking) {
  const needsCheck = !deleteCheck.hidden;
  if (!pendingDelete || deleting || checking !== needsCheck) return;
  const {job, chapter, name, verb} = pendingDelete;
  const removingChapter = !job;
  const nearbyFocusTargets = removingChapter ? nearbyChapterFocusTargets(deleteOpener) : nearbyDeleteFocusTargets(deleteOpener);
  deleting = true;
  const action = checking ? deleteCheck : deleteConfirm;
  action.setAttribute("aria-disabled", "true");
  deleteDismiss.disabled = true;
  deleteStatus.textContent = checking ? "Checking deletion…" : `${verb === "Remove" ? "Removing" : "Deleting"} ${name}…`;
  try {
    const path = removingChapter ? `/api/chapters/${chapter.id}` : `/api/jobs/${job.id}`;
    let result;
    try {
      result = await importRequest(path, {method: checking ? "GET" : "DELETE"});
      if (checking) {
        deleteStatus.textContent = `The ${name} is still in your ${removingChapter ? "Library" : "history"}. You can try again.`;
        deleteDismiss.disabled = false;
        if (document.activeElement === deleteCheck) deleteDismiss.focus();
        deleteCheck.hidden = true;
        setServerAction(deleteConfirm);
        return;
      }
    } catch (error) {
      if (error.status !== 404 || error.code !== (removingChapter ? "missing_chapter" : "missing_job")) throw error;
    }
    if (removingChapter) {
      forgetChapter(chapter, result?.removed_job_ids ?? []);
      // Show the confirmed change even if the subsequent search or refresh fails.
      const card = chapterCards.get(chapter.id);
      card?.item.remove();
      chapterCards.delete(chapter.id);
      failedLibraryQuery = null;
      if (!chapterCards.size && libraryOffset > 0) libraryOffset = Math.max(0, libraryOffset - 20);
    } else {
      if (notionSelection?.job.id === job.id) clearNotionResult();
      if (reusedRecording?.job.id === job.id) clearReusedRecording();
      forgetGeneration(job);
    }
    await refreshLibrary(true);
    const visible = document.getElementById("view-library").hidden ? generationStatus : libraryStatus;
    if (visible === generationStatus) activityNotice = null;
    visible.textContent = removingChapter ? (result?.cleanup_pending
      ? "Chapter removed. Some server files are still awaiting cleanup." : "Chapter removed from the Library.")
      : `${verb === "Remove" ? "Attempt" : "Recording"} #${job.id} ${verb === "Remove" ? "removed" : "deleted"}. Chapter text and other recordings retained.`;
    deleteOpener = nearbyFocusTargets.find(target => target?.getClientRects().length) ?? deleteOpener;
    deleteDialog.close();
  } catch (error) {
    if (!checking && error.code === "connection_lost") {
      deleteStatus.textContent = "ChapterCast could not confirm deletion. Reconnect and choose Check deletion.";
      deleteCheck.hidden = false;
      deleteCheck.focus();
      setServerAction(deleteConfirm, true);
    } else {
      deleteStatus.textContent = error.message;
    }
  } finally {
    deleting = false;
    action.removeAttribute("aria-disabled");
    deleteDismiss.disabled = false;
    if (deleteDialog.open) {
      syncDeleteScrollContext();
      if (document.activeElement === deleteStatus) deleteDismiss.focus();
    }
  }
}
function openingLines(button, excerpt) {
  let chapterId = null;
  let revision = 0;
  button.setAttribute("data-opening-lines-toggle", "");
  button.setAttribute("aria-controls", excerpt.id);

  function setOpen(open) {
    revision += 1;
    excerpt.hidden = !open;
    excerpt.textContent = open ? "Loading opening lines…" : "";
    button.textContent = open ? "Hide opening lines" : "Show opening lines";
    button.setAttribute("aria-expanded", open ? "true" : "false");
    setServerAction(button);
    if (excerpt.closest("#delete-dialog[open]")) syncDeleteScrollContext();
  }
  button.addEventListener("click", async () => {
    if (chapterId === null) return;
    const open = excerpt.hidden;
    setOpen(open);
    if (!open) return;
    const request = revision;
    try {
      const data = await importRequest(`/api/chapters/${chapterId}/opening-lines`);
      if (request === revision) excerpt.textContent = data.excerpt;
    } catch (error) {
      if (request === revision) excerpt.textContent = error.message;
    }
    if (request !== revision) return;
    const dialog = excerpt.closest("dialog[open]");
    if (dialog) {
      syncDeleteScrollContext();
      const bounds = dialog.getBoundingClientRect();
      const clipped = excerpt.getBoundingClientRect().bottom - bounds.bottom + 8;
      const focusRoom = button.getBoundingClientRect().top - bounds.top - 8;
      const offset = Math.min(clipped, focusRoom);
      if (offset > 0) dialog.scrollBy(0, offset);
    }
  });

  return {setChapter(chapter, identityId) {
    const next = chapter?.same_title ? chapter.id : null;
    if (next !== chapterId || !button.hasAttribute("aria-expanded")) setOpen(false);
    chapterId = next;
    button.hidden = next === null;
    if (next === null) button.removeAttribute("aria-describedby");
    else button.setAttribute("aria-describedby", identityId);
  }};
}

function appendOpeningLines(container, id) {
  const button = element("button", undefined, "quiet opening-lines-toggle");
  button.type = "button";
  const excerpt = element("p", undefined, "opening-lines-excerpt");
  excerpt.id = id;
  excerpt.setAttribute("role", "status");
  container.append(button, excerpt);
  return openingLines(button, excerpt);
}

function generationCard(job, chapter, scope) {
  const item = element("li");
  const copy = element("div", undefined, "job-copy");
  const description = element("p", undefined, "job-description");
  const state = scope === "activity" ? element("strong", undefined, "job-state") : null;
  const details = state ? element("span") : null;
  const time = state ? element("time", undefined, "job-time") : null;
  const identity = state ? element("div", undefined, "chapter-identity") : null;
  if (state) {
    const context = element("span", undefined, "job-context");
    context.append(details, " ", time);
    description.append(state, " ", context);
  }
  if (identity) identity.id = `activity-chapter-identity-${job.id}`;
  description.tabIndex = -1;
  const progress = element("progress");
  progress.max = 1;
  const controls = element("div", undefined, "actions job-controls");
  const attemptContext = scope === "library" ? element("p", undefined, "exact-attempt-context") : null;
  if (attemptContext) {
    attemptContext.id = `exact-attempt-context-${chapter.id}-${job.id}`;
    attemptContext.hidden = true;
    const status = element("span");
    const title = element("bdi", undefined, "exact-attempt-title");
    status.setAttribute("aria-hidden", "true");
    title.setAttribute("aria-hidden", "true");
    attemptContext.append(element("span", undefined, "visually-hidden"), status, title);
    controls.append(attemptContext);
  }
  const play = action("Play", () => {
    if (card.job.preview) toggleActivitySample(card);
    else playFromLibrary(card.chapter, card.job);
  });
  const cancel = action("Cancel narration", () => cancelJob(card.job.id, cancel));
  const retry = state ? action("Retry narration", async () => {
    if (card.submittingRetry) return;
    const {chapter, job: {voice, speed, formats, preview}} = card;
    card.submittingRetry = true;
    if (document.activeElement === card.retry) (card.title || card.description).focus({preventScroll: true});
    setServerAction(card.retry, true);
    try {
      const settings = {voice, speed, formats};
      if (preview) await generateAudio("/api/jobs/preview", {}, false, {settings});
      else await generateAudio("/api/jobs", {chapter_id: chapter.id}, false, {chapter, settings});
    } finally {
      card.submittingRetry = false;
      setServerAction(card.retry);
    }
  }) : null;
  const retryFallback = state ? action("Open chapter to retry", async () => {
    if (card.job.preview) {
      openNarrationSettings();
      return;
    }
    const {chapter} = card;
    if (await openLibraryChapter(chapter, {showNarration: true}) === false) openLibrarySearch(chapter.title);
  }) : null;
  const remove = action("Delete", () => confirmDelete(card.job, card.chapter, remove));
  play.classList.add("play-action");
  cancel.classList.add("secondary");
  remove.classList.add("quiet", "destructive");
  const downloads = downloadDisclosure(`generation-downloads-${scope}-${chapter.id}-${job.id}`);
  controls.append(play, cancel, downloads.button);
  if (retryFallback) controls.append(retry, retryFallback);
  controls.append(remove);
  copy.append(description);
  let opening = null;
  if (identity) {
    copy.append(identity);
    opening = appendOpeningLines(copy, `activity-opening-lines-${job.id}`);
  }
  copy.append(progress);
  item.append(copy, controls, downloads.panel);
  const card = {item, copy, description, state, details, time, identity, opening, progress, controls, attemptContext,
    play, cancel, retry, retryFallback, remove, downloads};
  updateGenerationCard(card, job, chapter);
  return card;
}
function updateGenerationCard(card, job, chapter) {
  card.job = job;
  card.chapter = chapter;
  card.item.dataset.state = job.status;
  card.item.toggleAttribute("data-chapter-actions-only", !!card.chapterActionsOnly);
  const active = ["queued", "running"].includes(job.status);
  card.progress.hidden = job.status !== "running";
  card.progress.value = job.progress;
  card.progress.setAttribute("aria-label", `Recording ${job.id}: ${Math.floor(job.progress * 100)}% synthesis, ${job.completed_chunks} of ${job.total_chunks} chunks`);
  card.play.hidden = !!card.chapterActionsOnly || job.status !== "completed" || !job.outputs.length;
  if (card === activitySampleCard && card.play.hidden) releaseActivitySample();
  setServerAction(card.play);
  updateGenerationPlayback(card);
  const cancelledWithFocus = !active && document.activeElement === card.cancel;
  card.cancel.hidden = !active;
  setServerAction(card.cancel);
  if (cancelledWithFocus) (card.title || card.description).focus();
  card.cancel.setAttribute("aria-label", `Cancel narration for recording ${job.id}`);
  if (card.retryFallback) {
    const unavailable = job.status === "completed" && !job.outputs.length;
    const hideRetry = card.superseded || card.retryState || (job.status !== "failed" && !unavailable);
    const canUseSettings = Object.hasOwn(VOICE_NAMES, job.voice) && Number.isFinite(job.speed)
      && Array.isArray(job.formats) && job.formats.length > 0;
    const directRetry = !hideRetry && canUseSettings;
    const fallbackHidden = hideRetry || (job.preview && directRetry);
    if ((fallbackHidden && document.activeElement === card.retryFallback) || (!directRetry && document.activeElement === card.retry)) {
      (card.title || card.description).focus();
    }
    card.retry.hidden = !directRetry;
    if (directRetry) {
      const label = job.preview ? "Retry sample" : `Retry with ${VOICE_NAMES[job.voice]}`;
      if (card.retry.textContent !== label) card.retry.textContent = label;
      card.retry.setAttribute("aria-label", job.preview ? `Retry sample – ${narrationSummary(job)}`
        : `Retry with ${VOICE_NAMES[job.voice]} at ${job.speed}× – ${chapter.title}`);
    }
    setServerAction(card.retry, card.submittingRetry);
    card.retryFallback.hidden = fallbackHidden;
    const fallbackLabel = job.preview ? "Open voice settings" : directRetry ? "Open chapter" : "Open chapter to retry";
    if (card.retryFallback.textContent !== fallbackLabel) card.retryFallback.textContent = fallbackLabel;
    card.retryFallback.classList.toggle("quiet", directRetry);
    card.retryFallback.classList.toggle("secondary", !directRetry);
    card.retryFallback.setAttribute("aria-label", `${fallbackLabel} – ${chapter.title}`);
    if (job.preview) card.retryFallback.setAttribute("aria-haspopup", "dialog");
    setServerAction(card.retryFallback);
  }
  card.remove.hidden = active;
  setServerAction(card.remove, !job.deletable);
  const attempt = isNarrationAttempt(job);
  const removalName = attempt ? "Remove attempt" : "Delete recording";
  const entity = attempt ? "attempt" : "recording";
  const visibleAttempt = attempt && card.exactHistoryMatch;
  if (card.attemptContext) {
    card.attemptContext.hidden = !visibleAttempt;
    if (visibleAttempt) {
      const [description, status, title] = card.attemptContext.children;
      const result = job.status === "cancelled" ? "Cancelled" : "Failed";
      const context = `${result} · ${chapter.title}`;
      if (description.textContent !== context) description.textContent = context;
      if (status.textContent !== result) status.textContent = result;
      if (title.dataset.fullTitle !== chapter.title) {
        title.dataset.fullTitle = chapter.title;
        title.textContent = chapter.title;
      }
      card.remove.setAttribute("aria-describedby", card.attemptContext.id);
    } else card.remove.removeAttribute("aria-describedby");
  }
  const available = visibleAttempt ? `Remove attempt #${job.id}` : attempt ? removalName : "Delete";
  const removeLabel = job.deletable ? available : "Cleanup pending";
  if (card.remove.textContent !== removeLabel) card.remove.textContent = removeLabel;
  card.remove.setAttribute("aria-label", visibleAttempt && job.deletable ? available
    : `${job.deletable ? removalName : `Cleanup pending for ${entity}`} ${job.id}`);
  card.downloads.button.hidden = !!card.chapterActionsOnly || !job.outputs.length;
  card.controls.hidden = card.play.hidden && card.cancel.hidden && card.remove.hidden && card.downloads.button.hidden
    && (!card.retryFallback || (card.retry.hidden && card.retryFallback.hidden));
  card.downloads.button.setAttribute("aria-label", `Download recording ${job.id}`);
  if (card.downloads.button.hidden) card.downloads.setOpen(false);
  // Keep existing links and focus intact while polling unchanged outputs.
  const signature = JSON.stringify(job.outputs);
  if (card.outputSignature !== signature) {
    downloadLinks(card.downloads.panel, job);
    card.outputSignature = signature;
  }
  if (card.identity) {
    if (card.time.dateTime !== (job.created_at || "")) {
      const date = new Date(job.created_at);
      card.time.dateTime = job.created_at || "";
      card.time.hidden = Number.isNaN(date.valueOf());
      if (!card.time.hidden) card.time.textContent = chapterImportDate.format(date);
    }
    updateChapterIdentity(card.identity, chapter,
      [card.play, card.cancel, card.retry, card.retryFallback, card.remove, card.downloads.button]);
    card.opening.setChapter(chapter, card.identity.id);
  }
}

const chapterImportDate = new Intl.DateTimeFormat("en-AU", {dateStyle: "medium", timeStyle: "short"});
function chapterSourceName(chapter) {
  return chapter.source_filename || chapter.source_label || "Local import";
}
function chapterImportText(chapter) {
  const date = new Date(chapter.created_at);
  return Number.isNaN(date.valueOf()) ? "" : `Imported ${chapterImportDate.format(date)}`;
}
function chapterIdentityText(chapter, includeSource = true) {
  if (!chapter.same_title) return "";
  return [includeSource ? chapterSourceName(chapter) : "", `Chapter #${chapter.id}`, chapterImportText(chapter)].filter(Boolean).join(" · ");
}
function setFilenameTail(element, filename) {
  const label = element.firstElementChild;
  const changed = label.textContent !== filename;
  if (changed) label.textContent = filename;
  element.hidden = !filename;
  return changed;
}
function updateChapterIdentity(detail, chapter, controls) {
  const copy = chapterIdentityText(chapter);
  if (detail.textContent !== copy) detail.textContent = copy;
  detail.hidden = !copy;
  for (const control of controls) {
    if (copy) control.setAttribute("aria-describedby", detail.id);
    else control.removeAttribute("aria-describedby");
  }
}
function renderLibrary(data, requestedSelection, requestedSavedSelection, requestedContinuation) {
  if (Number.isSafeInteger(data.narration_max_characters)) {
    const limit = data.narration_max_characters.toLocaleString("en-AU");
    for (const label of importCharacterLimits) {
      if (label.textContent !== limit) label.textContent = limit;
    }
  }
  syncPausedBookmark();
  const requestedPage = libraryPageRequest;
  const focus = document.activeElement;
  const narrationId = narrationSearchId(libraryQuery);
  libraryPageRequest = null;
  if (requestedPage) setLibraryPageStatus("");
  const ids = new Set(data.chapters.map(chapter => chapter.id));
  let hasMultipleHistoryEntries = false;
  for (const [id, card] of chapterCards) {
    if (!ids.has(id)) { card.item.remove(); chapterCards.delete(id); }
  }
  for (const [index, chapter] of data.chapters.entries()) {
    let card = chapterCards.get(chapter.id);
    if (!card) {
      const item = element("li");
      const copy = element("div", undefined, "chapter-copy");
      const title = element("h3");
      title.tabIndex = -1;
      const description = element("p");
      const narrationProblem = element("p");
      narrationProblem.hidden = true;
      const savedText = element("a", "Download saved text", "chapter-text-download");
      savedText.hidden = true;
      savedText.setAttribute("download", "");
      const identity = element("div", undefined, "chapter-identity");
      identity.id = `chapter-identity-${chapter.id}`;
      const controls = element("div", undefined, "actions chapter-controls");
      const narrationActions = element("div", undefined, "narration-actions");
      const generate = action("Generate audio", () => generateAudio("/api/jobs", {chapter_id: chapter.id}, false));
      narrationActions.append(generate);
      const play = action("Play", () => playFromLibrary(card.chapter, card.playbackJob));
      play.classList.add("play-action", "library-play-action");
      const downloads = downloadDisclosure(`chapter-downloads-${chapter.id}`);
      controls.append(play, downloads.button, narrationActions);
      const generations = element("div", undefined, "generation-list");
      generations.id = `chapter-generations-${chapter.id}`;
      const more = action("Recordings", () => {
        const opening = generations.hidden;
        setHistoryOpen(opening);
        if (opening) revealRecordingHistory(more, list.firstElementChild);
      });
      more.classList.add("quiet", "generation-toggle");
      more.setAttribute("aria-controls", generations.id);
      function setHistoryOpen(open) {
        generations.hidden = !open;
        more.setAttribute("aria-expanded", String(open));
      }
      function closeHistoryOnEscape(event) {
        if (event.key !== "Escape" || generations.hidden) return;
        setHistoryOpen(false);
        restoreActionFocus(more);
      }
      more.addEventListener("keydown", closeHistoryOnEscape);
      generations.addEventListener("keydown", closeHistoryOnEscape);
      setHistoryOpen(false);
      const list = element("ul");
      const newRecording = element("div", undefined, "new-recording");
      newRecording.append(element("h4", "New recording"));
      newRecording.hidden = true;
      const historyTitle = element("h4", "Recording history");
      const remove = action("Remove chapter", () => confirmChapterRemoval(card.chapter, remove));
      remove.classList.add("quiet", "destructive", "chapter-remove");
      generations.append(newRecording, remove, historyTitle, list);
      copy.append(title, identity, description, narrationProblem, savedText);
      const opening = appendOpeningLines(copy, `library-opening-lines-${chapter.id}`);
      const cover = element("span", undefined, "chapter-cover");
      cover.dataset.tint = ["sage", "ochre", "rose"][(chapter.id - 1) % 3];
      cover.append(uiIcon("book"));
      item.append(cover, copy, controls, more, downloads.panel, generations);
      card = {item, title, identity, opening, description, narrationProblem, savedText, controls, narrationActions, generate, play,
        downloads, newRecording, more, historyTitle, remove, setHistoryOpen, list, jobs: new Map()};
      chapterCards.set(chapter.id, card);
    }
    card.chapter = chapter;
    updateChapterIdentity(card.identity, chapter, [card.play, card.downloads.button, card.generate, card.more, card.remove]);
    card.opening.setChapter(chapter, card.identity.id);
    card.remove.setAttribute("aria-label", `Remove chapter – ${chapter.title}`);
    setServerAction(card.remove);
    card.historyTitle.hidden = !chapter.jobs.length;
    const playable = chapter.jobs.filter(job => job.status === "completed" && job.outputs.length);
    const recordingCount = playable.length;
    hasMultipleHistoryEntries ||= chapter.jobs.length > 1;
    const requestedJob = narrationId === null ? null : chapter.jobs.find(job => String(job.id) === narrationId);
    card.requestedRecording = playable.includes(requestedJob) ? requestedJob : null;
    const requestedHistory = card.requestedRecording ? null : requestedJob;
    card.remove.hidden = !!requestedHistory;
    if (requestedHistory && card.searchHistoryId !== requestedHistory.id) {
      if (!card.searchHistoryId) card.historyOpenBeforeSearch = card.more.getAttribute("aria-expanded") === "true";
      card.setHistoryOpen(true);
    } else if (!requestedHistory && card.searchHistoryId) {
      card.setHistoryOpen(card.historyOpenBeforeSearch);
    }
    card.searchHistoryId = requestedHistory?.id ?? null;
    card.description.hidden = !!requestedHistory;
    const historyTitle = requestedHistory ? "Matching history entry" : recordingCount ? "Recording history" : "Narration history";
    const disclosureLabel = !chapter.jobs.length ? "Chapter options" : requestedHistory || !recordingCount ? "History"
      : recordingCount > 1 ? `Recordings (${recordingCount})` : "Recordings";
    card.more.classList.toggle("chapter-options", !chapter.jobs.length);
    if (card.more.textContent !== disclosureLabel) card.more.textContent = disclosureLabel;
    if (card.historyTitle.textContent !== historyTitle) card.historyTitle.textContent = historyTitle;
    card.more.setAttribute("aria-label", `${disclosureLabel} for ${chapter.title}${!requestedHistory && recordingCount === 1 ? " (1 recording)" : ""}`);
    card.ready = playable[0];
    const jobIds = new Set(chapter.jobs.map(job => job.id));
    for (const [id, row] of card.jobs) {
      if (!jobIds.has(id)) { row.item.remove(); card.jobs.delete(id); }
    }
    for (const [index, job] of chapter.jobs.entries()) {
      let row = card.jobs.get(job.id);
      if (!row) { row = generationCard(job, chapter, "library"); card.jobs.set(job.id, row); }
      row.chapterActionsOnly = playable.length === 1 && job.id === card.ready.id;
      row.latestRecording = playable.length > 1 && job.id === card.ready.id;
      row.superseded = card.ready?.id > job.id;
      row.exactHistoryMatch = job === requestedHistory;
      updateGenerationCard(row, job, chapter);
      row.item.hidden = !!requestedHistory && job !== requestedHistory;
      if (card.list.children[index] !== row.item) card.list.insertBefore(row.item, card.list.children[index] || null);
    }
    card.item.dataset.state = chapter.jobs[0]?.status || "imported";
    if (card.title.textContent !== chapter.title) card.title.textContent = chapter.title;
    const generating = chapter.jobs.some(job => ["queued", "running"].includes(job.status));
    // Keep the narration controls in place while the listener is using them.
    const narrationBlocked = !!chapter.narration_problem;
    if (narrationBlocked && card.narrationActions.contains(document.activeElement)) card.title.focus();
    const narrationFocused = card.narrationActions.contains(document.activeElement);
    setServerAction(card.generate, generating || narrationBlocked);
    card.narrationActions.hidden = narrationBlocked || ((generating || requestedHistory) && !narrationFocused);
    const problemForPlayable = card.ready ? chapter.narration_problem : "";
    if (card.narrationProblem.textContent !== (problemForPlayable || "")) card.narrationProblem.textContent = problemForPlayable || "";
    card.narrationProblem.hidden = !problemForPlayable;
    const textUrl = chapter.saved_text_url;
    if (textUrl && card.savedText.dataset.downloadUrl !== textUrl) {
      card.savedText.dataset.downloadUrl = textUrl;
      syncDownloadLink(card.savedText);
    }
    if (!textUrl && card.savedText.dataset.downloadUrl) {
      if (document.activeElement === card.savedText) card.title.focus();
      delete card.savedText.dataset.downloadUrl;
      card.savedText.removeAttribute("href");
      card.savedText.removeAttribute("aria-disabled");
    }
    card.savedText.hidden = !textUrl;
    card.play.hidden = !card.ready || !!requestedHistory;
    setServerAction(card.play);
    updateLibraryPlayback(card);
    card.downloads.button.hidden = card.play.hidden;
    if (card.downloads.button.hidden) card.downloads.setOpen(false);
    card.generate.classList.toggle("secondary", !!card.ready);
    card.generate.setAttribute("aria-label", `Generate audio – ${chapter.title}`);
    if (!narrationFocused) {
      if (card.ready && card.narrationActions.parentNode !== card.newRecording) card.newRecording.append(card.narrationActions);
      if (!card.ready && card.narrationActions.parentNode !== card.controls) card.controls.append(card.narrationActions);
    }
    card.newRecording.hidden = card.narrationActions.hidden || card.narrationActions.parentNode !== card.newRecording;
    card.controls.hidden = card.play.hidden && (card.narrationActions.hidden || card.narrationActions.parentNode !== card.controls);
    // Moving only when necessary preserves focus during polling.
    if (libraryList.children[index] !== card.item) libraryList.insertBefore(card.item, libraryList.children[index] || null);
  }
  const libraryTotal = data.library_total ?? data.total;
  libraryVoice.hidden = !libraryTotal;
  const libraryMessage = libraryQuery
    ? `${data.total} of ${libraryTotal} chapters`
    : `${libraryTotal} chapter${libraryTotal === 1 ? "" : "s"}`;
  const libraryHasPages = libraryTotal > data.limit;
  const canSearchLibrary = libraryTotal > 1 || (libraryTotal === 1 && (hasMultipleHistoryEntries || data.activity_has_more));
  setLibrarySearchOpen(libraryHasPages || !!libraryQuery || (canSearchLibrary && !librarySearch.hidden));
  if (libraryHasPages && focus === librarySearchToggle) libraryQueryInput.focus({preventScroll: true});
  librarySearchToggle.hidden = !canSearchLibrary || libraryHasPages;
  if (focus === librarySearchRetry && !librarySearch.hidden) libraryQueryInput.focus({preventScroll: true});
  librarySearchPending = false;
  librarySearchProblem.hidden = true;
  libraryList.hidden = false;
  libraryNoResults.hidden = !libraryQuery || data.total > 0;
  if (!libraryNoResults.hidden) {
    const message = narrationId === null ? "No titles match. Try part of a title."
      : `No Library history for #${narrationId}. Try a chapter title.`;
    if (libraryNoResults.textContent !== message) libraryNoResults.textContent = message;
  }
  libraryHasChapters = libraryTotal > 0;
  syncNotionDisclosure();
  document.getElementById("library-empty").hidden = libraryTotal > 0 || !!libraryQuery;
  libraryJump.hidden = libraryTotal === 0;
  if (libraryStatus.textContent !== libraryMessage) libraryStatus.textContent = libraryMessage;
  libraryStatus.toggleAttribute("data-unfiltered-count", !libraryQuery && libraryTotal > 0);
  document.getElementById("library-page").textContent = data.total ? `${libraryOffset + 1}–${Math.min(libraryOffset + data.limit, data.total)} of ${data.total}` : "";
  libraryPagination.hidden = libraryOffset === 0 && data.total <= data.limit;
  setServerAction(document.getElementById("library-previous"), libraryOffset === 0);
  setServerAction(document.getElementById("library-next"), libraryOffset + data.limit >= data.total);
  if (libraryQuery && libraryQuery !== renderedLibraryQuery && librarySearch.contains(focus)) {
    const card = chapterCards.get(data.chapters[0]?.id);
    const feedback = card?.jobs.get(card.searchHistoryId)?.description ?? card?.title ?? libraryNoResults;
    revealSearchFeedback(feedback);
  }
  renderedLibraryQuery = libraryQuery;
  const returningFromRetry = focus === librarySearchRetry && librarySearch.hidden;
  if (returningFromRetry || (requestedPage?.offset === libraryOffset && !document.getElementById("view-library").hidden
      && (focus === requestedPage.trigger || focus === document.body))) {
    focusLibraryHeading();
  }
  readyBeyondPage = data.ready_beyond_page ?? null;
  renderWorkspaceState(data, requestedSelection, requestedSavedSelection, requestedContinuation);
  if (narrationId !== null) measureListeningLayout();
}

function setActivityRefreshProblem(failed) {
  if (activityRefreshFailed === failed) return;
  activityRefreshFailed = failed;
  const message = !failed ? "" : activityLoaded
    ? "Activity could not update. Showing the last loaded entries."
    : "Activity could not load.";
  activityRefreshProblem.hidden = !failed;
  if (activityRefreshStatus.textContent !== message) activityRefreshStatus.textContent = message;
  if (failed && activityLoaded) {
    queueList.setAttribute("aria-describedby", activityRefreshStatus.id);
    for (const card of queueCards.values()) {
      if (activityCategory(card.job) === "active") updateGenerationPlayback(card);
    }
    syncActivityBanner();
  } else queueList.removeAttribute("aria-describedby");
  if (!failed && document.activeElement === activityRefreshRetry) {
    document.getElementById("queue-heading").focus();
  }
}
activityRefreshRetry.addEventListener("click", async () => {
  if (activityRefreshRetry.getAttribute("aria-disabled") === "true") return;
  activityRefreshRetry.setAttribute("aria-disabled", "true");
  try {
    await refreshLibrary(true);
  } finally {
    activityRefreshRetry.removeAttribute("aria-disabled");
  }
});

function renderWorkspaceState(data, requestedSelection, requestedSavedSelection, requestedContinuation) {
  activityLoaded = true;
  setActivityRefreshProblem(false);
  const worker = data.worker;
  const active = data.jobs.filter(job => ["queued", "running"].includes(job.status));
  if (Array.isArray(worker.voices)) syncAvailableVoices(worker.voices);
  const missingModel = worker.voices?.length && active.some(job => job.voice && !worker.voices.includes(job.voice));
  workerStatus.toggleAttribute("data-unavailable", !worker.backend_ready || !!missingModel);
  workerStatus.textContent = !worker.backend_ready
    ? "Set up a local voice model to generate audio. Completed recordings are still playable."
    : missingModel ? "Some queued chapters are waiting for a model. Set up that model to continue."
    : worker.worker_owned ? "" : "Queued chapters are waiting for a local narration worker.";
  syncActivitySetup();
  cleanupPending = data.jobs.some(job => job.status === "cancelled" && !job.deletable);
  const count = document.getElementById("activity-count");
  count.textContent = active.length > 99 ? "99+" : String(active.length);
  count.setAttribute("aria-label", `${active.length} active`);
  count.hidden = !active.length;
  activeJob = active.find(job => job.status === "running") || active.at(-1);
  const tracked = data.tracked_jobs || [];
  const spotlight = tracked.find(job => job.id === activitySpotlightId);
  const findJob = id => data.jobs.find(job => job.id === id) || tracked.find(job => job.id === id);
  const activityPriority = {running: 0, queued: 1};
  const ordered = [...data.jobs].sort((a, b) => (activityPriority[a.status] ?? 2) - (activityPriority[b.status] ?? 2)
    || (a.status === "queued" ? a.id - b.id : b.id - a.id));
  if (spotlight) ordered.splice(active.length, 0, spotlight);
  if (activityNotice) {
    const job = findJob(activityNotice.id);
    const pending = job && (activityNotice.kind === "submitted" ? job.status === "queued" : !job.deletable);
    if (!pending) {
      activityNotice = null;
      generationStatus.textContent = "";
    }
  }
  const idsInQueue = new Set(ordered.map(job => job.id));
  for (const [id, card] of queueCards) {
    if (!idsInQueue.has(id)) {
      if (card === activitySampleCard) releaseActivitySample();
      if (card.item.contains(document.activeElement)) document.getElementById("queue-heading").focus({preventScroll: true});
      card.item.remove();
      queueCards.delete(id);
    }
  }
  const readyAnnouncements = [];
  const latestReadyByChapter = new Map();
  const latestReadySample = new Map();
  const activeSamples = new Map();
  const activeNarrations = new Map();
  for (const job of active) {
    if (job.cache_key) (job.preview ? activeSamples : activeNarrations).set(job.cache_key, job);
  }
  for (const job of ordered) {
    if (job.status !== "completed" || !job.outputs.length) continue;
    if (job.preview) {
      if (job.cache_key) latestReadySample.set(job.cache_key, Math.max(job.id, latestReadySample.get(job.cache_key) || 0));
      continue;
    }
    for (const chapterId of job.chapter_ids || [job.chapter_id]) {
      latestReadyByChapter.set(chapterId, Math.max(job.id, latestReadyByChapter.get(chapterId) || 0));
    }
  }
  let newlyCompletedNarration = null;
  for (const [index, job] of ordered.entries()) {
    const chapter = {id: job.chapter_id, title: job.title, ...job.chapter_identity};
    let card = queueCards.get(job.id);
    if (!card) {
      card = generationCard(job, chapter, "activity");
      card.title = element("h3", job.title);
      card.title.tabIndex = -1;
      card.copy.prepend(card.title);
      queueCards.set(job.id, card);
    }
    if (["queued", "running"].includes(card.job.status)
        && job.status === "completed" && job.outputs.length && !job.preview) {
      readyAnnouncements.push(`${job.title} is ready to play. Recording ${job.id}.`);
      newlyCompletedNarration ??= job;
    }
    card.superseded = (job.preview ? latestReadySample.get(job.cache_key) : latestReadyByChapter.get(chapter.id)) > job.id;
    const retry = (job.preview ? activeSamples : activeNarrations).get(job.cache_key);
    const needsRetry = job.status === "failed" || (job.status === "completed" && !job.outputs.length);
    card.retryState = needsRetry && retry?.id > job.id ? retry.status : null;
    updateGenerationCard(card, job, chapter);
    if (queueList.children[index] !== card.item) {
      const focused = document.activeElement;
      const movingFocus = card.item.contains(focused);
      queueList.insertBefore(card.item, queueList.children[index] || null);
      if (movingFocus && document.activeElement !== focused) focused.focus();
    }
  }
  if (readyAnnouncements.length) narrationAnnouncement.textContent = readyAnnouncements.join(" ");
  if (newlyCompletedNarration && document.getElementById("view-activity").hidden) {
    completedNarration = newlyCompletedNarration;
  }
  if (completedNarration && !data.jobs.some(job => job.id === completedNarration.id && job.outputs.length)) {
    completedNarration = null;
  }
  document.getElementById("queue-empty").hidden = ordered.length > 0;
  const handoff = cancellationHandoff;
  applyActivityFilters();
  if (handoff?.focusFallback && handoff.view === viewRevision && handoff.filters === activityFilterRevision
      && document.activeElement.id === "tab-activity") {
    revealActivityJob(handoff.id, true);
  }
  const activityHistoryLimit = document.getElementById("activity-history-limit");
  if (data.activity_has_more) {
    const count = activityHistoryLimit.firstElementChild;
    const limit = data.activity_history_limit ?? data.jobs.length;
    const message = spotlight ? `Showing the requested narration and the latest ${limit} history entries.`
      : data.jobs.length > limit
      ? `Showing in-progress jobs and the latest ${limit} history entries.`
      : `Showing the latest ${limit} entries.`;
    if (count.textContent !== message) count.textContent = message;
  }
  if (!data.activity_has_more && activityHistoryLimit.contains(document.activeElement)) {
    document.getElementById("queue-heading").focus();
  }
  activityHistoryLimit.hidden = !data.activity_has_more;
  if (notionSelection) {
    const job = findJob(notionSelection.job.id);
    if (job && (!job.chapter_ids || job.chapter_ids.includes(notionSelection.chapter.id))) renderNotionJob(job);
    else clearNotionResult();
  }
  syncActivityBanner();
  // Activity is capped at 100 recent jobs. The resume lookup checks this selection directly.
  if (selected && selected === requestedSelection && data.resume === null) {
    if (data.resume_chapter_removed) forgetChapter({...selected.chapter, jobs: [selected.job]}, []);
    else forgetGeneration(selected.job);
    libraryStatus.removeAttribute("data-unfiltered-count");
    libraryStatus.textContent = data.resume_chapter_removed ? "The selected chapter was removed from the Library."
      : "The selected recording is no longer available. Chapter text is retained; choose another recording or generate again.";
  } else if (selected && selected === requestedSelection && data.resume) {
    updatePlayerChapterIdentity(data.resume.chapter);
  }
  const loadedSample = findJob(previewLoaded);
  if (previewLoaded && !(loadedSample?.status === "completed" && loadedSample.outputs.length)) {
    forgetGeneration({id: previewLoaded});
  }
  const requestedSample = findJob(previewJob);
  const preview = [requestedSample, loadedSample, ...data.jobs].find(job => job?.preview && matchesVoiceDraft(job));
  if (preview) renderVoicePreview(preview);
  if (!selectionRestored) {
    const latest = readStorage(playerSelectionKey);
    if (!samePlayerSelection(latest, requestedSavedSelection)) {
      // A different tab selected or closed a recording during this read.
      refreshLibrary(true);
      return;
    }
    selectionRestored = true;
    if (requestedSavedSelection && data.resume) {
      rememberedSelection = latest;
      openPlayer(data.resume.chapter, data.resume.job, false);
    } else if (requestedSavedSelection && data.resume === null) removeStorage(playerSelectionKey);
  }
  if (data.resume) continueLookup = data.resume;
  else if (data.resume === null) {
    continueLookup = null;
    if (requestedContinuation && samePlayerSelection(readStorage(continueRecordingKey, ""), requestedContinuation)) {
      removeStorage(continueRecordingKey);
    }
  }
  syncContinueListening();
}
function scheduleLibraryPoll() {
  clearTimeout(pollTimer);
  if (!document.hidden && !libraryBusy) {
    const delay = !serverAvailable || activeJob || cleanupPending ? 2000 : 12000;
    pollTimer = setTimeout(refreshLibrary, delay);
  }
}
async function refreshLibrary(fresh = false, locateChapter = null) {
  // A successful write can make an already-running read older than the
  // state on screen, even when both reads use the same page offset.
  if (fresh) libraryRevision += 1;
  if (libraryBusy) {
    const waitingRevision = libraryRevision;
    await libraryPending;
    if (fresh && waitingRevision === libraryRevision) return refreshLibrary(false, locateChapter);
    return;
  }
  let resolvePending;
  libraryPending = new Promise(resolve => { resolvePending = resolve; });
  libraryBusy = true;
  refreshButton.setAttribute("aria-disabled", "true");
  clearTimeout(pollTimer);
  const offset = libraryOffset;
  const revision = libraryRevision;
  const search = libraryQuery;
  const isCurrent = () => revision === libraryRevision && offset === libraryOffset;
  const requestedSelection = selected;
  let activityUpdated = false;
  try {
    const query = new URLSearchParams({offset, limit: 20});
    for (const id of new Set([notionSelection?.job.id, previewJob, previewLoaded, activitySpotlightId])) {
      if (id) query.append("track_job", id);
    }
    if (locateChapter !== null) query.set("locate_chapter", locateChapter);
    const saved = requestedSelection
      ? {id: requestedSelection.chapter.id, job: requestedSelection.job.id}
      : selectionRestored ? null : readStorage(playerSelectionKey);
    const offered = focusedReadyShortcut();
    const readyLookup = offered && !chapterCards.has(offered.chapter.id) ? {id: offered.chapter.id, job: offered.job.id} : null;
    const continuation = saved || readyLookup ? null : readStorage(continueRecordingKey, "");
    const lookup = saved || readyLookup || continuation;
    if (Number.isSafeInteger(lookup?.id) && lookup.id > 0 && Number.isSafeInteger(lookup.job) && lookup.job > 0) {
      query.set("resume_chapter", lookup.id);
      query.set("resume_job", lookup.job);
    }
    let data;
    if (search) {
      try {
        if (search !== failedLibraryQuery) {
          data = await importRequest(`/api/library/search?${query}`, {
            method: "POST", headers: {"Content-Type": "application/json"},
            body: JSON.stringify({query: search}),
          }, {reportConnectionLoss: false});
        }
      } catch (error) {
        if (!navigator.onLine || !isCurrent()) throw error;
      }
      if (!data && isCurrent()) {
        // Keep Library rows and their search error while the shared job state continues to refresh.
        query.set("limit", 1);
        query.delete("offset");
        query.delete("locate_chapter");
        const activity = await importRequest(`/api/library?${query}`, {}, {allowNonJsonError: true});
        if (isCurrent()) {
          syncPausedBookmark();
          renderWorkspaceState(activity, requestedSelection, saved, continuation);
          activityUpdated = true;
          if (!libraryPageRequest) failedLibraryQuery = search;
        }
        throw new Error("Could not load search results.");
      }
    } else {
      data = await importRequest(`/api/library?${query}`, {}, {allowNonJsonError: true});
    }
    if (isCurrent()) {
      if (locateChapter !== null) libraryOffset = data.offset;
      renderLibrary(data, requestedSelection, saved, continuation);
    }
    checkRecoveredImports();
  } catch (error) {
    if (isCurrent() && !activityUpdated) setActivityRefreshProblem(true);
    if (revision === libraryRevision && libraryPageRequest?.offset === offset) {
      const {previous, direction, trigger} = libraryPageRequest;
      libraryOffset = previous;
      libraryPageRequest = null;
      setLibraryPageStatus(serverAvailable
        ? `Could not load the ${direction} page. Choose ${trigger.textContent} to try again.`
        : "Could not load the page. Reconnect to try again.", trigger);
    } else if (revision === libraryRevision) {
      libraryStatus.removeAttribute("data-unfiltered-count");
      if (librarySearchPending || search) {
        showLibrarySearchProblem();
      } else {
        libraryStatus.textContent = serverAvailable
          ? `${error.message} Try refreshing the library.`
          : "Library updates are paused while ChapterCast is disconnected.";
      }
    }
  } finally {
    libraryBusy = false;
    resolvePending();
    refreshButton.removeAttribute("aria-disabled");
    scheduleLibraryPoll();
  }
}
refreshButton.addEventListener("click", () => {
  if (libraryBusy) return;
  failedLibraryQuery = null;
  refreshLibrary(true);
});

function resetLibrarySearch() {
  clearTimeout(librarySearchTimer);
  librarySearchPending = false;
  failedLibraryQuery = null;
  libraryQueryInput.value = "";
  librarySearchClear.hidden = true;
  libraryQuery = "";
  libraryOffset = 0;
  libraryPageRequest = null;
  setLibraryPageStatus("");
}

function applyLibrarySearch() {
  clearTimeout(librarySearchTimer);
  const query = libraryQueryInput.value.trim();
  if (query === libraryQuery) return;
  libraryQuery = query;
  libraryOffset = 0;
  libraryPageRequest = null;
  updateLibrarySearch();
}

function updateLibrarySearch({retrying = false} = {}) {
  librarySearchPending = true;
  failedLibraryQuery = null;
  setLibraryPageStatus("");
  libraryNoResults.hidden = true;
  libraryPagination.hidden = true;
  libraryStatus.removeAttribute("data-unfiltered-count");
  if (serverAvailable) {
    if (!retrying) librarySearchProblem.hidden = true;
    libraryList.hidden = !chapterCards.size;
    syncContinueListening();
    const loading = !libraryQuery ? "Loading library…"
      : narrationSearchId(libraryQuery) === null ? "Searching chapter titles…" : "Finding narration…";
    libraryStatus.textContent = loading + loadedLibraryNotice();
  } else {
    showLibrarySearchProblem();
  }
  return refreshLibrary(true);
}

function showLibrarySearchProblem() {
  librarySearchRetry.textContent = libraryQuery ? "Retry search" : "Retry library";
  libraryStatus.textContent = "";
  libraryList.hidden = !chapterCards.size;
  const message = serverAvailable
    ? libraryQuery ? "Could not load search results." : "Could not load the library."
    : libraryQuery ? "Search is paused while ChapterCast is disconnected."
      : "Library updates are paused while ChapterCast is disconnected.";
  const detail = message + loadedLibraryNotice();
  const changed = librarySearchProblem.hidden || librarySearchError.textContent !== detail;
  librarySearchProblem.hidden = false;
  if (changed) librarySearchError.textContent = detail;
  syncContinueListening();
  if (changed) revealSearchFeedback(librarySearchProblem);
}
function loadedLibraryNotice() {
  if (!chapterCards.size) return "";
  return renderedLibraryQuery ? " Showing previous search results." : " Showing the last loaded chapters.";
}

function setLibrarySearchOpen(open) {
  librarySearch.hidden = !open;
  librarySearchToggle.setAttribute("aria-expanded", String(open));
}
librarySearchToggle.addEventListener("click", () => {
  const opening = librarySearch.hidden;
  setLibrarySearchOpen(opening);
  if (opening) {
    libraryQueryInput.focus();
  } else {
    const wasFiltering = !!libraryQuery;
    resetLibrarySearch();
    if (wasFiltering) updateLibrarySearch();
  }
});

libraryQueryInput.addEventListener("input", event => {
  librarySearchClear.hidden = !libraryQueryInput.value;
  clearTimeout(librarySearchTimer);
  if (!event.isComposing) librarySearchTimer = setTimeout(applyLibrarySearch, 180);
});
librarySearch.addEventListener("submit", event => {
  event.preventDefault();
  applyLibrarySearch();
});
librarySearchClear.addEventListener("click", () => {
  libraryQueryInput.value = "";
  libraryQueryInput.focus();
  librarySearchClear.hidden = true;
  applyLibrarySearch();
});
librarySearchRetry.addEventListener("click", async () => {
  if (librarySearchRetry.getAttribute("aria-disabled") === "true") return;
  librarySearchRetry.setAttribute("aria-disabled", "true");
  try {
    await updateLibrarySearch({retrying: true});
  } finally {
    librarySearchRetry.removeAttribute("aria-disabled");
  }
});

function setLibraryPageStatus(message, trigger) {
  libraryPageStatus.classList.toggle("visually-hidden", !message);
  libraryPageStatus.textContent = message;
  if (trigger && document.activeElement === trigger) libraryPagination.scrollIntoView({block: "nearest"});
}

for (const [id, delta] of [["library-previous", -20], ["library-next", 20]]) {
  document.getElementById(id).addEventListener("click", event => {
    if (libraryPageRequest) return;
    const direction = delta > 0 ? "next" : "previous";
    libraryPageRequest = {
      previous: libraryOffset,
      offset: Math.max(0, libraryOffset + delta),
      trigger: event.currentTarget,
      direction,
    };
    setLibraryPageStatus(`Loading the ${direction} page…`, event.currentTarget);
    libraryOffset = libraryPageRequest.offset;
    refreshLibrary(true);
  });
}

const player = document.getElementById("chapter-player");
const playerSection = document.getElementById("player-section");
const playerTitle = document.getElementById("player-title");
const playerFullDetails = document.getElementById("player-full-details");
const playerFullTitle = document.getElementById("player-full-title");
const playerFullFile = document.getElementById("player-full-file");
const playerFullSource = document.getElementById("player-full-source");
const playerChapterIdentity = document.getElementById("player-chapter-identity");
const playerChapterFile = document.getElementById("player-chapter-file");
const playerChapterSource = document.getElementById("player-chapter-source");
const playerChapterDate = document.getElementById("player-chapter-date");
const playerExcerptButton = document.getElementById("player-opening-lines");
const playerExcerpt = document.getElementById("player-excerpt");
const playerOpeningLines = openingLines(playerExcerptButton, playerExcerpt);
const playerRecording = document.getElementById("player-recording");
const playerTitleMore = document.getElementById("player-title-more");
const playerStatus = document.getElementById("player-status");
const positionStatus = document.getElementById("position-status");
const seek = document.getElementById("seek");
const rate = document.getElementById("playback-rate");
const format = document.getElementById("playback-format");
const playerFormatOffline = document.getElementById("player-format-offline");
const toggle = document.getElementById("player-toggle");
const toggleLabel = document.getElementById("player-toggle-label");
const toggleIcon = document.getElementById("player-toggle-icon");
const quickPlayer = document.getElementById("quick-player");
const quickRecording = document.getElementById("quick-player-recording");
const quickRecordingNumber = document.getElementById("quick-player-recording-number");
const quickNarration = document.getElementById("quick-player-narration");
const quickSource = document.getElementById("quick-player-source");
const quickCopy = document.getElementById("quick-player-copy");
const quickCompactCopy = document.getElementById("quick-player-compact-copy");
const quickFile = document.getElementById("quick-player-file");
const quickFilenameText = document.getElementById("quick-player-file-label");
const quickOpen = document.getElementById("quick-player-open");
const playerReturn = document.getElementById("player-return");
const playerExits = document.getElementById("player-exits");
const playerStop = document.getElementById("player-stop");
const playerDismiss = document.getElementById("player-dismiss");
const activityPlayerDialog = document.getElementById("activity-player-dialog");
let playerReturnOffset = null;
let playerReturnOpener = null;
const quickToggle = document.getElementById("quick-player-toggle");
const quickPlayerStatus = document.getElementById("quick-player-status");
const quickRecovery = document.getElementById("quick-player-recovery");
const quickTryFormat = document.getElementById("quick-player-try-format");
const skipBack = document.getElementById("skip-back");
const skipForward = document.getElementById("skip-forward");
const playerOptions = document.getElementById("player-more");
const playerDownload = document.getElementById("player-download");
const playerDownloads = document.getElementById("player-downloads");
const playerSettings = document.getElementById("player-settings");
const playerDrawers = [[playerDownload, playerDownloads], [playerOptions, playerSettings]];
const playerSelectionKey = "chaptercast-selected";
const continueRecordingKey = "chaptercast-continue";
let selected = null;
let rememberedSelection = null;
let playerOpener = null;
let selectionRestored = false;
let restorePosition = 0;
let saveReady = false;
let lastSaved = 0;
let positionChangedAt = null;
let bookmarkObservedAt = 0;
let mediaLoad = 0;
let bufferingNotice;
let streamFailures = 0;
let scrubbing = false;
const shortViewport = window.matchMedia("(max-height: 39rem)");
const shortPortrait = window.matchMedia("(width < 36rem) and (max-height: 42rem) and (orientation: portrait)");
const compactImportViewport = window.matchMedia("(width < 36rem) and (orientation: portrait)");
const workspaceScroll = document.getElementById("workspace");
const workspaceHeader = document.querySelector(".app-header");
const layoutPanels = [...workspaceScroll.parentElement.children].filter(node =>
  node.matches(".app-header, .notice, #active-progress, .player"));
const pageScrollLayout = () => document.documentElement.hasAttribute("data-page-scroll");
function syncReadingHeader(scrollPage, minWorkspaceHeight) {
  const root = document.documentElement;
  const headerHeight = workspaceHeader.offsetHeight;
  if (root.style.getPropertyValue("--workspace-header-height") !== `${headerHeight}px`) {
    root.style.setProperty("--workspace-header-height", `${headerHeight}px`);
  }
  root.toggleAttribute("data-sticky-reading", scrollPage && playerReturnOffset === null && importView.hidden
    && innerHeight - headerHeight >= minWorkspaceHeight);
}
function syncWorkspaceLayout() {
  const main = getComputedStyle(workspaceScroll.parentElement);
  const offsets = parseFloat(main.paddingTop) + parseFloat(main.paddingBottom);
  const visible = layoutPanels.filter(panel => !panel.hidden);
  // Measure the docked layout even when the player is in the page scroll.
  const reserved = visible.reduce((height, panel) => height + (panel === playerSection
    ? Math.min(panel.offsetHeight, innerHeight * 0.49) : panel.offsetHeight), offsets);
  const minWorkspaceHeight = 9 * parseFloat(getComputedStyle(document.documentElement).fontSize);
  const compactImport = selected && !importView.hidden && compactImportViewport.matches;
  const scrollPage = shortViewport.matches || shortPortrait.matches
    || compactImport
    || innerHeight - reserved - visible.length * parseFloat(main.rowGap) < minWorkspaceHeight;
  syncReadingHeader(scrollPage, minWorkspaceHeight);
  const wasPageScroll = pageScrollLayout();
  if (scrollPage !== wasPageScroll) {
    // Docked scrolling starts at the workspace. Page scrolling also includes the header.
    const restorePosition = !scrollPage && playerReturnOffset !== null;
    const offset = wasPageScroll ? playerReturnOffset ?? -workspaceScroll.getBoundingClientRect().top : workspaceScroll.scrollTop;
    const focused = document.activeElement;
    const activityPlayerOpen = activityPlayerDialog.open;
    document.documentElement.toggleAttribute("data-page-scroll", scrollPage);
    if (scrollPage) {
      const workspaceStart = workspaceScroll.getBoundingClientRect().top + window.scrollY;
      window.scrollTo(0, offset > 0 ? workspaceStart + offset : 0);
    } else {
      if (restorePosition) {
        clearPlayerReturn();
        if (playerExits.contains(focused)) fullPlayerFocusTarget().focus({preventScroll: true});
        else if (activityPlayerOpen && playerSection.contains(focused)) focused.focus({preventScroll: true});
      }
      workspaceScroll.scrollTop = Math.max(0, offset);
    }
  }
  syncQuickPlayer();
}
function syncImportFeedbackPlayer() {
  const compact = pageScrollLayout() && !importView.hidden && !quickPlayer.hidden;
  const textErrorVisible = compact && !chapterTextError.hidden;
  let feedbackHeight = 0;
  if (compact && (textErrorVisible || !chapterFileError.hidden)) {
    const error = textErrorVisible ? chapterTextError : chapterFileError;
    const field = textErrorVisible ? chapterText : fileInput;
    feedbackHeight = error.getBoundingClientRect().bottom - field.labels[0].getBoundingClientRect().top;
  }
  if (compact && !importConnection.hidden) {
    const recoveryHeight = submit.getBoundingClientRect().bottom - importConnection.getBoundingClientRect().top;
    feedbackHeight = Math.max(feedbackHeight, recoveryHeight);
  }
  const needsRoom = compact && feedbackHeight > 0 && feedbackHeight + quickPlayer.offsetHeight
    + (parseFloat(getComputedStyle(quickPlayer).bottom) || 0) + 16 > innerHeight;
  document.documentElement.toggleAttribute("data-import-player-in-flow", needsRoom);
}
function revealRecordingHistory(trigger, recording) {
  if (!recording) return;
  const pageScroll = pageScrollLayout();
  const scrollArea = pageScroll ? document.scrollingElement : workspaceScroll;
  const top = pageScroll ? 0 : workspaceScroll.getBoundingClientRect().top;
  const bottom = pageScroll
    ? quickPlayer.hidden ? innerHeight : quickPlayer.getBoundingClientRect().top
    : workspaceScroll.getBoundingClientRect().bottom;
  if (recording.querySelector(".job-description").getBoundingClientRect().bottom <= bottom) return;
  const room = trigger.getBoundingClientRect().top - top - 8;
  const offset = Math.min(recording.getBoundingClientRect().bottom - bottom + 8, room);
  if (offset > 0) scrollArea.scrollBy(0, offset);
}
function revealSearchFeedback(feedback) {
  requestAnimationFrame(() => {
    if (!librarySearch.contains(document.activeElement) || !feedback.getClientRects().length) return;
    const scrollArea = pageScrollLayout() ? document.scrollingElement : workspaceScroll;
    // Reserve room for the compact player even if it is about to replace the full controls.
    const playerClearance = parseFloat(getComputedStyle(scrollArea).scrollPaddingBottom) || 0;
    const top = workspaceViewportTop() + 8;
    const bottom = Math.min(workspaceViewportBottom(), innerHeight - playerClearance) - 8;
    const input = libraryQueryInput.getBoundingClientRect();
    const covered = Math.max(input.bottom, feedback.getBoundingClientRect().bottom) - bottom;
    const inputRoom = input.top - top;
    const offset = Math.min(Math.max(0, covered), inputRoom);
    if (offset) scrollArea.scrollBy(0, offset);
  });
}
function syncQuickPlayer() {
  if (activityPlayerDialog.open) {
    quickPlayer.hidden = true;
    syncImportFeedbackPlayer();
    return;
  }
  const active = document.activeElement;
  const compactHasFocus = quickPlayer.contains(active);
  if (!selected || !pageScrollLayout()) {
    quickPlayer.hidden = true;
    syncImportFeedbackPlayer();
    playerSection.removeAttribute("data-compact-only");
    if (selected && compactHasFocus) fullPlayerFocusTarget().focus({preventScroll: true});
    return;
  }
  const target = fullPlayerFocusTarget();
  const transport = target.getBoundingClientRect();
  const transportInView = transport.height > 0 && transport.top >= workspaceViewportTop() && transport.bottom <= innerHeight;
  const fullHasFocus = playerSection.contains(active);
  const focusedPlayerControl = fullHasFocus && intersectsViewport(active);
  const readingDetails = [playerFullDetails, playerExcerpt].some(detail => {
    return !detail.hidden && intersectsViewport(detail);
  });
  quickPlayer.hidden = transportInView || focusedPlayerControl || (readingDetails && !compactHasFocus);
  syncImportFeedbackPlayer();
  playerSection.toggleAttribute("data-compact-only", !quickPlayer.hidden && transport.bottom > innerHeight);
  if (transportInView && compactHasFocus) {
    target.focus({preventScroll: true});
  } else if (!quickPlayer.hidden && fullHasFocus) {
    const compactTarget = active === toggle && !quickToggle.disabled ? quickToggle : quickOpen;
    compactTarget.focus({preventScroll: true});
  }
}
function intersectsViewport(element) {
  const {top, bottom} = element.getBoundingClientRect();
  return bottom > top && bottom > workspaceViewportTop() && top < innerHeight;
}
function fullPlayerFocusTarget() { return transportUnavailable(player) ? playerReconnect : toggle; }
const playerObserver = new IntersectionObserver(syncQuickPlayer, {threshold: [0, 1]});
playerObserver.observe(toggle);
playerObserver.observe(playerReconnect);
playerObserver.observe(playerTitle);
playerObserver.observe(playerFullDetails);
playerObserver.observe(playerExcerpt);
const workspaceLayoutObserver = new ResizeObserver(syncWorkspaceLayout);
for (const panel of layoutPanels) workspaceLayoutObserver.observe(panel);
let listeningLayoutFrame = 0;
function measureListeningLayout() {
  if (listeningLayoutFrame) return;
  listeningLayoutFrame = requestAnimationFrame(() => {
    listeningLayoutFrame = 0;
    syncContinueListening();
    syncExactAttemptTitle();
  });
}
const listeningLayoutObserver = new ResizeObserver(measureListeningLayout);
for (const panel of [workspaceScroll, workspaceHeader, notionEntry, libraryList]) listeningLayoutObserver.observe(panel);
new ResizeObserver(([entry]) => {
  const height = entry.target.offsetHeight;
  if (height) document.documentElement.style.setProperty("--quick-player-height", `${height}px`);
}).observe(quickPlayer);
document.addEventListener("focusin", ({target}) => {
  if (!pageScrollLayout() || !target.matches(":focus-visible")
      || workspaceHeader.contains(target) || quickPlayer.contains(target) || target.closest("dialog")) return;
  syncQuickPlayer();
  const visibleBottom = workspaceViewportBottom();
  const visibleTop = workspaceViewportTop();
  const bounds = target.getBoundingClientRect();
  const context = target.closest(".job-controls")?.querySelector(".exact-attempt-context");
  const contextBounds = context?.getBoundingClientRect();
  if (contextBounds?.height && bounds.bottom - contextBounds.top + 12 <= visibleBottom - visibleTop) {
    const minimumScroll = bounds.bottom + 6 - visibleBottom;
    const maximumScroll = contextBounds.top - visibleTop - 6;
    const offset = minimumScroll > 0 ? minimumScroll : Math.min(0, maximumScroll);
    if (offset) {
      window.scrollBy(0, offset);
      syncQuickPlayer();
    }
  } else if (bounds.height < visibleBottom - visibleTop && (bounds.top < visibleTop + 6 || bounds.bottom + 6 > visibleBottom)) {
    target.scrollIntoView({block: "center"});
    syncQuickPlayer();
  }
});
window.addEventListener("resize", syncWorkspaceLayout);
window.addEventListener("resize", measureListeningLayout);
shortViewport.addEventListener("change", syncWorkspaceLayout);
shortPortrait.addEventListener("change", syncWorkspaceLayout);
compactImportViewport.addEventListener("change", syncWorkspaceLayout);
quickPlayer.addEventListener("focusout", ({relatedTarget}) => {
  if (!quickPlayer.contains(relatedTarget)) requestAnimationFrame(syncQuickPlayer);
});
quickToggle.addEventListener("click", () => toggle.click());
function revealFullPlayer() {
  const target = fullPlayerFocusTarget();
  playerSection.removeAttribute("data-compact-only");
  if (activityPlayerDialog.open) {
    target.scrollIntoView({block: "nearest"});
  } else if (pageScrollLayout()) {
    const playerTop = playerSection.getBoundingClientRect().top;
    const viewportTop = workspaceViewportTop();
    const bounds = target.getBoundingClientRect();
    if (bounds.bottom - playerTop <= innerHeight - viewportTop - 24) {
      window.scrollBy(0, playerTop - viewportTop - 12);
    } else {
      window.scrollBy(0, (bounds.top + bounds.bottom - viewportTop - innerHeight) / 2);
    }
  }
  target.focus({preventScroll: true});
  syncQuickPlayer();
}
function clearPlayerReturn() {
  const wasExpanded = playerReturnOffset !== null;
  playerReturnOffset = null;
  playerReturnOpener = null;
  playerExits.hidden = true;
  playerStop.hidden = true;
  playerDismiss.hidden = false;
  if (activityPlayerDialog.open) {
    workspaceScroll.before(playerSection);
    activityPlayerDialog.close();
    playerSection.scrollTop = 0;
  }
  if (wasExpanded && pageScrollLayout()) syncReadingHeader(true, 9 * parseFloat(getComputedStyle(document.documentElement).fontSize));
}
function openFullPlayer(opener = document.activeElement) {
  if (pageScrollLayout()) {
    if (playerReturnOffset === null) {
      playerReturnOffset = -workspaceScroll.getBoundingClientRect().top;
      playerReturnOpener = opener;
    }
    document.documentElement.removeAttribute("data-sticky-reading");
    const workspaceName = { "tab-library": "Library", "tab-generate": "Import", "tab-activity": "Activity" }[
      document.querySelector('nav [aria-selected="true"]')?.id
    ];
    playerReturn.textContent = `Back to ${workspaceName}`;
    playerExits.hidden = false;
    if (workspaceName === "Activity" && !activityPlayerDialog.open) {
      playerSection.removeAttribute("data-compact-only");
      playerStop.hidden = false;
      playerDismiss.hidden = true;
      activityPlayerDialog.append(playerSection);
      const target = fullPlayerFocusTarget();
      target.setAttribute("autofocus", "");
      activityPlayerDialog.showModal();
      target.removeAttribute("autofocus");
    }
  }
  revealFullPlayer();
}
function restorePlayerWorkspacePosition(offset) {
  if (pageScrollLayout()) {
    const workspaceStart = workspaceScroll.getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, workspaceStart + offset);
  } else {
    workspaceScroll.scrollTop = Math.max(0, offset);
  }
}
function workspacePosition() {
  return pageScrollLayout() ? -workspaceScroll.getBoundingClientRect().top : workspaceScroll.scrollTop;
}
function workspaceViewportTop() {
  if (!pageScrollLayout()) return workspaceScroll.getBoundingClientRect().top;
  return document.documentElement.hasAttribute("data-sticky-reading")
    ? workspaceHeader.offsetHeight + (parseFloat(getComputedStyle(workspaceHeader).top) || 0) : 0;
}
function workspaceViewportBottom() {
  if (!pageScrollLayout()) return workspaceScroll.getBoundingClientRect().bottom;
  return quickPlayer.hidden || document.documentElement.hasAttribute("data-import-player-in-flow")
    ? innerHeight : quickPlayer.getBoundingClientRect().top;
}
function readReadingPosition(view) {
  const offset = playerReturnOffset ?? workspacePosition();
  const atTop = pageScrollLayout() ? playerReturnOffset === null && window.scrollY === 0 : offset === 0;
  if (atTop) return null;
  const top = workspaceViewportTop();
  const list = document.getElementById(readingLists[view]);
  const row = [...list.children].find(item => !item.hidden && item.getBoundingClientRect().bottom > top);
  return {offset, row, distance: row ? row.getBoundingClientRect().top - top : 0};
}
function restoreReadingPosition(view) {
  const {offset, row, distance} = readingPositions.get(view);
  const bounds = row?.getBoundingClientRect();
  const target = bounds?.height
    ? workspacePosition() + bounds.top - workspaceViewportTop() - distance
    : offset;
  restorePlayerWorkspacePosition(target);
  syncQuickPlayer();
}
function focusVisibleWorkspaceContent(opener) {
  const view = workspaceScroll.querySelector('[role="tabpanel"]:not([hidden])');
  const viewport = {top: workspaceViewportTop(), bottom: workspaceViewportBottom()};
  const isVisible = control => {
    if (!control || !view.contains(control) || control.matches(":disabled")) return false;
    const bounds = control.getBoundingClientRect();
    return bounds.height > 0 && bounds.top >= viewport.top + 6 && bounds.bottom <= viewport.bottom - 6;
  };
  const target = isVisible(opener) ? opener
    : [...view.querySelectorAll("h2[tabindex], h3[tabindex]")].find(isVisible)
      || [...view.querySelectorAll("button:not(.destructive), a[href], input, select, textarea")].find(isVisible)
      || view;
  target.focus({preventScroll: true});
}
function returnFromFullPlayer() {
  if (playerReturnOffset === null) return;
  const offset = playerReturnOffset;
  const opener = playerReturnOpener;
  clearPlayerReturn();
  expandPlayerDrawer();
  if (pageScrollLayout()) {
    restorePlayerWorkspacePosition(offset);
    // Release full-player focus so it cannot keep the compact controls hidden.
    document.activeElement.blur();
    syncQuickPlayer();
    if (workspaceScroll.contains(opener)) focusVisibleWorkspaceContent(opener);
    else (quickPlayer.hidden ? fullPlayerFocusTarget() : quickOpen).focus({preventScroll: true});
  }
}
quickOpen.addEventListener("click", () => openFullPlayer(quickOpen));
playerReturn.addEventListener("click", returnFromFullPlayer);
activityPlayerDialog.addEventListener("cancel", event => {
  event.preventDefault();
  returnFromFullPlayer();
});
playerSection.addEventListener("keydown", event => {
  if (event.key !== "Escape" || event.defaultPrevented || playerReturnOffset === null) return;
  event.preventDefault();
  returnFromFullPlayer();
});
function syncTitleDisclosure() {
  if (playerSection.hidden) return;
  const expanded = playerTitleMore.getAttribute("aria-expanded") === "true";
  const dateHidden = playerChapterDate.textContent && getComputedStyle(playerChapterDate).display === "none";
  const titleClipped = playerTitle.scrollHeight > playerTitle.clientHeight + 1;
  playerFullTitle.hidden = !titleClipped && !playerChapterIdentity.hidden;
  const truncated = titleClipped || playerChapterFile.scrollWidth > playerChapterFile.clientWidth + 1 || dateHidden;
  if (!expanded && !truncated && document.activeElement === playerTitleMore) playerTitle.focus({preventScroll: true});
  playerTitleMore.hidden = !expanded && !truncated;
  const noun = playerChapterIdentity.hidden ? "full title" : "full details";
  const label = `${expanded ? "Hide" : "Show"} ${noun}`;
  if (playerTitleMore.textContent !== label) playerTitleMore.textContent = label;
}
function expandPlayerTitle(expanded) {
  playerTitleMore.setAttribute("aria-expanded", String(expanded));
  playerFullDetails.hidden = !expanded;
  syncTitleDisclosure();
  syncQuickPlayer();
}
function revealPlayerDetails(detail, trigger) {
  if (detail.hidden) return;
  const pageScroll = pageScrollLayout() && !activityPlayerDialog.open;
  const scrollArea = pageScroll ? document.scrollingElement : playerSection;
  const viewport = pageScroll ? {top: 0, bottom: innerHeight} : playerSection.getBoundingClientRect();
  const box = detail.getBoundingClientRect();
  const hiddenStart = Math.min(box.bottom, box.top + 48) + 8 - viewport.bottom;
  const room = trigger.getBoundingClientRect().top - viewport.top - 8;
  const offset = Math.min(hiddenStart, room);
  if (offset > 0) scrollArea.scrollBy(0, offset);
}
playerTitleMore.addEventListener("click", () => {
  expandPlayerTitle(playerFullDetails.hidden);
  revealPlayerDetails(playerFullDetails, playerTitleMore);
});
playerExcerptButton.addEventListener("click", () => revealPlayerDetails(playerExcerpt, playerExcerptButton));
new ResizeObserver(syncTitleDisclosure).observe(playerTitle);
function readStorage(key, message = "Browser storage is unavailable. Position cannot be restored after reload.") {
  try { return JSON.parse(localStorage.getItem(key)); }
  catch { if (message) positionStatus.textContent = message; return null; }
}
function writeStorage(key, value, message = "Browser storage is unavailable or full. Position cannot be saved after reload.") {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch { if (message) positionStatus.textContent = message; }
}
function positionKey(chapter = selected.chapter, job = selected.job) { return `chaptercast-position-${chapter.id}-job-${job.id}`; }
function playbackPreferenceKey(preference, chapter, job) {
  return `${positionKey(chapter, job)}-${preference}`;
}
function legacyPositionKey(chapter, job) { return `chaptercast-position-${chapter.id}-${job.content_key}-${job.settings_key}`; }
function savedPosition(chapter, job) {
  return readStorage(positionKey(chapter, job)) || readStorage(legacyPositionKey(chapter, job));
}
function hasUnfinishedPosition(job, seconds) {
  const duration = Math.max(...job.outputs.map(output => output.duration_seconds || 0));
  return Number.isFinite(seconds) && seconds >= 1 && seconds < duration - .1;
}
function lastUnfinishedRecording(card) {
  let recording = null;
  let newest = -1;
  for (const job of card.chapter.jobs) {
    if (job.status !== "completed" || !job.outputs.length) continue;
    const position = savedPosition(card.chapter, job);
    if (!hasUnfinishedPosition(job, position?.seconds)) continue;
    const savedAt = Number.isFinite(position.savedAt) ? position.savedAt : 0;
    if (savedAt > newest) {
      recording = job;
      newest = savedAt;
    }
  }
  return recording;
}
function firstPlayBelowFold(button) {
  const action = button.getBoundingClientRect();
  if (!action.height) return false;
  const card = continuePanel.getBoundingClientRect();
  // Compare with the first screen as if the optional shortcut were absent.
  const shortcutSpace = card.height ? card.height + parseFloat(getComputedStyle(continuePanel).marginBottom) : 0;
  const scrollOffset = pageScrollLayout() ? window.scrollY : workspaceScroll.scrollTop;
  return action.bottom + scrollOffset - shortcutSpace > workspaceViewportBottom() + 1;
}

function focusedReadyShortcut() {
  return continuePanel.contains(document.activeElement) && continuePanel.hasAttribute("data-ready-shortcut")
    ? continueRecording : null;
}

function syncContinueListening() {
  const focused = continuePanel.contains(document.activeElement);
  const offered = focusedReadyShortcut();
  const canOfferRecording = !selected && !libraryQuery && !libraryList.hidden;
  continueRecording = null;
  if (canOfferRecording && offered) {
    const card = chapterCards.get(offered.chapter.id);
    const job = card?.jobs.get(offered.job.id)?.job;
    if (job?.status === "completed" && job.outputs.length) continueRecording = {chapter: card.chapter, job};
    else if (!card) {
      continueRecording = [readyBeyondPage, continueLookup].find(entry =>
        entry?.chapter.id === offered.chapter.id && entry.job.id === offered.job.id) ?? null;
    }
  } else if (canOfferRecording) {
    const candidates = [...queueCards.values()];
    if (continueLookup) candidates.push(continueLookup);
    for (const card of chapterCards.values()) {
      const job = lastUnfinishedRecording(card);
      if (job) candidates.push({chapter: card.chapter, job});
    }
    let mostRecent = -1;
    for (const {chapter, job} of candidates) {
      if (job.preview || job.status !== "completed" || !job.outputs.length) continue;
      const position = savedPosition(chapter, job);
      const savedAt = Number.isFinite(position?.savedAt) ? position.savedAt : 0;
      if (savedAt > mostRecent && hasUnfinishedPosition(job, position?.seconds)) {
        continueRecording = {chapter, job};
        mostRecent = savedAt;
      }
    }
  }
  if (!continueRecording && !offered && canOfferRecording && !libraryOffset && !renderedLibraryQuery) {
    const firstPlay = libraryList.querySelector(".library-play-action:not([hidden])");
    if (firstPlay && firstPlayBelowFold(firstPlay)) {
      const card = [...chapterCards.values()].find(({play}) => play === firstPlay);
      if (card?.playbackJob) continueRecording = {chapter: card.chapter, job: card.playbackJob};
    } else if (!firstPlay) continueRecording = readyBeyondPage;
  }
  continuePanel.hidden = !continueRecording;
  if (continueRecording) {
    const {chapter, job} = continueRecording;
    const details = playbackPresentation(chapter, job);
    const heading = details.time ? "Continue listening" : "Ready to listen";
    continuePanel.toggleAttribute("data-ready-shortcut", !details.time);
    if (continueHeading.textContent !== heading) continueHeading.textContent = heading;
    const filename = chapter.same_title ? chapter.source_filename || "" : "";
    const filenameChanged = setFilenameTail(continueFile, filename);
    const titleChanged = continueTitle.textContent !== chapter.title;
    if (titleChanged) continueTitle.textContent = chapter.title;
    if (titleChanged || filenameChanged) expandContinueTitle(false);
    continueTitle.title = chapter.title;
    const identity = chapterIdentityText(chapter, !filename);
    if (continueIdentity.textContent !== identity) continueIdentity.textContent = identity;
    continueIdentity.hidden = !identity;
    if (identity) continuePlay.setAttribute("aria-describedby", filename ? `${continueFile.id} ${continueIdentity.id}` : continueIdentity.id);
    else continuePlay.removeAttribute("aria-describedby");
    if (continueTime.textContent !== details.time) continueTime.textContent = details.time;
    const voice = VOICE_NAMES[job.voice] || job.voice;
    const voiceLabel = voice ? narrationSummary(job) : "";
    if (continueVoice.textContent !== voiceLabel) continueVoice.textContent = voiceLabel;
    const speed = Number.isFinite(job.speed) ? ` at ${job.speed}×` : "";
    const narrator = voice ? `, narrated by ${voice}${speed}` : "";
    updatePlaybackButton(continuePlay, `recording ${job.id} of ${chapter.title}${narrator}`, details);
    syncContinueTitleDisclosure();
  } else if (focused && !selected) {
    focusLibraryHeading();
  }
}
function playbackPresentation(chapter, job, previous = false) {
  const current = selected?.chapter.id === chapter.id && selected.job.id === job.id;
  const seconds = current ? restorePosition : savedPosition(chapter, job)?.seconds;
  const playing = current && !player.paused && !player.ended && !player.error;
  if (playing) return {label: "Open player", time: "", status: "Playing"};
  if (current && !serverAvailable) {
    const status = hasUnfinishedPosition(job, seconds) ? `Continue at ${timeLabel(seconds)}` : undefined;
    return {label: "Open player", time: "", status};
  }
  if (hasUnfinishedPosition(job, seconds)) {
    const time = timeLabel(seconds);
    return {label: previous ? "Resume previous" : "Resume", time, status: `Continue at ${time}`};
  }
  return {label: previous ? "Play previous" : "Play", time: ""};
}
function updatePlaybackButton(button, name, {label, time, local = label === "Open player"}) {
  if (button.dataset.playbackLabel !== label) {
    button.dataset.playbackLabel = label;
    if (label === "Open player" && button.classList.contains("library-play-action")) {
      button.replaceChildren(element("span", label, "library-player-label"), element("span", "Player", "library-player-short"));
    } else button.textContent = label;
  }
  const accessibleName = `${label}${time ? ` at ${time}` : ""} – ${name}`;
  if (button.getAttribute("aria-label") !== accessibleName) button.setAttribute("aria-label", accessibleName);
  button.toggleAttribute("data-local-player-action", local);
  syncServerControl(button);
}
function updateGenerationPlayback(card) {
  if (!card) return;
  const {job, chapter} = card;
  const playback = job.status === "completed" && job.outputs.length && !job.preview ? playbackPresentation(chapter, job) : null;
  const {superseded} = card;
  const entry = isNarrationAttempt(job) ? "Attempt" : "Recording";
  if (card.state) {
    const retryState = !superseded && card.retryState;
    const retryLabel = retryState === "running" ? " Retry in progress." : retryState === "queued" ? " Retry queued." : "";
    const sample = job.preview && job.status === "completed" && job.outputs.length;
    const currentSample = sample && card === activitySampleCard;
    const samplePlaying = currentSample && !activitySample.paused && !activitySample.ended && !activitySampleError;
    const sampleStatus = currentSample && activitySampleError ? "Sample audio could not load. Try again or download it."
      : samplePlaying ? "Playing sample" : "Ready to listen";
    const lastUpdate = activityRefreshFailed && activityCategory(job) === "active" ? "Last update · " : "";
    const state = lastUpdate + jobDescription(job, sample ? sampleStatus : playback?.status,
      {includeVoice: false, superseded: superseded || !!retryState}) + retryLabel;
    const formats = ["failed", "queued", "running"].includes(job.status) && job.formats?.length
      ? ` · ${job.formats.map(format => format.toUpperCase()).join(" + ")}` : "";
    const details = `${entry} #${job.id}${job.voice ? ` · ${narrationSummary(job)}` : ""}${formats}`;
    if (card.state.textContent !== state) card.state.textContent = state;
    if (card.details.textContent !== details) card.details.textContent = details;
    if (sample) {
      const label = samplePlaying ? "Pause sample" : "Listen to sample";
      if (card.play.textContent !== label) card.play.textContent = label;
      card.play.setAttribute("aria-label", `${label} – ${narrationSummary(job)}`);
    }
  } else {
    const description = `${card.latestRecording ? "Latest recording · " : ""}${entry} #${job.id} · ${jobDescription(job, playback?.status, {superseded})}`;
    if (card.description.textContent !== description) card.description.textContent = description;
  }
  if (playback && !card.play.hidden) {
    if (card.latestRecording && playback.label !== "Open player") playback.label += " latest";
    updatePlaybackButton(card.play, `recording ${job.id} of ${chapter.title}`, playback);
  }
}
function updateLibraryPlayback(card) {
  if (!card) return;
  const {chapter} = card;
  const current = selected?.chapter.id === chapter.id;
  if (current) card.item.setAttribute("aria-current", "true");
  else card.item.removeAttribute("aria-current");
  const loadedJob = current ? card.jobs.get(selected.job.id)?.job : null;
  const job = card.requestedRecording ?? (loadedJob?.status === "completed" && loadedJob.outputs.length ? loadedJob
    : card.ready && (lastUnfinishedRecording(card) || card.ready));
  card.playbackJob = job;
  const downloadSignature = JSON.stringify(job?.outputs || []);
  if (card.downloadSignature !== downloadSignature) {
    if (job) downloadLinks(card.downloads.panel, job);
    else card.downloads.panel.replaceChildren();
    card.downloadSignature = downloadSignature;
  }
  const alternate = !!card.requestedRecording || job !== card.ready;
  const recordingName = alternate ? `recording ${job.id} of ${chapter.title}` : chapter.title;
  const downloadLabel = `Download – ${recordingName}`;
  if (card.downloads.button.getAttribute("aria-label") !== downloadLabel) card.downloads.button.setAttribute("aria-label", downloadLabel);
  const latest = chapter.jobs[0];
  if (!job) {
    const canGenerate = !card.narrationActions.hidden && !["queued", "running"].includes(latest?.status);
    const description = chapter.narration_problem
      || (latest ? jobDescription(latest, undefined, {includeVoice: !canGenerate}) : "Ready to generate");
    if (card.description.textContent !== description) card.description.textContent = description;
    return;
  }
  const previous = !alternate && latest.id !== job.id;
  const playback = playbackPresentation(chapter, job, previous);
  const description = alternate ? `Recording #${job.id} · ${jobDescription(job, playback.status)}`
    : !previous && playback.label === "Play" && job.voice ? narrationSummary(job)
    : jobDescription(latest, previous ? undefined : playback.status);
  if (card.description.textContent !== description) card.description.textContent = description;
  if (card.requestedRecording) {
    playback.local = playback.label === "Open player";
    playback.label = `${playback.local ? "Player" : playback.label} #${job.id}`;
  }
  updatePlaybackButton(card.play, recordingName, playback);
}
function updateNotionPlayback() {
  if (!notionSelection || notionPlay.hidden) return;
  const {chapter, job} = notionSelection;
  const current = selected?.job.id === job.id && selected?.chapter.id === chapter.id;
  notionComposer.toggleAttribute("data-recording-selected", current);
  const playback = playbackPresentation(chapter, job);
  updatePlaybackButton(notionPlay, chapter.title, current ? {label: "Go to player", time: "", local: true} : playback);
  const status = playback.status || "Ready to play";
  if (notionLabel.textContent !== status) notionLabel.textContent = status;
}
function updatePlaybackLabels(selection = selected) {
  if (!selection) return;
  const {chapter, job} = selection;
  const card = chapterCards.get(chapter.id);
  updateLibraryPlayback(card);
  updateGenerationPlayback(card?.jobs.get(job.id));
  const activity = queueCards.get(job.id);
  if (activity?.chapter.id === chapter.id) updateGenerationPlayback(activity);
  if (notionSelection?.chapter.id === chapter.id && notionSelection.job.id === job.id) updateNotionPlayback();
  if (bannerRecording?.id === job.id) syncActivityBanner();
}
function removeStorage(key) {
  try { localStorage.removeItem(key); }
  catch { positionStatus.textContent = "Browser storage is unavailable. Saved position could not be cleared."; }
}
function samePlayerSelection(left, right) {
  return left?.id === right?.id && left?.job === right?.job && left?.revision === right?.revision;
}
function rememberPlayerSelection(chapter, job) {
  // The same recording can be explicitly opened by two different tabs.
  rememberedSelection = {id: chapter.id, job: job.id, revision: importHex(crypto.getRandomValues(new Uint8Array(8)))};
  writeStorage(playerSelectionKey, rememberedSelection);
}
function hidePlayer() {
  const focused = document.activeElement;
  const hadFocus = playerSection.contains(focused) || quickPlayer.contains(focused);
  const workspaceOffset = playerReturnOffset;
  const previous = selected;
  saveReady = false;
  selected = null;
  rememberedSelection = null;
  clearPlayerReturn();
  player.pause();
  player.removeAttribute("src");
  player.load();
  playbackStatus("");
  clearChapterCastMediaSession(player);
  expandPlayerDrawer();
  playerSection.hidden = true;
  syncQuickPlayer();
  playerDownloads.replaceChildren();
  format.replaceChildren();
  updatePlaybackLabels(previous);
  syncContinueListening();
  if (workspaceOffset !== null) {
    restorePlayerWorkspacePosition(workspaceOffset);
    syncWorkspaceLayout();
    if (hadFocus) focusVisibleWorkspaceContent(playerOpener);
  } else if (hadFocus) {
    restoreActionFocus(playerOpener);
  }
  playerOpener = null;
}
function dismissPlayer() {
  if (!selected) return;
  const closing = rememberedSelection;
  savePosition(true);
  hidePlayer();
  if (samePlayerSelection(readStorage(playerSelectionKey), closing)) removeStorage(playerSelectionKey);
}
playerDismiss.addEventListener("click", dismissPlayer);
playerStop.addEventListener("click", dismissPlayer);
function expandPlayerDrawer(visible) {
  for (const [control, drawer] of playerDrawers) {
    drawer.hidden = drawer !== visible;
    control.setAttribute("aria-expanded", String(!drawer.hidden));
  }
  syncServerControl(playerDownload);
}
function revealDisclosure(panel, event) {
  if (event.detail === 0 || pageScrollLayout()) {
    const firstControl = panel.querySelector("a[href], select:enabled");
    if (firstControl) {
      firstControl.focus({preventScroll: true});
      firstControl.scrollIntoView({block: "center"});
      return;
    }
  }
  panel.scrollIntoView({block: "nearest"});
}
for (const [control, drawer] of playerDrawers) {
  control.addEventListener("click", event => {
    const opening = drawer.hidden;
    expandPlayerDrawer(opening ? drawer : null);
    if (opening) revealDisclosure(drawer, event);
    syncQuickPlayer();
  });
  function closeOnEscape(event) {
    if (event.key !== "Escape" || drawer.hidden) return;
    event.preventDefault();
    expandPlayerDrawer();
    (control.disabled ? playerOptions : control).focus();
  }
  control.addEventListener("keydown", closeOnEscape);
  drawer.addEventListener("keydown", closeOnEscape);
}
function forgetGeneration(job) {
  // Stop before clearing state, and suppress pause/pagehide saves for this job.
  if (selected?.job.id === job.id) hidePlayer();
  if (activitySampleCard?.job.id === job.id) releaseActivitySample();
  if (previewLoaded === job.id) resetVoicePreview();
  if (previewJob === job.id) {
    previewJob = null;
    if (previewLoaded === null) resetVoicePreview();
  }
  if (continueLookup?.job.id === job.id) continueLookup = null;
  if (readStorage(continueRecordingKey, "")?.job === job.id) removeStorage(continueRecordingKey);
  try {
    const saved = readStorage(playerSelectionKey);
    if (saved?.job === job.id) removeStorage(playerSelectionKey);
    const suffix = `-job-${job.id}`;
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith("chaptercast-position-") &&
          [suffix, `${suffix}-rate`, `${suffix}-format`].some(ending => key.endsWith(ending))) removeStorage(key);
    }
    for (const id of job.chapter_ids || [job.chapter_id]) {
      removeStorage(legacyPositionKey({id}, job));
    }
  } catch { positionStatus.textContent = "Browser storage is unavailable. Saved position could not be cleared."; }
  syncContinueListening();
}
function forgetChapter(chapter, removedJobIds) {
  if (selected?.chapter.id === chapter.id) hidePlayer();
  if (activitySampleCard?.chapter.id === chapter.id) releaseActivitySample();
  if (notionSelection?.chapter.id === chapter.id) clearNotionResult();
  if (reusedRecording?.chapter.id === chapter.id) clearReusedRecording();
  if (continueLookup?.chapter.id === chapter.id) continueLookup = null;
  if (readStorage(continueRecordingKey, "")?.id === chapter.id) removeStorage(continueRecordingKey);
  if (readStorage(playerSelectionKey, "")?.id === chapter.id) removeStorage(playerSelectionKey);
  for (const job of chapter.jobs) {
    if (removedJobIds.includes(job.id)) {
      forgetGeneration(job);
    } else {
      removeStorage(positionKey(chapter, job));
      removeStorage(playbackPreferenceKey("rate", chapter, job));
      removeStorage(playbackPreferenceKey("format", chapter, job));
      removeStorage(legacyPositionKey(chapter, job));
    }
  }
  syncContinueListening();
}
const activitySample = document.getElementById("activity-sample");
let activitySampleCard = null;
let activitySampleError = false;
function stopActivitySample() {
  if (!activitySampleCard) return;
  activitySample.pause();
  clearChapterCastMediaSession(activitySample);
  updateGenerationPlayback(activitySampleCard);
}
function releaseActivitySample() {
  if (!activitySampleCard) return;
  activitySampleError = false;
  stopActivitySample();
  activitySampleCard = null;
  activitySample.removeAttribute("src");
  activitySample.load();
}
function samplePlaybackFailed(card) {
  if (!card || card !== activitySampleCard || !serverAvailable || activitySampleError) return;
  activitySampleError = true;
  activitySample.pause();
  clearChapterCastMediaSession(activitySample);
  updateGenerationPlayback(card);
  narrationAnnouncement.textContent = "Sample audio could not load. Try again or download it.";
}
async function toggleActivitySample(card) {
  if (!serverAvailable) return;
  if (activitySampleCard === card && !activitySample.paused && !activitySampleError) {
    stopActivitySample();
    return;
  }
  if (activitySampleCard !== card || activitySample.error) {
    releaseActivitySample();
    activitySampleCard = card;
    activitySample.src = streamUrl(preferredOutput(card.job));
  }
  activitySampleError = false;
  try {
    await activitySample.play();
  } catch (error) {
    if (error.name !== "AbortError") samplePlaybackFailed(card);
  }
}
function preferredOutput(job) {
  return job.outputs.find(output => output.format === (player.canPlayType('audio/ogg; codecs="opus"') ? "opus" : "m4a")) || job.outputs[0];
}
function streamUrl(output) {
  return `${output.url}?inline=true`;
}
function timeLabel(seconds) {
  const value = Math.max(0, Math.floor(seconds || 0));
  const minutes = Math.floor(value / 60);
  const remainder = String(value % 60).padStart(2, "0");
  return minutes < 60 ? `${minutes}:${remainder}`
    : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${remainder}`;
}
function updateTime() {
  const fromMedia = saveReady && Number.isFinite(player.duration);
  const outputDuration = selected?.job.outputs.find(output => output.format === format.value)?.duration_seconds;
  const duration = fromMedia ? player.duration : outputDuration || 0;
  const seconds = saveReady ? scrubbing ? Number(seek.value) : player.currentTime : restorePosition;
  seek.max = duration || Math.max(1, seconds);
  if (!scrubbing) seek.value = seconds;
  const current = timeLabel(seconds);
  seek.setAttribute("aria-valuetext", duration ? `${current} of ${timeLabel(duration)}` : `${current}, duration unavailable`);
  seek.style.setProperty("--elapsed", `${duration ? Math.min(seconds / duration, 1) * 100 : 0}%`);
  document.getElementById("player-current").textContent = current;
  document.getElementById("player-duration").textContent = duration ? timeLabel(duration) : "—";
}
function savePosition(force = false) {
  if (!selected) return;
  const now = Date.now();
  if (saveReady && Number.isFinite(player.currentTime)) {
    const seconds = player.ended ? 0 : player.currentTime;
    // Loading an existing bookmark can emit several media events without user activity.
    if (Math.abs(seconds - restorePosition) >= .01) {
      restorePosition = seconds;
      positionChangedAt = now;
    }
  }
  if (positionChangedAt === null) return;
  if (!force && now - lastSaved < 2000) return;
  const key = positionKey();
  const stored = savedPosition(selected.chapter, selected.job);
  if (!(stored?.savedAt > positionChangedAt)) {
    lastSaved = now;
    // Keep legacy preferences readable until the listener explicitly replaces each one.
    writeStorage(key, {...stored, job: selected.job.id, seconds: restorePosition, savedAt: positionChangedAt});
    bookmarkObservedAt = positionChangedAt;
    const last = readStorage(continueRecordingKey, "");
    if (hasUnfinishedPosition(selected.job, restorePosition)) {
      if ((last?.id !== selected.chapter.id || last?.job !== selected.job.id)
          && samePlayerSelection(readStorage(playerSelectionKey, ""), rememberedSelection)) {
        writeStorage(continueRecordingKey, {id: selected.chapter.id, job: selected.job.id}, "");
      }
    } else if (last?.id === selected.chapter.id && last.job === selected.job.id) {
      removeStorage(continueRecordingKey);
    }
  }
  positionChangedAt = null;
  updatePlaybackLabels();
}
function syncPausedBookmark() {
  if (!selected || !serverAvailable || !player.paused || scrubbing || player.seeking) return;
  // A fresh seek in this tab must be saved before adopting a bookmark from another tab.
  if (saveReady && !player.ended && Math.abs(player.currentTime - restorePosition) >= .01) return;
  const bookmark = savedPosition(selected.chapter, selected.job);
  if (!Number.isFinite(bookmark?.savedAt) || !Number.isFinite(bookmark.seconds)
      || bookmark.savedAt <= Math.max(bookmarkObservedAt, positionChangedAt ?? 0)) return;
  bookmarkObservedAt = bookmark.savedAt;
  positionChangedAt = null;
  restorePosition = Math.max(0, bookmark.seconds);
  if (saveReady && !player.error && restorePosition !== player.currentTime) {
    restorePosition = Math.min(restorePosition, Math.max(0, player.duration - .1));
    player.currentTime = restorePosition;
    restorePosition = player.currentTime;
  }
  updateTime();
  if (!player.error) setPausedLabel();
  updatePlaybackLabels();
}
function playbackStatus(message, compactMessage = "", alternative = "") {
  clearTimeout(bufferingNotice);
  if (playerStatus.textContent !== message) playerStatus.textContent = message;
  quickRecovery.hidden = !compactMessage;
  if (quickPlayerStatus.textContent !== compactMessage) quickPlayerStatus.textContent = compactMessage;
  quickTryFormat.hidden = !alternative;
  quickTryFormat.value = alternative;
  const label = alternative ? `Try ${alternative.toUpperCase()}` : "";
  if (quickTryFormat.textContent !== label) quickTryFormat.textContent = label;
}
function enableSeeking(enabled) {
  for (const control of [seek, skipBack, skipForward]) setServerAction(control, !enabled);
}
function setTransportLabel(label, icon) {
  toggleLabel.textContent = label;
  toggleIcon.setAttribute("href", `#icon-${icon}`);
  quickToggle.textContent = label;
  updateTransportAvailability();
}
function setPausedLabel() {
  setTransportLabel(restorePosition >= 1 ? "Resume" : "Play", "play");
}
function loadMedia(seconds) {
  previewAudio.pause();
  saveReady = false;
  scrubbing = false;
  mediaLoad += 1;
  restorePosition = seconds;
  playbackStatus("");
  setPausedLabel();
  enableSeeking(false);
  player.src = streamUrl(selected.job.outputs.find(output => output.format === format.value));
  player.defaultPlaybackRate = Number(rate.value);
  player.load();
  updateTime();
}
let labelMetrics;
function labelFits(element, width = element.clientWidth) {
  if (!width) return null;
  labelMetrics ??= document.createElement("canvas").getContext("2d");
  if (!labelMetrics) return null;
  const font = getComputedStyle(element);
  labelMetrics.font = `${font.fontWeight} ${font.fontSize} ${font.fontFamily}`;
  return value => labelMetrics.measureText(value).width <= width;
}
function shortenUnbrokenFilename(filename, fits) {
  const characters = Intl.Segmenter
    ? Array.from(new Intl.Segmenter().segment(filename), item => item.segment)
    : Array.from(filename);
  const prefix = characters.slice(0, Math.min(4, Math.floor(characters.length / 3))).join("");
  let ending = "";
  for (let index = characters.length - 1; index > prefix.length; index--) {
    const candidate = characters[index] + ending;
    if (!fits(`${prefix}…${candidate}`)) break;
    ending = candidate;
  }
  return ending ? `${prefix}…${ending}` : filename;
}
function shortenSpacedFilename(filename, fits) {
  const endings = [...filename.matchAll(/\S+/g)].slice(1);
  const start = endings.findIndex(({index}) => fits(`… ${filename.slice(index)}`));
  if (start < 0) return filename;
  const ending = filename.slice(endings[start].index);
  const sameEnding = [...chapterCards.values(), ...queueCards.values()]
    .map(({chapter}) => chapter)
    .filter(chapter => chapter.id !== selected?.chapter.id && chapter.title === selected?.chapter.title
      && chapter.source_filename?.endsWith(ending));
  if (sameEnding.length) {
    const otherWords = new Set(sameEnding.flatMap(chapter => chapter.source_filename.toLowerCase().split(/\s+/)));
    const omittedWords = filename.slice(0, endings[start].index).match(/\S+/g) || [];
    for (const word of omittedWords) {
      if (otherWords.has(word.toLowerCase())) continue;
      for (const {index} of endings.slice(start)) {
        const label = `${word} … ${filename.slice(index)}`;
        if (fits(label)) return label;
      }
    }
  }
  return `… ${ending}`;
}
function syncQuickFilename() {
  const filename = quickFilenameText.textContent;
  const fits = labelFits(quickFile);
  if (!filename || !fits) return;
  const clipped = !fits(filename);
  let label = clipped ? shortenSpacedFilename(filename, fits) : filename;
  const unbroken = clipped && label === filename;
  if (unbroken) {
    for (const {index} of filename.matchAll(/(?<=[\p{Ll}\d])(?=\p{Lu})|(?<=[_-])(?=[\p{L}\d])/gu)) {
      const ending = `… ${filename.slice(index)}`;
      if (fits(ending)) {
        label = ending;
        break;
      }
    }
    if (label === filename) label = shortenUnbrokenFilename(filename, fits);
  }
  const visible = quickFile.firstElementChild;
  if (visible.textContent !== label) visible.textContent = label;
}
function syncExactAttemptTitle() {
  const label = libraryList.querySelector(".exact-attempt-context:not([hidden]) .exact-attempt-title");
  if (!label) return;
  const fits = labelFits(label);
  if (!fits) return;
  const display = trailingTitleText(label.dataset.fullTitle, fits);
  if (label.textContent !== display) label.textContent = display;
}
function trailingTitleText(title, fits) {
  if (!fits || fits(title)) return title;
  const words = [...title.matchAll(/\S+/g)];
  const ending = words.slice(1).find(({index}) => fits(`… ${title.slice(index)}`));
  if (!ending) return shortenUnbrokenFilename(title, fits);
  const suffix = title.slice(ending.index);
  const prefix = words[0][0];
  return fits(`${prefix} … ${suffix}`) ? `${prefix} … ${suffix}` : `… ${suffix}`;
}
new ResizeObserver(syncQuickFilename).observe(quickFile);
function updatePlayerChapterIdentity(chapter) {
  const filename = chapter.same_title ? chapter.source_filename || "" : "";
  const source = chapter.same_title ? `Chapter #${chapter.id}${filename ? "" : ` · ${chapterSourceName(chapter)}`}` : "";
  const date = chapter.same_title ? chapterImportText(chapter) : "";
  if (playerChapterSource.textContent !== source) playerChapterSource.textContent = source;
  const dateLabel = date ? ` · ${date}` : "";
  if (playerChapterDate.textContent !== dateLabel) playerChapterDate.textContent = dateLabel;
  if (playerFullFile.textContent !== filename) playerFullFile.textContent = filename;
  playerFullFile.hidden = !filename;
  const fullSource = source + dateLabel;
  if (playerFullSource.textContent !== fullSource) playerFullSource.textContent = fullSource;
  playerFullSource.hidden = !source;
  setFilenameTail(playerChapterFile, filename);
  playerChapterIdentity.hidden = !source;
  const playerIdentity = `${playerTitle.id} ${playerRecording.id}${source ? ` ${playerChapterIdentity.id}` : ""}`;
  toggle.setAttribute("aria-describedby", `${playerIdentity} ${playerStatus.id}`);
  playerReconnect.setAttribute("aria-describedby", `${playerIdentity} ${playerConnectionStatus.id}`);
  if ((!chapter.same_title || filename) && document.activeElement === playerExcerptButton) {
    playerTitle.focus({preventScroll: true});
  }
  playerOpeningLines.setChapter(filename ? null : chapter, playerChapterIdentity.id);
  syncTitleDisclosure();
  if (quickCopy.textContent !== source) quickCopy.textContent = source;
  const compactCopy = filename ? `Chapter ${chapter.id}` : "";
  if (quickCompactCopy.textContent !== compactCopy) quickCompactCopy.textContent = compactCopy;
  if (quickFilenameText.textContent !== filename) {
    quickFilenameText.textContent = filename;
    setFilenameTail(quickFile, filename);
  }
  quickSource.hidden = !source;
  syncQuickFilename();
  const compactIdentity = `quick-player-title ${quickRecording.id}${source ? ` ${quickSource.id}` : ""}`;
  quickToggle.setAttribute("aria-describedby", `${compactIdentity} ${quickPlayerStatus.id}`);
  quickOpen.setAttribute("aria-describedby", compactIdentity);
}
function openPlayer(chapter, job, focus = true, remember = focus) {
  if (!job) return;
  selectionRestored = true;
  if (remember) rememberPlayerSelection(chapter, job);
  if (remember && document.activeElement instanceof HTMLElement && !playerSection.contains(document.activeElement)) {
    playerOpener = document.activeElement;
  }
  if (selected?.chapter.id === chapter.id && selected.job.id === job.id) {
    if (focus && playbackPresentation(chapter, job).label === "Open player") openFullPlayer();
    else if (focus) (quickPlayer.hidden ? fullPlayerFocusTarget() : quickToggle).focus({preventScroll: true});
    return;
  }
  savePosition(true);
  saveReady = false;
  player.pause();
  const previous = selected;
  selected = {chapter, job};
  continueLookup = selected;
  syncContinueListening();
  lastSaved = 0;
  positionChangedAt = null;
  streamFailures = 0;
  updatePlaybackLabels(previous);
  const saved = savedPosition(chapter, job);
  bookmarkObservedAt = Number.isFinite(saved?.savedAt) ? saved.savedAt : 0;
  const savedRate = String(readStorage(playbackPreferenceKey("rate", chapter, job)) ?? saved?.rate);
  rate.value = [...rate.options].some(option => option.value === savedRate) ? savedRate : "1";
  format.replaceChildren(...job.outputs.map(output => {
    const option = element("option", output.format.toUpperCase()); option.value = output.format; return option;
  }));
  const savedFormat = readStorage(playbackPreferenceKey("format", chapter, job)) ?? saved?.format;
  format.value = job.outputs.some(output => output.format === savedFormat) ? savedFormat : preferredOutput(job).format;
  playerTitle.textContent = chapter.title;
  playerTitle.title = chapter.title;
  playerFullTitle.textContent = chapter.title;
  playerRecording.textContent = `Recording #${job.id}${job.voice ? ` · ${narrationSummary(job)} narration` : ""}`;
  quickRecordingNumber.textContent = `Recording #${job.id}${job.voice ? " · " : ""}`;
  quickNarration.textContent = job.voice ? narrationSummary(job) : "";
  document.getElementById("quick-player-title").textContent = chapter.title;
  updatePlayerChapterIdentity(chapterCards.get(chapter.id)?.chapter ?? chapter);
  downloadLinks(playerDownloads, job);
  playerSection.hidden = false;
  expandPlayerTitle(false);
  syncWorkspaceLayout();
  loadMedia(Number.isFinite(saved?.seconds) && saved.seconds > 0 ? saved.seconds : 0);
  updatePlaybackLabels();
  if (focus) (quickPlayer.hidden ? fullPlayerFocusTarget() : quickToggle).focus({preventScroll: true});
}
function playFromLibrary(chapter, job, focus = true) {
  if (!job) return;
  openPlayer(chapter, job, focus, true);
  if (player.paused || player.ended || player.error) playChapter();
}
async function playChapter() {
  if (!selected || !serverAvailable) return;
  syncPausedBookmark();
  if (player.error) loadMedia(restorePosition);
  previewAudio.pause();
  const load = mediaLoad;
  try {
    await player.play();
  } catch (error) {
    if (load === mediaLoad && error.name !== "AbortError" && !player.error) {
      playbackStatus("Could not start playback. Try Play again or download the audio.");
    }
  }
}
function resumeChapter() {
  if (!selected || !serverAvailable) return;
  rememberPlayerSelection(selected.chapter, selected.job);
  return playChapter();
}
function restorePlayback() {
  if (!selected || saveReady || !Number.isFinite(player.duration) || player.duration <= 0) return;
  player.playbackRate = Number(rate.value);
  if (restorePosition > 0) player.currentTime = Math.min(restorePosition, Math.max(0, player.duration - 0.1));
  restorePosition = player.currentTime;
  saveReady = true;
  enableSeeking(true);
  updateTime();
}
player.addEventListener("loadedmetadata", restorePlayback);
player.addEventListener("durationchange", restorePlayback);
toggle.addEventListener("click", () => {
  if (!player.paused && !player.ended && !player.error) player.pause();
  else resumeChapter();
});
player.addEventListener("play", () => {
  previewAudio.pause();
  stopActivitySample();
  setTransportLabel("Pause", "pause");
  updatePlaybackLabels();
  setChapterCastMediaSession(player, selected?.chapter.title || "Chapter audio", () => {
    playbackStatus("Could not start playback. Try Play again or download the audio.");
  }, () => serverAvailable, resumeChapter);
});
player.addEventListener("playing", () => {
  streamFailures = 0;
  playbackStatus("");
});
player.addEventListener("pause", () => {
  if (!player.paused || player.error) return;
  savePosition(true);
  setPausedLabel();
  playbackStatus("");
});
player.addEventListener("waiting", () => {
  clearTimeout(bufferingNotice);
  if (!player.paused) bufferingNotice = setTimeout(() => {
    if (!player.paused && player.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) playbackStatus("Buffering audio…");
  }, 650);
});
player.addEventListener("error", () => {
  if (!selected) return;
  streamFailures += 1;
  if (player.readyState >= HTMLMediaElement.HAVE_METADATA) savePosition(true);
  saveReady = false;
  setTransportLabel("Retry", "refresh");
  enableSeeking(false);
  updatePlaybackLabels();
  const alternative = selected.job.outputs.find(output => output.format !== format.value)?.format;
  if (alternative) {
    playbackStatus("Audio could not load. Retry, or choose another format under Playback options.",
      streamFailures > 1 ? "Audio still could not load." : "Open Player to try another format.",
      streamFailures > 1 ? alternative : "");
  } else {
    playbackStatus("Audio could not load. Retry, or download the audio.", "Open Player to download audio.");
  }
});
player.addEventListener("timeupdate", () => { updateTime(); savePosition(); });
player.addEventListener("seeked", () => {
  savePosition(true);
  if (saveReady && player.paused && !player.error) setPausedLabel();
});
player.addEventListener("ended", () => {
  setTransportLabel("Play", "play");
  savePosition(true);
  playbackStatus("Chapter finished.");
});
previewAudio.addEventListener("play", () => {
  player.pause();
  stopActivitySample();
  setChapterCastMediaSession(previewAudio, "British voice preview", () => {
    reportPreviewPlaybackFailure();
  }, () => serverAvailable);
});
activitySample.addEventListener("play", () => {
  if (!activitySampleCard || activitySample.paused) return;
  const card = activitySampleCard;
  player.pause();
  previewAudio.pause();
  updateGenerationPlayback(card);
  setChapterCastMediaSession(activitySample, `${narrationSummary(card.job)} voice sample`,
    () => samplePlaybackFailed(card), () => serverAvailable && !document.getElementById("view-activity").hidden);
});
for (const event of ["pause", "ended"]) {
  activitySample.addEventListener(event, () => updateGenerationPlayback(activitySampleCard));
}
activitySample.addEventListener("error", () => samplePlaybackFailed(activitySampleCard));
for (const audio of [player, previewAudio, activitySample]) {
  for (const event of ["loadedmetadata", "durationchange", "play", "pause", "ended", "timeupdate", "seeked", "ratechange", "emptied", "error"]) {
    audio.addEventListener(event, () => updateChapterCastMediaSession(audio));
  }
}
previewAudio.addEventListener("error", () => {
  if (serverAvailable) reportPreviewPlaybackFailure();
});
for (const event of ["playing", "pause", "ended"]) {
  previewAudio.addEventListener(event, () => {
    if (previewLoaded === null || previewPlaybackFailed || previewPlaybackRetry) return;
    const message = previewAudio.paused || previewAudio.ended ? previewReadyStatus : "Playing sample.";
    if (previewStatus.textContent !== message) previewStatus.textContent = message;
  });
}
rate.addEventListener("change", () => {
  if (!selected) return;
  player.playbackRate = Number(rate.value);
  writeStorage(playbackPreferenceKey("rate"), player.playbackRate);
});
player.addEventListener("ratechange", () => {
  if ([...rate.options].some(option => Number(option.value) === player.playbackRate)) rate.value = String(player.playbackRate);
});
function switchStreamingFormat(play = false) {
  if (!selected) return;
  const playing = !player.paused && !player.ended && !player.error;
  streamFailures = 0;
  savePosition(true);
  writeStorage(playbackPreferenceKey("format"), format.value);
  player.pause();
  loadMedia(restorePosition);
  if (playing || play) playChapter();
}
format.addEventListener("change", () => switchStreamingFormat());
quickTryFormat.addEventListener("click", () => {
  if (!selected || !serverAvailable || !quickTryFormat.value) return;
  format.value = quickTryFormat.value;
  quickToggle.focus({preventScroll: true});
  switchStreamingFormat(true);
});
// Preview a thumb drag locally. Seeking once at release keeps range traffic
// and decoder resets out of the middle of the gesture.
seek.addEventListener("input", () => { scrubbing = true; updateTime(); });
seek.addEventListener("change", () => {
  if (saveReady) player.currentTime = Math.min(Number(seek.value), player.duration);
  scrubbing = false;
  updateTime();
});
seek.addEventListener("pointercancel", () => { scrubbing = false; updateTime(); });
function seekBy(delta) {
  if (!saveReady) return;
  player.currentTime = Math.max(0, Math.min(player.duration, player.currentTime + delta));
}
seek.addEventListener("keydown", event => {
  const step = {ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1}[event.key];
  if (!step || !saveReady || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  seekBy(step);
  updateTime();
});
for (const [control, delta] of [[skipBack, -15], [skipForward, 15]]) {
  control.addEventListener("click", () => seekBy(delta));
}
window.addEventListener("pagehide", () => savePosition(true));
window.addEventListener("storage", event => {
  if (selected && event.key === positionKey()) syncPausedBookmark();
  if (!selected && event.key === continueRecordingKey && !document.hidden) refreshLibrary(true);
  else if (!selected && event.key?.startsWith("chaptercast-position-")) syncContinueListening();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    clearTimeout(pollTimer);
    savePosition(true);
  } else {
    applyNarrationPreferences(storedNarrationPreferences() || narrationPreferences);
    syncPausedBookmark();
    refreshLibrary(true);
  }
});
window.addEventListener("pageshow", () => {
  if (document.getElementById(`${source.value}-fields`).hidden) chooseSource(source.value);
  else syncImportSubmitLabel();
});
connectionState(serverAvailable, {confirmed: false});
checkConnection();
syncNotionDisclosure();
if (window.location?.hash) openImportDestination(window.location.hash);
window.addEventListener("hashchange", () => openImportDestination(window.location.hash));
syncWorkspaceLayout();
refreshLibrary();

// Keep private title queries out of browser history and request URLs.
{
  const form = document.getElementById("page-search");
  const query = document.getElementById("page-query");
  const find = document.getElementById("page-find");
  const results = document.getElementById("page-results");
  const feedback = document.getElementById("page-feedback");
  const more = document.getElementById("more-pages");
  let revision = 0, cursor = null;
  function reset() {
    revision++;
    results.replaceChildren();
    cursor = null;
    more.hidden = true;
    feedback.textContent = "";
    find.textContent = query.value.trim() ? "Search" : "Recent pages";
  }
  query.addEventListener("input", reset);
  async function search(append) {
    if (!append) reset();
    const attempt = ++revision;
    feedback.textContent = "Looking for pages…";
    more.hidden = true;
    try {
      const data = await importRequest("/api/import/notion/search", {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({query: query.value.trim(), cursor: cursor || ""}),
      });
      if (revision !== attempt) return;
      for (const page of data.pages) {
        const row = document.createElement("div");
        const title = document.createElement("span");
        const edited = document.createElement("small");
        const create = document.createElement("button");
        title.textContent = page.title;
        edited.textContent = [page.edited, "…" + page.url.slice(-6)].filter(Boolean).join(" · ");
        title.append(edited);
        create.type = "button";
        create.textContent = "Create audio";
        create.setAttribute("aria-label", "Create audio for " + page.title);
        create.addEventListener("click", async () => {
          if (notionPending || notionSubmit.disabled) return;
          create.textContent = "Requesting…";
          try {
            await createNotionAudio(page.url);
            if (notionSelection?.link === page.url && !notionResult.hidden && !notionStatus.textContent) {
              document.getElementById("page-picker").open = false;
              notionTitle.focus();
            } else if (notionStatus.textContent) feedback.textContent = notionStatus.textContent;
          } finally { create.textContent = "Create audio"; }
        });
        row.append(title, create);
        results.append(row);
      }
      cursor = data.cursor;
      more.hidden = !cursor;
      feedback.textContent = results.childElementCount ? "" : "No pages found. Check access or paste a link.";
    } catch (error) {
      if (revision !== attempt) return;
      feedback.textContent = error.message;
      more.hidden = !cursor;
    }
  }
  form.addEventListener("submit", event => { event.preventDefault(); search(false); });
  more.addEventListener("click", () => search(true));
}

// A server may optionally host its own signed APK. Never cache it with the shell.
document.getElementById("help").addEventListener("toggle", async event => {
  if (!event.target.open) return;
  const download = document.getElementById("android-download");
  try {
    const response = await fetch(download.querySelector("a").href, {
      method: "HEAD", cache: "no-store", redirect: "error",
    });
    download.hidden = !response.ok;
  } catch {
    download.hidden = true;
  }
});
