/**
 * Export runtime
 *
 * IIFE bundle that boots the read-only CoursebookMD viewer in the
 * standalone HTML export. It reuses the same core modules, DOM classes,
 * CSS variables, and interaction patterns as the live app.
 */

import { SectionNavigator } from "./navigator/section-navigator.js";
import { LinkPreview } from "./renderer/link-preview.js";
import { hydrateRegistry, setActiveDocCards } from "./core/doc-cards.js";
import {
  handleEditAction,
  handleRunAction,
  schedulePythonWarm,
  setEditHighlighter,
  toggleInputPanel,
} from "./renderer/code-run-ui.js";
import { attachMediaZoom } from "./core/media-zoom.js";
import { ThemeManager, PALETTES, PALETTE_LABELS } from "./core/theme-manager.js";
import { icon, hydrateIcons } from "./core/icon.js";
import {
  loadCollapsedGroups,
  createGroupElement,
  autoExpandGroup,
} from "./core/nav-groups.js";
import { parseLocationHash, formatLocationHash } from "./core/navigation.js";
import { extractTocItems } from "./core/toc-data.js";
import { slugifyForId, normalizeCodeLanguage } from "./core/utils.js";
import { createScrollSpy } from "./core/scroll-spy.js";
import { flashIndexedTerm } from "./core/indexed-terms.js";
import {
  collectSearchEntries,
  searchEntries,
  buildSearchSnippet,
  SEARCH_BLOCK_SELECTOR,
  SEARCH_MIN_QUERY_LENGTH,
} from "./core/search.js";

let currentChapterIdx = -1;
let sectionNavigator = null;
let scrollSpy = null;

let sectionsData = [];
let navData = [];
let numberedChapterCount = 0;

let previewPane;
let contentEl;
let chapterListEl;
let chapterNav;
let prevChapterBtn;
let nextChapterBtn;
let themeToggleBtn;
let paletteToggleBtn;
let paletteMenu;
let sidebarToggleBtn;
let tocPane;
let shortcutsSheet;
let shortcutsSheetBackdrop;
let searchBox;
let searchInput;
let searchResults;

// Per-book theme persistence: file:// pages share one localStorage across
// every local file, so the key carries the book id baked in at export time
// instead of a generic one. Null when the export has no usable book id —
// the theme then just follows the OS preference like before.
let themeStorageKey = null;
let paletteStorageKey = null;

function readSavedTheme() {
  if (!themeStorageKey) return null;
  try {
    const saved = localStorage.getItem(themeStorageKey);
    return saved === "light" || saved === "dark" ? saved : null;
  } catch {
    return null;
  }
}

function saveTheme(theme) {
  if (!themeStorageKey) return;
  try {
    localStorage.setItem(themeStorageKey, theme);
  } catch {
    // Storage unavailable (private mode, blocked) — the choice just does
    // not persist and the next load falls back to the OS preference.
  }
}

function readSavedPalette() {
  if (!paletteStorageKey) return null;
  try {
    const saved = localStorage.getItem(paletteStorageKey);
    return PALETTES.includes(saved) ? saved : null;
  } catch {
    return null;
  }
}

function savePalette(palette) {
  if (!paletteStorageKey) return;
  try {
    localStorage.setItem(paletteStorageKey, palette);
  } catch {
    // Storage unavailable — the choice works for this session only.
  }
}

function toggleTheme() {
  ThemeManager.toggleTheme();
  saveTheme(ThemeManager.getCurrentTheme());
}

// Full-book text search: one entry per leaf text block across every
// section, so hits can live in a chapter that is not currently shown.
let searchIndex = [];
let searchHits = [];
let searchResultItems = [];
let searchActiveIdx = -1;
let searchDebounceTimer = null;
const SEARCH_DEBOUNCE_MS = 120;
// All matches are counted exactly; only this many rows are rendered.
const SEARCH_RENDER_CAP = 200;

// Sandboxed previews (Teams/SharePoint/Office viewers) run the export in a
// srcdoc frame with an opaque origin, where history updates throw
// SecurityError. Deep-linking no-ops there; everything else keeps working.
function safeReplaceState(hash) {
  try {
    history.replaceState(null, "", hash);
  } catch {
    // Hash updates are unsupported in opaque-origin documents.
  }
}

function getDomRefs() {
  previewPane = document.getElementById("previewPane");
  contentEl = document.getElementById("content");
  chapterListEl = document.getElementById("chapterList");
  chapterNav = document.getElementById("chapterNav");
  prevChapterBtn = document.getElementById("prevChapterBtn");
  nextChapterBtn = document.getElementById("nextChapterBtn");
  themeToggleBtn = document.getElementById("themeToggleBtn");
  paletteToggleBtn = document.getElementById("paletteToggleBtn");
  paletteMenu = document.getElementById("paletteMenu");
  sidebarToggleBtn = document.getElementById("sidebarToggleBtn");
  tocPane = document.getElementById("tocPane");
  shortcutsSheet = document.getElementById("shortcutsSheet");
  shortcutsSheetBackdrop = document.getElementById("shortcutsSheetBackdrop");
  searchBox = document.getElementById("searchBox");
  searchInput = document.getElementById("searchInput");
  searchResults = document.getElementById("searchResults");
}

function init(config) {
  sectionsData = config.sections ?? [];
  navData = config.nav ?? [];
  numberedChapterCount = sectionsData.filter(
    (section) => section.kind === "chapter",
  ).length;

  // ThemeManager's own persistence stays off: its generic key would leak
  // across books on the shared file:// localStorage. toggleTheme() above
  // persists the light/dark choice under the per-book key instead.
  ThemeManager.setPersistenceEnabled(false);
  // Per-book keys keep file:// localStorage from leaking choices between
  // exported books (and from the live app's generic palette key).
  themeStorageKey = config.bookId ? `cb-theme:${config.bookId}` : null;
  paletteStorageKey = config.bookId ? `cb-palette:${config.bookId}` : null;
  const bootPalette = readSavedPalette() ?? config.palette ?? "espresso";
  ThemeManager.lockPalette(bootPalette);
  // Boot order for theme: the reader's saved choice wins, then the viewer's
  // own reading mode, then the export-time theme as the fallback.
  let bootTheme = config.theme ?? "light";
  const savedTheme = readSavedTheme();
  if (savedTheme) {
    bootTheme = savedTheme;
  } else {
    try {
      if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
        bootTheme = "dark";
      }
    } catch {
      // matchMedia unavailable — keep the export-time theme.
    }
  }
  ThemeManager.applyTheme(bootTheme);
  ThemeManager.applyPalette(bootPalette);

  getDomRefs();
  scrollSpy = createScrollSpy({
    pane: previewPane,
    resizeTarget: contentEl,
    getTocContainer: getCurrentChapterToc,
    getNavigator: () => sectionNavigator,
    getDefaultLock: () => true,
    tocMatch: "dataTarget",
    // Re-derive the tracked headings on every update (instead of using the
    // chapter-switch cache) so a section with no h2/h3 clears the TOC
    // highlight rather than keeping a stale one.
    rederive: () => {
      if (!previewPane || !contentEl) return null;
      const sections = Array.from(contentEl.querySelectorAll(".coursebook-section"));
      const activeSection = sections[currentChapterIdx + 1] ?? sections[0];
      return activeSection ? Array.from(activeSection.querySelectorAll("h2, h3")) : null;
    },
  });
  sectionNavigator = new SectionNavigator(contentEl, previewPane, {
    scrollToEl: (el, { instant }) =>
      instant ? scrollSpy.scrollToInstant(el) : scrollSpy.scrollToSmooth(el),
  });

  buildSidebar();
  buildChapterNav();
  setupNavigation();
  buildSearchIndex();
  setupSearch();
  scrollSpy.attach();
  // Lock the navigator on initial setup so arrow navigation always starts at
  // the first heading rather than a heading the scroll-spy happens to see.
  scrollSpy.update({ lockNavigator: true });
  setupThemeToggle();
  setupPalettePicker();
  setupCopyButtons();
  setupRunButtons();
  setupEditHighlighting();
  setupReadingAids();
  setupIndexLinks();
  setupKeyboardShortcuts();
  setupShortcutsSheet();
  hydrateIcons(document.body);

  // Doc-card chips resolve by id against the embedded registry snapshot, so
  // hydrate it before any hover/tap wiring exists. Presence of the key (even
  // with zero entries) is meaningful: it means this export's registry was
  // authoritative at render time; absence means an old export where the
  // lazy pack default applies.
  if (config.docCards) {
    setActiveDocCards(hydrateRegistry(config.docCards.entries));
  }

  LinkPreview.enhance(contentEl);
  attachMediaZoom(contentEl);
  schedulePythonWarm(contentEl);

  const { chapterSlug } = parseLocationHash(location.hash.slice(1));
  if (chapterSlug) {
    navigateFromHash();
  } else {
    showLandingPage();
  }
}

function buildChapterNav() {
  updateChapterNav();
}

function buildSidebar() {
  if (!chapterListEl) return;
  chapterListEl.innerHTML = "";

  const collapsedGroups = loadCollapsedGroups();

  const homeWrapper = document.createElement("div");
  homeWrapper.className = "chapter-item-wrapper";
  homeWrapper.dataset.chapterIdx = "-1";
  const homeItem = document.createElement("button");
  homeItem.type = "button";
  homeItem.className = "chapter-item";
  const homeText = document.createElement("span");
  homeText.className = "chapter-item__text";
  homeText.textContent = sectionsData[0]?.title ?? "Course Overview";
  homeItem.appendChild(homeText);
  homeItem.title = homeText.textContent;
  homeItem.addEventListener("click", () => showLandingPage());
  homeWrapper.appendChild(homeItem);
  const homeToc = document.createElement("nav");
  homeToc.className = "chapter-toc";
  homeWrapper.appendChild(homeToc);
  chapterListEl.appendChild(homeWrapper);

  const navEntries = navData.length
    ? navData
    : sectionsData.slice(1).map((_, idx) => ({ type: "chapter", index: idx }));

  let currentGroup = null;
  let groupIdx = 0;
  for (const entry of navEntries) {
    if (entry.type === "group") {
      const groupKey = `${slugifyForId(entry.title)}-${groupIdx++}`;
      const group = createGroupElement(entry.title, collapsedGroups, groupKey);
      chapterListEl.appendChild(group);
      currentGroup = group;
      continue;
    }

    const idx = entry.index;
    const section = sectionsData[idx + 1];
    if (!section) continue;

    const wrapper = document.createElement("div");
    wrapper.className = "chapter-item-wrapper";
    wrapper.dataset.chapterIdx = String(idx);

    const item = document.createElement("button");
    item.type = "button";
    item.className = "chapter-item";

    const chapterNumber = section.ordinal;
    if (chapterNumber !== null) {
      const numSpan = document.createElement("span");
      numSpan.className = "chapter-item__number";
      numSpan.textContent = String(chapterNumber);
      item.appendChild(numSpan);
    }

    const textSpan = document.createElement("span");
    textSpan.className = "chapter-item__text";
    textSpan.textContent = section.title;
    item.appendChild(textSpan);
    item.title = section.title;

    item.addEventListener("click", () => loadChapterByIdx(idx));
    wrapper.appendChild(item);

    const toc = document.createElement("nav");
    toc.className = "chapter-toc";
    wrapper.appendChild(toc);

    if (currentGroup) {
      currentGroup.appendChild(wrapper);
    } else {
      chapterListEl.appendChild(wrapper);
    }
  }

  // General index entry — only when the exporter serialized one. The index
  // is a trailing section outside sectionsData (see coursebook-exporter).
  if (contentEl.querySelector("section.index-section")) {
    const indexItem = document.createElement("button");
    indexItem.type = "button";
    indexItem.className = "chapter-item index-nav-item";
    const indexText = document.createElement("span");
    indexText.className = "chapter-item__text";
    indexText.textContent = "Index";
    indexItem.appendChild(indexText);
    indexItem.addEventListener("click", () => showIndexPage());
    chapterListEl.appendChild(indexItem);
  }

  buildAllTOCs();
}

function buildAllTOCs() {
  if (!chapterListEl) return;
  const overview = sectionsData[0];
  if (overview) buildChapterToc(-1, overview.id);
  for (let i = 0; i < sectionsData.length - 1; i++) {
    const section = sectionsData[i + 1];
    if (section) buildChapterToc(i, section.id);
  }
}

function buildChapterToc(chapterIdx, sectionId) {
  const wrapper = chapterListEl.querySelector(
    `.chapter-item-wrapper[data-chapter-idx="${chapterIdx}"]`,
  );
  if (!wrapper) return;
  const tocContainer = wrapper.querySelector(".chapter-toc");
  if (!tocContainer) return;
  tocContainer.innerHTML = "";

  const section = contentEl.querySelector(`#${CSS.escape(sectionId)}`);
  if (!section) return;

  const tocItems = extractTocItems(section, { includeH3: chapterIdx !== -1 });
  for (const item of tocItems) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `toc-item toc-item--${item.level}`;
    btn.setAttribute("data-target", item.id);

    if (item.number) {
      const tocNumSpan = document.createElement("span");
      tocNumSpan.className = "toc-number";
      tocNumSpan.textContent = item.number;
      btn.appendChild(tocNumSpan);
      btn.appendChild(document.createTextNode(" " + item.text));
    } else {
      btn.textContent = item.text;
    }
    // TOC rows truncate with ellipsis; the native tooltip carries the full
    // heading for entries the row cannot show.
    btn.title = item.number ? `${item.number} ${item.text}` : item.text;

    btn.addEventListener("click", () => {
      // Resolve the heading at click time, mirroring the live app, and run
      // the full hash navigation when this TOC's section is not the active
      // one: showIndexPage leaves chapter TOCs open while their sections
      // are display:none, and scrolling into a hidden section would only
      // update the URL.
      const headingEl = section.querySelector(`#${CSS.escape(item.id)}`);
      if (!headingEl) return;
      const hash = formatLocationHash(sectionId, item.id);
      if (location.hash !== hash) safeReplaceState(hash);
      if (section.classList.contains("active")) {
        scrollSpy.scrollToSmooth(headingEl);
      } else {
        navigateFromHash();
      }
    });
    tocContainer.appendChild(btn);
  }
}

function updateActiveChapter() {
  if (!chapterListEl) return;
  const wrappers = chapterListEl.querySelectorAll(".chapter-item-wrapper");
  wrappers.forEach((wrapper) => {
    const idx = parseInt(wrapper.dataset.chapterIdx, 10);
    const isActive = idx === currentChapterIdx;
    const item = wrapper.querySelector(".chapter-item");
    const toc = wrapper.querySelector(".chapter-toc");
    if (item) {
      item.classList.toggle("active", isActive);
      if (isActive) {
        item.setAttribute("aria-current", "true");
      } else {
        item.removeAttribute("aria-current");
      }
    }
    if (toc) toc.classList.toggle("is-open", isActive);
  });
}

function updateChapterNav() {
  if (!chapterNav) return;
  const totalChapters = sectionsData.length - 1;
  if (totalChapters <= 0) {
    chapterNav.classList.add("hidden");
    return;
  }
  chapterNav.classList.remove("hidden");

  const hasPrev = currentChapterIdx >= 0;
  const hasNext = currentChapterIdx < totalChapters - 1;

  prevChapterBtn.disabled = !hasPrev;
  nextChapterBtn.disabled = !hasNext;

  if (hasPrev) {
    const prevTitle =
      currentChapterIdx === 0
        ? (sectionsData[0]?.title ?? "Overview")
        : (sectionsData[currentChapterIdx]?.title ?? "Previous");
    prevChapterBtn.title = `Previous: ${prevTitle}`;
    prevChapterBtn.setAttribute("aria-label", `Previous chapter: ${prevTitle}`);
  } else {
    prevChapterBtn.title = "No previous chapter";
    prevChapterBtn.setAttribute("aria-label", "No previous chapter");
  }

  if (hasNext) {
    const nextTitle = sectionsData[currentChapterIdx + 2]?.title ?? "Next";
    nextChapterBtn.title = `Next: ${nextTitle}`;
    nextChapterBtn.setAttribute("aria-label", `Next chapter: ${nextTitle}`);
  } else {
    nextChapterBtn.title = "No next chapter";
    nextChapterBtn.setAttribute("aria-label", "No next chapter");
  }
}

function updateVisibleSection() {
  const sections = Array.from(contentEl.querySelectorAll(".coursebook-section"));
  const activeId =
    currentChapterIdx === -1 ? "overview" : sectionsData[currentChapterIdx + 1]?.id;
  for (const section of sections) {
    section.classList.toggle("active", section.id === activeId);
  }
}

function loadChapterByIdx(idx) {
  if (idx < -1 || idx >= sectionsData.length - 1) return;
  currentChapterIdx = idx;
  const sectionId = idx === -1 ? "overview" : sectionsData[idx + 1]?.id;
  const section = contentEl.querySelector(`#${CSS.escape(sectionId)}`);
  if (!section) return;

  updateActiveChapter();
  updateChapterNav();
  updateVisibleSection();
  announceChapter(idx);

  if (sectionNavigator) {
    sectionNavigator.setup();
    setupScrollSpyForCurrentChapter();
  }

  scrollSpy.scrollToInstant(section);
  safeReplaceState(formatLocationHash(sectionId));

  const activeWrapper = chapterListEl.querySelector(
    `.chapter-item-wrapper[data-chapter-idx="${idx}"]`,
  );
  autoExpandGroup(activeWrapper);
}

function showLandingPage() {
  loadChapterByIdx(-1);
}

/**
 * Activate the generated index section. Like the live app, chapter state is
 * untouched; the next chapter navigation deactivates the index via
 * updateVisibleSection. The chapter nav stays hidden here — prev/next make
 * no sense on the index — until updateChapterNav re-shows it.
 */
function showIndexPage() {
  const indexSection = contentEl.querySelector("section.index-section");
  if (!indexSection) return;
  for (const section of contentEl.querySelectorAll(".coursebook-section")) {
    section.classList.toggle("active", section === indexSection);
  }
  updateActiveChapter();
  chapterNav?.classList.add("hidden");
  safeReplaceState("#index");
  scrollSpy.scrollToInstant(indexSection);
  announce("Index.");
}

function goPrevChapter() {
  if (currentChapterIdx > 0) {
    loadChapterByIdx(currentChapterIdx - 1);
  } else if (currentChapterIdx === 0) {
    showLandingPage();
  }
}

function goNextChapter() {
  if (currentChapterIdx === -1) {
    loadChapterByIdx(0);
  } else if (currentChapterIdx < sectionsData.length - 2) {
    loadChapterByIdx(currentChapterIdx + 1);
  }
}

/**
 * Seed the spy with the active section's h2/h3. The spy re-derives the same
 * set on every update; this keeps the heading cache fresh for direct
 * setActive calls between updates.
 */
function setupScrollSpyForCurrentChapter() {
  const sections = Array.from(contentEl.querySelectorAll(".coursebook-section"));
  const activeSection = sections[currentChapterIdx + 1] ?? sections[0];
  if (activeSection) {
    scrollSpy.setHeadings(Array.from(activeSection.querySelectorAll("h2, h3")));
  }
}

function getCurrentChapterToc() {
  if (!chapterListEl) return null;
  const selector = `.chapter-item-wrapper[data-chapter-idx="${currentChapterIdx}"] .chapter-toc`;
  return chapterListEl.querySelector(selector);
}

// The export-header ☰ slides the sidebar fully out of and back into view.
// `sidebar-closed` is the single source of truth; the mobile drawer's closed
// default and its dismiss-on-tap behavior are emitted with the exported
// document itself (see mobileSidebarScript in the exporter).
function setSidebarOpen(open) {
  document.body.classList.toggle("sidebar-closed", !open);
  if (sidebarToggleBtn) {
    // Describe the next action, not the current state, or a screen reader
    // hears "Hide navigation" while the drawer is closed.
    const label = open ? "Hide navigation" : "Show navigation";
    sidebarToggleBtn.setAttribute("aria-expanded", String(open));
    sidebarToggleBtn.setAttribute("aria-label", label);
    sidebarToggleBtn.title = label;
  }
}

/**
 * Announce a navigation change to assistive tech. The export shows one chapter
 * at a time with no visual indicator, so without this a screen-reader user gets
 * no confirmation that the chapter changed.
 */
function announce(message) {
  const status = document.getElementById("srStatus");
  if (!status) return;
  status.textContent = "";
  // Re-setting the same text does not re-announce; clear first, then fill on
  // the next frame.
  requestAnimationFrame(() => {
    status.textContent = message;
  });
}

/** Announce a chapter switch: "Writing Content. Chapter 2 of 6." */
function announceChapter(idx) {
  const total = numberedChapterCount;
  if (idx === -1) {
    announce(`Course overview. ${total} chapter${total === 1 ? "" : "s"}.`);
    return;
  }
  const title = sectionsData[idx + 1]?.title ?? "Chapter";
  const chapterNumber = sectionsData[idx + 1]?.ordinal;
  announce(
    chapterNumber === null
      ? `${title}.`
      : `${title}. Chapter ${chapterNumber} of ${total}.`,
  );
}

function setupNavigation() {
  prevChapterBtn?.addEventListener("click", goPrevChapter);
  nextChapterBtn?.addEventListener("click", goNextChapter);
  sidebarToggleBtn?.addEventListener("click", () =>
    setSidebarOpen(document.body.classList.contains("sidebar-closed")),
  );
}

function setupThemeToggle() {
  themeToggleBtn?.addEventListener("click", () => {
    toggleTheme();
  });
}

function updatePalettePicker() {
  if (!paletteMenu || !paletteToggleBtn) return;
  const current = ThemeManager.getPalette();
  for (const option of paletteMenu.querySelectorAll("[data-palette]")) {
    const active = option.getAttribute("data-palette") === current;
    option.classList.toggle("active", active);
    option.setAttribute("aria-pressed", String(active));
  }
  const label = PALETTE_LABELS[current] ?? current;
  paletteToggleBtn.setAttribute("aria-label", `Color theme: ${label}`);
  paletteToggleBtn.title = `Color theme: ${label}`;
}

function setPaletteMenuOpen(open) {
  if (!paletteMenu || !paletteToggleBtn) return;
  paletteMenu.classList.toggle("hidden", !open);
  paletteToggleBtn.setAttribute("aria-expanded", String(open));
}

function setupPalettePicker() {
  if (!paletteToggleBtn || !paletteMenu) return;

  paletteToggleBtn.addEventListener("click", () => {
    setPaletteMenuOpen(paletteMenu.classList.contains("hidden"));
  });

  paletteMenu.addEventListener("click", (event) => {
    const option = event.target.closest("[data-palette]");
    if (!option) return;
    const palette = option.getAttribute("data-palette");
    if (!PALETTES.includes(palette)) return;
    ThemeManager.lockPalette(palette);
    ThemeManager.applyPalette(palette);
    savePalette(palette);
    updatePalettePicker();
    setPaletteMenuOpen(false);
    paletteToggleBtn.focus();
  });

  document.addEventListener("click", (event) => {
    if (!paletteMenu || paletteMenu.classList.contains("hidden")) return;
    if (event.target.closest(".export-palette")) return;
    setPaletteMenuOpen(false);
  });

  document.addEventListener("keydown", (event) => {
    if (
      event.key !== "Escape" ||
      !paletteMenu ||
      paletteMenu.classList.contains("hidden")
    ) {
      return;
    }
    event.preventDefault();
    setPaletteMenuOpen(false);
    paletteToggleBtn?.focus();
  });

  updatePalettePicker();
  setPaletteMenuOpen(false);
}

function navigateFromHash() {
  const { chapterSlug, headingSlug } = parseLocationHash(location.hash.slice(1));
  if (!chapterSlug) return;
  if (chapterSlug === "index") {
    showIndexPage();
    return;
  }
  const idx = findChapterIndexBySlug(chapterSlug);
  if (idx === -2) return;

  currentChapterIdx = idx;
  updateActiveChapter();
  updateChapterNav();
  updateVisibleSection();
  announceChapter(idx);

  if (sectionNavigator) {
    sectionNavigator.setup();
    setupScrollSpyForCurrentChapter();
  }

  const activeWrapper = chapterListEl.querySelector(
    `.chapter-item-wrapper[data-chapter-idx="${currentChapterIdx}"]`,
  );
  autoExpandGroup(activeWrapper);

  const sectionId = idx === -1 ? "overview" : sectionsData[idx + 1]?.id;
  const section = contentEl.querySelector(`#${CSS.escape(sectionId)}`);
  if (!section) return;

  if (headingSlug) {
    const target = section.querySelector(`#${CSS.escape(headingSlug)}`);
    if (target) {
      openEnclosingDetails(target);
      scrollSpy.scrollToSmooth(target);
      const hash = formatLocationHash(chapterSlug, headingSlug);
      if (location.hash !== hash) safeReplaceState(hash);
    }
  } else {
    scrollSpy.scrollToInstant(section);
  }
}

window.addEventListener("hashchange", navigateFromHash);

function findChapterIndexBySlug(slug) {
  if (slug === "overview") return -1;
  for (let i = 0; i < sectionsData.length - 1; i++) {
    if (sectionsData[i + 1]?.id === slug) return i;
  }
  return -2;
}

/** The `?` sheet is a reading aid now: the export has no presentation mode. */
function setupShortcutsSheet() {
  shortcutsSheetBackdrop?.addEventListener("click", closeShortcutsSheet);
}

function toggleShortcutsSheet() {
  shortcutsSheet?.classList.toggle("hidden");
}

function closeShortcutsSheet() {
  shortcutsSheet?.classList.add("hidden");
}

function setupKeyboardShortcuts() {
  document.addEventListener("keydown", (e) => {
    if (e.target.closest(".chapter-item, .toc-item, .chapter-nav__btn")) {
      if (e.key === " " || e.key === "Enter") {
        return;
      }
    }

    if (isShortcut(e)) {
      // The theme toggle keeps its app shortcut; the present-only combos are
      // gone with presentation mode.
      if (e.key === "i" || e.key === "I") {
        e.preventDefault();
        toggleTheme();
      }
      return;
    }

    const isTextInput =
      e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/i.test(e.target.tagName);
    const inPreview =
      previewPane.contains(e.target) ||
      tocPane.contains(e.target) ||
      e.target === document.body;
    if (isTextInput || !inPreview) return;

    if (e.target.closest("button")) {
      if (e.key === " " || e.key === "PageUp" || e.key === "PageDown") return;
    }

    if (e.key === "?") {
      e.preventDefault();
      toggleShortcutsSheet();
      return;
    }
    if (
      e.key === "Escape" &&
      shortcutsSheet &&
      !shortcutsSheet.classList.contains("hidden")
    ) {
      e.preventDefault();
      closeShortcutsSheet();
      return;
    }

    const SCROLL_STEP = Math.max(120, Math.round(previewPane.clientHeight * 0.5));

    switch (e.key) {
      case "n":
      case "N":
        e.preventDefault();
        goNextChapter();
        break;
      case "p":
      case "P":
        e.preventDefault();
        goPrevChapter();
        break;
      case "ArrowRight":
        e.preventDefault();
        scrollSpy.withNavigatorScroll(() => sectionNavigator?.next(), true);
        break;
      case " ":
      case "PageDown":
        e.preventDefault();
        scrollSpy.withNavigatorScroll(
          () => sectionNavigator?.next({ syncVisual: false }),
          false,
        );
        break;
      case "ArrowLeft":
        e.preventDefault();
        scrollSpy.withNavigatorScroll(() => sectionNavigator?.prev(), true);
        break;
      case "PageUp":
        e.preventDefault();
        scrollSpy.withNavigatorScroll(
          () => sectionNavigator?.prev({ syncVisual: false }),
          false,
        );
        break;
      case "ArrowUp":
        e.preventDefault();
        previewPane.scrollBy({ top: -SCROLL_STEP, behavior: "smooth" });
        break;
      case "ArrowDown":
        e.preventDefault();
        previewPane.scrollBy({ top: SCROLL_STEP, behavior: "smooth" });
        break;
      case "Home":
        e.preventDefault();
        scrollSpy.withNavigatorScroll(
          () => sectionNavigator?.first({ syncVisual: false }),
          false,
        );
        break;
      case "End":
        e.preventDefault();
        scrollSpy.withNavigatorScroll(
          () => sectionNavigator?.last({ syncVisual: false }),
          false,
        );
        break;
    }
  });
}

function isShortcut(e) {
  const isMac =
    (navigator.userAgentData && /mac/i.test(navigator.userAgentData.platform)) ||
    /mac/i.test(navigator.platform) ||
    /macintosh|mac os x|macos/i.test(navigator.userAgent);
  if (isMac) {
    return e.metaKey && e.ctrlKey && !e.altKey && !e.shiftKey;
  }
  return e.ctrlKey && e.altKey && !e.metaKey && !e.shiftKey;
}

async function copyTextToClipboard(text) {
  if (
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function" &&
    window.isSecureContext
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through
    }
  }

  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "readonly");
  textarea.setAttribute("aria-hidden", "true");
  textarea.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0;";
  document.body.appendChild(textarea);
  textarea.select();

  let success = false;
  try {
    success = document.execCommand("copy");
  } catch {
    // non-fatal
  }

  document.body.removeChild(textarea);
  return success;
}

function resetCopyButton(button) {
  button.classList.remove("is-copied", "is-copy-failed");
  button.setAttribute("aria-label", "Copy code to clipboard");
  button.setAttribute("title", "Copy");
  const oldSvg = button.querySelector("svg");
  if (oldSvg) oldSvg.remove();
  const copyIcon = icon("copy", { size: "sm" });
  if (copyIcon) button.appendChild(copyIcon);
}

function setupCopyButtons() {
  contentEl?.addEventListener("click", async (e) => {
    const btn = e.target.closest(".code-copy-button");
    if (!btn) return;
    e.preventDefault();
    const pre = btn.closest("pre");
    if (!pre) return;
    const code = pre.querySelector("code");
    if (!code) return;

    // data-source carries the original fence text; the rendered code holds
    // no-break spaces in place of leading indents (see content-enhancer).
    const text = pre.getAttribute("data-source") || code.textContent || "";
    const success = await copyTextToClipboard(text);

    if (success) {
      btn.classList.add("is-copied");
      btn.setAttribute("aria-label", "Copied");
      btn.setAttribute("title", "Copied");
      const oldSvg = btn.querySelector("svg");
      if (oldSvg) oldSvg.remove();
      const checkIcon = icon("clipboard-check", { size: "sm" });
      if (checkIcon) btn.appendChild(checkIcon);
    } else {
      btn.classList.add("is-copy-failed");
      btn.setAttribute("aria-label", "Copy failed");
      btn.setAttribute("title", "Copy failed");
      const oldSvg = btn.querySelector("svg");
      if (oldSvg) oldSvg.remove();
      const xIcon = icon("clipboard-x", { size: "sm" });
      if (xIcon) btn.appendChild(xIcon);
    }

    if (btn._copyResetTimer) clearTimeout(btn._copyResetTimer);
    btn._copyResetTimer = setTimeout(() => resetCopyButton(btn), 2000);
  });
}

// Run and edit buttons (and the run output panels) are created at serialize
// time by ContentEnhancer.enhance; per-button listeners don't survive
// serialization, so clicks are delegated — same as the copy buttons.
function setupRunButtons() {
  contentEl?.addEventListener("click", (e) => {
    const toggle = e.target.closest(".input-toggle");
    if (toggle) {
      e.preventDefault();
      const panel = toggle.closest(".code-input-panel");
      if (panel && toggleInputPanel(panel)) {
        panel.querySelector(".code-input-area")?.focus();
      }
      return;
    }
    const btn = e.target.closest(".code-run-button, .code-edit-button");
    if (!btn) return;
    e.preventDefault();
    const pre = btn.closest("pre");
    if (!pre) return;
    if (btn.classList.contains("code-edit-button")) handleEditAction(pre);
    else handleRunAction(pre);
  });
}

// Edit-mode highlighting. Shiki is not bundled into this runtime — it would
// tax every export, whether or not the book has runnable blocks — so the
// editor pulls a minimal JS-engine build from the CDN on first use, the same
// lazy-CDN trade the python runtime makes. Dual themes match the baked
// blocks, so the viewer's theme switch recolors the draft for free. A failed
// load stays failed for the session (like the code runner) and editing falls
// back to plain text. Keep the version in sync with shiki in package.json.
const SHIKI_CDN_VERSION = "4.6.0";
let cdnHighlighterPromise = null;

function loadCdnHighlighter() {
  if (!cdnHighlighterPromise) {
    cdnHighlighterPromise = (async () => {
      const v = SHIKI_CDN_VERSION;
      const [core, engine, js, python, light, dark] = await Promise.all([
        import(/* @vite-ignore */ `https://cdn.jsdelivr.net/npm/shiki@${v}/core/+esm`),
        import(
          /* @vite-ignore */ `https://cdn.jsdelivr.net/npm/shiki@${v}/engine/javascript/+esm`
        ),
        import(
          /* @vite-ignore */ `https://cdn.jsdelivr.net/npm/@shikijs/langs@${v}/javascript/+esm`
        ),
        import(
          /* @vite-ignore */ `https://cdn.jsdelivr.net/npm/@shikijs/langs@${v}/python/+esm`
        ),
        import(
          /* @vite-ignore */ `https://cdn.jsdelivr.net/npm/@shikijs/themes@${v}/github-light/+esm`
        ),
        import(
          /* @vite-ignore */ `https://cdn.jsdelivr.net/npm/@shikijs/themes@${v}/github-dark/+esm`
        ),
      ]);
      return core.createHighlighterCore({
        langs: [js.default, python.default],
        themes: [light.default, dark.default],
        engine: engine.createJavaScriptRegexEngine(),
      });
    })();
  }
  return cdnHighlighterPromise;
}

async function cdnHighlight(source, lang) {
  const highlighter = await loadCdnHighlighter();
  return highlighter.codeToHtml(source, {
    lang: normalizeCodeLanguage(lang),
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: "light",
  });
}

function setupEditHighlighting() {
  setEditHighlighter(cdnHighlight);
}

// The reading aids themselves are injected at serialize time by the
// exporter; the runtime only handles their clicks. Go-up jumps instantly —
// the export shows one chapter at a time, so the chapter top is always a
// short jump (matching chapter-switch behavior).
function setupReadingAids() {
  contentEl?.addEventListener("click", (e) => {
    const goUp = e.target.closest(".go-up-link");
    if (!goUp) return;
    e.preventDefault();
    const section = goUp.closest(".coursebook-section");
    if (section) scrollSpy.scrollToInstant(section);
  });
}

// Index entries link to a term's first occurrence, which may live in a
// hidden section in the single-page-at-a-time export: switch to that
// section first, then scroll to the term.
function setupIndexLinks() {
  contentEl?.addEventListener("click", (e) => {
    const link = e.target.closest(".idx-link");
    if (!link) return;
    e.preventDefault();

    const target = document.getElementById(link.getAttribute("data-target") || "");
    const section = target?.closest(".coursebook-section");
    if (!target || !section) return;
    if (section.classList.contains("index-section")) return;

    const idx = findChapterIndexBySlug(section.id);
    if (idx !== -2) {
      loadChapterByIdx(idx);
    }
    openEnclosingDetails(target);
    scrollSpy.scrollToSmooth(target);
    flashIndexedTerm(target, previewPane);
    safeReplaceState(formatLocationHash(section.id, target.id));
  });
}

// ===== Header search =====
// Case-insensitive substring search over every text block of every
// section, including chapters that are not currently shown. Results are
// grouped by section, counted, and rendered with createElement/textContent
// only; matches are wrapped in styled <span>s, never HTML interpolation.

function buildSearchIndex() {
  searchIndex = [];
  if (!contentEl) return;
  for (const section of contentEl.querySelectorAll(".coursebook-section")) {
    // The overview is the landing page every reader starts on; its
    // orientation prose is not what book search is for.
    if (section.classList.contains("landing")) continue;
    const headings = headingLabelsForBlocks(section);
    for (const entry of collectSearchEntries([section], searchLabelForSection)) {
      searchIndex.push({
        ...entry,
        heading: headings.get(entry.el) ?? null,
        sectionId: section.id,
      });
    }
  }
}

// Nearest preceding h2/h3 for every indexed block of a section, so a hit
// can name where inside the chapter it lives (options' aria-labels). Null
// before the first heading (the chapter intro). The walk includes the
// headings themselves even though they are not indexed blocks.
function headingLabelsForBlocks(section) {
  const labels = new Map();
  let current = null;
  for (const el of section.querySelectorAll(SEARCH_BLOCK_SELECTOR + ", h2, h3")) {
    if (el.matches("h2, h3")) current = headingLabelText(el);
    labels.set(el, current);
  }
  return labels;
}

function headingLabelText(heading) {
  const clone = heading.cloneNode(true);
  const number = clone.querySelector(".heading-number");
  const numberText = number ? number.textContent.replace(/\s+/g, " ").trim() : "";
  if (number) number.remove();
  const text = clone.textContent.replace(/\s+/g, " ").trim();
  return numberText && text ? `${numberText} ${text}` : numberText || text;
}

function searchLabelForSection(section) {
  if (section.classList.contains("index-section")) return "Index";
  const idx = findChapterIndexBySlug(section.id);
  if (idx === -1) return sectionsData[0]?.title ?? "Overview";
  const data = sectionsData[idx + 1];
  if (!data) return section.id;
  // Same numbering the chapter sidebar shows, so group headers and the
  // sidebar agree.
  return data.ordinal !== null && data.ordinal !== undefined
    ? `${data.ordinal}. ${data.title}`
    : data.title;
}

function setupSearch() {
  if (!searchInput) return;
  searchInput.addEventListener("input", () => {
    clearTimeout(searchDebounceTimer);
    searchDebounceTimer = setTimeout(runSearch, SEARCH_DEBOUNCE_MS);
  });
  searchInput.addEventListener("keydown", handleSearchKeys);
  document.addEventListener("click", (e) => {
    if (searchBox && !searchBox.contains(e.target)) {
      // Cancel a pending debounce too, or results would re-open just
      // after the user clicked away.
      clearTimeout(searchDebounceTimer);
      hideSearchResults();
    }
  });
}

function runSearch() {
  const query = searchInput.value.trim();
  if (query.length < SEARCH_MIN_QUERY_LENGTH) {
    hideSearchResults();
    return;
  }
  searchHits = searchEntries(searchIndex, query, { maxResults: Infinity });
  searchActiveIdx = searchHits.length ? 0 : -1;
  renderSearchResults();
}

function renderSearchResults() {
  searchResults.textContent = "";
  searchResultItems = [];
  if (!searchHits.length) {
    const empty = document.createElement("div");
    empty.className = "export-search__empty";
    empty.textContent = "No results";
    // Announced on its own, since an "expanded" listbox with no options
    // otherwise reads as nothing happening.
    empty.setAttribute("role", "status");
    searchResults.appendChild(empty);
  } else {
    const total = searchHits.length;
    const shown = Math.min(total, SEARCH_RENDER_CAP);
    const sectionCounts = new Map();
    for (const hit of searchHits) {
      sectionCounts.set(hit.sectionId, (sectionCounts.get(hit.sectionId) ?? 0) + 1);
    }
    searchResults.appendChild(buildSearchSummaryRow(total, shown, sectionCounts.size));
    let group = null;
    let groupSectionId = null;
    let groupIndex = 0;
    for (let i = 0; i < shown; i++) {
      const hit = searchHits[i];
      if (hit.sectionId !== groupSectionId) {
        groupSectionId = hit.sectionId;
        group = buildSearchGroup(hit, sectionCounts.get(hit.sectionId), groupIndex++);
        searchResults.appendChild(group);
      }
      const item = buildSearchResultItem(hit, i);
      searchResultItems.push(item);
      group.appendChild(item);
    }
  }
  searchResults.classList.remove("hidden");
  searchInput?.setAttribute("aria-expanded", "true");
  updateActiveResultItem();
}

function buildSearchSummaryRow(total, shown, sectionCount) {
  const summary = document.createElement("div");
  summary.className = "export-search__summary";
  const noun = total === 1 ? "result" : "results";
  const sectionNoun = sectionCount === 1 ? "section" : "sections";
  summary.textContent =
    shown < total
      ? `Showing ${shown} of ${total} ${noun} in ${sectionCount} ${sectionNoun}`
      : `${total} ${noun} in ${sectionCount} ${sectionNoun}`;
  return summary;
}

function buildSearchGroup(firstHit, count, index) {
  const group = document.createElement("div");
  group.className = "export-search__group";
  group.setAttribute("role", "group");
  const header = document.createElement("div");
  header.className = "export-search__group-header";
  header.id = `searchGroup-${index}`;
  header.textContent = `${firstHit.label} (${count})`;
  group.setAttribute("aria-labelledby", header.id);
  group.appendChild(header);
  return group;
}

function buildSearchResultItem(hit, i) {
  const item = document.createElement("button");
  item.type = "button";
  item.className = "export-search__item";
  item.id = `searchResult-${i}`;
  item.setAttribute("role", "option");
  // The visible group headers are decorative, and the section heading is
  // not shown at all, so each option names chapter (and heading) itself
  // for screen readers. Block text keeps its newlines; flatten them for
  // the announcement.
  item.setAttribute(
    "aria-label",
    `${hit.label}${hit.heading ? `, ${hit.heading}` : ""}: ${hit.text.replace(/\s+/g, " ")}`,
  );

  const snippet = document.createElement("span");
  snippet.className = "export-search__snippet";
  const { parts } = buildSearchSnippet(hit.text, hit.matches);
  for (const part of parts) {
    if (part.match) {
      const mark = document.createElement("span");
      mark.className = "export-search__mark";
      mark.textContent = part.text;
      snippet.appendChild(mark);
    } else {
      snippet.appendChild(document.createTextNode(part.text));
    }
  }
  item.appendChild(snippet);

  item.addEventListener("click", () => openSearchHit(hit));
  item.addEventListener("mouseenter", () => {
    searchActiveIdx = i;
    updateActiveResultItem();
  });
  return item;
}

function updateActiveResultItem() {
  searchResultItems.forEach((item, i) => {
    item.classList.toggle("is-active", i === searchActiveIdx);
  });
  const active = searchResultItems[searchActiveIdx];
  // The input keeps focus while the arrow keys move through the list, so the
  // active option is only conveyed through aria-activedescendant.
  if (searchInput) {
    if (active?.id) {
      searchInput.setAttribute("aria-activedescendant", active.id);
    } else {
      searchInput.removeAttribute("aria-activedescendant");
    }
  }
  active?.scrollIntoView({ block: "nearest" });
}

function handleSearchKeys(e) {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (!searchHits.length) return;
    e.preventDefault();
    const delta = e.key === "ArrowDown" ? 1 : -1;
    searchActiveIdx = (searchActiveIdx + delta + searchHits.length) % searchHits.length;
    updateActiveResultItem();
  } else if (e.key === "Enter") {
    const hit = searchHits[searchActiveIdx] ?? searchHits[0];
    if (hit) openSearchHit(hit);
  } else if (e.key === "Escape") {
    hideSearchResults();
    searchInput.blur();
  }
}

// Fragment, search, and index targets can sit inside a collapsed disclosure,
// which has no layout box to scroll to; open every enclosing details first.
function openEnclosingDetails(el) {
  for (
    let details = el?.closest("details");
    details;
    details = details.parentElement.closest("details")
  ) {
    if (!details.open) details.open = true;
  }
}

function openSearchHit(hit) {
  hideSearchResults();
  if (hit.sectionId === "index") {
    showIndexPage();
  } else {
    const idx = findChapterIndexBySlug(hit.sectionId);
    if (idx !== -2 && idx !== currentChapterIdx) {
      // Switching chapter already announces the new chapter.
      loadChapterByIdx(idx);
    } else {
      announce(`Search result in ${hit.label}.`);
    }
  }
  openEnclosingDetails(hit.el);
  scrollSpy.scrollToSmooth(hit.el);
  flashIndexedTerm(hit.el, previewPane);
  safeReplaceState(formatLocationHash(hit.sectionId));
}

function hideSearchResults() {
  searchResults?.classList.add("hidden");
  searchInput?.setAttribute("aria-expanded", "false");
  searchInput?.removeAttribute("aria-activedescendant");
  searchHits = [];
  searchActiveIdx = -1;
}

const dataEl = document.getElementById("coursebook-data");
if (dataEl) {
  try {
    init(JSON.parse(dataEl.textContent));
  } catch (err) {
    console.error("Failed to initialize export runtime:", err);
  }
}

export default { init };
