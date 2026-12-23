import "@fontsource/amiri-quran/arabic-400.css";
import "@fontsource/cairo/arabic-400.css";
import "@fontsource/cairo/arabic-600.css";
import "@fontsource/cairo/arabic-700.css";
import "./styles.css";
import {
  isQuranCached,
  loadAuthenticPageLines,
  loadQuranRepository,
  toArabicDigits,
  type QuranRepository,
} from "./quranData";
import { TilawaController, formatTilawaError, translateErrorClass } from "./tilawaEngine";
import type {
  AppSettings,
  HideMode,
  HideStyle,
  MistakeItem,
  ModelTier,
  MushafLine,
  MushafPageData,
  PageAyah,
  ProgressStore,
  ReciterId,
  TestMode,
  ThemeMode,
  WeakSpotRecord,
} from "./types";

const SETTINGS_KEY = "mushaf-tilawa-settings-v2";
const PROGRESS_KEY = "mushaf-tilawa-progress-v1";
const TAFSIR_CACHE_KEY = "mushaf-tilawa-tafsir-v1";

const MAX_HISTORY_DAYS = 365;
const MAX_WEAK_SPOTS = 400;
const MAX_TAFSIR_CACHE = 120;

const DEFAULT_SETTINGS: AppSettings = {
  theme: "paper",
  hideMode: "all",
  hideStyle: "blocks",
  fontSize: 24,
  showMistakes: true,
  lockToCurrentPage: false,
  lastPage: 1,
  reviewedPages: [],
  layout: "mushaf",
  reciter: "Husary_64kbps",
  mistakeSoundEnabled: true,
  modelTier: "auto",
  vadEnabled: true,
  darkLowContrast: false,
  onboardingDone: false,
};

const DEFAULT_PROGRESS: ProgressStore = {
  weakSpots: {},
  reviewMeta: {},
  dailyGoal: 5,
  dailyHistory: {},
};

function isValidReciter(val: unknown): val is ReciterId {
  return (
    val === "Husary_64kbps" ||
    val === "Minshawy_Murattal_128kbps" ||
    val === "Alafasy_64kbps"
  );
}

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      theme: parsed.theme === "dark" || parsed.theme === "light" ? parsed.theme : "paper",
      hideMode: parsed.hideMode === "none" ? "none" : "all",
      hideStyle: parsed.hideStyle === "dots" ? "dots" : "blocks",
      fontSize:
        typeof parsed.fontSize === "number" ? Math.min(46, Math.max(17, parsed.fontSize)) : 24,
      showMistakes: typeof parsed.showMistakes === "boolean" ? parsed.showMistakes : true,
      lockToCurrentPage:
        typeof parsed.lockToCurrentPage === "boolean" ? parsed.lockToCurrentPage : false,
      lastPage:
        typeof parsed.lastPage === "number" && parsed.lastPage >= 1 && parsed.lastPage <= 604
          ? parsed.lastPage
          : 1,
      reviewedPages: Array.isArray(parsed.reviewedPages) ? parsed.reviewedPages : [],
      layout: parsed.layout === "large" ? "large" : "mushaf",
      reciter: isValidReciter(parsed.reciter) ? parsed.reciter : "Husary_64kbps",
      mistakeSoundEnabled:
        typeof parsed.mistakeSoundEnabled === "boolean" ? parsed.mistakeSoundEnabled : true,
      modelTier: parsed.modelTier === "full" ? "full" : "auto",
      vadEnabled: typeof parsed.vadEnabled === "boolean" ? parsed.vadEnabled : true,
      darkLowContrast:
        typeof parsed.darkLowContrast === "boolean" ? parsed.darkLowContrast : false,
      onboardingDone:
        typeof parsed.onboardingDone === "boolean" ? parsed.onboardingDone : false,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(s: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // ignore storage failures
  }
}

function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function pruneProgressStore(store: ProgressStore): void {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - MAX_HISTORY_DAYS);
  const cutoffKey = getLocalDateKey(cutoff);
  for (const dateKey of Object.keys(store.dailyHistory)) {
    if (dateKey < cutoffKey) {
      delete store.dailyHistory[dateKey];
    }
  }

  const weakKeys = Object.keys(store.weakSpots);
  if (weakKeys.length > MAX_WEAK_SPOTS) {
    const sorted = Object.values(store.weakSpots).sort(
      (a, b) => b.count - a.count || b.lastAt - a.lastAt
    );
    const next: Record<string, WeakSpotRecord> = {};
    for (let i = 0; i < MAX_WEAK_SPOTS; i++) {
      next[sorted[i].wordKey] = sorted[i];
    }
    store.weakSpots = next;
  }
}

function loadProgress(existingReviewed: number[]): ProgressStore {
  try {
    const raw = localStorage.getItem(PROGRESS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<ProgressStore>) : {};
    const store: ProgressStore = {
      weakSpots: parsed.weakSpots && typeof parsed.weakSpots === "object" ? parsed.weakSpots : {},
      reviewMeta:
        parsed.reviewMeta && typeof parsed.reviewMeta === "object" ? parsed.reviewMeta : {},
      dailyGoal:
        typeof parsed.dailyGoal === "number"
          ? Math.min(20, Math.max(1, Math.round(parsed.dailyGoal)))
          : 5,
      dailyHistory:
        parsed.dailyHistory && typeof parsed.dailyHistory === "object" ? parsed.dailyHistory : {},
    };
    const now = Date.now();
    for (const p of existingReviewed) {
      const key = String(p);
      if (!store.reviewMeta[key]) {
        store.reviewMeta[key] = { count: 1, lastReviewedAt: now };
      }
    }
    pruneProgressStore(store);
    return store;
  } catch {
    return { ...DEFAULT_PROGRESS };
  }
}

function saveProgress(store: ProgressStore): void {
  pruneProgressStore(store);
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(store));
  } catch {
    // ignore storage failures
  }
}

function loadTafsirCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(TAFSIR_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function saveTafsirCache(cache: Record<string, string>): void {
  const keys = Object.keys(cache);
  if (keys.length > MAX_TAFSIR_CACHE) {
    const excess = keys.length - MAX_TAFSIR_CACHE;
    for (let i = 0; i < excess; i++) {
      delete cache[keys[i]];
    }
  }
  try {
    localStorage.setItem(TAFSIR_CACHE_KEY, JSON.stringify(cache));
  } catch {
    // ignore
  }
}

function formatErrorClassLabel(errorClass: string): string {
  if (errorClass === "manual_flag") return "موضع محدد للمراجعة";
  if (errorClass === "off_sequence") return "خروج عن الموضع";
  return translateErrorClass(errorClass);
}

function formatRelativeDaysAr(timestamp: number): string {
  const diffMs = Math.max(0, Date.now() - timestamp);
  const days = Math.floor(diffMs / 86_400_000);
  if (days === 0) return "اليوم";
  if (days === 1) return "أمس";
  if (days === 2) return "منذ يومين";
  if (days <= 10) return `منذ ${toArabicDigits(days)} أيام`;
  return `منذ ${toArabicDigits(days)} يوماً`;
}

function formatDurationAr(ms: number): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const mm = (mins < 10 ? "٠" : "") + toArabicDigits(mins);
  const ss = (secs < 10 ? "٠" : "") + toArabicDigits(secs);
  return `${mm}:${ss}`;
}

function normalizeArabicForSearch(text: string): string {
  return text
    .replace(/[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ة/g, "ه")
    .replace(/ى/g, "ي")
    .replace(/ؤ/g, "و")
    .replace(/ئ/g, "ي")
    .replace(/\s+/g, " ")
    .trim();
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const elMetaSurah = $<HTMLSpanElement>("meta-surah");
const elMetaSub = $<HTMLSpanElement>("meta-sub");
const elStatusText = $<HTMLSpanElement>("status-text");
const elStatusChip = $<HTMLDivElement>("status-chip");
const elStatusChipIcon = $<HTMLSpanElement>("status-chip-icon");
const elStatusChipText = $<HTMLSpanElement>("status-chip-text");
const elStatusChipDots = $<HTMLSpanElement>("status-chip-dots");
const elStatusChipDotItems = Array.from(elStatusChipDots.querySelectorAll<HTMLSpanElement>(".chip-dot"));
const elProgressCounter = $<HTMLSpanElement>("progress-counter");
const elDownloadBanner = $<HTMLDivElement>("download-banner");
const elDownloadLabel = $<HTMLSpanElement>("download-label");
const elDownloadPct = $<HTMLSpanElement>("download-pct");
const elDownloadFill = $<HTMLDivElement>("download-fill");
const elToast = $<HTMLDivElement>("toast");
const elMushafStage = $<HTMLElement>("mushaf-stage");
const elMushafPage = $<HTMLElement>("mushaf-page");
const elPageFrame = document.querySelector<HTMLDivElement>(".mushaf-page-frame")!;
const elAyahHighlightLayer = $<HTMLDivElement>("ayah-highlight-layer");
const elWordCursorPill = $<HTMLDivElement>("word-cursor-pill");
const elMushafContent = $<HTMLDivElement>("mushaf-content");

const elAppShell = $<HTMLDivElement>("app");
const elFocusFloatBar = $<HTMLDivElement>("focus-float-bar");
const elBtnFocusMic = $<HTMLButtonElement>("btn-focus-mic");
const elFocusMicRing = $<HTMLSpanElement>("focus-mic-ring");
const elFocusMicWaveBars = Array.from(document.querySelectorAll<HTMLSpanElement>("#focus-mic-wave .wave-bar"));
const elFocusMicSvg = elBtnFocusMic.querySelector<SVGElement>(".focus-mic-svg")!;
const elFocusPlaySvg = elBtnFocusMic.querySelector<SVGElement>(".focus-play-svg")!;
const elFocusPauseSvg = elBtnFocusMic.querySelector<SVGElement>(".focus-pause-svg")!;

const elBtnModeSwitch = $<HTMLButtonElement>("btn-mode-switch");
const elModeSwitchLabel = $<HTMLSpanElement>("mode-switch-label");
const elModeSwitchMenu = $<HTMLDivElement>("mode-switch-menu");
const elModeMenuItems = Array.from(elModeSwitchMenu.querySelectorAll<HTMLButtonElement>(".mode-menu-item"));
const elModeReciterDrawer = $<HTMLDivElement>("mode-reciter-drawer");
const elModeReciterPills = Array.from(elModeSwitchMenu.querySelectorAll<HTMLButtonElement>(".mode-reciter-pill"));
const elListenNavGroup = $<HTMLDivElement>("listen-nav-group");
const elBtnListenPrev = $<HTMLButtonElement>("btn-listen-prev");
const elBtnListenNext = $<HTMLButtonElement>("btn-listen-next");
const elBtnListenPlay = $<HTMLButtonElement>("btn-listen-play");
const elListenPlayIcon = elBtnListenPlay.querySelector<SVGElement>("#listen-play-icon")!;
const elListenPauseIcon = elBtnListenPlay.querySelector<SVGElement>("#listen-pause-icon")!;

const modalCloseTimers = new WeakMap<HTMLElement, number>();
const modalPrevFocus = new WeakMap<HTMLElement, HTMLElement>();

function openModal(modal: HTMLElement): void {
  if (document.activeElement instanceof HTMLElement && !modal.contains(document.activeElement)) {
    modalPrevFocus.set(modal, document.activeElement);
  }
  setScrubberOpen(false);
  const prevTimer = modalCloseTimers.get(modal);
  if (prevTimer !== undefined) {
    window.clearTimeout(prevTimer);
    modalCloseTimers.delete(modal);
  }
  modal.classList.remove("hidden");
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      modal.classList.add("is-open");
      elAppShell.classList.add("sheet-open");
      modal.querySelector<HTMLElement>(".close-btn, button")?.focus();
    });
  });
}

function closeModal(modal: HTMLElement): void {
  modal.classList.remove("is-open");
  elAppShell.classList.remove("sheet-open");
  const prevTimer = modalCloseTimers.get(modal);
  if (prevTimer !== undefined) window.clearTimeout(prevTimer);
  const t = window.setTimeout(() => {
    modal.classList.add("hidden");
    modalCloseTimers.delete(modal);
    const prevEl = modalPrevFocus.get(modal);
    if (prevEl && document.contains(prevEl)) {
      prevEl.focus();
    }
    modalPrevFocus.delete(modal);
  }, 300);
  modalCloseTimers.set(modal, t);
}

let activePageGhost: HTMLElement | null = null;
let activePageGhostTimer: number | null = null;
let activePageTurnRaf: number | null = null;
let pendingSwipeStartPx = 0;

function clearPageTurnGhost(): void {
  if (activePageTurnRaf !== null) {
    cancelAnimationFrame(activePageTurnRaf);
    activePageTurnRaf = null;
  }
  if (activePageGhostTimer !== null) {
    window.clearTimeout(activePageGhostTimer);
    activePageGhostTimer = null;
  }
  if (activePageGhost) {
    activePageGhost.remove();
    activePageGhost = null;
  }
  elMushafPage.classList.remove(
    "turn-spread-next",
    "turn-spread-prev",
    "turn-leaf-next",
    "turn-leaf-prev",
    "turn-fade"
  );
  elMushafPage.style.removeProperty("--ghost-start-x");
}

function prepareMushafPageTransition(
  prevPageNum: number,
  nextPageNum: number,
  startOffsetPx: number
): (() => void) | null {
  clearPageTurnGhost();
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    elMushafPage.style.transform = "";
    return null;
  }

  const diff = nextPageNum - prevPageNum;
  if (Math.abs(diff) !== 1) {
    elMushafPage.style.transform = "";
    return () => {
      void elMushafPage.offsetWidth;
      elMushafPage.classList.add("turn-fade");
    };
  }

  const isNext = diff === 1;
  // In an Arabic RTL Mushaf, odd pages (1,3,5...) are Right pages and even pages (2,4,6...) are Left pages.
  // Moving odd -> even (next) or even -> odd (prev) glides across the SAME open two-page spread.
  // Moving even -> odd (next) or odd -> even (prev) turns a physical leaf over the spine.
  const isSameSpread =
    (isNext && prevPageNum % 2 === 1 && nextPageNum % 2 === 0) ||
    (!isNext && prevPageNum % 2 === 0 && nextPageNum % 2 === 1);

  const oldFontSize =
    document.documentElement.style.getPropertyValue("--mushaf-font-size") ||
    getComputedStyle(document.documentElement).getPropertyValue("--mushaf-font-size");

  const ghost = elMushafPage.cloneNode(true) as HTMLElement;
  ghost.removeAttribute("id");
  ghost.querySelectorAll("[id]").forEach((node) => node.removeAttribute("id"));
  ghost.classList.remove(
    "is-swiping",
    "is-snap-back",
    "turn-spread-next",
    "turn-spread-prev",
    "turn-leaf-next",
    "turn-leaf-prev",
    "turn-fade"
  );
  ghost.style.opacity = "";
  if (oldFontSize) {
    // Freeze the outgoing page's font size so fitMushafToScreen() never triggers reflow on the ghost
    ghost.style.setProperty("--mushaf-font-size", oldFontSize);
  }
  const startPxStr = `${startOffsetPx.toFixed(1)}px`;
  ghost.style.setProperty("--ghost-start-x", startPxStr);
  ghost.style.transform = `translate3d(${startPxStr}, 0, 0)`;
  ghost.classList.add("page-turn-ghost");
  elMushafStage.appendChild(ghost);
  activePageGhost = ghost;

  elMushafPage.classList.remove("is-swiping", "is-snap-back");
  elMushafPage.style.transform = "";
  elMushafPage.style.setProperty("--ghost-start-x", startPxStr);

  const ghostAnimClass = isSameSpread
    ? isNext
      ? "ghost-spread-next"
      : "ghost-spread-prev"
    : isNext
      ? "ghost-leaf-next"
      : "ghost-leaf-prev";
  const pageAnimClass = isSameSpread
    ? isNext
      ? "turn-spread-next"
      : "turn-spread-prev"
    : isNext
      ? "turn-leaf-next"
      : "turn-leaf-prev";

  return () => {
    if (activePageGhost !== ghost) return;
    activePageTurnRaf = requestAnimationFrame(() => {
      activePageTurnRaf = null;
      if (activePageGhost !== ghost) return;
      ghost.style.transform = "";
      ghost.classList.add(ghostAnimClass);
      elMushafPage.classList.add(pageAnimClass);

      const cleanup = () => {
        if (activePageGhost === ghost) {
          clearPageTurnGhost();
        }
      };
      ghost.addEventListener("animationend", cleanup, { once: true });
      activePageGhostTimer = window.setTimeout(cleanup, 400);
    });
  };
}

const elFooterPageNum = $<HTMLButtonElement>("footer-page-num");
const elPageScrubber = $<HTMLDivElement>("page-scrubber");
const elScrubberPagePill = $<HTMLSpanElement>("scrubber-page-pill");
const elScrubberPreview = $<HTMLSpanElement>("scrubber-preview");
const elScrubberJuz = $<HTMLSpanElement>("scrubber-juz");
const elScrubberRange = $<HTMLInputElement>("scrubber-range");
const elCloseScrubber = $<HTMLButtonElement>("close-scrubber");
const elScrubberStepPrev = $<HTMLButtonElement>("scrubber-step-prev");
const elScrubberStepNext = $<HTMLButtonElement>("scrubber-step-next");
const elMicWaveBars = Array.from(document.querySelectorAll<HTMLSpanElement>("#mic-wave .wave-bar"));
const elBtnReviewed = $<HTMLButtonElement>("btn-reviewed");

const elIndexWeakBadge = $<HTMLSpanElement>("index-weak-badge");
const elTestActiveBar = $<HTMLDivElement>("test-active-bar");
const elTestActiveLabel = $<HTMLSpanElement>("test-active-label");
const elTestPassCount = $<HTMLSpanElement>("test-pass-count");
const elTestFailCount = $<HTMLSpanElement>("test-fail-count");
const elTestSpotsTrack = $<HTMLDivElement>("test-spots-track");
const elBtnTestSkipSpot = $<HTMLButtonElement>("btn-test-skip-spot");

const elBtnHint = $<HTMLButtonElement>("btn-hint");
const elHintDots = Array.from(document.querySelectorAll<HTMLSpanElement>("#hint-dots .hint-dot"));
const elBtnMic = $<HTMLButtonElement>("btn-mic");
const elMicRing = $<HTMLSpanElement>("mic-ring");
const elBtnDockEndTest = $<HTMLButtonElement>("btn-dock-end-test");
const elBtnToggleMode = $<HTMLButtonElement>("btn-toggle-mode");
const elModeIcon = $<HTMLSpanElement>("mode-icon");

const elWeakWordPopover = $<HTMLDivElement>("weak-word-popover");
const elWeakPopoverText = $<HTMLSpanElement>("weak-popover-text");
const elBtnWeakPopoverResolve = $<HTMLButtonElement>("btn-weak-popover-resolve");
const elWeakSummaryBar = $<HTMLDivElement>("weak-summary-bar");
const elWeakSummaryText = $<HTMLSpanElement>("weak-summary-text");
const elBtnWeakSummaryView = $<HTMLButtonElement>("btn-weak-summary-view");
const elBtnWeakSummaryClose = $<HTMLButtonElement>("btn-weak-summary-close");

const elModalIndex = $<HTMLDivElement>("modal-index");
const elIndexList = $<HTMLDivElement>("index-list");
const elIndexTabsRow = $<HTMLDivElement>("index-tabs-row");
const elTabsIndicator = $<HTMLSpanElement>("tabs-indicator");
const elInputQuranSearch = $<HTMLInputElement>("input-quran-search");
const elBtnClearSearch = $<HTMLButtonElement>("btn-clear-search");
const elInputPageJump = $<HTMLInputElement>("input-page-jump");
const elTabWeakCount = $<HTMLSpanElement>("tab-weak-count");

const elModalAyah = $<HTMLDivElement>("modal-ayah");
const elAyahSheetTitle = $<HTMLHeadingElement>("ayah-sheet-title");
const elAyahSheetText = $<HTMLDivElement>("ayah-sheet-text");
const elBtnAyahPlay = $<HTMLButtonElement>("btn-ayah-play");
const elAyahAudioStatus = $<HTMLDivElement>("ayah-audio-status");
const elBtnAyahTafsir = $<HTMLButtonElement>("btn-ayah-tafsir");
const elAyahTafsirBox = $<HTMLDivElement>("ayah-tafsir-box");
const elBtnAyahToggleReveal = $<HTMLButtonElement>("btn-ayah-toggle-reveal");
const elBtnAyahToggleWeak = $<HTMLButtonElement>("btn-ayah-toggle-weak");
const elBtnAyahCopy = $<HTMLButtonElement>("btn-ayah-copy");

const elModalSettings = $<HTMLDivElement>("modal-settings");
const elModalTest = $<HTMLDivElement>("modal-test");
const elModalSummary = $<HTMLDivElement>("modal-summary");
const elSummaryTitle = $<HTMLHeadingElement>("summary-title");
const elSummaryDuration = $<HTMLSpanElement>("summary-duration");
const elSummaryAccuracy = $<HTMLSpanElement>("summary-accuracy");
const elSummaryScope = $<HTMLSpanElement>("summary-scope");
const elSummaryScopeLabel = $<HTMLSpanElement>("summary-scope-label");
const elSummaryTestSection = $<HTMLDivElement>("summary-test-section");
const elSummaryTestScore = $<HTMLDivElement>("summary-test-score");
const elSummaryTestSpots = $<HTMLDivElement>("summary-test-spots");
const elSummaryErrorGroups = $<HTMLDivElement>("summary-error-groups");
const elSummaryMistakesList = $<HTMLDivElement>("summary-mistakes-list");
const elBtnSummaryReviewWeak = $<HTMLButtonElement>("btn-summary-review-weak");
const elBtnSummaryMarkReviewed = $<HTMLButtonElement>("btn-summary-mark-reviewed");

const elWeakDrillBar = $<HTMLDivElement>("weak-drill-bar");
const elWeakDrillCounter = $<HTMLSpanElement>("weak-drill-counter");
const elWeakDrillMeta = $<HTMLSpanElement>("weak-drill-meta");
const elBtnDrillPrev = $<HTMLButtonElement>("btn-drill-prev");
const elBtnDrillNext = $<HTMLButtonElement>("btn-drill-next");
const elBtnDrillClose = $<HTMLButtonElement>("btn-drill-close");

const elFontSizeRange = $<HTMLInputElement>("font-size-range");
const elFontSizeVal = $<HTMLSpanElement>("font-size-val");
const elToggleDarkLowContrast = $<HTMLInputElement>("toggle-dark-low-contrast");
const elToggleMistakes = $<HTMLInputElement>("toggle-mistakes");
const elToggleMistakeSound = $<HTMLInputElement>("toggle-mistake-sound");
const elToggleVad = $<HTMLInputElement>("toggle-vad");
const elToggleLockPage = $<HTMLInputElement>("toggle-lock-page");
const elBtnExportBackup = $<HTMLButtonElement>("btn-export-backup");
const elBtnImportBackup = $<HTMLButtonElement>("btn-import-backup");
const elInputImportBackup = $<HTMLInputElement>("input-import-backup");
const elOfflineStatusBox = $<HTMLDivElement>("offline-status-box");
const elBtnPreloadModel = $<HTMLButtonElement>("btn-preload-model");
const elSettingInstallApp = $<HTMLDivElement>("setting-install-app");
const elBtnInstallApp = $<HTMLButtonElement>("btn-install-app");
const elIosInstallHint = $<HTMLDivElement>("ios-install-hint");

const elModalOnboarding = $<HTMLDivElement>("modal-onboarding");
const elBtnObPrev = $<HTMLButtonElement>("btn-ob-prev");
const elBtnObSkip = $<HTMLButtonElement>("btn-ob-skip");
const elBtnObNext = $<HTMLButtonElement>("btn-ob-next");
const elBtnObMicTest = $<HTMLButtonElement>("btn-ob-mic-test");
const elObMicStatus = $<HTMLDivElement>("ob-mic-status");
const elObOfflinePreview = $<HTMLDivElement>("ob-offline-preview");
const elBtnObPreload = $<HTMLButtonElement>("btn-ob-preload");
const elObSteps = Array.from(elModalOnboarding.querySelectorAll<HTMLElement>(".onboarding-step"));
const elObDots = Array.from(elModalOnboarding.querySelectorAll<HTMLElement>(".ob-dot"));

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}
let deferredInstallPrompt: BeforeInstallPromptEvent | null = null;
let onboardingStep = 0;

// App State
const settings: AppSettings = loadSettings();
const progress: ProgressStore = loadProgress(settings.reviewedPages);
const tafsirCache: Record<string, string> = loadTafsirCache();
const tilawa = new TilawaController();
let repo: QuranRepository | null = null;
let currentPage: MushafPageData | null = null;
let revealedKeys = new Set<string>();
let activeWordKey: string | null = null;
let mistakesById = new Map<string, MistakeItem>();
let mistakesByWordKey = new Map<string, MistakeItem>();
let currentIndexTab: "surahs" | "juzs" | "reviewed" | "weakspots" = "surahs";
let reviewedSortMode: "due" | "order" = "due";
let toastTimer: number | null = null;
let wakeLock: WakeLockSentinel | null = null;
let renderVersion = 0;
let isFocusMode = false;
let hintLevel = 0;
let activePopoverWeakKey: string | null = null;

// Search Index State (lazy-built in memory, 100% offline)
interface SearchableAyah {
  surah: number;
  ayah: number;
  page: number;
  surahNameUi: string;
  displayText: string;
  normalizedText: string;
  firstWordKey: string;
}
let searchIndex: SearchableAyah[] | null = null;
let searchDebounceTimer: number | null = null;

// Long-Press Ayah Action Sheet & Audio State
let selectedAyahRef: { surah: number; ayah: number; page: number; firstWordKey: string; text: string; surahNameUi: string } | null = null;
let suppressNextWordClick = false;
let suppressNextStageClick = false;
let ayahAudio: HTMLAudioElement | null = null;
let ayahRepeatTarget = 1;
let ayahRepeatPlayed = 0;

type AppMode = "recite" | "listen" | "test";
let appMode: AppMode = "recite";
let savedHideModeBeforeListen: HideMode | null = null;
let listenAudio: HTMLAudioElement | null = null;
let listenPreloadAudio: HTMLAudioElement | null = null;
let listenPlaying = false;
let listenAyahIndex = 0;
let autoAdvancingListen = false;
let listenHighlightRef: { surah: number; ayah: number } | null = null;

const RECITER_SHORT_LABELS: Record<ReciterId, string> = {
  Husary_64kbps: "الحصري",
  Minshawy_Murattal_128kbps: "المنشاوي",
  Alafasy_64kbps: "العفاسي",
};

// Smart Test & Session State
interface SmartTestSpot {
  surah: number;
  ayah: number;
  surahNameUi: string;
  page: number;
  promptWordKeys: string[];
  targetAyahKeys: string[]; // starting ayah + N ayahs after
  targetEndWordKey: string;
  ayahsReached: Set<string>;
  mistakesCount: number;
  hintsUsed: number;
  status: "pending" | "current" | "passed" | "failed";
}

interface SmartTestSession {
  from: number;
  to: number;
  spotsCount: number;
  ayahsAfter: number;
  spots: SmartTestSpot[];
  currentIndex: number;
  advancing: boolean;
}

let testRange: { from: number; to: number; mode: TestMode } | null = null;
let smartTest: SmartTestSession | null = null;
let selectedTestSpotsCount = 5;
let selectedTestAyahsAfter = 5;
let selectedTestSurahFilter: number | null = null;

interface ActiveSession {
  startedAt: number;
  pagesTouched: Set<number>;
  wordsReached: Set<string>;
  mistakes: MistakeItem[];
  sessionWeakAdded: Map<
    string,
    {
      wordKey: string;
      existedBefore: boolean;
      prevCount: number;
      prevLastAt: number;
      prevBox?: number;
      prevDueAt?: number;
    }
  >;
  weakPromoted: Set<string>;
  isTest: boolean;
}

let activeSession: ActiveSession | null = null;
let pendingSummaryPages: number[] = [];
let pendingSummaryWeakKeys: string[] = [];
let weakDrillQueue: WeakSpotRecord[] = [];
let weakDrillIndex = 0;

let alertAudioCtx: AudioContext | null = null;

function ensureAlertAudioCtx(): AudioContext | null {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!alertAudioCtx) {
      alertAudioCtx = new AudioCtx();
    }
    if (alertAudioCtx.state === "suspended") {
      void alertAudioCtx.resume();
    }
    return alertAudioCtx;
  } catch {
    return null;
  }
}

function playMistakeAlert(): void {
  if (!settings.mistakeSoundEnabled) return;
  try {
    const ctx = ensureAlertAudioCtx();
    if (ctx) {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(260, now);
      osc.frequency.exponentialRampToValueAtTime(190, now + 0.11);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.linearRampToValueAtTime(0.14, now + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.14);
    }
  } catch {
    // ignore audio errors
  }
  try {
    if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") {
      navigator.vibrate(60);
    }
  } catch {
    // ignore
  }
}

const WAQF_CHAR_MAP: Record<string, string> = {
  "ۖ": "صلى",
  "ۗ": "قلى",
  "ۘ": "م",
  "ۙ": "لا",
  "ۚ": "ج",
  "ۛ": "∴",
};

function extractWaqfMarks(rawWord: string, trailingMark?: string): { cleanWord: string; waqfLabels: string[] } {
  const labels: string[] = [];
  const collect = (str: string): string =>
    str.replace(/[ۖ-ۛ]/g, (ch) => {
      const mapped = WAQF_CHAR_MAP[ch];
      if (mapped) labels.push(mapped);
      return "";
    });

  const cleanWord = collect(rawWord).trim();
  if (trailingMark) {
    const leftover = collect(trailingMark).trim();
    if (leftover) {
      return { cleanWord: cleanWord ? `${cleanWord} ${leftover}` : leftover, waqfLabels: labels };
    }
  }
  return { cleanWord, waqfLabels: labels };
}

let focusFitTimer: number | null = null;
let focusCursorRaf: number | null = null;
let suppressResizeFit = false;

function setFocusMode(enabled: boolean): void {
  isFocusMode = enabled;
  suppressResizeFit = true;
  elAppShell.classList.add("focus-transitioning");
  elAppShell.classList.toggle("focus-mode", enabled);
  elFocusFloatBar.setAttribute("aria-hidden", enabled ? "false" : "true");
  updateListenControlsUi();

  if (focusCursorRaf !== null) cancelAnimationFrame(focusCursorRaf);
  const syncCursorFrame = () => {
    updateWordCursorPill(true);
    updateListenHighlightBands(true);
    if (suppressResizeFit) {
      focusCursorRaf = requestAnimationFrame(syncCursorFrame);
    } else {
      focusCursorRaf = null;
    }
  };
  focusCursorRaf = requestAnimationFrame(syncCursorFrame);

  if (focusFitTimer !== null) window.clearTimeout(focusFitTimer);
  focusFitTimer = window.setTimeout(() => {
    focusFitTimer = null;
    suppressResizeFit = false;
    if (focusCursorRaf !== null) {
      cancelAnimationFrame(focusCursorRaf);
      focusCursorRaf = null;
    }
    elAppShell.classList.remove("focus-transitioning");
    fitMushafToScreen();
    invalidateNeighborPages();
  }, 290);
}

function cleanSurahNameUi(name: string): string {
  return name
    .replace(/\u0671/g, "\u0627")
    .replace(/\u0640?\u0670/g, "\u0627")
    .replace(/[\u06D6-\u06ED]/g, "")
    .trim();
}

function showToast(msg: string, isError = false): void {
  elToast.textContent = msg;
  elToast.classList.remove("hidden", "toast-error");
  if (isError) elToast.classList.add("toast-error");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    elToast.classList.add("hidden");
  }, 3400);
}

function setDownloadProgress(visible: boolean, label = "", fraction = 0): void {
  if (!visible) {
    elDownloadBanner.classList.add("hidden");
    return;
  }
  const pct = Math.round(Math.max(0, Math.min(1, fraction)) * 100);
  elDownloadBanner.classList.remove("hidden");
  elDownloadLabel.textContent = label;
  elDownloadPct.textContent = `${pct}%`;
  elDownloadFill.style.width = `${pct}%`;
}

type StatusChipState = "idle" | "loading" | "listening" | "locked" | "warn" | "error";

const STATUS_CHIP_ICONS: Record<StatusChipState, string> = {
  idle: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="9" y1="12" x2="15" y2="12"/></svg>',
  loading: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 3a9 9 0 1 0 9 9"/></svg>',
  listening: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="21"/></svg>',
  locked: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>',
  warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
  error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="15" y1="9" x2="9" y2="15"/><line x1="9" y1="9" x2="15" y2="15"/></svg>',
};

let statusHideTimer: number | null = null;

function resolveStatusDisplay(
  text: string,
  dotClass: "" | "listening" | "locked" | "warn"
): { state: StatusChipState; label: string; relocateProgress: number | null; autoHideMs: number | null; show: boolean } {
  if (text.includes("تعذّر")) {
    return { state: "error", label: "تعذّر التشغيل", relocateProgress: null, autoHideMs: 4000, show: true };
  }
  if (text.startsWith("جاري تجهيز")) {
    return { state: "loading", label: "جاري التجهيز…", relocateProgress: null, autoHideMs: null, show: true };
  }
  if (dotClass === "warn") {
    if (text.includes("موضع آخر")) {
      const covered = relocCand ? Math.min(RELOCATE_WORDS, Math.max(1, relocCand.lastOrd - relocCand.startOrd + 1)) : 1;
      return {
        state: "warn",
        label: `قراءتك في موضع آخر (${toArabicDigits(covered)}/${toArabicDigits(RELOCATE_WORDS)})`,
        relocateProgress: covered,
        autoHideMs: null,
        show: true,
      };
    }
    if (text.includes("الكلمة المتجاوَزة")) {
      return { state: "warn", label: "توقّف عند الكلمة المتجاوَزة", relocateProgress: null, autoHideMs: null, show: true };
    }
    if (text.includes("توقّف التتبع")) {
      return { state: "warn", label: "توقّف التتبع — أعد الكلمة", relocateProgress: null, autoHideMs: null, show: true };
    }
    if (text.includes("التأكد من الموضع")) {
      return { state: "warn", label: "جاري التأكد من الموضع…", relocateProgress: null, autoHideMs: null, show: true };
    }
    if (text.includes("إعادة التتبع")) {
      return { state: "warn", label: "أكمل القراءة لإعادة التتبع…", relocateProgress: null, autoHideMs: null, show: true };
    }
    const shortWarn = text.length > 30 ? `${text.slice(0, 29)}…` : text;
    return { state: "warn", label: shortWarn, relocateProgress: null, autoHideMs: null, show: true };
  }
  if (dotClass === "locked") {
    const label = text.includes("الموضع الجديد") ? "تم الانتقال للموضع الجديد" : "تتبّع مثبّت";
    return { state: "locked", label, relocateProgress: null, autoHideMs: null, show: true };
  }
  if (dotClass === "listening") {
    const label = text.includes("مقفل على الصفحة") ? "أستمع (مقفل على الصفحة)…" : "أستمع…";
    return { state: "listening", label, relocateProgress: null, autoHideMs: null, show: true };
  }
  if (text.includes("توقّف الاستماع")) {
    return { state: "idle", label: "توقّف الاستماع", relocateProgress: null, autoHideMs: 2500, show: true };
  }
  return { state: "idle", label: text, relocateProgress: null, autoHideMs: null, show: false };
}

function setStatus(text: string, dotClass: "" | "listening" | "locked" | "warn" = ""): void {
  elStatusText.textContent = text;
  const info = resolveStatusDisplay(text, dotClass);

  if (statusHideTimer !== null) {
    window.clearTimeout(statusHideTimer);
    statusHideTimer = null;
  }

  elStatusChip.dataset.state = info.state;
  elStatusChip.setAttribute("aria-label", text);
  elStatusChipIcon.innerHTML = STATUS_CHIP_ICONS[info.state];
  elStatusChipText.textContent = info.label;

  if (info.relocateProgress !== null) {
    const filledCount = info.relocateProgress;
    elStatusChipDots.classList.remove("hidden");
    elStatusChipDotItems.forEach((dot, idx) => {
      dot.classList.toggle("is-filled", idx < filledCount);
    });
  } else {
    elStatusChipDots.classList.add("hidden");
  }

  elBtnMic.dataset.status = info.state;
  elBtnFocusMic.dataset.status = info.state;

  const isWideChip = info.show && (info.label.length > 13 || info.relocateProgress !== null);
  elAppShell.classList.toggle("status-chip-wide", isWideChip);

  if (!info.show) {
    elStatusChip.classList.add("is-hidden");
    return;
  }

  elStatusChip.classList.remove("is-hidden");
  if (info.autoHideMs !== null) {
    statusHideTimer = window.setTimeout(() => {
      elStatusChip.classList.add("is-hidden");
      elAppShell.classList.remove("status-chip-wide");
      statusHideTimer = null;
    }, info.autoHideMs);
  }
}

function buildSearchIndex(): SearchableAyah[] {
  if (searchIndex) return searchIndex;
  if (!repo) return [];
  const items: SearchableAyah[] = [];
  const seen = new Set<string>();
  for (let p = 1; p <= 604; p++) {
    const pageData = repo.pages.get(p);
    if (!pageData) continue;
    for (const ay of pageData.ayahs) {
      const id = `${ay.surah}:${ay.ayah}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const displayText = ay.words.map((w) => w.text).join(" ");
      items.push({
        surah: ay.surah,
        ayah: ay.ayah,
        page: ay.page,
        surahNameUi: cleanSurahNameUi(ay.surahName),
        displayText,
        normalizedText: normalizeArabicForSearch(displayText),
        firstWordKey: ay.words[0]?.key ?? `${ay.surah}:${ay.ayah}:1`,
      });
    }
  }
  searchIndex = items;
  return items;
}

function getFullAyahDetails(surah: number, ayah: number): {
  surah: number;
  ayah: number;
  page: number;
  firstWordKey: string;
  text: string;
  surahNameUi: string;
} | null {
  if (!repo) return null;
  const page = repo.getPageForAyah(surah, ayah) ?? currentPage?.pageNumber ?? 1;
  const words: string[] = [];
  let firstWordKey = `${surah}:${ayah}:1`;
  let foundFirst = false;

  for (const p of [page, page + 1]) {
    const pageData = repo.pages.get(p);
    if (!pageData) continue;
    const ayObj = pageData.ayahs.find((a) => a.surah === surah && a.ayah === ayah);
    if (ayObj) {
      for (const w of ayObj.words) {
        if (!foundFirst) {
          firstWordKey = w.key;
          foundFirst = true;
        }
        words.push(w.text);
      }
    }
  }
  if (words.length === 0) return null;
  const rawName = repo.surahNames.get(surah) ?? `سورة ${toArabicDigits(surah)}`;
  return {
    surah,
    ayah,
    page,
    firstWordKey,
    text: words.join(" "),
    surahNameUi: cleanSurahNameUi(rawName),
  };
}

function stopAyahAudio(): void {
  if (ayahAudio) {
    ayahAudio.onended = null;
    ayahAudio.onerror = null;
    ayahAudio.pause();
    ayahAudio.src = "";
    ayahAudio = null;
  }
  ayahRepeatPlayed = 0;
  elBtnAyahPlay.classList.remove("is-playing");
  elBtnAyahPlay.textContent = "استماع للآية";
  elAyahAudioStatus.classList.add("hidden");
}

function buildEveryAyahUrl(reciter: ReciterId, surah: number, ayah: number): string {
  const sss = String(surah).padStart(3, "0");
  const aaa = String(ayah).padStart(3, "0");
  return `https://everyayah.com/data/${reciter}/${sss}${aaa}.mp3`;
}

function setReciterDrawerOpen(open: boolean): void {
  elModeReciterDrawer.classList.toggle("is-open", open);
  elModeReciterDrawer.setAttribute("aria-hidden", open ? "false" : "true");
}

function setModeSwitchMenuOpen(open: boolean): void {
  if (open) setScrubberOpen(false);
  elModeSwitchMenu.classList.toggle("is-open", open);
  elModeSwitchMenu.setAttribute("aria-hidden", open ? "false" : "true");
  elBtnModeSwitch.setAttribute("aria-expanded", open ? "true" : "false");
  elBtnModeSwitch.classList.toggle("is-menu-open", open);
  if (open) {
    setReciterDrawerOpen(appMode === "listen");
  }
}

function closeModeSwitchMenu(): void {
  setModeSwitchMenuOpen(false);
}

function syncListenReciterUi(): void {
  elModeReciterPills.forEach((btn) => {
    const active = btn.dataset.listenReciter === settings.reciter;
    btn.classList.toggle("is-selected", active);
  });
}

function updateListenHighlightBands(instant: boolean): void {
  const existingBands = Array.from(elAyahHighlightLayer.querySelectorAll<HTMLDivElement>(".ayah-highlight-band"));
  if (!listenHighlightRef || pendingPageFit) {
    existingBands.forEach((b) => b.classList.remove("is-visible"));
    return;
  }

  const { surah, ayah } = listenHighlightRef;
  const wordEls = Array.from(
    elMushafContent.querySelectorAll<HTMLElement>(`.word-token[data-surah="${surah}"][data-ayah="${ayah}"]`)
  );
  if (wordEls.length === 0) {
    existingBands.forEach((b) => b.classList.remove("is-visible"));
    return;
  }

  // Group elements by visual line so each line renders ONE continuous seamless block
  const lineGroups = new Map<string | HTMLElement, HTMLElement[]>();
  for (const el of wordEls) {
    const lineRow = el.closest<HTMLElement>(".mushaf-line");
    if (lineRow) {
      let arr = lineGroups.get(lineRow);
      if (!arr) {
        arr = [];
        lineGroups.set(lineRow, arr);
      }
      arr.push(el);
    } else {
      const box = getOffsetWithinFrame(el, elPageFrame);
      if (!box) continue;
      const bucket = `y_${Math.round(box.y / 14)}`;
      let arr = lineGroups.get(bucket);
      if (!arr) {
        arr = [];
        lineGroups.set(bucket, arr);
      }
      arr.push(el);
    }
  }

  // Include trailing ayah-number badge if it sits on the same line right after the last word
  const lastWord = wordEls[wordEls.length - 1];
  const nextSib = lastWord?.nextElementSibling as HTMLElement | null;
  if (nextSib && nextSib.classList.contains("ayah-number")) {
    const lineRow = nextSib.closest<HTMLElement>(".mushaf-line");
    if (lineRow && lineGroups.has(lineRow)) {
      lineGroups.get(lineRow)!.push(nextSib);
    }
  }

  const rects: Array<{ x: number; y: number; w: number; h: number }> = [];
  for (const group of lineGroups.values()) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const el of group) {
      const box = getOffsetWithinFrame(el, elPageFrame);
      if (!box || box.w <= 0 || box.h <= 0) continue;
      if (box.x < minX) minX = box.x;
      if (box.x + box.w > maxX) maxX = box.x + box.w;
      if (box.y < minY) minY = box.y;
      if (box.y + box.h > maxY) maxY = box.y + box.h;
    }
    if (minX < maxX && minY < maxY) {
      const padX = 5;
      const padY = 1;
      rects.push({
        x: Math.max(2, minX - padX),
        y: minY - padY,
        w: maxX - minX + padX * 2,
        h: maxY - minY + padY * 2,
      });
    }
  }

  while (existingBands.length < rects.length) {
    const band = document.createElement("div");
    band.className = "ayah-highlight-band";
    elAyahHighlightLayer.appendChild(band);
    existingBands.push(band);
  }

  rects.forEach((r, idx) => {
    const band = existingBands[idx];
    const wasVisible = band.classList.contains("is-visible");
    if (instant || !wasVisible) {
      band.classList.add("is-instant");
    } else {
      band.classList.remove("is-instant");
    }
    band.style.width = `${r.w.toFixed(1)}px`;
    band.style.height = `${r.h.toFixed(1)}px`;
    band.style.transform = `translate3d(${r.x.toFixed(1)}px, ${r.y.toFixed(1)}px, 0)`;
    if (!wasVisible) {
      void band.offsetWidth;
      band.classList.remove("is-instant");
    }
    band.classList.add("is-visible");
  });

  for (let i = rects.length; i < existingBands.length; i++) {
    existingBands[i].classList.remove("is-visible");
  }
}

function clearListenAyahHighlight(): void {
  listenHighlightRef = null;
  updateListenHighlightBands(false);
}

function highlightListenAyah(surah: number, ayah: number): void {
  listenHighlightRef = { surah, ayah };
  updateListenHighlightBands(false);
}

function updateListenControlsUi(): void {
  const isListen = appMode === "listen";
  elBtnListenPlay.classList.toggle("recording", listenPlaying);
  elListenPlayIcon.classList.toggle("hidden", listenPlaying);
  elListenPauseIcon.classList.toggle("hidden", !listenPlaying);
  elBtnListenPlay.setAttribute("aria-label", listenPlaying ? "إيقاف التلاوة مؤقتاً" : "تشغيل التلاوة");

  // Sync focus floating button appearance for Listen vs Recite/Test
  elFocusMicSvg.classList.toggle("hidden", isListen);
  elFocusPlaySvg.classList.toggle("hidden", !isListen || listenPlaying);
  elFocusPauseSvg.classList.toggle("hidden", !isListen || !listenPlaying);
  if (isListen) {
    elBtnFocusMic.classList.toggle("recording", listenPlaying);
    elBtnFocusMic.setAttribute("aria-label", listenPlaying ? "إيقاف التلاوة مؤقتاً" : "تشغيل التلاوة");
  } else {
    elBtnFocusMic.classList.toggle("recording", tilawa.isListening);
    elBtnFocusMic.setAttribute("aria-label", "بدء أو إيقاف التلاوة");
  }
}

function stopContinuousListen(clearHighlight = true): void {
  if (listenAudio) {
    listenAudio.onended = null;
    listenAudio.onerror = null;
    listenAudio.onplaying = null;
    listenAudio.pause();
    listenAudio.src = "";
    listenAudio = null;
  }
  if (listenPreloadAudio) {
    listenPreloadAudio.src = "";
    listenPreloadAudio = null;
  }
  listenPlaying = false;
  if (clearHighlight) clearListenAyahHighlight();
  updateListenControlsUi();
  if (appMode === "listen") {
    setStatus("جاهز للاستماع", "");
  }
}

async function playListenAyahAt(index: number): Promise<void> {
  if (!currentPage || currentPage.ayahs.length === 0) return;
  const clamped = Math.max(0, Math.min(currentPage.ayahs.length - 1, index));
  listenAyahIndex = clamped;
  const ay = currentPage.ayahs[clamped];

  stopAyahAudio();
  if (tilawa.isListening) {
    await stopListening(true);
  }
  if (listenAudio) {
    listenAudio.onended = null;
    listenAudio.onerror = null;
    listenAudio.onplaying = null;
    listenAudio.pause();
    listenAudio.src = "";
    listenAudio = null;
  }

  const url = buildEveryAyahUrl(settings.reciter, ay.surah, ay.ayah);
  const audio = new Audio(url);
  listenAudio = audio;
  listenPlaying = true;
  highlightListenAyah(ay.surah, ay.ayah);
  updateListenControlsUi();
  setStatus(`جاري التحميل: ${RECITER_SHORT_LABELS[settings.reciter]} · آية ${toArabicDigits(ay.ayah)}`, "listening");

  // Preload next ayah for gapless transitions
  const nextAy = currentPage.ayahs[clamped + 1];
  if (nextAy) {
    listenPreloadAudio = new Audio(buildEveryAyahUrl(settings.reciter, nextAy.surah, nextAy.ayah));
    listenPreloadAudio.preload = "auto";
  } else {
    listenPreloadAudio = null;
  }

  audio.onplaying = () => {
    if (listenAudio !== audio) return;
    setStatus(`${RECITER_SHORT_LABELS[settings.reciter]} · آية ${toArabicDigits(ay.ayah)}`, "listening");
  };

  audio.onended = () => {
    if (listenAudio !== audio || !currentPage) return;
    if (clamped + 1 < currentPage.ayahs.length) {
      void playListenAyahAt(clamped + 1);
    } else if (currentPage.pageNumber < 604) {
      autoAdvancingListen = true;
      void navigateToPage(currentPage.pageNumber + 1).then(() => {
        autoAdvancingListen = false;
        if (appMode === "listen") {
          void playListenAyahAt(0);
        }
      });
    } else {
      stopContinuousListen(true);
      showToast("تم إتمام تلاوة المصحف الشريف");
    }
  };

  audio.onerror = () => {
    if (listenAudio !== audio) return;
    stopContinuousListen(true);
    showToast("تعذّر تشغيل التلاوة — تأكد من الاتصال بالإنترنت.", true);
  };

  try {
    await audio.play();
  } catch {
    if (listenAudio === audio) {
      stopContinuousListen(true);
      showToast("تعذّر تشغيل التلاوة — تأكد من الاتصال بالإنترنت.", true);
    }
  }
}

async function toggleContinuousListen(): Promise<void> {
  if (!currentPage || currentPage.ayahs.length === 0) return;
  if (listenAudio && listenPlaying) {
    listenAudio.pause();
    listenPlaying = false;
    updateListenControlsUi();
    setStatus("تلاوة متوقفة مؤقتاً", "");
    return;
  }
  if (listenAudio && !listenPlaying) {
    try {
      await listenAudio.play();
      listenPlaying = true;
      updateListenControlsUi();
      const ay = currentPage.ayahs[listenAyahIndex];
      if (ay) setStatus(`${RECITER_SHORT_LABELS[settings.reciter]} · آية ${toArabicDigits(ay.ayah)}`, "listening");
      return;
    } catch {
      // Fallback to fresh load below
    }
  }
  await playListenAyahAt(listenAyahIndex);
}

function stepListenAyah(delta: number): void {
  if (!currentPage || currentPage.ayahs.length === 0) return;
  const target = listenAyahIndex + delta;
  if (target < 0) {
    if (currentPage.pageNumber > 1) {
      autoAdvancingListen = true;
      void navigateToPage(currentPage.pageNumber - 1).then(() => {
        autoAdvancingListen = false;
        if (appMode === "listen" && currentPage) {
          void playListenAyahAt(Math.max(0, currentPage.ayahs.length - 1));
        }
      });
    }
    return;
  }
  if (target >= currentPage.ayahs.length) {
    if (currentPage.pageNumber < 604) {
      autoAdvancingListen = true;
      void navigateToPage(currentPage.pageNumber + 1).then(() => {
        autoAdvancingListen = false;
        if (appMode === "listen") {
          void playListenAyahAt(0);
        }
      });
    }
    return;
  }
  void playListenAyahAt(target);
}

function updateAppModeUi(): void {
  const isListen = appMode === "listen";
  const inTest = Boolean(smartTest);

  elAppShell.dataset.appMode = appMode;
  elModeSwitchLabel.textContent = isListen ? "تلاوة" : inTest ? "اختبار" : "تسميع";
  elModeMenuItems.forEach((btn) => {
    const active = btn.dataset.appMode === appMode;
    btn.classList.toggle("is-selected", active);
    btn.setAttribute("aria-checked", active ? "true" : "false");
  });

  // Toggle dock controls cleanly between Listen vs Recite/Test
  elBtnHint.classList.toggle("hidden", isListen);
  elBtnMic.classList.toggle("hidden", isListen);
  elBtnModeSwitch.classList.toggle("hidden", inTest);
  elBtnDockEndTest.classList.toggle("hidden", !inTest);

  elListenNavGroup.classList.toggle("hidden", !isListen);
  elBtnListenPlay.classList.toggle("hidden", !isListen);

  // Eye toggle disabled during Test Mode or Listen Mode
  const lockEye = inTest || isListen;
  elBtnToggleMode.disabled = lockEye;
  elBtnToggleMode.setAttribute("aria-disabled", lockEye ? "true" : "false");

  syncListenReciterUi();
  updateListenControlsUi();
}

function setAppMode(nextMode: AppMode): void {
  if (nextMode === appMode) {
    updateAppModeUi();
    return;
  }

  const prevMode = appMode;
  if (prevMode === "listen") {
    stopContinuousListen(true);
    if (savedHideModeBeforeListen !== null) {
      const restore = savedHideModeBeforeListen;
      savedHideModeBeforeListen = null;
      applyHideMode(restore, true);
    }
  }

  appMode = nextMode;
  if (nextMode !== "listen") {
    closeModeSwitchMenu();
  }

  if (nextMode === "listen") {
    if (tilawa.isListening) {
      void stopListening(true);
    }
    if (settings.hideMode !== "none") {
      savedHideModeBeforeListen = settings.hideMode;
      applyHideMode("none", true);
    }
    listenAyahIndex = 0;
    setStatus("جاهز للاستماع", "");
  } else {
    if (!tilawa.isListening) {
      setStatus("جاهز", "");
    }
  }

  updateAppModeUi();
}

async function toggleAyahAudio(): Promise<void> {
  if (!selectedAyahRef) return;
  if (ayahAudio) {
    stopAyahAudio();
  closeWeakWordPopover();
  elWeakSummaryBar.classList.add("hidden");
  resetHintCounter();
    return;
  }

  if (tilawa.isListening) {
    await stopListening(true);
  }

  const url = buildEveryAyahUrl(settings.reciter, selectedAyahRef.surah, selectedAyahRef.ayah);
  ayahRepeatPlayed = 1;
  const audio = new Audio(url);
  ayahAudio = audio;

  const updatePlayingLabel = () => {
    elBtnAyahPlay.classList.add("is-playing");
    elBtnAyahPlay.textContent =
      ayahRepeatTarget > 1
        ? `إيقاف (${toArabicDigits(ayahRepeatPlayed)} / ${toArabicDigits(ayahRepeatTarget)})`
        : "إيقاف التلاوة";
  };

  updatePlayingLabel();
  elAyahAudioStatus.textContent = "جاري تشغيل التلاوة...";
  elAyahAudioStatus.classList.remove("hidden");

  audio.onplaying = () => {
    elAyahAudioStatus.classList.add("hidden");
  };

  audio.onended = () => {
    if (ayahAudio !== audio) return;
    if (ayahRepeatPlayed < ayahRepeatTarget) {
      ayahRepeatPlayed++;
      updatePlayingLabel();
      audio.currentTime = 0;
      void audio.play().catch(() => {
        stopAyahAudio();
      });
    } else {
      stopAyahAudio();
    }
  };

  audio.onerror = () => {
    if (ayahAudio !== audio) return;
    stopAyahAudio();
    elAyahAudioStatus.textContent = "تعذّر تشغيل الصوت — تأكد من الاتصال بالإنترنت.";
    elAyahAudioStatus.classList.remove("hidden");
  };

  try {
    await audio.play();
  } catch {
    if (ayahAudio === audio) {
      stopAyahAudio();
      elAyahAudioStatus.textContent = "تعذّر تشغيل الصوت — تأكد من الاتصال بالإنترنت.";
      elAyahAudioStatus.classList.remove("hidden");
    }
  }
}

async function loadAyahTafsir(): Promise<void> {
  if (!selectedAyahRef) return;
  const key = `${selectedAyahRef.surah}:${selectedAyahRef.ayah}`;
  elAyahTafsirBox.classList.remove("hidden");

  if (tafsirCache[key]) {
    elAyahTafsirBox.textContent = tafsirCache[key];
    return;
  }

  elAyahTafsirBox.textContent = "جاري تحميل التفسير الميسّر...";
  elBtnAyahTafsir.disabled = true;
  try {
    const res = await fetch(
      `https://api.alquran.cloud/v1/ayah/${selectedAyahRef.surah}:${selectedAyahRef.ayah}/ar.muyassar`
    );
    if (!res.ok) throw new Error("HTTP error");
    const json = (await res.json()) as { data?: { text?: string } };
    const text = json.data?.text?.trim();
    if (!text) throw new Error("Empty tafsir");
    tafsirCache[key] = text;
    saveTafsirCache(tafsirCache);
    elAyahTafsirBox.textContent = text;
  } catch {
    elAyahTafsirBox.textContent = "تعذّر تحميل التفسير الميسّر — يتطلب اتصالاً بالإنترنت في أول عرض للآية.";
  } finally {
    elBtnAyahTafsir.disabled = false;
  }
}

function updateAyahSheetActionButtons(): void {
  if (!selectedAyahRef) return;
  const sStr = String(selectedAyahRef.surah);
  const aStr = String(selectedAyahRef.ayah);
  const ayahEls = Array.from(elMushafContent.querySelectorAll<HTMLSpanElement>(".word-token")).filter(
    (el) => el.dataset.surah === sStr && el.dataset.ayah === aStr && el.dataset.key
  );
  const allRevealed =
    ayahEls.length > 0 && ayahEls.every((el) => el.dataset.key && revealedKeys.has(el.dataset.key));
  elBtnAyahToggleReveal.textContent = allRevealed ? "إخفاء الآية" : "إظهار الآية";

  const isFlagged = Boolean(progress.weakSpots[selectedAyahRef.firstWordKey]);
  elBtnAyahToggleWeak.textContent = isFlagged ? "إزالة من التثبيت" : "إضافة للتثبيت";
  elBtnAyahToggleWeak.classList.toggle("active", isFlagged);
}

function openAyahActionSheet(surah: number, ayah: number): void {
  const details = getFullAyahDetails(surah, ayah);
  if (!details) return;
  stopAyahAudio();
  selectedAyahRef = details;

  elAyahSheetTitle.textContent = `${details.surahNameUi} · آية ${toArabicDigits(details.ayah)}`;
  elAyahSheetText.textContent = `${details.text} ﴿${toArabicDigits(details.ayah)}﴾`;

  document.querySelectorAll<HTMLButtonElement>("#ayah-reciter-selector .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.reciter === settings.reciter);
  });

  const cacheKey = `${surah}:${ayah}`;
  if (tafsirCache[cacheKey]) {
    elAyahTafsirBox.textContent = tafsirCache[cacheKey];
    elAyahTafsirBox.classList.remove("hidden");
  } else {
    elAyahTafsirBox.textContent = "";
    elAyahTafsirBox.classList.add("hidden");
  }

  updateAyahSheetActionButtons();
  openModal(elModalAyah);
}

function attachLongPressHandlers(el: HTMLElement, surah: number, ayah: number): void {
  let pressTimer: number | null = null;
  let startX = 0;
  let startY = 0;

  const cancel = () => {
    if (pressTimer !== null) {
      window.clearTimeout(pressTimer);
      pressTimer = null;
    }
  };

  el.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      cancel();
      pressTimer = window.setTimeout(() => {
        pressTimer = null;
        suppressNextWordClick = true;
        openAyahActionSheet(surah, ayah);
        window.setTimeout(() => {
          suppressNextWordClick = false;
        }, 400);
      }, 460);
    },
    { passive: true }
  );

  el.addEventListener(
    "touchmove",
    (e) => {
      if (pressTimer === null || e.touches.length !== 1) return;
      const dx = Math.abs(e.touches[0].clientX - startX);
      const dy = Math.abs(e.touches[0].clientY - startY);
      if (dx > 10 || dy > 10) cancel();
    },
    { passive: true }
  );

  el.addEventListener("touchend", cancel, { passive: true });
  el.addEventListener("touchcancel", cancel, { passive: true });

  el.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    cancel();
    openAyahActionSheet(surah, ayah);
  });
}

function recordPageReviewed(pageNum: number, mark: boolean): void {
  const idx = settings.reviewedPages.indexOf(pageNum);
  const key = String(pageNum);
  const todayKey = getLocalDateKey();

  if (mark) {
    if (idx === -1) {
      settings.reviewedPages.push(pageNum);
    }
    const prev = progress.reviewMeta[key];
    progress.reviewMeta[key] = {
      count: (prev?.count ?? 0) + 1,
      lastReviewedAt: Date.now(),
    };
    const todayList = progress.dailyHistory[todayKey] ?? [];
    if (!todayList.includes(pageNum)) {
      todayList.push(pageNum);
      progress.dailyHistory[todayKey] = todayList;
    }
  } else {
    if (idx !== -1) {
      settings.reviewedPages.splice(idx, 1);
    }
    delete progress.reviewMeta[key];
  }
  saveSettings(settings);
  saveProgress(progress);
}

function updateWeakBadges(): void {
  const weakCount = Object.keys(progress.weakSpots).length;
  if (weakCount > 0) {
    const label = toArabicDigits(weakCount);
    elTabWeakCount.textContent = label;
    elTabWeakCount.classList.remove("hidden");
    elIndexWeakBadge.textContent = weakCount > 99 ? "٩٩+" : label;
    elIndexWeakBadge.classList.remove("hidden");
  } else {
    elTabWeakCount.classList.add("hidden");
    elIndexWeakBadge.classList.add("hidden");
  }
}

function lookupWordDetails(surah: number, ayah: number, wordIndex: number): {
  page: number;
  wordText: string;
  surahName: string;
} {
  const fallbackPage = currentPage?.pageNumber ?? 1;
  if (!repo) {
    return { page: fallbackPage, wordText: "", surahName: `سورة ${toArabicDigits(surah)}` };
  }
  const page = repo.getPageForAyah(surah, ayah) ?? fallbackPage;
  const pageData = repo.pages.get(page);
  const key = `${surah}:${ayah}:${wordIndex}`;
  const foundWord = pageData?.allWords.find((w) => w.key === key);
  const rawSurahName = repo.surahNames.get(surah) ?? `سورة ${toArabicDigits(surah)}`;
  return {
    page,
    wordText: foundWord?.text ?? "",
    surahName: cleanSurahNameUi(rawSurahName),
  };
}

const LEITNER_INTERVAL_DAYS = [1, 3, 7, 14] as const;
const DAY_MS = 86_400_000;

function getWeakSpotBox(w: WeakSpotRecord): number {
  return typeof w.box === "number" && w.box >= 1 && w.box <= 4 ? Math.round(w.box) : 1;
}

function getWeakSpotDueAt(w: WeakSpotRecord): number {
  if (typeof w.dueAt === "number" && Number.isFinite(w.dueAt)) return w.dueAt;
  const box = getWeakSpotBox(w);
  const days = LEITNER_INTERVAL_DAYS[box - 1] ?? 1;
  return (w.lastAt || 0) + days * DAY_MS;
}

function isWeakSpotDue(w: WeakSpotRecord, now = Date.now()): boolean {
  return getWeakSpotDueAt(w) <= now;
}

function formatDueLabelAr(w: WeakSpotRecord, now = Date.now()): string {
  const dueAt = getWeakSpotDueAt(w);
  if (dueAt <= now) return "مستحق الآن";
  const daysLeft = Math.max(1, Math.ceil((dueAt - now) / DAY_MS));
  if (daysLeft === 1) return "غداً";
  if (daysLeft === 2) return "بعد يومين";
  if (daysLeft <= 10) return `بعد ${toArabicDigits(daysLeft)} أيام`;
  return `بعد ${toArabicDigits(daysLeft)} يوماً`;
}

function sortWeakSpotsByDue(list: WeakSpotRecord[], now = Date.now()): WeakSpotRecord[] {
  return [...list].sort((a, b) => {
    const aDue = isWeakSpotDue(a, now) ? 0 : 1;
    const bDue = isWeakSpotDue(b, now) ? 0 : 1;
    if (aDue !== bDue) return aDue - bDue;
    const dueDiff = getWeakSpotDueAt(a) - getWeakSpotDueAt(b);
    if (dueDiff !== 0) return dueDiff;
    return b.count - a.count || b.lastAt - a.lastAt;
  });
}

function promoteWeakSpotOnCorrect(wordKey: string): void {
  const rec = progress.weakSpots[wordKey];
  if (!rec) return;
  const now = Date.now();
  const currentBox = getWeakSpotBox(rec);
  const intervalDays = LEITNER_INTERVAL_DAYS[currentBox - 1] ?? 1;
  rec.box = Math.min(4, currentBox + 1);
  rec.dueAt = now + intervalDays * DAY_MS;
  saveProgress(progress);
}

function recordWeakSpot(mistake: MistakeItem): void {
  const existing = progress.weakSpots[mistake.wordKey];
  if (activeSession && !activeSession.sessionWeakAdded.has(mistake.id)) {
    activeSession.sessionWeakAdded.set(mistake.id, {
      wordKey: mistake.wordKey,
      existedBefore: Boolean(existing),
      prevCount: existing?.count ?? 0,
      prevLastAt: existing?.lastAt ?? 0,
      prevBox: existing?.box,
      prevDueAt: existing?.dueAt,
    });
  }

  const now = Date.now();
  const info = lookupWordDetails(mistake.surah, mistake.ayah, mistake.word);
  progress.weakSpots[mistake.wordKey] = {
    wordKey: mistake.wordKey,
    surah: mistake.surah,
    ayah: mistake.ayah,
    word: mistake.word,
    page: info.page,
    wordText: info.wordText || existing?.wordText || "",
    surahName: info.surahName,
    errorClass: mistake.errorClass,
    count: (existing?.count ?? 0) + 1,
    lastAt: now,
    box: 1,
    dueAt: now,
  };
  saveProgress(progress);
  updateWeakBadges();
}

function revertWeakSpotIfSessionAdded(mistakeId: string): void {
  if (!activeSession) return;
  const snap = activeSession.sessionWeakAdded.get(mistakeId);
  if (!snap) return;
  activeSession.sessionWeakAdded.delete(mistakeId);

  if (!snap.existedBefore) {
    delete progress.weakSpots[snap.wordKey];
  } else {
    const cur = progress.weakSpots[snap.wordKey];
    if (cur) {
      cur.count = snap.prevCount;
      cur.lastAt = snap.prevLastAt;
      if (snap.prevBox !== undefined) cur.box = snap.prevBox;
      else delete cur.box;
      if (snap.prevDueAt !== undefined) cur.dueAt = snap.prevDueAt;
      else delete cur.dueAt;
    }
  }
  saveProgress(progress);
  updateWeakBadges();
}

function stopWeakSpotDrill(): void {
  weakDrillQueue = [];
  weakDrillIndex = 0;
  elWeakDrillBar.classList.add("hidden");
  requestAnimationFrame(() => fitMushafToScreen());
}

function renderWeakDrillStep(): void {
  if (weakDrillQueue.length === 0) {
    stopWeakSpotDrill();
    return;
  }
  weakDrillIndex = Math.max(0, Math.min(weakDrillQueue.length - 1, weakDrillIndex));
  const item = weakDrillQueue[weakDrillIndex];
  elWeakDrillCounter.textContent = `${toArabicDigits(weakDrillIndex + 1)} / ${toArabicDigits(weakDrillQueue.length)}`;
  elWeakDrillMeta.textContent = `${item.surahName} · آية ${toArabicDigits(item.ayah)} · ص ${toArabicDigits(item.page)}`;
  elBtnDrillPrev.disabled = weakDrillIndex === 0;
  elBtnDrillNext.textContent = weakDrillIndex === weakDrillQueue.length - 1 ? "إنهاء" : "التالي";
  elWeakDrillBar.classList.remove("hidden");
  jumpToWordAndPulse(item.page, item.wordKey, true);
  requestAnimationFrame(() => fitMushafToScreen());
}

function startWeakSpotDrill(items: WeakSpotRecord[]): void {
  if (items.length === 0) {
    showToast("لا توجد مواضع مستحقة للتثبيت حالياً");
    return;
  }
  weakDrillQueue = items;
  weakDrillIndex = 0;
  renderWeakDrillStep();
}

function exportBackupJson(): void {
  const payload = {
    version: 1,
    exportedAt: new Date().toISOString(),
    settings,
    progress,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mushaf-tilawa-backup-${getLocalDateKey()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  showToast("تم تصدير نسخة احتياطية من تقدمك");
}

async function importBackupJson(file: File): Promise<void> {
  try {
    const text = await file.text();
    const parsed = JSON.parse(text) as {
      settings?: Partial<AppSettings>;
      progress?: Partial<ProgressStore>;
    };
    if (!parsed || typeof parsed !== "object" || (!parsed.settings && !parsed.progress)) {
      throw new Error("Invalid backup file");
    }

    if (parsed.settings) {
      const s = parsed.settings;
      if (s.theme === "paper" || s.theme === "light" || s.theme === "dark") settings.theme = s.theme;
      if (s.hideMode === "all" || s.hideMode === "none") settings.hideMode = s.hideMode;
      if (s.hideStyle === "blocks" || s.hideStyle === "dots") {
        settings.hideStyle = s.hideStyle;
      }
      if (typeof s.fontSize === "number") settings.fontSize = Math.min(46, Math.max(17, s.fontSize));
      if (typeof s.showMistakes === "boolean") settings.showMistakes = s.showMistakes;
      if (typeof s.lockToCurrentPage === "boolean") settings.lockToCurrentPage = s.lockToCurrentPage;
      if (typeof s.mistakeSoundEnabled === "boolean") {
        settings.mistakeSoundEnabled = s.mistakeSoundEnabled;
      }
      if (s.modelTier === "auto" || s.modelTier === "full") {
        settings.modelTier = s.modelTier;
      }
      if (typeof s.vadEnabled === "boolean") {
        settings.vadEnabled = s.vadEnabled;
      }
      if (typeof s.darkLowContrast === "boolean") {
        settings.darkLowContrast = s.darkLowContrast;
      }
      if (typeof s.onboardingDone === "boolean") {
        settings.onboardingDone = s.onboardingDone;
      }
      if (s.layout === "mushaf" || s.layout === "large") settings.layout = s.layout;
      if (isValidReciter(s.reciter)) settings.reciter = s.reciter;
      if (typeof s.lastPage === "number" && s.lastPage >= 1 && s.lastPage <= 604) {
        settings.lastPage = s.lastPage;
      }
      if (Array.isArray(s.reviewedPages)) {
        settings.reviewedPages = s.reviewedPages.filter(
          (n): n is number => typeof n === "number" && n >= 1 && n <= 604
        );
      }
      saveSettings(settings);
    }

    if (parsed.progress) {
      const pr = parsed.progress;
      if (pr.weakSpots && typeof pr.weakSpots === "object") progress.weakSpots = pr.weakSpots;
      if (pr.reviewMeta && typeof pr.reviewMeta === "object") progress.reviewMeta = pr.reviewMeta;
      if (typeof pr.dailyGoal === "number") {
        progress.dailyGoal = Math.min(20, Math.max(1, Math.round(pr.dailyGoal)));
      }
      if (pr.dailyHistory && typeof pr.dailyHistory === "object") {
        progress.dailyHistory = pr.dailyHistory;
      }
      saveProgress(progress);
    }

    applyTheme(settings.theme);
    applyDarkLowContrast(settings.darkLowContrast);
    applyFontSize(settings.fontSize);
    applyHideMode(settings.hideMode, false);
  applyHideStyle(settings.hideStyle);
    applyHideStyle(settings.hideStyle);
    applyLayout(settings.layout);
    elToggleMistakes.checked = settings.showMistakes;
    elToggleMistakeSound.checked = settings.mistakeSoundEnabled;
    elToggleVad.checked = settings.vadEnabled;
    elToggleLockPage.checked = settings.lockToCurrentPage;
    applyModelTierUi(settings.modelTier);
    updateWeakBadges();
    renderPage(settings.lastPage);
    showToast("تمت استعادة النسخة الاحتياطية بنجاح");
  } catch {
    showToast("ملف النسخة الاحتياطية غير صالح", true);
  }
}

function applyModelTierUi(tier: ModelTier): void {
  document.querySelectorAll<HTMLButtonElement>("#model-tier-selector .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tierVal === tier);
  });
}

let themeTransitionTimer: number | null = null;

function triggerThemeTransition(): void {
  document.documentElement.classList.add("theme-transitioning");
  if (themeTransitionTimer !== null) window.clearTimeout(themeTransitionTimer);
  themeTransitionTimer = window.setTimeout(() => {
    document.documentElement.classList.remove("theme-transitioning");
    themeTransitionTimer = null;
  }, 360);
}

function applyDarkLowContrast(enabled: boolean): void {
  if (settings.darkLowContrast !== enabled) triggerThemeTransition();
  settings.darkLowContrast = enabled;
  document.documentElement.setAttribute("data-dark-comfort", enabled ? "true" : "false");
  elToggleDarkLowContrast.checked = enabled;
  if (settings.theme === "dark") {
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", enabled ? "#131920" : "#0d141c");
  }
  saveSettings(settings);
}

function applyTheme(theme: ThemeMode): void {
  if (settings.theme !== theme) triggerThemeTransition();
  settings.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  const themeColors: Record<ThemeMode, string> = {
    paper: "#f4f1ea",
    light: "#f1f5f9",
    dark: settings.darkLowContrast ? "#131920" : "#0d141c",
  };
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", themeColors[theme]);
  document.querySelectorAll<HTMLButtonElement>("#theme-selector .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.themeVal === theme);
  });
  saveSettings(settings);
}

function applyFontSize(size: number): void {
  settings.fontSize = size;
  document.documentElement.style.setProperty("--mushaf-font-size", `${size}px`);
  elMushafContent.style.setProperty("--mushaf-font-size", `${size}px`);
  elFontSizeRange.value = String(size);
  elFontSizeVal.textContent = String(size);
  saveSettings(settings);
  if (settings.layout === "large") invalidateNeighborPages();
}

const EYE_OPEN_SVG =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>';
const EYE_CLOSED_SVG =
  '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-10-8-10-8a18.45 18.45 0 0 1 5.06-5.94"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19"/><line x1="1" y1="1" x2="23" y2="23"/></svg>';

function applyHideStyle(style: HideStyle): void {
  const safe: HideStyle = style === "dots" ? "dots" : "blocks";
  settings.hideStyle = safe;
  document.documentElement.setAttribute("data-hide-style", safe);
  document.querySelectorAll<HTMLButtonElement>("#hide-style-selector .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.hideStyle === safe);
  });
  saveSettings(settings);
}

function applyHideMode(mode: HideMode, resetCurrentPage = true): void {
  const safeMode: HideMode = mode === "none" ? "none" : "all";
  settings.hideMode = safeMode;
  document.querySelectorAll<HTMLButtonElement>("#hide-mode-selector .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.hideVal === safeMode);
  });

  elModeIcon.innerHTML = safeMode === "none" ? EYE_OPEN_SVG : EYE_CLOSED_SVG;
  elBtnToggleMode.classList.toggle("is-active", safeMode === "all");
  const label = safeMode === "none" ? "إخفاء كلمات الصفحة" : "إظهار كلمات الصفحة";
  elBtnToggleMode.setAttribute("aria-label", label);
  elBtnToggleMode.title = label;
  saveSettings(settings);
  invalidateNeighborPages();

  if (resetCurrentPage && currentPage) {
    resetHintCounter();
    resetPageRevealState();
    renderWordStates();
  }
}

function setHintLevel(level: number): void {
  hintLevel = Math.max(0, Math.min(3, level));
  elHintDots.forEach((dot, idx) => {
    dot.classList.toggle("is-filled", idx < hintLevel);
  });
}

function resetHintCounter(): void {
  setHintLevel(0);
}

function closeWeakWordPopover(): void {
  activePopoverWeakKey = null;
  elWeakWordPopover.classList.add("hidden");
}

function formatMistakeCountAr(n: number): string {
  if (n <= 1) return "أخطأت فيها مرة واحدة";
  if (n === 2) return "أخطأت فيها مرتين";
  if (n <= 10) return `أخطأت فيها ${toArabicDigits(n)} مرات`;
  return `أخطأت فيها ${toArabicDigits(n)} مرة`;
}

function openWeakWordPopover(wordEl: HTMLElement, wordKey: string): void {
  const rec = progress.weakSpots[wordKey];
  if (!rec) return;
  activePopoverWeakKey = wordKey;
  elWeakPopoverText.textContent = formatMistakeCountAr(rec.count);
  elWeakWordPopover.classList.remove("hidden");

  const shellRect = elAppShell.getBoundingClientRect();
  const wordRect = wordEl.getBoundingClientRect();
  const popW = elWeakWordPopover.offsetWidth || 210;
  const popH = elWeakWordPopover.offsetHeight || 44;

  let left = wordRect.left - shellRect.left + wordRect.width / 2 - popW / 2;
  left = Math.max(10, Math.min(shellRect.width - popW - 10, left));
  let top = wordRect.top - shellRect.top - popH - 8;
  if (top < 64) {
    top = wordRect.bottom - shellRect.top + 8;
  }
  elWeakWordPopover.style.left = `${left.toFixed(1)}px`;
  elWeakWordPopover.style.top = `${top.toFixed(1)}px`;
}

function staggerWeakSpotsOnPage(): void {
  const els = Array.from(
    elMushafContent.querySelectorAll<HTMLElement>(".word-token.weak-spot-word.revealed")
  );
  els.forEach((el, idx) => {
    el.classList.remove("weak-stagger-in");
    el.style.animationDelay = `${idx * 60}ms`;
    void el.offsetWidth;
    el.classList.add("weak-stagger-in");
  });
}

function updateTestChrome(): void {
  const inTest = Boolean(smartTest);
  elBtnToggleMode.disabled = inTest;
  elBtnToggleMode.setAttribute("aria-disabled", inTest ? "true" : "false");
  document.querySelectorAll<HTMLButtonElement>("#hide-mode-selector .seg-btn").forEach((btn) => {
    btn.disabled = inTest;
  });

  if (!smartTest) {
    elTestActiveBar.classList.add("hidden");
    if (appMode === "test") appMode = "recite";
    updateAppModeUi();
    return;
  }

  const curSpot = smartTest.spots[smartTest.currentIndex];
  const passed = smartTest.spots.filter((s) => s.status === "passed").length;
  const failed = smartTest.spots.filter((s) => s.status === "failed").length;
  const totalSpots = smartTest.spots.length;
  const reachedCount = curSpot ? Math.min(curSpot.targetAyahKeys.length, curSpot.ayahsReached.size) : 0;
  const targetCount = curSpot ? curSpot.targetAyahKeys.length : smartTest.ayahsAfter;

  elTestActiveLabel.textContent = `موضع ${toArabicDigits(smartTest.currentIndex + 1)}/${toArabicDigits(totalSpots)} · آية ${toArabicDigits(reachedCount)}/${toArabicDigits(targetCount)}`;
  elTestPassCount.textContent = `✓ ${toArabicDigits(passed)}`;
  elTestFailCount.textContent = `✗ ${toArabicDigits(failed)}`;

  const trackSig = smartTest.spots.map((s) => s.status).join(",");
  if (elTestSpotsTrack.dataset.sig !== trackSig) {
    elTestSpotsTrack.dataset.sig = trackSig;
    elTestSpotsTrack.innerHTML = smartTest.spots
      .map((s) => {
        const cls =
          s.status === "passed"
            ? "test-spot-seg is-passed"
            : s.status === "failed"
              ? "test-spot-seg is-failed"
              : s.status === "current"
                ? "test-spot-seg is-current"
                : "test-spot-seg";
        return `<span class="${cls}"></span>`;
      })
      .join("");
  }

  elBtnTestSkipSpot.textContent =
    smartTest.currentIndex >= totalSpots - 1 ? "إنهاء" : "تخطّي";

  elTestActiveBar.classList.remove("hidden");
  appMode = "test";
  updateAppModeUi();
}

function getOrderedWordKeysOnPage(): string[] {
  const els = elMushafContent.querySelectorAll<HTMLSpanElement>(".word-token");
  const keys: string[] = [];
  els.forEach((el) => {
    if (el.dataset.key) keys.push(el.dataset.key);
  });
  return keys;
}

function resetPageRevealState(): void {
  revealedKeys = new Set<string>();
  activeWordKey = null;
  mistakesById = new Map<string, MistakeItem>();
  mistakesByWordKey = new Map<string, MistakeItem>();

  if (!currentPage) return;

  if (settings.hideMode === "none") {
    for (const w of currentPage.allWords) {
      revealedKeys.add(w.key);
    }
  }
}

function updateProgressAndBadges(): void {
  if (!currentPage) return;
  const wordEls = elMushafContent.querySelectorAll<HTMLSpanElement>(".word-token");
  const total = wordEls.length || currentPage.allWords.length;
  let revealed = 0;
  wordEls.forEach((el) => {
    if (el.dataset.key && revealedKeys.has(el.dataset.key)) revealed++;
  });
  elProgressCounter.textContent = `${toArabicDigits(revealed)} / ${toArabicDigits(total)} كلمة`;
  const pct = total ? Math.round((revealed / total) * 100) : 0;
  const fill = document.getElementById("progress-fill");
  if (fill) fill.style.width = `${pct}%`;

  const isReviewed = settings.reviewedPages.includes(currentPage.pageNumber);
  elBtnReviewed.classList.toggle("reviewed-active", isReviewed);
}

function renderWordStates(): void {
  if (!currentPage) return;
  const wordEls = elMushafContent.querySelectorAll<HTMLSpanElement>(".word-token");
  wordEls.forEach((el) => {
    const key = el.dataset.key;
    if (!key) return;
    const isRevealed = revealedKeys.has(key);
    const mistake = settings.showMistakes ? mistakesByWordKey.get(key) : undefined;
    const savedWeak = settings.showMistakes ? progress.weakSpots[key] : undefined;

    const wasHidden = el.classList.contains("hidden-word");
    el.classList.toggle("revealed", isRevealed);
    el.classList.toggle("hidden-word", !isRevealed);
    if (wasHidden && isRevealed) {
      el.classList.add("word-just-revealed");
    } else if (!isRevealed) {
      el.classList.remove("word-just-revealed", "weak-stagger-in");
      el.style.animationDelay = "";
    }
    el.classList.toggle("active-word", key === activeWordKey);
    el.classList.toggle("mistake-word", Boolean(mistake));
    el.classList.toggle("weak-spot-word", Boolean(savedWeak));

    if (mistake) {
      el.title = formatErrorClassLabel(mistake.errorClass);
    } else if (savedWeak) {
      el.title = `موضع تثبيت (${formatErrorClassLabel(savedWeak.errorClass)})`;
    } else {
      el.removeAttribute("title");
    }
  });
  updateProgressAndBadges();
  updateWordCursorPill(false);
}

let pendingPageFit = false;

function getOffsetWithinFrame(el: HTMLElement, frame: HTMLElement): { x: number; y: number; w: number; h: number } | null {
  let x = 0;
  let y = 0;
  let cur: HTMLElement | null = el;
  while (cur && cur !== frame) {
    x += cur.offsetLeft - cur.scrollLeft;
    y += cur.offsetTop - cur.scrollTop;
    cur = cur.offsetParent as HTMLElement | null;
  }
  if (cur !== frame) return null;
  return { x, y, w: el.offsetWidth, h: el.offsetHeight };
}

function updateWordCursorPill(instant: boolean): void {
  if (pendingPageFit || !activeWordKey || settings.layout === "large") {
    elWordCursorPill.classList.remove("is-visible");
    elPageFrame.classList.remove("has-word-cursor");
    return;
  }
  const activeEl = elMushafContent.querySelector<HTMLElement>(
    `.word-token[data-key="${activeWordKey}"]`
  );
  if (!activeEl) {
    elWordCursorPill.classList.remove("is-visible");
    elPageFrame.classList.remove("has-word-cursor");
    return;
  }
  const box = getOffsetWithinFrame(activeEl, elPageFrame);
  if (!box || box.w <= 0 || box.h <= 0) return;

  const padX = 4;
  const padY = 2;
  const x = box.x - padX;
  const y = box.y - padY;
  const w = box.w + padX * 2;
  const h = box.h + padY * 2;

  const wasVisible = elWordCursorPill.classList.contains("is-visible");
  if (instant || !wasVisible) {
    elWordCursorPill.classList.add("is-instant");
  } else {
    elWordCursorPill.classList.remove("is-instant");
  }
  elPageFrame.classList.add("has-word-cursor");
  elWordCursorPill.style.width = `${w.toFixed(1)}px`;
  elWordCursorPill.style.height = `${h.toFixed(1)}px`;
  elWordCursorPill.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
  if (!wasVisible) {
    void elWordCursorPill.offsetWidth;
    elWordCursorPill.classList.remove("is-instant");
  }
  elWordCursorPill.classList.add("is-visible");
}

function createWordElement(
  key: string,
  surah: number,
  ayah: number,
  text: string,
  trailingMark?: string
): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = revealedKeys.has(key) ? "word-token revealed" : "word-token hidden-word";
  span.dataset.key = key;
  span.dataset.surah = String(surah);
  span.dataset.ayah = String(ayah);
  const { cleanWord, waqfLabels } = extractWaqfMarks(text, trailingMark);
  span.textContent = cleanWord;

  if (waqfLabels.length > 0) {
    // مرساة بلا أي عرض أو ارتفاع على خط الأساس، والعلامة نفسها معلّقة فوقها (مثل Tarteel)
    const markEl = document.createElement("span");
    markEl.className = "waqf-mark";
    markEl.setAttribute("aria-hidden", "true");
    const glyph = document.createElement("span");
    glyph.className = "waqf-glyph";
    glyph.textContent = waqfLabels.join(" ");
    markEl.appendChild(glyph);
    span.appendChild(markEl);
  }

  span.addEventListener("click", (e) => {
    if (suppressNextWordClick) return;
    if (revealedKeys.has(key) && settings.showMistakes && progress.weakSpots[key]) {
      e.stopPropagation();
      openWeakWordPopover(span, key);
    }
  });

  attachLongPressHandlers(span, surah, ayah);
  return span;
}

function renderLinesDom(lines: MushafLine[], pageNumber: number): DocumentFragment {
  const frag = document.createDocumentFragment();
  const wrapper = document.createElement("div");
  wrapper.className =
    pageNumber <= 2 ? "mushaf-lines-grid mushaf-opening-page" : "mushaf-lines-grid";

  for (const line of lines) {
    if (line.surahHeaderBefore) {
      const header = document.createElement("div");
      header.className = "surah-banner";
      header.textContent = line.surahHeaderBefore.name;
      wrapper.appendChild(header);

      if (line.surahHeaderBefore.showBasmala) {
        const basmala = document.createElement("div");
        basmala.className = "basmala-line";
        basmala.textContent = "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ";
        wrapper.appendChild(basmala);
      }
    }

    const row = document.createElement("div");
    row.className = "mushaf-line";
    if (pageNumber <= 2 || line.items.length <= 3) {
      row.classList.add("mushaf-line-centered");
      row.dataset.alwaysCentered = "1";
    }

    for (const item of line.items) {
      if (item.kind === "word" && item.token) {
        row.appendChild(
          createWordElement(
            item.token.key,
            item.token.surah,
            item.token.ayah,
            item.token.text,
            item.token.trailingMark
          )
        );
      } else if (item.kind === "ayah-end" && item.ayahNumber) {
        const ayahEnd = document.createElement("span");
        ayahEnd.className = "ayah-number";
        ayahEnd.textContent = toArabicDigits(item.ayahNumber);
        if (item.surah) {
          attachLongPressHandlers(ayahEnd, item.surah, item.ayahNumber);
          ayahEnd.addEventListener("click", (e) => {
            if (suppressNextWordClick) return;
            e.stopPropagation();
            openAyahActionSheet(item.surah!, item.ayahNumber!);
          });
        }
        row.appendChild(ayahEnd);
      }
    }

    wrapper.appendChild(row);
  }

  frag.appendChild(wrapper);
  return frag;
}

function renderFallbackFlowDom(data: MushafPageData): DocumentFragment {
  const frag = document.createDocumentFragment();
  let currentParagraph: HTMLDivElement | null = null;

  for (const ay of data.ayahs) {
    if (ay.showSurahHeader) {
      const header = document.createElement("div");
      header.className = "surah-banner";
      header.textContent = ay.surahName;
      frag.appendChild(header);

      if (ay.showBasmala) {
        const basmala = document.createElement("div");
        basmala.className = "basmala-line";
        basmala.textContent = "بِسْمِ ٱللَّهِ ٱلرَّحْمَٰنِ ٱلرَّحِيمِ";
        frag.appendChild(basmala);
      }

      currentParagraph = document.createElement("div");
      currentParagraph.className = "ayah-flow";
      frag.appendChild(currentParagraph);
    }

    if (!currentParagraph) {
      currentParagraph = document.createElement("div");
      currentParagraph.className = "ayah-flow";
      frag.appendChild(currentParagraph);
    }

    for (const w of ay.words) {
      currentParagraph.appendChild(
        createWordElement(w.key, w.surah, w.ayah, w.text, w.trailingMark)
      );
      currentParagraph.appendChild(document.createTextNode(" "));
    }

    const ayahEnd = document.createElement("span");
    ayahEnd.className = "ayah-number";
    ayahEnd.textContent = `﴿${toArabicDigits(ay.ayah)}﴾`;
    attachLongPressHandlers(ayahEnd, ay.surah, ay.ayah);
    ayahEnd.addEventListener("click", (e) => {
      if (suppressNextWordClick) return;
      e.stopPropagation();
      openAyahActionSheet(ay.surah, ay.ayah);
    });
    currentParagraph.appendChild(ayahEnd);
    currentParagraph.appendChild(document.createTextNode(" "));
  }

  return frag;
}

function applyLayout(layout: "mushaf" | "large"): void {
  settings.layout = layout;
  document.querySelectorAll<HTMLButtonElement>("#layout-selector .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.layoutVal === layout);
  });
  saveSettings(settings);
  clearFontSizeCache();
  if (currentPage) fitMushafToScreen();
  invalidateNeighborPages();
}

// يرفع كل علامة وقف فوق تشكيل آخر حرفين من كلمتها بالضبط (قياس حبر الخط عبر canvas)،
// فلا تتداخل مع الهمزات والضمات العالية، وتبقى منخفضة حيث لا حاجة للارتفاع.
let waqfMeasureCtx: CanvasRenderingContext2D | null = null;
const COMBINING_RE = /[\u064B-\u065F\u0670\u06D6-\u06ED\u08F0-\u08FF]/;

function positionWaqfMarks(scope: ParentNode = elMushafContent): void {
  const marks = scope.querySelectorAll<HTMLElement>(".waqf-mark");
  if (marks.length === 0) return;
  if (!waqfMeasureCtx) waqfMeasureCtx = document.createElement("canvas").getContext("2d");
  const ctx = waqfMeasureCtx;
  if (!ctx) return;
  ctx.direction = "rtl";

  marks.forEach((mark) => {
    const token = mark.parentElement;
    const glyph = mark.firstElementChild as HTMLElement | null;
    if (!token || !glyph) return;
    const text = token.firstChild?.textContent ?? "";
    if (!text) return;

    // آخر حرفين أساسيين مع كل علاماتهما
    let baseCount = 0;
    let start = text.length;
    while (start > 0 && baseCount < 2) {
      start -= 1;
      if (!COMBINING_RE.test(text[start])) baseCount += 1;
    }
    const tail = text.slice(start);

    const cs = getComputedStyle(token);
    const size = parseFloat(cs.fontSize) || 20;
    ctx.font = `${size}px ${cs.fontFamily}`;
    const ascent = ctx.measureText(tail).actualBoundingBoxAscent;

    const minLift = size * 0.86; // الارتفاع الافتراضي
    const maxLift = size * 1.45; // سقف يمنع الاصطدام بالسطر الأعلى
    const lift = Math.min(maxLift, Math.max(minLift, (Number.isFinite(ascent) ? ascent : 0) + size * 0.12));
    glyph.style.bottom = `${lift.toFixed(1)}px`;
  });
}

// === Font-Size Cache & 3-Page Sliding Window (Prev + Current + Next) + ±5 Data Prefetch ===
const pageFontSizeCache = new Map<string, number>();
let lastFittedStageW = 0;
let lastFittedStageH = 0;

interface NeighborSlot {
  dir: "prev" | "next";
  el: HTMLElement;
  contentEl: HTMLElement;
  footerNumEl: HTMLElement;
  pageNum: number | null;
  ready: boolean;
  stateSig: string;
  fontSize: number;
}

type IdleWin = Window & {
  requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
  cancelIdleCallback?: (handle: number) => void;
};

let neighborPrev: NeighborSlot | null = null;
let neighborNext: NeighborSlot | null = null;
let neighborIdleHandles: number[] = [];
let neighborWarmupToken = 0;
let activeSlideCleanup: (() => void) | null = null;

function clearFontSizeCache(): void {
  pageFontSizeCache.clear();
}

function scheduleIdleTask(fn: () => void, timeoutMs = 180): void {
  const iw = window as IdleWin;
  if (typeof iw.requestIdleCallback === "function") {
    const h = iw.requestIdleCallback(fn, { timeout: timeoutMs });
    neighborIdleHandles.push(h);
  } else {
    const h = window.setTimeout(fn, 60);
    neighborIdleHandles.push(h);
  }
}

function cancelPendingNeighborWork(): void {
  neighborWarmupToken += 1;
  const iw = window as IdleWin;
  for (const h of neighborIdleHandles) {
    if (typeof iw.cancelIdleCallback === "function") {
      iw.cancelIdleCallback(h);
    } else {
      window.clearTimeout(h);
    }
  }
  neighborIdleHandles = [];
}

function getNeighborStateSig(): string {
  const w = elMushafContent.clientWidth;
  const h = elMushafContent.clientHeight;
  return `${settings.hideMode}|${settings.layout}|${settings.fontSize}|${settings.showMistakes ? 1 : 0}|${w}x${h}`;
}

function createNeighborSlot(dir: "prev" | "next"): NeighborSlot {
  const article = document.createElement("article");
  article.className = "mushaf-page mushaf-neighbor-page page-odd";
  article.setAttribute("aria-hidden", "true");
  article.style.transform = dir === "next" ? "translate3d(-100%, 0, 0)" : "translate3d(100%, 0, 0)";

  const frame = document.createElement("div");
  frame.className = "mushaf-page-frame";

  const contentEl = document.createElement("div");
  contentEl.className = "mushaf-content";

  const footer = document.createElement("footer");
  footer.className = "mushaf-footer";

  const footerNumEl = document.createElement("span");
  footerNumEl.className = "footer-page-num";
  footerNumEl.textContent = "١";

  footer.appendChild(footerNumEl);
  frame.appendChild(contentEl);
  frame.appendChild(footer);
  article.appendChild(frame);
  elMushafStage.appendChild(article);

  return {
    dir,
    el: article,
    contentEl,
    footerNumEl,
    pageNum: null,
    ready: false,
    stateSig: "",
    fontSize: settings.fontSize,
  };
}

function ensureNeighborSlots(): void {
  if (!neighborPrev) neighborPrev = createNeighborSlot("prev");
  if (!neighborNext) neighborNext = createNeighborSlot("next");
}

function resetNeighborSlotTransform(slot: NeighborSlot): void {
  slot.el.classList.remove("is-active-neighbor", "is-swiping", "is-slide-settling", "is-snap-back");
  slot.el.style.transform =
    slot.dir === "next" ? "translate3d(-100%, 0, 0)" : "translate3d(100%, 0, 0)";
}

function applyInitialNeighborWordStates(contentEl: HTMLElement): void {
  const hideAll = settings.hideMode === "all";
  const wordEls = contentEl.querySelectorAll<HTMLSpanElement>(".word-token");
  wordEls.forEach((el) => {
    const key = el.dataset.key;
    el.classList.toggle("revealed", !hideAll);
    el.classList.toggle("hidden-word", hideAll);
    const savedWeak = key && settings.showMistakes ? progress.weakSpots[key] : undefined;
    el.classList.toggle("weak-spot-word", Boolean(savedWeak));
  });
}

function populateNeighborSlot(slot: NeighborSlot, targetPageNum: number): void {
  if (!repo || targetPageNum < 1 || targetPageNum > 604) {
    slot.ready = false;
    slot.pageNum = null;
    slot.contentEl.innerHTML = "";
    return;
  }
  const data = repo.pages.get(targetPageNum);
  if (!data || !data.lines || data.lines.length === 0) {
    slot.ready = false;
    slot.pageNum = null;
    return;
  }
  const sig = getNeighborStateSig();
  if (slot.ready && slot.pageNum === targetPageNum && slot.stateSig === sig) {
    return;
  }
  slot.el.classList.toggle("page-odd", targetPageNum % 2 === 1);
  slot.el.classList.toggle("page-even", targetPageNum % 2 === 0);
  slot.footerNumEl.textContent = toArabicDigits(targetPageNum);
  slot.contentEl.innerHTML = "";
  slot.contentEl.appendChild(renderLinesDom(data.lines, targetPageNum));
  applyInitialNeighborWordStates(slot.contentEl);
  slot.fontSize = fitMushafContainer(slot.contentEl, targetPageNum, false);
  slot.pageNum = targetPageNum;
  slot.stateSig = sig;
  slot.ready = true;
}

function scheduleNeighborWarmup(centerPage: number): void {
  if (!repo) return;
  cancelPendingNeighborWork();
  ensureNeighborSlots();
  const token = neighborWarmupToken;

  // 1. Prefetch authentic line data for ±5 pages in priority order (lightweight JSON in RAM)
  const prefetchOffsets = [1, -1, 2, -2, 3, -3, 4, -4, 5, -5];
  for (const offset of prefetchOffsets) {
    const p = centerPage + offset;
    if (p < 1 || p > 604) continue;
    const pData = repo.pages.get(p);
    if (pData && !pData.lines) {
      void loadAuthenticPageLines(p, repo.surahNames).then((lines) => {
        if (lines) pData.lines = lines;
      });
    }
  }

  // 2. Pre-render + pre-fit only the 2 immediate neighbors (±1) during idle slices
  const nextPage = centerPage < 604 ? centerPage + 1 : null;
  const prevPage = centerPage > 1 ? centerPage - 1 : null;

  const warmOne = (slot: NeighborSlot | null, target: number | null, thenNext?: () => void) => {
    if (!slot) {
      thenNext?.();
      return;
    }
    if (target === null || !repo) {
      slot.ready = false;
      slot.pageNum = null;
      slot.contentEl.innerHTML = "";
      thenNext?.();
      return;
    }
    const pData = repo.pages.get(target);
    if (pData?.lines && pData.lines.length > 0) {
      populateNeighborSlot(slot, target);
      thenNext?.();
    } else if (pData) {
      void loadAuthenticPageLines(target, repo.surahNames).then((lines) => {
        if (lines) pData.lines = lines;
        if (token !== neighborWarmupToken || !currentPage || currentPage.pageNumber !== centerPage) return;
        scheduleIdleTask(() => {
          if (token !== neighborWarmupToken || !currentPage || currentPage.pageNumber !== centerPage) return;
          populateNeighborSlot(slot, target);
        }, 220);
      });
      thenNext?.();
    } else {
      thenNext?.();
    }
  };

  scheduleIdleTask(() => {
    if (token !== neighborWarmupToken || !currentPage || currentPage.pageNumber !== centerPage) return;
    warmOne(neighborNext, nextPage, () => {
      scheduleIdleTask(() => {
        if (token !== neighborWarmupToken || !currentPage || currentPage.pageNumber !== centerPage) return;
        warmOne(neighborPrev, prevPage);
      }, 240);
    });
  }, 160);
}

function invalidateNeighborPages(reschedule = true): void {
  cancelPendingNeighborWork();
  if (neighborPrev) {
    neighborPrev.ready = false;
    neighborPrev.pageNum = null;
    neighborPrev.stateSig = "";
    neighborPrev.contentEl.innerHTML = "";
    resetNeighborSlotTransform(neighborPrev);
  }
  if (neighborNext) {
    neighborNext.ready = false;
    neighborNext.pageNum = null;
    neighborNext.stateSig = "";
    neighborNext.contentEl.innerHTML = "";
    resetNeighborSlotTransform(neighborNext);
  }
  if (reschedule && currentPage) {
    scheduleNeighborWarmup(currentPage.pageNumber);
  }
}

function flushActiveNeighborSlide(): void {
  if (activeSlideCleanup) {
    const fn = activeSlideCleanup;
    activeSlideCleanup = null;
    fn();
  }
}

function getReadyNeighbor(dir: "prev" | "next", expectedPage: number): NeighborSlot | null {
  const slot = dir === "next" ? neighborNext : neighborPrev;
  if (!slot || !slot.ready || slot.pageNum !== expectedPage) return null;
  if (slot.stateSig !== getNeighborStateSig()) return null;
  if (!slot.contentEl.firstElementChild) return null;
  return slot;
}

function startNeighborSlideTransition(
  targetPage: number,
  startDragPx: number,
  onAfterCommit?: () => void
): boolean {
  if (!currentPage) return false;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
  const diff = targetPage - currentPage.pageNumber;
  if (Math.abs(diff) !== 1) return false;

  const isNext = diff === 1;
  const slot = getReadyNeighbor(isNext ? "next" : "prev", targetPage);
  if (!slot) return false;

  clearPageTurnGhost();
  const stageW = elMushafStage.clientWidth || window.innerWidth || 360;
  const otherSlot = isNext ? neighborPrev : neighborNext;
  if (otherSlot) resetNeighborSlotTransform(otherSlot);

  const neighborStartPx = (isNext ? -stageW : stageW) + startDragPx;
  slot.el.classList.remove("is-slide-settling", "is-snap-back");
  slot.el.classList.add("is-active-neighbor", "is-swiping");
  slot.el.style.transform = `translate3d(${neighborStartPx.toFixed(1)}px, 0, 0)`;

  elMushafPage.classList.remove("is-slide-settling", "is-snap-back");
  elMushafPage.classList.add("is-swiping");
  elMushafPage.style.transform = `translate3d(${startDragPx.toFixed(1)}px, 0, 0)`;

  let settled = false;
  let safetyTimer: number | null = null;
  let startRaf: number | null = null;

  const finalize = () => {
    if (settled) return;
    settled = true;
    if (startRaf !== null) {
      cancelAnimationFrame(startRaf);
      startRaf = null;
    }
    if (safetyTimer !== null) {
      window.clearTimeout(safetyTimer);
      safetyTimer = null;
    }
    if (activeSlideCleanup === finalize) {
      activeSlideCleanup = null;
    }
    slot.el.removeEventListener("transitionend", onTransitionEnd);

    // Adopt the already-fitted, already-waqf-positioned DOM grid directly (0ms reflow!)
    const adoptedGrid = slot.contentEl.firstElementChild as HTMLElement | null;
    const adoptedFontSize = slot.fontSize;
    slot.ready = false;
    slot.pageNum = null;
    slot.stateSig = "";

    elMushafPage.classList.remove("is-swiping", "is-slide-settling", "is-snap-back");
    elMushafPage.style.transform = "";
    resetNeighborSlotTransform(slot);

    renderPage(targetPage, false, adoptedGrid, adoptedFontSize);
    onAfterCommit?.();
  };

  const onTransitionEnd = (ev: TransitionEvent) => {
    if (ev.target === slot.el && ev.propertyName === "transform") {
      finalize();
    }
  };

  activeSlideCleanup = finalize;
  slot.el.addEventListener("transitionend", onTransitionEnd);

  startRaf = requestAnimationFrame(() => {
    startRaf = null;
    if (settled) return;
    elMushafPage.classList.remove("is-swiping");
    slot.el.classList.remove("is-swiping");
    elMushafPage.classList.add("is-slide-settling");
    slot.el.classList.add("is-slide-settling");
    elMushafPage.style.transform = `translate3d(${isNext ? stageW : -stageW}px, 0, 0)`;
    slot.el.style.transform = "translate3d(0px, 0, 0)";
    safetyTimer = window.setTimeout(finalize, 290);
  });

  return true;
}

function fitMushafContainer(
  contentEl: HTMLElement,
  pageNum: number,
  updateOverlays: boolean
): number {
  const large = settings.layout === "large";
  contentEl.classList.toggle("large-mode", large);
  if (large) {
    if (updateOverlays) pendingPageFit = false;
    contentEl.classList.remove("scrollable-fallback");
    contentEl.style.setProperty("--mushaf-font-size", `${settings.fontSize}px`);
    if (updateOverlays) {
      document.documentElement.style.setProperty("--mushaf-font-size", `${settings.fontSize}px`);
    }
    positionWaqfMarks(contentEl);
    if (updateOverlays) {
      updateWordCursorPill(true);
      updateListenHighlightBands(true);
    }
    return settings.fontSize;
  }

  const grid = contentEl.querySelector<HTMLElement>(".mushaf-lines-grid");
  if (!grid) {
    contentEl.classList.add("scrollable-fallback");
    return settings.fontSize;
  }
  contentEl.classList.remove("scrollable-fallback");

  const containerW = contentEl.clientWidth;
  const containerH = contentEl.clientHeight;
  if (containerW <= 0 || containerH <= 0) return settings.fontSize;

  if (updateOverlays) {
    lastFittedStageW = containerW;
    lastFittedStageH = containerH;
  }

  const cacheKey = `${pageNum}|${containerW}|${containerH}|${settings.layout}`;
  const cachedSize = pageNum > 0 ? pageFontSizeCache.get(cacheKey) : undefined;

  // Fast path: already fitted & waqf-positioned at this exact viewport size
  if (cachedSize !== undefined && grid.dataset.fittedKey === cacheKey) {
    contentEl.style.setProperty("--mushaf-font-size", `${cachedSize.toFixed(2)}px`);
    if (updateOverlays) {
      document.documentElement.style.setProperty("--mushaf-font-size", `${cachedSize.toFixed(2)}px`);
      pendingPageFit = false;
      updateWordCursorPill(true);
      updateListenHighlightBands(true);
    }
    return cachedSize;
  }

  const lines = Array.from(grid.querySelectorAll<HTMLElement>(".mushaf-line"));
  if (lines.length === 0) return settings.fontSize;

  let finalSize: number;
  if (cachedSize !== undefined) {
    finalSize = cachedSize;
  } else {
    const prevFlex = grid.style.flex;
    grid.style.flex = "0 0 auto";

    let lo = 12;
    let hi = 38;
    let best = lo;

    for (let iter = 0; iter < 12; iter++) {
      const mid = (lo + hi) / 2;
      // Scope variable mutation strictly to .mushaf-lines-grid so browser never restyles top-bar/dock/modals 12 times
      grid.style.setProperty("--mushaf-font-size", `${mid.toFixed(2)}px`);

      // نقيس الكلمات نفسها لا scrollWidth: علامات الوقف المعلّقة قد تبرز بضعة بكسلات خارج السطر
      // فتُفشل القياس عند كل الأحجام ويهبط الخط إلى الحد الأدنى.
      let fitsWidth = true;
      for (const line of lines) {
        const lr = line.getBoundingClientRect();
        for (const child of Array.from(line.children)) {
          const cr = (child as HTMLElement).getBoundingClientRect();
          if (cr.left < lr.left - 1 || cr.right > lr.right + 1) {
            fitsWidth = false;
            break;
          }
        }
        if (!fitsWidth) break;
      }
      const fitsHeight = grid.scrollHeight <= containerH - 6;

      if (fitsWidth && fitsHeight) {
        best = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }

    grid.style.flex = prevFlex;
    grid.style.removeProperty("--mushaf-font-size");
    finalSize = Math.max(12, best - 0.4);
    if (pageNum > 0) {
      pageFontSizeCache.set(cacheKey, finalSize);
    }
  }

  contentEl.style.setProperty("--mushaf-font-size", `${finalSize.toFixed(2)}px`);
  if (updateOverlays) {
    document.documentElement.style.setProperty("--mushaf-font-size", `${finalSize.toFixed(2)}px`);
  }

  // Center sparse lines ONLY on the final short-surah pages (596..604); keep pages 1..595 untouched
  const isShortSurahTail = pageNum >= 596;
  for (const line of lines) {
    if (line.dataset.alwaysCentered === "1") {
      line.classList.add("mushaf-line-centered");
      continue;
    }
    if (!isShortSurahTail) {
      line.classList.remove("mushaf-line-centered");
      continue;
    }
    const lineW = line.clientWidth;
    if (lineW <= 0) continue;
    let childrenW = 0;
    for (const child of Array.from(line.children)) {
      childrenW += (child as HTMLElement).offsetWidth;
    }
    line.classList.toggle("mushaf-line-centered", childrenW < lineW * 0.70);
  }

  positionWaqfMarks(contentEl);
  grid.dataset.fittedKey = cacheKey;
  if (updateOverlays) {
    pendingPageFit = false;
    updateWordCursorPill(true);
    updateListenHighlightBands(true);
  }
  return finalSize;
}

function fitMushafToScreen(): void {
  fitMushafContainer(elMushafContent, currentPage?.pageNumber ?? 0, true);
}

function renderPage(
  pageNum: number,
  preserveRevealState = false,
  prebuiltGrid: HTMLElement | null = null,
  prebuiltFontSize: number | null = null
): void {
  if (!repo) return;
  const safePage = Math.max(1, Math.min(604, pageNum));
  const data = repo.pages.get(safePage);
  if (!data) return;

  const prevPageNum = currentPage?.pageNumber ?? null;
  const myVersion = ++renderVersion;
  currentPage = data;

  const swipeStart = pendingSwipeStartPx;
  pendingSwipeStartPx = 0;
  const launchPageTransition =
    !prebuiltGrid && prevPageNum !== null && prevPageNum !== safePage
      ? prepareMushafPageTransition(prevPageNum, safePage, swipeStart)
      : null;
  settings.lastPage = safePage;
  saveSettings(settings);

  closeWeakWordPopover();
  resetHintCounter();
  if (!preserveRevealState) {
    resetPageRevealState();
  }

  const shortName = (n: string) =>
    cleanSurahNameUi(data.surahs.length > 1 ? n.replace(/^سُورَةُ\s+/, "") : n);
  const surahNames = data.surahs.map((s) => shortName(s.name)).join(" · ");
  elMetaSurah.textContent = surahNames || "المصحف الشريف";
  elMetaSub.textContent = `صفحة ${toArabicDigits(safePage)} | جزء ${toArabicDigits(data.juz)}`;
  elFooterPageNum.textContent = toArabicDigits(safePage);
  elMushafPage.classList.toggle("page-odd", safePage % 2 === 1);
  elMushafPage.classList.toggle("page-even", safePage % 2 === 0);
  elAppShell.classList.toggle("is-even-page", safePage % 2 === 0);

  elMushafContent.innerHTML = "";
  if (prebuiltGrid) {
    pendingPageFit = false;
    elWordCursorPill.classList.remove("is-visible");
    const fontSize = prebuiltFontSize ?? settings.fontSize;
    elMushafContent.classList.toggle("large-mode", settings.layout === "large");
    elMushafContent.classList.remove("scrollable-fallback");
    elMushafContent.style.setProperty("--mushaf-font-size", `${fontSize.toFixed(2)}px`);
    document.documentElement.style.setProperty("--mushaf-font-size", `${fontSize.toFixed(2)}px`);
    elMushafContent.appendChild(prebuiltGrid);
    elMushafStage.scrollTop = 0;
    renderWordStates();
    updateWordCursorPill(true);
    updateListenHighlightBands(true);
  } else if (data.lines && data.lines.length > 0) {
    pendingPageFit = settings.layout !== "large";
    elWordCursorPill.classList.remove("is-visible");
    elMushafContent.appendChild(renderLinesDom(data.lines, safePage));
    elMushafStage.scrollTop = 0;
    renderWordStates();
    if (launchPageTransition) {
      // Fit synchronously while the frozen ghost covers the stage so the GPU glide runs on a 100% idle main thread
      fitMushafToScreen();
      launchPageTransition();
    } else {
      requestAnimationFrame(() => fitMushafToScreen());
    }
  } else {
    pendingPageFit = false;
    elMushafContent.appendChild(renderFallbackFlowDom(data));
    elMushafStage.scrollTop = 0;
    renderWordStates();
    if (launchPageTransition) launchPageTransition();
  }

  if (!data.lines) {
    void loadAuthenticPageLines(safePage, repo.surahNames).then((lines) => {
      if (!lines || myVersion !== renderVersion || currentPage?.pageNumber !== safePage) return;
      data.lines = lines;
      elMushafContent.innerHTML = "";
      elMushafContent.appendChild(renderLinesDom(lines, safePage));
      renderWordStates();
      requestAnimationFrame(() => fitMushafToScreen());
    });
  }

  scheduleNeighborWarmup(safePage);
}

function jumpToWordAndPulse(pageNum: number, wordKey: string, revealAyah = true): void {
  renderPage(pageNum, false);
  if (revealAyah) {
    const parts = wordKey.split(":");
    const targetSurah = parts[0];
    const targetAyah = parts[1];
    elMushafContent.querySelectorAll<HTMLSpanElement>(".word-token").forEach((el) => {
      if (el.dataset.surah === targetSurah && el.dataset.ayah === targetAyah && el.dataset.key) {
        revealedKeys.add(el.dataset.key);
      }
    });
  } else {
    revealedKeys.add(wordKey);
  }
  activeWordKey = wordKey;
  renderWordStates();

  requestAnimationFrame(() => {
    const el = elMushafContent.querySelector<HTMLElement>(`.word-token[data-key="${wordKey}"]`);
    if (el) {
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      el.classList.remove("weak-jump-pulse");
      void el.offsetWidth;
      el.classList.add("weak-jump-pulse");
    }
  });
}

// ===== حارس المرساة: اكتشاف ثم قفل =====
// أول قفل يحدد الموضع (مرساة). بعدها تُتجاهل القفزات البعيدة ويتجمد المؤشر عند الكلمة المتوقعة،
// ولا ينتقل التطبيق إلى موضع آخر إلا إذا ثبتّ فيه RELOCATE_WORDS كلمات متتالية.
const RELOCATE_WORDS = 6;
const RELOCATE_MIN_HITS = 4; // أقل عدد التقاطات متقدمة قبل الانتقال، حتى لا تكفي قفزتان
const ANCHOR_BACK_WINDOW = 6; // تكرار كلمات سابقة مسموح
const ANCHOR_FORWARD_WINDOW = 5; // تقدّم مسموح (يغطي تأخر النموذج على الهاتف دون السماح بتجاوز آية)
const RELOCATE_TIMEOUT_MS = 7000;

let wordOrdinal: Map<string, number> | null = null;
let ordinalKeys: string[] = [];
let anchorOrd = -1;
let relocCand: { startOrd: number; lastOrd: number; hits: number; at: number } | null = null;
let anchorAlertCooldownUntil = 0;
// عند تجاوز مقطع نجمّد المؤشر عند أول كلمة متجاوَزة؛ لا نقبل إلا قراءتها أو الثبات في موضع آخر
let anchorFrozenKey: string | null = null;

function ensureWordOrdinals(): void {
  if (wordOrdinal || !repo) return;
  const map = new Map<string, number>();
  const keys: string[] = [];
  for (let p = 1; p <= 604; p++) {
    const pg = repo.pages.get(p);
    if (!pg) continue;
    for (const w of pg.allWords) {
      if (!map.has(w.key)) {
        map.set(w.key, keys.length);
        keys.push(w.key);
      }
    }
  }
  wordOrdinal = map;
  ordinalKeys = keys;
}

function resetAnchorGuard(): void {
  anchorOrd = -1;
  relocCand = null;
  anchorFrozenKey = null;
}

// يوقف المؤشر عند أول كلمة متجاوَزة ويُعيد إخفاء ما كُشف بعدها في هذه الصفحة
function freezeAtMistake(wordKey: string): void {
  ensureWordOrdinals();
  const ord = wordOrdinal?.get(wordKey);
  if (ord === undefined) return;
  anchorOrd = ord - 1;
  relocCand = null;
  anchorFrozenKey = wordKey;
  if (settings.hideMode !== "none") {
    const ordered = getOrderedWordKeysOnPage();
    for (const k of ordered) {
      const o = wordOrdinal?.get(k);
      if (o !== undefined && o > ord) revealedKeys.delete(k);
    }
  }
  activeWordKey = wordKey;
  renderWordStates();
  setStatus("توقّف عند الكلمة المتجاوَزة — أعدها للمتابعة، أو أكمل ٦ كلمات للانتقال", "warn");
}

function anchorGuardAllows(surah: number, ayah: number, wordIndex: number): boolean {
  ensureWordOrdinals();
  const ord = wordOrdinal?.get(`${surah}:${ayah}:${wordIndex}`);
  if (ord === undefined) return true; // موضع غير معروف: لا نعطّل التتبع

  if (anchorOrd < 0) {
    anchorOrd = ord; // أول قفل: يحدد الموضع
    relocCand = null;
    return true;
  }

  const delta = ord - anchorOrd;
  // أثناء التجميد لا نقبل إلا الكلمة المتجاوَزة نفسها (أو ما قبلها)
  const forward = anchorFrozenKey ? 1 : ANCHOR_FORWARD_WINDOW;
  if (delta >= -ANCHOR_BACK_WINDOW && delta <= forward) {
    anchorOrd = Math.max(anchorOrd, ord);
    anchorFrozenKey = null;
    relocCand = null;
    return true;
  }

  // قراءة خارج الموضع المتوقع: نعدّ الكلمات المتتالية في الموضع الجديد
  const now = Date.now();
  let cand = relocCand;
  if (
    cand &&
    now - cand.at <= RELOCATE_TIMEOUT_MS &&
    ord - cand.lastOrd >= -1 &&
    ord - cand.lastOrd <= 6
  ) {
    if (ord > cand.lastOrd) cand.hits += 1;
    cand.lastOrd = Math.max(cand.lastOrd, ord);
    cand.at = now;
  } else {
    cand = { startOrd: ord, lastOrd: ord, hits: 1, at: now };
  }
  relocCand = cand;
  const covered = cand.lastOrd - cand.startOrd + 1;

  if (covered >= RELOCATE_WORDS && cand.hits >= RELOCATE_MIN_HITS) {
    anchorOrd = ord;
    relocCand = null;
    anchorFrozenKey = null;
    setStatus("تم الانتقال إلى الموضع الجديد", "locked");
    return true;
  }

  // نبقى عند الكلمة المتوقعة ونحدّدها بدل القفز
  const expectedKey = ordinalKeys[anchorOrd + 1];
  if (expectedKey && activeWordKey !== expectedKey && getOrderedWordKeysOnPage().includes(expectedKey)) {
    activeWordKey = expectedKey;
    renderWordStates();
  }
  setStatus(
    `قراءتك في موضع آخر (${toArabicDigits(Math.min(covered, RELOCATE_WORDS))}/${toArabicDigits(RELOCATE_WORDS)}) — أعد من الكلمة المحددة أو أكمل هنا للانتقال`,
    "warn"
  );
  if (covered === 1 && now >= anchorAlertCooldownUntil) {
    anchorAlertCooldownUntil = now + 2600;
    playMistakeAlert();
  }
  return false;
}

function revealUpToWord(
  surah: number,
  ayah: number,
  wordIndex: number,
  observedWord?: { surah: number; ayah: number; word: number }
): void {
  if (!repo || !currentPage) return;

  if (!anchorGuardAllows(surah, ayah, wordIndex)) return;

  const wordPage = repo.getPageForAyah(surah, ayah);

  if (wordPage && wordPage !== currentPage.pageNumber) {
    if (testRange && (wordPage < testRange.from || wordPage > testRange.to)) return;
    renderPage(wordPage, false);
  }

  const targetKey = `${surah}:${ayah}:${wordIndex}`;
  if (activeSession) {
    if (wordPage) activeSession.pagesTouched.add(wordPage);
    activeSession.wordsReached.add(targetKey);
  }

  const orderedKeys = getOrderedWordKeysOnPage();
  const targetIdx = orderedKeys.indexOf(targetKey);

  if (targetIdx !== -1) {
    const prevActiveIdx = activeWordKey ? orderedKeys.indexOf(activeWordKey) : -1;
    const scanStart =
      prevActiveIdx >= 0 && prevActiveIdx <= targetIdx && targetIdx - prevActiveIdx <= ANCHOR_FORWARD_WINDOW
        ? prevActiveIdx + 1
        : targetIdx;

    if (tilawa.isListening && activeSession) {
      for (let i = scanStart; i <= targetIdx; i++) {
        const k = orderedKeys[i];
        if (
          progress.weakSpots[k] &&
          !activeSession.weakPromoted.has(k) &&
          !mistakesByWordKey.has(k) &&
          !activeSession.mistakes.some((m) => m.wordKey === k)
        ) {
          activeSession.weakPromoted.add(k);
          promoteWeakSpotOnCorrect(k);
        }
      }
    }

    for (let i = 0; i <= targetIdx; i++) {
      revealedKeys.add(orderedKeys[i]);
    }
    if (hintLevel > 0) resetHintCounter();
    activeWordKey = targetKey;
    renderWordStates();

    const activeEl = elMushafContent.querySelector<HTMLElement>(
      `.word-token[data-key="${targetKey}"]`
    );
    activeEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });

    if (smartTest && !smartTest.advancing) {
      handleSmartTestWordReached(surah, ayah, targetKey);
    }

    // In memorization mode on multi-surah pages, smoothly advance session to the next surah on the same page
    if (tilawa.isListening && tilawa.mode === "memorization" && currentPage) {
      const memSurah = tilawa.memorizationSurah;
      if (memSurah && surah === memSurah && targetIdx + 1 < orderedKeys.length) {
        const nextKey = orderedKeys[targetIdx + 1];
        const nextSurah = Number(nextKey.split(":")[0]);
        if (nextSurah && nextSurah !== memSurah) {
          void startListeningSession();
        }
      }
    }
  }
}

function revealNextWords(count: number): void {
  if (!currentPage) return;
  const orderedKeys = getOrderedWordKeysOnPage();
  const hiddenList = orderedKeys.filter((k) => !revealedKeys.has(k));
  if (hiddenList.length === 0) {
    showToast("تم إظهار جميع كلمات هذه الصفحة");
    resetHintCounter();
    return;
  }
  const toReveal = hiddenList.slice(0, count);
  for (const k of toReveal) {
    revealedKeys.add(k);
  }
  const lastKey = toReveal[toReveal.length - 1];
  activeWordKey = lastKey;
  renderWordStates();

  const el = elMushafContent.querySelector<HTMLElement>(`.word-token[data-key="${lastKey}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function triggerProgressiveHint(): void {
  if (!currentPage) return;
  if (smartTest) {
    const curSpot = smartTest.spots[smartTest.currentIndex];
    if (curSpot && curSpot.status === "current") {
      curSpot.hintsUsed += 1;
    }
  }
  if (hintLevel === 0) {
    setHintLevel(1);
    revealNextWords(1);
  } else if (hintLevel === 1) {
    setHintLevel(2);
    revealNextWords(2);
  } else {
    setHintLevel(3);
    revealCurrentAyah();
    window.setTimeout(() => resetHintCounter(), 420);
  }
}

function revealCurrentAyah(): void {
  if (!currentPage) return;
  const wordEls = Array.from(elMushafContent.querySelectorAll<HTMLSpanElement>(".word-token"));
  const nextHiddenEl = wordEls.find((el) => el.dataset.key && !revealedKeys.has(el.dataset.key));
  if (!nextHiddenEl) {
    showToast("جميع آيات الصفحة ظاهرة بالفعل");
    return;
  }
  const targetSurah = nextHiddenEl.dataset.surah;
  const targetAyah = nextHiddenEl.dataset.ayah;
  let lastKey = nextHiddenEl.dataset.key ?? null;

  for (const el of wordEls) {
    if (el.dataset.surah === targetSurah && el.dataset.ayah === targetAyah && el.dataset.key) {
      revealedKeys.add(el.dataset.key);
      lastKey = el.dataset.key;
    }
  }
  activeWordKey = lastKey;
  renderWordStates();
}

function showSessionSummary(session: ActiveSession, title: string, completedTest?: SmartTestSession | null): void {
  const elapsedMs = Math.max(1000, Date.now() - session.startedAt);
  const wordsCount = session.wordsReached.size;
  const mistakesCount = session.mistakes.length;
  const pagesArr = Array.from(session.pagesTouched).sort((a, b) => a - b);
  pendingSummaryPages = pagesArr;

  const accuracy =
    wordsCount > 0 ? Math.max(0, Math.round(((wordsCount - mistakesCount) / wordsCount) * 100)) : 100;

  elSummaryTitle.textContent = title;
  elSummaryDuration.textContent = formatDurationAr(elapsedMs);
  elSummaryAccuracy.textContent = `${toArabicDigits(accuracy)}٪`;

  if (pagesArr.length > 0) {
    elSummaryScope.textContent = toArabicDigits(pagesArr.length);
    elSummaryScopeLabel.textContent =
      pagesArr.length === 1 ? "صفحة متلوة" : pagesArr.length <= 10 ? "صفحات متلوة" : "صفحة متلوة";
  } else {
    elSummaryScope.textContent = toArabicDigits(wordsCount);
    elSummaryScopeLabel.textContent = "كلمة متلوة";
  }

  // Group mistakes by errorClass
  if (completedTest && completedTest.spots.length > 0) {
    const passedSpots = completedTest.spots.filter((s) => s.status === "passed").length;
    const failedSpots = completedTest.spots.filter((s) => s.status === "failed").length;
    const totalSpots = completedTest.spots.length;
    elSummaryTestScore.innerHTML = `
      <span>اجتزت ${toArabicDigits(passedSpots)} من ${toArabicDigits(totalSpots)} مواضع</span>
      <span class="test-score-pills">
        <span class="test-score-pass">✓ ${toArabicDigits(passedSpots)}</span>
        <span class="test-score-fail">✗ ${toArabicDigits(failedSpots)}</span>
      </span>
    `;
    elSummaryTestSpots.innerHTML = "";
    const tFrag = document.createDocumentFragment();
    completedTest.spots.forEach((sp, i) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "summary-mistake-row";
      const isPass = sp.status === "passed";
      const badgeText = isPass ? "اجتياز ✓" : "إخفاق ✗";
      const badgeCls = isPass ? "test-spot-badge-pass" : "test-spot-badge-fail";
      const detail =
        sp.mistakesCount > 0
          ? `${toArabicDigits(sp.mistakesCount)} ملاحظة`
          : sp.hintsUsed > 0
            ? `${toArabicDigits(sp.hintsUsed)} تلميح`
            : sp.status === "passed"
              ? "تلاوة متقنة"
              : "لم يُكمل";
      btn.innerHTML = `
        <div class="weak-word-line">
          <span class="weak-meta">${toArabicDigits(i + 1)}. ${sp.surahNameUi} · آية ${toArabicDigits(sp.ayah)} (ص ${toArabicDigits(sp.page)})</span>
          <span class="${badgeCls}">${badgeText}</span>
        </div>
        <span class="weak-meta">${detail}</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalSummary);
        jumpToWordAndPulse(sp.page, sp.promptWordKeys[0], true);
      });
      tFrag.appendChild(btn);
    });
    elSummaryTestSpots.appendChild(tFrag);
    elSummaryTestSection.classList.remove("hidden");
  } else {
    elSummaryTestSection.classList.add("hidden");
  }

  elSummaryErrorGroups.innerHTML = "";
  pendingSummaryWeakKeys = [];
  if (mistakesCount > 0) {
    const countsByClass = new Map<string, number>();
    const seenWeakKeys = new Set<string>();
    for (const m of session.mistakes) {
      countsByClass.set(m.errorClass, (countsByClass.get(m.errorClass) ?? 0) + 1);
      if (!seenWeakKeys.has(m.wordKey)) {
        seenWeakKeys.add(m.wordKey);
        pendingSummaryWeakKeys.push(m.wordKey);
      }
    }
    const grouped = Array.from(countsByClass.entries()).sort((a, b) => b[1] - a[1]);
    for (const [errClass, count] of grouped) {
      const chip = document.createElement("span");
      chip.className = "summary-err-chip";
      chip.innerHTML = `<span>${formatErrorClassLabel(errClass)}</span><span class="summary-err-chip-count">×${toArabicDigits(count)}</span>`;
      elSummaryErrorGroups.appendChild(chip);
    }
    elSummaryErrorGroups.classList.remove("hidden");
  } else {
    elSummaryErrorGroups.classList.add("hidden");
  }

  elSummaryMistakesList.innerHTML = "";
  if (mistakesCount === 0) {
    elSummaryMistakesList.innerHTML =
      '<div class="summary-clean-badge">تلاوة متقنة دون ملاحظات مسجّلة</div>';
  } else {
    const frag = document.createDocumentFragment();
    for (const m of session.mistakes) {
      const info = lookupWordDetails(m.surah, m.ayah, m.word);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "summary-mistake-row";
      btn.innerHTML = `
        <div class="weak-word-line">
          <span class="weak-word-text">${info.wordText || "كلمة"}</span>
          <span class="weak-err-pill">${formatErrorClassLabel(m.errorClass)}</span>
        </div>
        <span class="weak-meta">${info.surahName} · آية ${toArabicDigits(m.ayah)} (ص ${toArabicDigits(info.page)})</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalSummary);
        jumpToWordAndPulse(info.page, m.wordKey, true);
      });
      frag.appendChild(btn);
    }
    elSummaryMistakesList.appendChild(frag);
  }

  if (mistakesCount > 0) {
    elBtnSummaryReviewWeak.classList.remove("hidden");
    elBtnSummaryMarkReviewed.className = "secondary-full-btn";
  } else {
    elBtnSummaryReviewWeak.classList.add("hidden");
    elBtnSummaryMarkReviewed.className = "primary-small-btn";
  }

  if (pagesArr.length > 0) {
    elBtnSummaryMarkReviewed.classList.remove("hidden");
    elBtnSummaryMarkReviewed.textContent = `تسجيل الصفحات كمُراجعة (${toArabicDigits(pagesArr.length)})`;
  } else {
    elBtnSummaryMarkReviewed.classList.add("hidden");
  }

  openModal(elModalSummary);
}

function buildSmartTestSpots(from: number, to: number, spotsCount: number, ayahsAfter: number, filterSurah: number | null = null): SmartTestSpot[] {
  if (!repo) return [];
  // Collect ordered unique ayahs across the selected range (plus lookahead pages for the N ayahs after)
  const allAyahs: Array<{ surah: number; ayah: number; surahNameUi: string; page: number; wordKeys: string[] }> = [];
  const ayahIndexByKey = new Map<string, number>();

  const maxScanPage = Math.min(604, to + 3);
  for (let p = from; p <= maxScanPage; p++) {
    const data = repo.pages.get(p);
    if (!data) continue;
    for (const ay of data.ayahs) {
      const aKey = `${ay.surah}:${ay.ayah}`;
      const existingIdx = ayahIndexByKey.get(aKey);
      if (existingIdx !== undefined) {
        for (const w of ay.words) allAyahs[existingIdx].wordKeys.push(w.key);
      } else {
        ayahIndexByKey.set(aKey, allAyahs.length);
        allAyahs.push({
          surah: ay.surah,
          ayah: ay.ayah,
          surahNameUi: cleanSurahNameUi(ay.surahName),
          page: p,
          wordKeys: ay.words.map((w) => w.key),
        });
      }
    }
  }

  // Eligible starting ayahs strictly inside [from..to] (and matching filterSurah when testing a specific surah)
  const eligibleIndices: number[] = [];
  for (let i = 0; i < allAyahs.length; i++) {
    const ay = allAyahs[i];
    if (filterSurah !== null && ay.surah !== filterSurah) continue;
    if (ay.page >= from && ay.page <= to && ay.wordKeys.length >= 2) {
      eligibleIndices.push(i);
    }
  }
  if (eligibleIndices.length === 0) return [];

  const actualCount = Math.min(spotsCount, eligibleIndices.length);
  const chosenIndices: number[] = [];
  // Stratified selection across the range so spots cover the whole Surah / Juz evenly
  for (let b = 0; b < actualCount; b++) {
    const lo = Math.floor((b * eligibleIndices.length) / actualCount);
    const hi = Math.max(lo + 1, Math.floor(((b + 1) * eligibleIndices.length) / actualCount));
    const pick = lo + Math.floor(Math.random() * (hi - lo));
    chosenIndices.push(eligibleIndices[pick]);
  }

  return chosenIndices.map((startIdx, idx) => {
    const startAy = allAyahs[startIdx];
    const promptCount = startAy.wordKeys.length >= 5 ? 3 : Math.min(2, startAy.wordKeys.length);
    const promptWordKeys = startAy.wordKeys.slice(0, promptCount);
    let endIdx = Math.min(allAyahs.length - 1, startIdx + ayahsAfter);
    if (filterSurah !== null) {
      while (endIdx > startIdx && allAyahs[endIdx].surah !== filterSurah) {
        endIdx -= 1;
      }
    }
    const targetSlice = allAyahs.slice(startIdx, endIdx + 1);
    const targetAyahKeys = targetSlice.map((a) => `${a.surah}:${a.ayah}`);
    const lastAy = targetSlice[targetSlice.length - 1];
    const targetEndWordKey = lastAy.wordKeys[lastAy.wordKeys.length - 1] ?? startAy.wordKeys[startAy.wordKeys.length - 1];

    return {
      surah: startAy.surah,
      ayah: startAy.ayah,
      surahNameUi: startAy.surahNameUi,
      page: startAy.page,
      promptWordKeys,
      targetAyahKeys,
      targetEndWordKey,
      ayahsReached: new Set<string>(),
      mistakesCount: 0,
      hintsUsed: 0,
      status: idx === 0 ? "current" : "pending",
    };
  });
}

function presentSmartTestSpot(index: number): void {
  if (!smartTest) return;
  const spot = smartTest.spots[index];
  if (!spot) return;

  smartTest.currentIndex = index;
  smartTest.advancing = false;
  spot.status = "current";

  const wasListening = tilawa.isListening;
  resetAnchorGuard();
  applyHideMode("all", false);
  renderPage(spot.page, false);

  for (const k of spot.promptWordKeys) {
    revealedKeys.add(k);
  }
  const focusKey = spot.promptWordKeys[spot.promptWordKeys.length - 1] ?? null;
  activeWordKey = focusKey;
  renderWordStates();
  updateTestChrome();

  if (focusKey) {
    requestAnimationFrame(() => {
      const el = elMushafContent.querySelector<HTMLElement>(`.word-token[data-key="${focusKey}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
        el.classList.remove("weak-jump-pulse");
        void el.offsetWidth;
        el.classList.add("weak-jump-pulse");
      }
    });
  }

  showToast(
    `الموضع ${toArabicDigits(index + 1)}/${toArabicDigits(smartTest.spots.length)}: أكمل من ${spot.surahNameUi} آية ${toArabicDigits(spot.ayah)}`
  );

  if (wasListening) {
    void startListeningSession();
  }
}

let finishActiveTestCallback: (() => void) | null = null;

function completeCurrentSmartSpot(passed: boolean, toastMsg: string): void {
  if (!smartTest || smartTest.advancing) return;
  const spot = smartTest.spots[smartTest.currentIndex];
  if (!spot) return;

  smartTest.advancing = true;
  spot.status = passed ? "passed" : "failed";
  updateTestChrome();
  showToast(toastMsg, !passed);

  const nextIdx = smartTest.currentIndex + 1;
  window.setTimeout(() => {
    if (!smartTest) return;
    if (nextIdx < smartTest.spots.length) {
      presentSmartTestSpot(nextIdx);
    } else {
      finishActiveTestCallback?.();
    }
  }, 950);
}

function handleSmartTestWordReached(surah: number, ayah: number, targetKey: string): void {
  if (!smartTest || smartTest.advancing) return;
  const spot = smartTest.spots[smartTest.currentIndex];
  if (!spot || spot.status !== "current") return;

  const ayKey = `${surah}:${ayah}`;
  if (spot.targetAyahKeys.includes(ayKey) && !spot.ayahsReached.has(ayKey)) {
    spot.ayahsReached.add(ayKey);
    updateTestChrome();
  }

  const reachedEnd =
    targetKey === spot.targetEndWordKey ||
    spot.ayahsReached.size >= spot.targetAyahKeys.length;

  if (reachedEnd) {
    const passed = spot.mistakesCount === 0 && spot.hintsUsed === 0;
    const msg = passed
      ? `✓ اجتزت الموضع ${toArabicDigits(smartTest.currentIndex + 1)} بنجاح`
      : `انتهى الموضع ${toArabicDigits(smartTest.currentIndex + 1)} — توجد ملاحظات`;
    completeCurrentSmartSpot(passed, msg);
  }
}

async function requestWakeLock(): Promise<void> {
  try {
    if ("wakeLock" in navigator) {
      wakeLock = await navigator.wakeLock.request("screen");
    }
  } catch {
    // non-fatal
  }
}

async function releaseWakeLock(): Promise<void> {
  try {
    await wakeLock?.release();
  } catch {
    // ignore
  }
  wakeLock = null;
}

async function stopListening(suppressSummary = false): Promise<void> {
  await tilawa.stop();
  await releaseWakeLock();
  elBtnMic.classList.remove("recording");
  elBtnFocusMic.classList.remove("recording");
  elBtnMic.setAttribute("aria-label", "بدء التلاوة");
  elMicRing.style.transform = "scale(1)";
  elMicRing.style.removeProperty("--mic-ring-opacity");
  elFocusMicRing.style.transform = "scale(1)";
  elFocusMicRing.style.removeProperty("--mic-ring-opacity");
  setStatus("توقّف الاستماع", "");

  staggerWeakSpotsOnPage();
  const totalWeakCount = Object.keys(progress.weakSpots).length;
  if (!suppressSummary && totalWeakCount > 0 && settings.showMistakes) {
    const countLabel =
      totalWeakCount === 1
        ? "كلمة واحدة للتثبيت"
        : totalWeakCount === 2
          ? "كلمتان للتثبيت"
          : totalWeakCount <= 10
            ? `${toArabicDigits(totalWeakCount)} كلمات للتثبيت`
            : `${toArabicDigits(totalWeakCount)} كلمة للتثبيت`;
    elWeakSummaryText.textContent = countLabel;
    elWeakSummaryBar.classList.remove("hidden");
  }

  if (!suppressSummary && activeSession && !testRange && activeSession.wordsReached.size >= 5) {
    const finished = activeSession;
    activeSession = null;
    showSessionSummary(finished, "ملخص جلسة التلاوة");
  } else if (!testRange) {
    activeSession = null;
  }
}

async function startListeningSession(): Promise<void> {
  if (!currentPage) return;
  stopAyahAudio();
  if (settings.mistakeSoundEnabled) ensureAlertAudioCtx();
  // نطلب من المتصفح عدم حذف المحرك المخزّن عند ضيق المساحة
  void navigator.storage?.persist?.().catch(() => false);

  elBtnMic.classList.add("recording");
  elBtnFocusMic.classList.add("recording");
  elBtnMic.setAttribute("aria-label", "إيقاف التلاوة");
  setStatus("جاري تجهيز الميكروفون والمحرّك...", "listening");

  if (!activeSession) {
    activeSession = {
      startedAt: Date.now(),
      pagesTouched: new Set<number>([currentPage.pageNumber]),
      wordsReached: new Set<string>(),
      mistakes: [],
      sessionWeakAdded: new Map(),
      weakPromoted: new Set<string>(),
      isTest: Boolean(testRange),
    };
  }

  const pageOrderedForStart = getOrderedWordKeysOnPage();
  const firstHiddenIdxAtStart = pageOrderedForStart.findIndex((k) => !revealedKeys.has(k));
  // المرساة: آخر كلمة مكشوفة قبل أول كلمة مخفية (إن لم يوجد شيء مكشوف يحدد أول قفل الموضع)
  ensureWordOrdinals();
  resetAnchorGuard();
  if (firstHiddenIdxAtStart > 0) {
    const prevKey = pageOrderedForStart[firstHiddenIdxAtStart - 1];
    const prevOrd = wordOrdinal?.get(prevKey);
    if (prevOrd !== undefined) anchorOrd = prevOrd;
  }

  const startAnchor = (() => {
    const firstHiddenKey = pageOrderedForStart.find((k) => !revealedKeys.has(k));
    if (firstHiddenKey) {
      const [sStr, aStr] = firstHiddenKey.split(":");
      const sNum = Number(sStr);
      const aNum = Number(aStr);
      if (sNum > 0 && aNum > 0) return { surah: sNum, ayah: aNum };
    }
    const first = currentPage.ayahs[0];
    return { surah: first?.surah, ayah: first?.ayah };
  })();

  await tilawa.start(
    currentPage,
    {
      lockToPage: settings.lockToCurrentPage,
      modelTier: settings.modelTier,
      vadEnabled: settings.vadEnabled,
      startSurah: startAnchor.surah,
      startAyah: startAnchor.ayah,
    },
    {
    onProgress: (p) => {
      const stageNames: Record<string, string> = {
        model: p.fromCache ? "تحميل النموذج من الذاكرة..." : "تحميل نموذج التلاوة (مرة واحدة)...",
        reference: "تحميل المرجع القرآني...",
        warmup: "تجهيز المحرّك للاستماع...",
      };
      setDownloadProgress(true, stageNames[p.stage] ?? "جاري التحميل...", p.fraction);
      if (p.stage === "warmup" && p.fraction >= 1) {
        window.setTimeout(() => setDownloadProgress(false), 600);
      }
    },
    onTrackerState: (state) => {
      if (!tilawa.isListening) return;
      if (state === "locked") {
        setStatus("يتتبع تلاوتك الآن...", "locked");
      } else if (state === "acquiring") {
        setStatus("ابدأ التلاوة من أي آية...", "listening");
      } else if (state === "ambiguous") {
        setStatus("جاري التأكد من الموضع...", "warn");
      } else if (state === "lost") {
        setStatus("أكمل القراءة لإعادة التتبع...", "warn");
      }
    },
    onWordReached: (word, observedWord) => {
      revealUpToWord(word.surah, word.ayah, word.word, observedWord);
    },
    onMistakeConfirmed: (mistake) => {
      mistakesById.set(mistake.id, mistake);
      mistakesByWordKey.set(mistake.wordKey, mistake);
      if (activeSession && !activeSession.mistakes.some((m) => m.id === mistake.id)) {
        activeSession.mistakes.push(mistake);
      }
      if (smartTest) {
        const curSpot = smartTest.spots[smartTest.currentIndex];
        if (curSpot && curSpot.status === "current") {
          curSpot.mistakesCount += 1;
        }
      }
      // تجاوز مقطع: نوقف المؤشر عند أول كلمة متجاوَزة بدل أن يتبعك إلى ما بعدها
      if (mistake.errorClass === "skipped_passage") {
        freezeAtMistake(mistake.wordKey);
      }
      if (settings.showMistakes) {
        recordWeakSpot(mistake);
        revealedKeys.add(mistake.wordKey);
        renderWordStates();
        playMistakeAlert();
        showToast(`${formatErrorClassLabel(mistake.errorClass)} في الآية ${toArabicDigits(mistake.ayah)}`);
      }
    },
    onMistakeResolved: (id) => {
      const existing = mistakesById.get(id);
      if (existing) {
        mistakesById.delete(id);
        mistakesByWordKey.delete(existing.wordKey);
        if (anchorFrozenKey === existing.wordKey) anchorFrozenKey = null;
        if (activeSession) {
          activeSession.mistakes = activeSession.mistakes.filter((m) => m.id !== id);
        }
        revertWeakSpotIfSessionAdded(id);
        renderWordStates();
      }
    },
    onMicLevel: (db) => {
      const norm = Math.max(0, Math.min(1, (db + 55) / 45));
      const scaleStr = `scale(${(1 + norm * 0.32).toFixed(2)})`;
      const opacityStr = (0.38 + norm * 0.57).toFixed(2);
      elMicRing.style.transform = scaleStr;
      elMicRing.style.setProperty("--mic-ring-opacity", opacityStr);
      elFocusMicRing.style.transform = scaleStr;
      elFocusMicRing.style.setProperty("--mic-ring-opacity", opacityStr);
      if (elMicWaveBars.length === 3) {
        const h1 = Math.round(7 + norm * 11);
        const h2 = Math.round(10 + norm * 14);
        const h3 = Math.round(6 + norm * 12);
        elMicWaveBars[0].style.height = `${h1}px`;
        elMicWaveBars[1].style.height = `${h2}px`;
        elMicWaveBars[2].style.height = `${h3}px`;
      }
      if (elFocusMicWaveBars.length === 3) {
        elFocusMicWaveBars[0].style.height = `${Math.round(5 + norm * 7)}px`;
        elFocusMicWaveBars[1].style.height = `${Math.round(7 + norm * 9)}px`;
        elFocusMicWaveBars[2].style.height = `${Math.round(5 + norm * 8)}px`;
      }
    },
    onError: (msg) => {
      elBtnMic.classList.remove("recording");
      elBtnFocusMic.classList.remove("recording");
      elMicRing.style.transform = "scale(1)";
  elMicRing.style.removeProperty("--mic-ring-opacity");
  elFocusMicRing.style.transform = "scale(1)";
  elFocusMicRing.style.removeProperty("--mic-ring-opacity");
      setDownloadProgress(false);
      setStatus("تعذّر التشغيل", "warn");
      showToast(msg, true);
    },
    onHold: () => {
      setStatus("توقّف التتبع — أعد الكلمة الصحيحة...", "warn");
    },
  });

  setDownloadProgress(false);
  if (tilawa.isListening) {
    void requestWakeLock();
    setStatus(
      settings.lockToCurrentPage ? "ابدأ التلاوة (مقفل على الصفحة)..." : "ابدأ التلاوة من أي آية...",
      "listening"
    );
    void refreshOfflineStatus();
  }
}

async function toggleListening(): Promise<void> {
  if (tilawa.isListening) {
    await stopListening();
  } else {
    await startListeningSession();
  }
}

async function navigateToPage(pageNum: number): Promise<void> {
  flushActiveNeighborSlide();
  if (testRange && (pageNum < testRange.from || pageNum > testRange.to)) {
    showToast("خارج نطاق الاختبار", true);
    return;
  }
  const wasListening = tilawa.isListening;
  const wasLockedMode = tilawa.mode === "memorization";

  if (appMode === "listen" && !autoAdvancingListen) {
    stopContinuousListen(true);
    listenAyahIndex = 0;
  }
  resetAnchorGuard(); // تنقّل يدوي: الموضع الجديد يحدده أول قفل

  const dragStart = pendingSwipeStartPx;
  if (!autoAdvancingListen && currentPage && Math.abs(pageNum - currentPage.pageNumber) === 1) {
    pendingSwipeStartPx = 0;
    const slid = startNeighborSlideTransition(pageNum, dragStart, () => {
      if (wasListening && wasLockedMode) {
        void startListeningSession();
      }
    });
    if (slid) return;
    pendingSwipeStartPx = dragStart;
  }

  renderPage(pageNum, false);

  if (wasListening && wasLockedMode) {
    await startListeningSession();
  }
}

function updateTabIndicator(tab: "surahs" | "juzs" | "reviewed" | "weakspots"): void {
  const order: Array<"surahs" | "juzs" | "reviewed" | "weakspots"> = [
    "surahs",
    "juzs",
    "reviewed",
    "weakspots",
  ];
  const idx = Math.max(0, order.indexOf(tab));
  elTabsIndicator.style.transform = `translateX(-${idx * 100}%)`;
}

function setScrubberOpen(open: boolean): void {
  if (open) closeModeSwitchMenu();
  elPageScrubber.classList.toggle("is-open", open);
  elPageScrubber.setAttribute("aria-hidden", open ? "false" : "true");
}

function updateScrubberPreview(pageNum: number): void {
  const safePage = Math.max(1, Math.min(604, pageNum));
  const data = repo?.pages.get(safePage);
  const surahText = data?.surahs.length
    ? cleanSurahNameUi(data.surahs[0].name)
    : "المصحف الشريف";
  const juzNum = data?.juz ?? 1;
  elScrubberPagePill.textContent = `ص ${toArabicDigits(safePage)}`;
  elScrubberPreview.textContent = surahText;
  elScrubberJuz.textContent = `الجزء ${toArabicDigits(juzNum)}`;
  const pct = ((safePage - 1) / 603) * 100;
  elScrubberRange.style.setProperty("--scrubber-pct", `${pct.toFixed(2)}%`);
  elScrubberStepPrev.disabled = safePage <= 1;
  elScrubberStepNext.disabled = safePage >= 604;
}

function setupSheetDragDismiss(): void {
  document.querySelectorAll<HTMLElement>(".modal-backdrop").forEach((backdrop) => {
    const sheet = backdrop.querySelector<HTMLElement>(".modal-sheet");
    const header = backdrop.querySelector<HTMLElement>(".modal-header");
    if (!sheet || !header) return;

    let startY = 0;
    let startTime = 0;
    let currentDy = 0;
    let dragging = false;

    header.addEventListener(
      "touchstart",
      (e) => {
        if (e.touches.length !== 1) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("button")) return;
        startY = e.touches[0].clientY;
        startTime = Date.now();
        currentDy = 0;
        dragging = true;
        sheet.style.transition = "none";
      },
      { passive: true }
    );

    header.addEventListener(
      "touchmove",
      (e) => {
        if (!dragging || e.touches.length !== 1) return;
        const dy = Math.max(0, e.touches[0].clientY - startY);
        currentDy = dy;
        sheet.style.transform = `translateY(${dy.toFixed(1)}px)`;
        const fade = Math.max(0.2, 1 - dy / 340);
        backdrop.style.opacity = fade.toFixed(2);
      },
      { passive: true }
    );

    const finishDrag = () => {
      if (!dragging) return;
      dragging = false;
      const elapsed = Date.now() - startTime;
      sheet.style.transition = "";
      sheet.style.transform = "";
      backdrop.style.opacity = "";
      if (currentDy > 90 || (currentDy > 42 && elapsed < 220)) {
        if (backdrop === elModalAyah) stopAyahAudio();
        if (backdrop === elModalOnboarding && !settings.onboardingDone) {
          settings.onboardingDone = true;
          saveSettings(settings);
        }
        closeModal(backdrop);
      }
    };

    header.addEventListener("touchend", finishDrag, { passive: true });
    header.addEventListener("touchcancel", finishDrag, { passive: true });
  });
}

function openIndexOnTab(tab: "surahs" | "juzs" | "reviewed" | "weakspots"): void {
  elInputQuranSearch.value = "";
  elBtnClearSearch.classList.add("hidden");
  elIndexTabsRow.classList.remove("hidden");
  currentIndexTab = tab;
  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });
  updateTabIndicator(tab);
  updateWeakBadges();
  renderIndexList();
  openModal(elModalIndex);
}

function renderSearchResults(rawQuery: string): void {
  const normQuery = normalizeArabicForSearch(rawQuery);
  elIndexList.innerHTML = "";

  if (normQuery.length < 2) {
    elIndexTabsRow.classList.remove("hidden");
    renderIndexList();
    return;
  }

  elIndexTabsRow.classList.add("hidden");
  const all = buildSearchIndex();
  const matches: SearchableAyah[] = [];
  for (const item of all) {
    if (item.normalizedText.includes(normQuery)) {
      matches.push(item);
    }
  }

  if (matches.length === 0) {
    elIndexList.innerHTML =
      '<div class="empty-index">لم يُعثر على آيات مطابقة. جرّب كتابة كلمتين من الآية بدون تشكيل.</div>';
    return;
  }

  const MAX_SHOW = 40;
  const countBar = document.createElement("div");
  countBar.className = "search-count-bar";
  countBar.textContent =
    matches.length > MAX_SHOW
      ? `عرض أول ${toArabicDigits(MAX_SHOW)} نتيجة من أصل ${toArabicDigits(matches.length)}`
      : `نتائج البحث: ${toArabicDigits(matches.length)}`;
  elIndexList.appendChild(countBar);

  for (const m of matches.slice(0, MAX_SHOW)) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "search-result-row";
    btn.innerHTML = `
      <span class="search-result-ayah">${m.displayText}</span>
      <span class="search-result-meta">${m.surahNameUi} · آية ${toArabicDigits(m.ayah)} · ص ${toArabicDigits(m.page)}</span>
    `;
    btn.addEventListener("click", () => {
      closeModal(elModalIndex);
      jumpToWordAndPulse(m.page, m.firstWordKey, true);
    });
    elIndexList.appendChild(btn);
  }
}

function renderIndexList(): void {
  if (!repo) return;
  if (elInputQuranSearch.value.trim().length >= 2) {
    renderSearchResults(elInputQuranSearch.value);
    return;
  }
  elIndexTabsRow.classList.remove("hidden");
  elIndexList.innerHTML = "";

  if (currentIndexTab === "surahs") {
    for (const s of repo.surahs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "index-row";
      btn.innerHTML = `
        <span class="index-num">${toArabicDigits(s.number)}</span>
        <span class="index-main">${cleanSurahNameUi(s.name)}</span>
        <span class="index-side">ص ${toArabicDigits(s.startPage)}</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalIndex);
        void navigateToPage(s.startPage);
      });
      elIndexList.appendChild(btn);
    }
    return;
  }

  if (currentIndexTab === "juzs") {
    for (const j of repo.juzs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "index-row";
      btn.innerHTML = `
        <span class="index-num">${toArabicDigits(j.number)}</span>
        <span class="index-main">الجزء ${toArabicDigits(j.number)} (${cleanSurahNameUi(j.firstSurahName)})</span>
        <span class="index-side">ص ${toArabicDigits(j.startPage)}</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalIndex);
        void navigateToPage(j.startPage);
      });
      elIndexList.appendChild(btn);
    }
    return;
  }

  if (currentIndexTab === "reviewed") {
    const reviewed = [...settings.reviewedPages];
    if (reviewed.length === 0) {
      elIndexList.innerHTML =
        '<div class="empty-index">لم تميّز أي صفحة كمُراجعة بعد. اضغط على علامة الإشارة في الأعلى لحفظ تقدمك.</div>';
      return;
    }

    const filterBar = document.createElement("div");
    filterBar.className = "index-subfilter";
    filterBar.innerHTML = `
      <div class="filter-pills">
        <button type="button" class="filter-pill ${reviewedSortMode === "due" ? "active" : ""}" data-sort="due">الأقدم مراجعة</button>
        <button type="button" class="filter-pill ${reviewedSortMode === "order" ? "active" : ""}" data-sort="order">ترتيب المصحف</button>
      </div>
      <span class="index-side">${toArabicDigits(reviewed.length)} / ٦٠٤</span>
    `;
    filterBar.querySelectorAll<HTMLButtonElement>(".filter-pill").forEach((pill) => {
      pill.addEventListener("click", () => {
        reviewedSortMode = pill.dataset.sort === "order" ? "order" : "due";
        renderIndexList();
      });
    });
    elIndexList.appendChild(filterBar);

    const weakCountByPage = new Map<number, number>();
    for (const w of Object.values(progress.weakSpots)) {
      weakCountByPage.set(w.page, (weakCountByPage.get(w.page) ?? 0) + 1);
    }

    if (reviewedSortMode === "due") {
      reviewed.sort((a, b) => {
        const ta = progress.reviewMeta[String(a)]?.lastReviewedAt ?? 0;
        const tb = progress.reviewMeta[String(b)]?.lastReviewedAt ?? 0;
        return ta - tb;
      });
    } else {
      reviewed.sort((a, b) => a - b);
    }

    for (const p of reviewed) {
      const pageData = repo.pages.get(p);
      const surahLabel = pageData?.surahs.map((s) => cleanSurahNameUi(s.name)).join(" · ") ?? "";
      const meta = progress.reviewMeta[String(p)];
      const relTime = meta ? formatRelativeDaysAr(meta.lastReviewedAt) : "مسجّلة";
      const revCount = meta?.count ?? 1;
      const pageWeak = weakCountByPage.get(p) ?? 0;

      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "index-row";
      btn.innerHTML = `
        <span class="index-num">${toArabicDigits(p)}</span>
        <span class="index-main-stack">
          <span class="index-main">${surahLabel}</span>
          <span class="index-sub-meta">
            <span>${relTime} · ×${toArabicDigits(revCount)}</span>
            ${pageWeak > 0 ? `<span class="weak-dot-tag">• ${toArabicDigits(pageWeak)} للتثبيت</span>` : ""}
          </span>
        </span>
        <span class="index-side">فتح</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalIndex);
        void navigateToPage(p);
      });
      elIndexList.appendChild(btn);
    }
    return;
  }

  // Tab: weakspots (مواضع التثبيت — ترتيب بالاستحقاق مع صناديق Leitner)
  const now = Date.now();
  const weakList: WeakSpotRecord[] = sortWeakSpotsByDue(Object.values(progress.weakSpots), now);
  if (weakList.length === 0) {
    elIndexList.innerHTML =
      '<div class="empty-index">لا توجد مواضع تثبيت محفوظة حالياً. تُسجَّل هنا تلقائياً أخطاء التلاوة أو أي آية تضيفها بالضغط المطوّل.</div>';
    return;
  }

  const dueList = weakList.filter((w) => isWeakSpotDue(w, now));
  const toolbar = document.createElement("div");
  toolbar.className = "weak-toolbar";
  toolbar.innerHTML = `
    <span class="weak-toolbar-summary">مستحق الآن: ${toArabicDigits(dueList.length)} من ${toArabicDigits(weakList.length)}</span>
    <button type="button" class="primary-small-btn weak-drill-start-btn">${dueList.length > 0 ? "ابدأ جلسة تثبيت" : "مراجعة المواضع"}</button>
  `;
  toolbar.querySelector<HTMLButtonElement>(".weak-drill-start-btn")?.addEventListener("click", () => {
    closeModal(elModalIndex);
    startWeakSpotDrill(dueList.length > 0 ? dueList : weakList);
  });
  elIndexList.appendChild(toolbar);

  const frag = document.createDocumentFragment();
  for (const w of weakList) {
    const due = isWeakSpotDue(w, now);
    const box = getWeakSpotBox(w);
    const dueLabel = formatDueLabelAr(w, now);
    const row = document.createElement("div");
    row.className = due ? "weak-row is-due" : "weak-row";
    row.innerHTML = `
      <button type="button" class="weak-jump-btn">
        <span class="weak-word-line">
          <span class="weak-word-text">${w.wordText || "موضع"}</span>
          <span class="weak-due-pill ${due ? "is-due" : ""}">${dueLabel}</span>
          <span class="weak-box-pill">صندوق ${toArabicDigits(box)}</span>
          <span class="weak-err-pill">${formatErrorClassLabel(w.errorClass)}</span>
          ${w.count > 1 ? `<span class="weak-count-pill">×${toArabicDigits(w.count)}</span>` : ""}
        </span>
        <span class="weak-meta">${w.surahName} · آية ${toArabicDigits(w.ayah)} · ص ${toArabicDigits(w.page)} · ${formatRelativeDaysAr(w.lastAt)}</span>
      </button>
      <button type="button" class="weak-resolve-btn" title="إزالة بعد الإتقان">تم التثبيت ✓</button>
    `;

    row.querySelector<HTMLButtonElement>(".weak-jump-btn")?.addEventListener("click", () => {
      closeModal(elModalIndex);
      jumpToWordAndPulse(w.page, w.wordKey, true);
    });

    row.querySelector<HTMLButtonElement>(".weak-resolve-btn")?.addEventListener("click", () => {
      delete progress.weakSpots[w.wordKey];
      saveProgress(progress);
      updateWeakBadges();
      renderWordStates();
      renderIndexList();
      showToast("تم تأكيد تثبيت الموضع");
    });

    frag.appendChild(row);
  }
  elIndexList.appendChild(frag);
}

async function refreshOfflineStatus(): Promise<void> {
  const quranSaved = await isQuranCached();
  let hasFullCached = tilawa.actualLoadedTier === "full";
  let hasLiteCached = tilawa.actualLoadedTier === "lite";
  let modelSaved = tilawa.isModelReady;
  if ("caches" in window) {
    try {
      const cache = await caches.open("tilawa-models");
      const keys = await cache.keys();
      if (keys.length > 0) modelSaved = true;
      for (const req of keys) {
        const u = req.url;
        if (u.includes("-lite-")) hasLiteCached = true;
        else if (u.includes("-full-")) hasFullCached = true;
      }
    } catch {
      // ignore cache inspection failures
    }
  }

  let persisted = false;
  try {
    persisted = (await navigator.storage?.persisted?.()) ?? false;
  } catch {
    persisted = false;
  }

  let layoutSaved = false;
  try {
    layoutSaved = !!(await caches.match("./data/layout.json"));
  } catch {
    layoutSaved = false;
  }

  const cachedTiers: string[] = [];
  if (hasFullCached) cachedTiers.push("عالي الدقة Full");
  if (hasLiteCached) cachedTiers.push("خفيف Lite");
  const modelStatusText =
    cachedTiers.length > 0
      ? `✓ محفوظ (${cachedTiers.join(" + ")})`
      : modelSaved
        ? "✓ محفوظ للعمل دون إنترنت"
        : "سيُحمّل تلقائياً عند أول تلاوة";

  const lines = [
    `توزيع الأسطر وخطوط المصحف: ${layoutSaved ? "✓ محفوظ للعمل دون إنترنت" : "✗ غير محفوظ بعد (افتح التطبيق مرة بإنترنت)"}`,
    `نص المصحف (604 صفحة): ${quranSaved ? "✓ محفوظ للعمل دون إنترنت" : "✗ غير محفوظ بعد"}`,
    `محرك التلاوة الصوتي: ${modelStatusText}`,
    `حماية التخزين من الحذف التلقائي: ${persisted ? "✓ مفعّلة" : "✗ غير مفعّلة"}`,
  ];
  if (tilawa.modelInfoSummary) {
    lines.push(`المحرّك النشط الآن: ${tilawa.modelInfoSummary}`);
  }
  const summaryHtml = lines.join("<br />");
  elOfflineStatusBox.innerHTML = summaryHtml;
  elObOfflinePreview.innerHTML = summaryHtml;
}

function setupSwipeNavigation(): void {
  let startX = 0;
  let startY = 0;
  let startTime = 0;
  let isHorizontalSwipe = false;
  let movedDuringTouch = false;
  let lastDragPx = 0;
  let activeDragSlot: NeighborSlot | null = null;

  const hideUnusedNeighbors = (keep: NeighborSlot | null) => {
    if (neighborPrev && neighborPrev !== keep) resetNeighborSlotTransform(neighborPrev);
    if (neighborNext && neighborNext !== keep) resetNeighborSlotTransform(neighborNext);
  };

  elMushafStage.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      flushActiveNeighborSlide();
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      startTime = performance.now();
      isHorizontalSwipe = false;
      movedDuringTouch = false;
      lastDragPx = 0;
      activeDragSlot = null;
      elMushafPage.classList.remove("is-snap-back", "is-slide-settling");
    },
    { passive: true }
  );

  elMushafStage.addEventListener(
    "touchmove",
    (e) => {
      if (!currentPage || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
        movedDuringTouch = true;
      }
      if (!isHorizontalSwipe && Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.25) {
        isHorizontalSwipe = true;
        clearPageTurnGhost();
        elMushafPage.classList.add("is-swiping");
      }
      if (isHorizontalSwipe) {
        const minP = testRange ? testRange.from : 1;
        const maxP = testRange ? testRange.to : 604;
        const isNext = dx > 0;
        const blocked =
          (isNext && currentPage.pageNumber >= maxP) ||
          (!isNext && currentPage.pageNumber <= minP);
        const stageW = elMushafStage.clientWidth || window.innerWidth || 360;

        if (blocked) {
          hideUnusedNeighbors(null);
          activeDragSlot = null;
          lastDragPx = Math.max(-44, Math.min(44, dx * 0.2));
          elMushafPage.style.transform = `translate3d(${lastDragPx.toFixed(1)}px, 0, 0)`;
          return;
        }

        const targetPage = currentPage.pageNumber + (isNext ? 1 : -1);
        const slot = getReadyNeighbor(isNext ? "next" : "prev", targetPage);
        if (slot) {
          // Live 1:1 finger tracking with real pre-rendered neighbor page
          lastDragPx = Math.max(-stageW, Math.min(stageW, dx));
          if (activeDragSlot !== slot) {
            hideUnusedNeighbors(slot);
            activeDragSlot = slot;
            slot.el.classList.remove("is-snap-back", "is-slide-settling");
            slot.el.classList.add("is-active-neighbor", "is-swiping");
          }
          const neighborPx = (isNext ? -stageW : stageW) + lastDragPx;
          elMushafPage.style.transform = `translate3d(${lastDragPx.toFixed(1)}px, 0, 0)`;
          slot.el.style.transform = `translate3d(${neighborPx.toFixed(1)}px, 0, 0)`;
        } else {
          hideUnusedNeighbors(null);
          activeDragSlot = null;
          lastDragPx = Math.max(-140, Math.min(140, dx * 0.72));
          elMushafPage.style.transform = `translate3d(${lastDragPx.toFixed(1)}px, 0, 0)`;
        }
      }
    },
    { passive: true }
  );

  const springBackSwipe = () => {
    if (isHorizontalSwipe) {
      const slot = activeDragSlot;
      elMushafPage.classList.remove("is-swiping");
      elMushafPage.classList.add("is-snap-back");
      elMushafPage.style.transform = "";
      if (slot) {
        slot.el.classList.remove("is-swiping");
        slot.el.classList.add("is-snap-back");
        slot.el.style.transform =
          slot.dir === "next" ? "translate3d(-100%, 0, 0)" : "translate3d(100%, 0, 0)";
      }
      isHorizontalSwipe = false;
      lastDragPx = 0;
      activeDragSlot = null;
      window.setTimeout(() => {
        elMushafPage.classList.remove("is-snap-back");
        if (slot) resetNeighborSlotTransform(slot);
      }, 240);
    }
  };

  elMushafStage.addEventListener("touchcancel", springBackSwipe, { passive: true });

  elMushafStage.addEventListener(
    "touchend",
    (e) => {
      if (isHorizontalSwipe || movedDuringTouch) {
        suppressNextStageClick = true;
        window.setTimeout(() => {
          suppressNextStageClick = false;
        }, 320);
      }
      if (!currentPage || e.changedTouches.length !== 1) {
        springBackSwipe();
        return;
      }
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      const dt = Math.max(16, performance.now() - startTime);
      const vx = dx / dt;
      const stageW = elMushafStage.clientWidth || window.innerWidth || 360;
      const minDist = Math.min(60, stageW * 0.16);
      const isDominantHoriz = isHorizontalSwipe || Math.abs(dx) > Math.abs(dy) * 1.35;
      const passedThreshold = Math.abs(dx) > minDist || (Math.abs(dx) > 22 && Math.abs(vx) > 0.35);
      const willFlipNext = dx > 0 && passedThreshold && isDominantHoriz && currentPage.pageNumber < 604;
      const willFlipPrev = dx < 0 && passedThreshold && isDominantHoriz && currentPage.pageNumber > 1;

      if (willFlipNext || willFlipPrev) {
        const target = currentPage.pageNumber + (willFlipNext ? 1 : -1);
        if (testRange && (target < testRange.from || target > testRange.to)) {
          springBackSwipe();
          showToast("خارج نطاق الاختبار", true);
          return;
        }
        pendingSwipeStartPx = lastDragPx;
        isHorizontalSwipe = false;
        lastDragPx = 0;
        activeDragSlot = null;
        elMushafPage.classList.remove("is-swiping", "is-snap-back");
        void navigateToPage(target);
      } else {
        springBackSwipe();
      }
    },
    { passive: true }
  );
}

function registerServiceWorker(): void {
  if (!("serviceWorker" in navigator)) return;

  const hadController = Boolean(navigator.serviceWorker.controller);
  let swRefreshing = false;

  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || swRefreshing) return;
    swRefreshing = true;
    window.location.reload();
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      .register("./sw.js")
      .then((reg) => {
        void reg.update().catch(() => {});
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "visible") {
            void reg.update().catch(() => {});
          }
        });
      })
      .catch(() => {
        // non-fatal
      });
  });
}

function renderOnboardingStep(step: number): void {
  onboardingStep = Math.max(0, Math.min(elObSteps.length - 1, step));
  elObSteps.forEach((el, idx) => {
    el.classList.toggle("hidden", idx !== onboardingStep);
  });
  elObDots.forEach((dot, idx) => {
    dot.classList.toggle("active", idx === onboardingStep);
  });
  elBtnObPrev.classList.toggle("hidden", onboardingStep === 0);
  elBtnObNext.textContent = onboardingStep === elObSteps.length - 1 ? "ابدأ المراجعة" : "التالي";
  if (onboardingStep === 2) {
    void refreshOfflineStatus();
  }
}

function finishOnboarding(): void {
  settings.onboardingDone = true;
  saveSettings(settings);
  closeModal(elModalOnboarding);
}

function updateInstallUi(): void {
  const ua = navigator.userAgent || "";
  const isIos = /iPad|iPhone|iPod/.test(ua);
  const isStandalone =
    window.matchMedia?.("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;

  if (isStandalone) {
    elSettingInstallApp.classList.add("hidden");
    elBtnInstallApp.classList.add("hidden");
    elIosInstallHint.classList.add("hidden");
    return;
  }

  if (deferredInstallPrompt) {
    elSettingInstallApp.classList.remove("hidden");
    elBtnInstallApp.classList.remove("hidden");
    elIosInstallHint.classList.add("hidden");
    return;
  }

  if (isIos) {
    elSettingInstallApp.classList.remove("hidden");
    elBtnInstallApp.classList.add("hidden");
    elIosInstallHint.classList.remove("hidden");
    return;
  }

  elSettingInstallApp.classList.add("hidden");
  elBtnInstallApp.classList.add("hidden");
  elIosInstallHint.classList.add("hidden");
}

function setupInstallPrompt(): void {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredInstallPrompt = e as BeforeInstallPromptEvent;
    updateInstallUi();
  });

  window.addEventListener("appinstalled", () => {
    deferredInstallPrompt = null;
    updateInstallUi();
    showToast("تم تثبيت التطبيق على جهازك");
  });

  elBtnInstallApp.addEventListener("click", async () => {
    if (!deferredInstallPrompt) return;
    const promptEv = deferredInstallPrompt;
    deferredInstallPrompt = null;
    try {
      await promptEv.prompt();
      const choice = await promptEv.userChoice;
      if (choice.outcome === "accepted") {
        showToast("جاري تثبيت التطبيق...");
      }
    } catch {
      // ignore prompt cancellation errors
    } finally {
      updateInstallUi();
    }
  });

  updateInstallUi();
}

function bindEvents(): void {
  elBtnMic.addEventListener("click", () => {
    void toggleListening();
  });

  elBtnFocusMic.addEventListener("click", () => {
    if (appMode === "listen") {
      void toggleContinuousListen();
    } else {
      void toggleListening();
    }
  });

  // ===== أزرار مشغّل وضع التلاوة وقائمة تبديل الأوضاع في الشريط السفلي =====
  elBtnListenPlay.addEventListener("click", () => {
    closeModeSwitchMenu();
    void toggleContinuousListen();
  });
  elBtnListenPrev.addEventListener("click", () => {
    closeModeSwitchMenu();
    stepListenAyah(-1);
  });
  elBtnListenNext.addEventListener("click", () => {
    closeModeSwitchMenu();
    stepListenAyah(1);
  });
  elBtnModeSwitch.addEventListener("click", (e) => {
    e.stopPropagation();
    const willOpen = !elModeSwitchMenu.classList.contains("is-open");
    setModeSwitchMenuOpen(willOpen);
  });
  elModeReciterPills.forEach((btn) => {
    btn.addEventListener("click", () => {
      const rec = btn.dataset.listenReciter;
      if (!isValidReciter(rec)) return;
      settings.reciter = rec;
      saveSettings(settings);
      syncListenReciterUi();
      document
        .querySelectorAll<HTMLButtonElement>("#ayah-reciter-selector .seg-btn")
        .forEach((b) => b.classList.toggle("active", b.dataset.reciter === rec));
      closeModeSwitchMenu();
      if (appMode === "listen" && listenPlaying) {
        void playListenAyahAt(listenAyahIndex);
      } else {
        showToast(`تم اختيار القارئ: ${RECITER_SHORT_LABELS[rec]}`);
      }
    });
  });
  window.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    if (!elModalOnboarding.classList.contains("hidden")) {
      finishOnboarding();
      return;
    }
    if (elPageScrubber.classList.contains("is-open")) {
      setScrubberOpen(false);
      return;
    }
    if (isFocusMode) {
      setFocusMode(false);
    }
  });

  // ===== ورقة الترحيب لأول تشغيل (٣ خطوات) =====
  $<HTMLButtonElement>("close-onboarding").addEventListener("click", finishOnboarding);
  elBtnObSkip.addEventListener("click", finishOnboarding);
  elModalOnboarding.addEventListener("click", (e) => {
    if (e.target === elModalOnboarding) finishOnboarding();
  });
  elBtnObPrev.addEventListener("click", () => {
    renderOnboardingStep(onboardingStep - 1);
  });
  elBtnObNext.addEventListener("click", () => {
    if (onboardingStep < elObSteps.length - 1) {
      renderOnboardingStep(onboardingStep + 1);
    } else {
      finishOnboarding();
    }
  });
  elBtnObMicTest.addEventListener("click", async () => {
    elBtnObMicTest.disabled = true;
    elObMicStatus.classList.remove("hidden");
    elObMicStatus.textContent = "جاري طلب إذن الميكروفون...";
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("unavailable");
      }
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      stream.getTracks().forEach((t) => t.stop());
      elObMicStatus.textContent = "✓ تم منح إذن الميكروفون بنجاح";
    } catch {
      elObMicStatus.textContent = "لم يُمنح الإذن بعد — يمكنك تفعيله لاحقاً عند الضغط على زر الميكروفون.";
    } finally {
      elBtnObMicTest.disabled = false;
    }
  });
  elBtnObPreload.addEventListener("click", () => {
    elBtnPreloadModel.click();
  });

  elBtnHint.addEventListener("click", () => {
    triggerProgressiveHint();
  });

  elBtnWeakPopoverResolve.addEventListener("click", () => {
    if (!activePopoverWeakKey) return;
    delete progress.weakSpots[activePopoverWeakKey];
    saveProgress(progress);
    closeWeakWordPopover();
    updateWeakBadges();
    renderWordStates();
    showToast("تم تأكيد تثبيت الموضع");
  });

  elBtnWeakSummaryView.addEventListener("click", () => {
    elWeakSummaryBar.classList.add("hidden");
    openIndexOnTab("weakspots");
  });
  elBtnWeakSummaryClose.addEventListener("click", () => {
    elWeakSummaryBar.classList.add("hidden");
  });

  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (elModeSwitchMenu.classList.contains("is-open") && !target?.closest("#mode-switch-menu") && !target?.closest("#btn-mode-switch")) {
      closeModeSwitchMenu();
    }
    if (!elWeakWordPopover.classList.contains("hidden") && !target?.closest("#weak-word-popover") && !target?.closest(".weak-spot-word")) {
      closeWeakWordPopover();
    }
  });

  elBtnToggleMode.addEventListener("click", () => {
    if (testRange || appMode === "listen") return;
    const next: HideMode = settings.hideMode === "none" ? "all" : "none";
    applyHideMode(next, true);
  });



  elBtnReviewed.addEventListener("click", () => {
    if (!currentPage) return;
    const p = currentPage.pageNumber;
    const already = settings.reviewedPages.includes(p);
    recordPageReviewed(p, !already);
    showToast(
      !already
        ? `تم تسجيل صفحة ${toArabicDigits(p)} ضمن المُراجعة`
        : `تمت إزالة صفحة ${toArabicDigits(p)} من المُراجعة`
    );
    updateWeakBadges();
    updateProgressAndBadges();
  });

  // ===== الفهرس والبحث الفوري دون إنترنت =====
  const openIndex = () => {
    updateWeakBadges();
    openModal(elModalIndex);
    renderIndexList();
  };
  $<HTMLButtonElement>("btn-index").addEventListener("click", openIndex);
  $<HTMLButtonElement>("btn-page-meta").addEventListener("click", openIndex);
  $<HTMLButtonElement>("close-index").addEventListener("click", () => {
    closeModal(elModalIndex);
  });
  elModalIndex.addEventListener("click", (e) => {
    if (e.target === elModalIndex) closeModal(elModalIndex);
  });

  elInputQuranSearch.addEventListener("input", () => {
    const val = elInputQuranSearch.value;
    elBtnClearSearch.classList.toggle("hidden", val.length === 0);
    if (searchDebounceTimer !== null) window.clearTimeout(searchDebounceTimer);
    searchDebounceTimer = window.setTimeout(() => {
      renderSearchResults(val);
    }, 90);
  });

  elBtnClearSearch.addEventListener("click", () => {
    elInputQuranSearch.value = "";
    elBtnClearSearch.classList.add("hidden");
    elIndexTabsRow.classList.remove("hidden");
    renderIndexList();
    elInputQuranSearch.focus();
  });

  $<HTMLButtonElement>("btn-page-jump").addEventListener("click", () => {
    const val = Number(elInputPageJump.value);
    if (val >= 1 && val <= 604) {
      closeModal(elModalIndex);
      elInputPageJump.value = "";
      void navigateToPage(val);
    } else {
      showToast("أدخل رقم صفحة بين 1 و 604", true);
    }
  });

  document.querySelectorAll<HTMLButtonElement>(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      currentIndexTab =
        (btn.dataset.tab as "surahs" | "juzs" | "reviewed" | "weakspots") ?? "surahs";
      updateTabIndicator(currentIndexTab);
      elIndexList.classList.remove("tab-fade");
      void elIndexList.offsetWidth;
      elIndexList.classList.add("tab-fade");
      renderIndexList();
    });
  });

  // ===== ورقة خيارات الآية (الضغط المطوّل) =====
  const closeAyahSheet = () => {
    stopAyahAudio();
    closeModal(elModalAyah);
  };
  $<HTMLButtonElement>("close-ayah").addEventListener("click", closeAyahSheet);
  elModalAyah.addEventListener("click", (e) => {
    if (e.target === elModalAyah) closeAyahSheet();
  });

  elBtnAyahPlay.addEventListener("click", () => {
    void toggleAyahAudio();
  });

  document.querySelectorAll<HTMLButtonElement>("#ayah-repeat-selector .filter-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rep = Number(btn.dataset.repeat);
      ayahRepeatTarget = rep === 3 || rep === 5 ? rep : 1;
      document
        .querySelectorAll<HTMLButtonElement>("#ayah-repeat-selector .filter-pill")
        .forEach((b) => b.classList.toggle("active", Number(b.dataset.repeat) === ayahRepeatTarget));
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#ayah-reciter-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const rec = btn.dataset.reciter;
      if (!isValidReciter(rec)) return;
      settings.reciter = rec;
      saveSettings(settings);
      document
        .querySelectorAll<HTMLButtonElement>("#ayah-reciter-selector .seg-btn")
        .forEach((b) => b.classList.toggle("active", b.dataset.reciter === rec));
      if (ayahAudio) {
        stopAyahAudio();
        void toggleAyahAudio();
      }
    });
  });

  elBtnAyahTafsir.addEventListener("click", () => {
    void loadAyahTafsir();
  });

  elBtnAyahToggleReveal.addEventListener("click", () => {
    if (!selectedAyahRef) return;
    const sStr = String(selectedAyahRef.surah);
    const aStr = String(selectedAyahRef.ayah);
    const ayahEls = Array.from(elMushafContent.querySelectorAll<HTMLSpanElement>(".word-token")).filter(
      (el) => el.dataset.surah === sStr && el.dataset.ayah === aStr && el.dataset.key
    );
    const allRevealed =
      ayahEls.length > 0 && ayahEls.every((el) => el.dataset.key && revealedKeys.has(el.dataset.key));

    for (const el of ayahEls) {
      if (!el.dataset.key) continue;
      if (allRevealed) {
        revealedKeys.delete(el.dataset.key);
      } else {
        revealedKeys.add(el.dataset.key);
      }
    }
    renderWordStates();
    updateAyahSheetActionButtons();
  });

  elBtnAyahToggleWeak.addEventListener("click", () => {
    if (!selectedAyahRef) return;
    const key = selectedAyahRef.firstWordKey;
    if (progress.weakSpots[key]) {
      delete progress.weakSpots[key];
      showToast("تمت إزالة الآية من مواضع التثبيت");
    } else {
      const firstWord = selectedAyahRef.text.split(/\s+/)[0] ?? "";
      const now = Date.now();
      progress.weakSpots[key] = {
        wordKey: key,
        surah: selectedAyahRef.surah,
        ayah: selectedAyahRef.ayah,
        word: 1,
        page: selectedAyahRef.page,
        wordText: firstWord,
        surahName: selectedAyahRef.surahNameUi,
        errorClass: "manual_flag",
        count: 1,
        lastAt: now,
        box: 1,
        dueAt: now,
      };
      showToast("تمت إضافة الآية إلى مواضع التثبيت");
    }
    saveProgress(progress);
    updateWeakBadges();
    renderWordStates();
    updateAyahSheetActionButtons();
  });

  elBtnAyahCopy.addEventListener("click", async () => {
    if (!selectedAyahRef) return;
    const formatted = `﴿${selectedAyahRef.text}﴾ [${selectedAyahRef.surahNameUi}: ${toArabicDigits(selectedAyahRef.ayah)}]`;
    try {
      await navigator.clipboard.writeText(formatted);
      showToast("تم نسخ نص الآية");
    } catch {
      showToast("تعذّر النسخ على هذا المتصفح", true);
    }
  });

  // ===== الإعدادات والنسخ الاحتياطي =====
  $<HTMLButtonElement>("btn-settings").addEventListener("click", () => {
    updateWeakBadges();
    openModal(elModalSettings);
    void refreshOfflineStatus();
  });
  $<HTMLButtonElement>("close-settings").addEventListener("click", () => {
    closeModal(elModalSettings);
  });
  elModalSettings.addEventListener("click", (e) => {
    if (e.target === elModalSettings) closeModal(elModalSettings);
  });

  elBtnExportBackup.addEventListener("click", () => {
    exportBackupJson();
  });
  elBtnImportBackup.addEventListener("click", () => {
    elInputImportBackup.value = "";
    elInputImportBackup.click();
  });
  elInputImportBackup.addEventListener("change", () => {
    const file = elInputImportBackup.files?.[0];
    if (file) void importBackupJson(file);
  });

  document.querySelectorAll<HTMLButtonElement>("#layout-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () =>
      applyLayout(btn.dataset.layoutVal === "large" ? "large" : "mushaf")
    );
  });
  applyLayout(settings.layout);

  // ===== وضع الاختبار الذكي =====
  const elTestFrom = $<HTMLInputElement>("test-from");
  const elTestTo = $<HTMLInputElement>("test-to");
  const elTestInfo = $<HTMLDivElement>("test-info");
  const elTestStop = $<HTMLButtonElement>("btn-test-stop");

  document.querySelectorAll<HTMLButtonElement>("#test-spots-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.spots);
      selectedTestSpotsCount = val === 3 || val === 5 || val === 7 || val === 10 ? val : 5;
      document.querySelectorAll<HTMLButtonElement>("#test-spots-selector .seg-btn").forEach((b) => {
        b.classList.toggle("active", Number(b.dataset.spots) === selectedTestSpotsCount);
      });
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#test-ayahs-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.ayahs);
      selectedTestAyahsAfter = val === 5 || val === 7 || val === 10 ? val : 5;
      document.querySelectorAll<HTMLButtonElement>("#test-ayahs-selector .seg-btn").forEach((b) => {
        b.classList.toggle("active", Number(b.dataset.ayahs) === selectedTestAyahsAfter);
      });
    });
  });

  const pagesWhere = (pred: (d: MushafPageData) => boolean): [number, number] | null => {
    if (!repo) return null;
    let lo = 0;
    let hi = 0;
    repo.pages.forEach((d, n) => {
      if (pred(d)) {
        lo = lo ? Math.min(lo, n) : n;
        hi = Math.max(hi, n);
      }
    });
    return lo ? [lo, hi] : null;
  };
  const fillRange = (r: [number, number] | null) => {
    if (!r) return;
    elTestFrom.value = String(r[0]);
    elTestTo.value = String(r[1]);
  };
  const closeTest = () => closeModal(elModalTest);

  const elBtnFillSurah = $<HTMLButtonElement>("test-fill-surah");
  let pageSurahPickIdx = 0;

  const getPrimarySurahOnCurrentPage = (): { number: number; name: string } | null => {
    if (!currentPage || currentPage.surahs.length === 0) return null;
    if (currentPage.surahs.length === 1) return currentPage.surahs[0];
    // On shared pages (end of surah A + start of surah B), prefer the newly starting surah
    const startingAyah = currentPage.ayahs.find((a) => a.showSurahHeader);
    if (startingAyah) {
      const found = currentPage.surahs.find((s) => s.number === startingAyah.surah);
      if (found) return found;
    }
    return currentPage.surahs[currentPage.surahs.length - 1];
  };

  const applySurahChoice = (s: { number: number; name: string } | null) => {
    if (!s) return;
    selectedTestSurahFilter = s.number;
    fillRange(pagesWhere((d) => d.surahs.some((x) => x.number === s.number)));
    elBtnFillSurah.textContent = cleanSurahNameUi(s.name);
  };

  elTestFrom.addEventListener("input", () => {
    selectedTestSurahFilter = null;
  });
  elTestTo.addEventListener("input", () => {
    selectedTestSurahFilter = null;
  });

  const openTestModal = () => {
    if (smartTest) {
      elTestFrom.value = String(smartTest.from);
      elTestTo.value = String(smartTest.to);
    } else {
      const primary = getPrimarySurahOnCurrentPage();
      if (primary && currentPage) {
        pageSurahPickIdx = Math.max(0, currentPage.surahs.findIndex((s) => s.number === primary.number));
        applySurahChoice(primary);
      } else {
        selectedTestSurahFilter = null;
        const juzRange = currentPage ? pagesWhere((d) => d.juz === currentPage!.juz) : null;
        fillRange(juzRange ?? [currentPage?.pageNumber ?? 1, Math.min(604, (currentPage?.pageNumber ?? 1) + 4)]);
      }
    }
    elTestInfo.textContent = smartTest
      ? `الاختبار الذكي قيد التنفيذ (${toArabicDigits(smartTest.spots.length)} مواضع · ${toArabicDigits(smartTest.ayahsAfter)} آيات لكل موضع) على الصفحات ${toArabicDigits(smartTest.from)} – ${toArabicDigits(smartTest.to)}`
      : "اختر سورة أو جزءاً أو نطاق صفحات، ثم حدد عدد المواضع والآيات المطلوبة لكل موضع.";
    elTestStop.classList.toggle("hidden", !smartTest);
    openModal(elModalTest);
  };

  elModeMenuItems.forEach((btn) => {
    btn.addEventListener("click", () => {
      const targetMode = btn.dataset.appMode as AppMode | undefined;
      if (!targetMode) return;
      if (targetMode === "listen") {
        if (smartTest) {
          finishActiveTestCallback?.();
        }
        const alreadyListen = appMode === "listen";
        if (!alreadyListen) {
          setAppMode("listen");
        }
        // Keep menu open and smoothly reveal reciter names right below "وضع التلاوة"
        setModeSwitchMenuOpen(true);
        setReciterDrawerOpen(true);
        return;
      }
      setReciterDrawerOpen(false);
      closeModeSwitchMenu();
      if (targetMode === "test") {
        if (appMode === "listen") {
          stopContinuousListen(true);
        }
        openTestModal();
        return;
      }
      if (smartTest) {
        finishActiveTestCallback?.();
      }
      setAppMode(targetMode);
    });
  });

  $<HTMLButtonElement>("close-test").addEventListener("click", closeTest);
  elModalTest.addEventListener("click", (e) => {
    if (e.target === elModalTest) closeTest();
  });

  elBtnFillSurah.addEventListener("click", () => {
    if (!currentPage || currentPage.surahs.length === 0) return;
    if (currentPage.surahs.length > 1 && selectedTestSurahFilter !== null) {
      pageSurahPickIdx = (pageSurahPickIdx + 1) % currentPage.surahs.length;
    } else {
      const primary = getPrimarySurahOnCurrentPage();
      pageSurahPickIdx = primary
        ? Math.max(0, currentPage.surahs.findIndex((s) => s.number === primary.number))
        : 0;
    }
    applySurahChoice(currentPage.surahs[pageSurahPickIdx]);
  });
  $<HTMLButtonElement>("test-fill-juz").addEventListener("click", () => {
    selectedTestSurahFilter = null;
    elBtnFillSurah.textContent = "السورة الحالية";
    const juz = currentPage?.juz;
    fillRange(pagesWhere((d) => d.juz === juz));
  });

  const endActiveTest = () => {
    const finishedSession = activeSession;
    const finishedTest = smartTest;
    if (finishedTest) {
      for (const sp of finishedTest.spots) {
        if (sp.status === "current" || sp.status === "pending") {
          sp.status = "failed";
        }
      }
    }
    testRange = null;
    smartTest = null;
    activeSession = null;
    updateTestChrome();
    closeTest();
    if (tilawa.isListening) {
      void stopListening(true);
    }
    if (currentPage) void navigateToPage(currentPage.pageNumber);
    if (finishedSession) {
      showSessionSummary(finishedSession, "تقرير الاختبار الذكي", finishedTest);
    }
  };
  finishActiveTestCallback = endActiveTest;

  $<HTMLButtonElement>("btn-test-start").addEventListener("click", () => {
    let from = Number(elTestFrom.value);
    let to = Number(elTestTo.value);
    if (!(from >= 1 && from <= 604 && to >= 1 && to <= 604)) {
      showToast("أدخل أرقام صفحات بين ١ و ٦٠٤", true);
      return;
    }
    if (from > to) [from, to] = [to, from];

    const spots = buildSmartTestSpots(from, to, selectedTestSpotsCount, selectedTestAyahsAfter, selectedTestSurahFilter);
    if (spots.length === 0) {
      showToast("لم يُعثر على آيات كافية في هذا النطاق", true);
      return;
    }

    testRange = { from, to: Math.min(604, to + 3), mode: "random" };
    smartTest = {
      from,
      to,
      spotsCount: spots.length,
      ayahsAfter: selectedTestAyahsAfter,
      spots,
      currentIndex: 0,
      advancing: false,
    };
    activeSession = {
      startedAt: Date.now(),
      pagesTouched: new Set<number>(),
      wordsReached: new Set<string>(),
      mistakes: [],
      sessionWeakAdded: new Map(),
      weakPromoted: new Set<string>(),
      isTest: true,
    };

    if (appMode === "listen") {
      stopContinuousListen(true);
      closeModeSwitchMenu();
      if (savedHideModeBeforeListen !== null) {
        savedHideModeBeforeListen = null;
      }
    }
    appMode = "test";
    closeTest();
    presentSmartTestSpot(0);
  });

  elBtnTestSkipSpot.addEventListener("click", () => {
    if (!smartTest || smartTest.advancing) return;
    if (smartTest.currentIndex >= smartTest.spots.length - 1) {
      endActiveTest();
      return;
    }
    completeCurrentSmartSpot(false, `تم تخطّي الموضع ${toArabicDigits(smartTest.currentIndex + 1)}`);
  });

  elTestStop.addEventListener("click", endActiveTest);
  elBtnDockEndTest.addEventListener("click", endActiveTest);

  // ===== بطاقة ملخص الجلسة =====
  const closeSummary = () => closeModal(elModalSummary);
  $<HTMLButtonElement>("close-summary").addEventListener("click", closeSummary);
  $<HTMLButtonElement>("btn-summary-close").addEventListener("click", closeSummary);
  elModalSummary.addEventListener("click", (e) => {
    if (e.target === elModalSummary) closeSummary();
  });
  elBtnSummaryReviewWeak.addEventListener("click", () => {
    closeSummary();
    const targets: WeakSpotRecord[] = [];
    for (const k of pendingSummaryWeakKeys) {
      const rec = progress.weakSpots[k];
      if (rec) targets.push(rec);
    }
    if (targets.length > 0) {
      startWeakSpotDrill(targets);
    } else {
      openIndexOnTab("weakspots");
    }
  });

  elBtnDrillPrev.addEventListener("click", () => {
    if (weakDrillIndex > 0) {
      weakDrillIndex -= 1;
      renderWeakDrillStep();
    }
  });
  elBtnDrillNext.addEventListener("click", () => {
    if (weakDrillIndex < weakDrillQueue.length - 1) {
      weakDrillIndex += 1;
      renderWeakDrillStep();
    } else {
      stopWeakSpotDrill();
      showToast("أتممت جلسة التثبيت");
    }
  });
  elBtnDrillClose.addEventListener("click", () => {
    stopWeakSpotDrill();
  });

  elBtnSummaryMarkReviewed.addEventListener("click", () => {
    if (pendingSummaryPages.length === 0) return;
    for (const p of pendingSummaryPages) {
      recordPageReviewed(p, true);
    }
    updateWeakBadges();
    updateProgressAndBadges();
    closeSummary();
    showToast(`تم تسجيل ${toArabicDigits(pendingSummaryPages.length)} صفحة ضمن المُراجعة`);
  });

  document.querySelectorAll<HTMLButtonElement>("#theme-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.themeVal as ThemeMode | undefined;
      if (val) applyTheme(val);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#hide-mode-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (testRange) return;
      const val = btn.dataset.hideVal as HideMode | undefined;
      if (val) applyHideMode(val, true);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#hide-style-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.hideStyle as HideStyle | undefined;
      if (val) applyHideStyle(val);
    });
  });

  elFontSizeRange.addEventListener("input", () => {
    applyFontSize(Number(elFontSizeRange.value));
    requestAnimationFrame(() => fitMushafToScreen());
  });

  elToggleDarkLowContrast.checked = settings.darkLowContrast;
  elToggleDarkLowContrast.addEventListener("change", () => {
    applyDarkLowContrast(elToggleDarkLowContrast.checked);
    showToast(
      settings.darkLowContrast
        ? "تم تفعيل وضع تقليل التباين لراحة العين"
        : "تمت العودة للتباين العادي"
    );
  });

  elToggleMistakes.checked = settings.showMistakes;
  elToggleMistakes.addEventListener("change", () => {
    settings.showMistakes = elToggleMistakes.checked;
    saveSettings(settings);
    renderWordStates();
  });

  elToggleMistakeSound.checked = settings.mistakeSoundEnabled;
  elToggleMistakeSound.addEventListener("change", () => {
    settings.mistakeSoundEnabled = elToggleMistakeSound.checked;
    saveSettings(settings);
    if (settings.mistakeSoundEnabled) playMistakeAlert();
  });

  applyModelTierUi(settings.modelTier);
  document.querySelectorAll<HTMLButtonElement>("#model-tier-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const nextTier: ModelTier = btn.dataset.tierVal === "full" ? "full" : "auto";
      settings.modelTier = nextTier;
      saveSettings(settings);
      applyModelTierUi(nextTier);
      elBtnPreloadModel.disabled = true;
      try {
        await tilawa.resetModel();
        await tilawa.ensureLoaded((p) => {
          const stageLabel =
            p.stage === "warmup"
              ? "جاري تهيئة النموذج للاستماع..."
              : p.stage === "reference"
                ? "جاري تجهيز المرجع القرآني..."
                : nextTier === "full"
                  ? p.fromCache
                    ? "جاري تحميل النموذج عالي الدقة (Full) من الذاكرة..."
                    : "جاري تحميل النموذج عالي الدقة (Full ~68 MB)..."
                  : p.fromCache
                    ? "جاري تحميل النموذج المتوازن من الذاكرة..."
                    : "جاري تحميل النموذج المتوازن...";
          setDownloadProgress(true, stageLabel, p.fraction);
        }, nextTier);
        setDownloadProgress(false);
        await refreshOfflineStatus();
        showToast(
          nextTier === "full"
            ? "تم تحميل وتفعيل النموذج عالي الدقة (Full) بنجاح!"
            : "تم تفعيل النموذج المتوازن (Auto)"
        );
      } catch (err) {
        setDownloadProgress(false);
        showToast(formatTilawaError(err), true);
      } finally {
        elBtnPreloadModel.disabled = false;
      }
    });
  });

  elToggleVad.checked = settings.vadEnabled;
  elToggleVad.addEventListener("change", () => {
    settings.vadEnabled = elToggleVad.checked;
    saveSettings(settings);
    showToast(
      settings.vadEnabled ? "تم تفعيل عزل الضوضاء والصمت (VAD)" : "تم إيقاف عزل الضوضاء"
    );
    if (tilawa.isListening) {
      void startListeningSession();
    }
  });

  elToggleLockPage.checked = settings.lockToCurrentPage;
  elToggleLockPage.addEventListener("change", () => {
    settings.lockToCurrentPage = elToggleLockPage.checked;
    saveSettings(settings);
    showToast(
      settings.lockToCurrentPage
        ? "سيُقفل التتبع على الصفحة الحالية عند بدء التلاوة"
        : "تم تفعيل التتبع التلقائي الحر عبر كامل المصحف"
    );
  });

  elBtnPreloadModel.addEventListener("click", async () => {
    elBtnPreloadModel.disabled = true;
    try {
      await tilawa.ensureLoaded((p) => {
        const label =
          settings.modelTier === "full"
            ? "جاري تحميل وتجهيز النموذج عالي الدقة (Full ~68 MB)..."
            : "جاري تحميل وتجهيز نموذج التلاوة...";
        setDownloadProgress(true, label, p.fraction);
      }, settings.modelTier);
      setDownloadProgress(false);
      showToast(
        settings.modelTier === "full"
          ? "تم تجهيز النموذج عالي الدقة (Full) للعمل دون إنترنت!"
          : "تم تجهيز نموذج التلاوة للعمل دون إنترنت!"
      );
      await refreshOfflineStatus();
    } catch (err) {
      setDownloadProgress(false);
      showToast(formatTilawaError(err), true);
    } finally {
      elBtnPreloadModel.disabled = false;
    }
  });

  // ===== شريط التمرير السريع للصفحات (Quick Page Scrubber) =====
  elFooterPageNum.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!currentPage) return;
    const willOpen = !elPageScrubber.classList.contains("is-open");
    if (willOpen) {
      elScrubberRange.value = String(currentPage.pageNumber);
      updateScrubberPreview(currentPage.pageNumber);
    }
    setScrubberOpen(willOpen);
  });
  elCloseScrubber.addEventListener("click", () => {
    setScrubberOpen(false);
  });
  elScrubberRange.addEventListener("input", () => {
    updateScrubberPreview(Number(elScrubberRange.value));
  });
  elScrubberRange.addEventListener("change", () => {
    const targetPage = Number(elScrubberRange.value);
    setScrubberOpen(false);
    if (targetPage >= 1 && targetPage <= 604 && targetPage !== currentPage?.pageNumber) {
      void navigateToPage(targetPage);
    }
  });
  elScrubberStepPrev.addEventListener("click", () => {
    const next = Math.max(1, Number(elScrubberRange.value) - 1);
    elScrubberRange.value = String(next);
    updateScrubberPreview(next);
    if (next !== currentPage?.pageNumber) {
      void navigateToPage(next);
    }
  });
  elScrubberStepNext.addEventListener("click", () => {
    const next = Math.min(604, Number(elScrubberRange.value) + 1);
    elScrubberRange.value = String(next);
    updateScrubberPreview(next);
    if (next !== currentPage?.pageNumber) {
      void navigateToPage(next);
    }
  });
  elMushafStage.addEventListener("click", (e) => {
    const target = e.target as HTMLElement | null;
    if (elPageScrubber.classList.contains("is-open")) {
      if (target?.closest("#footer-page-num") || target?.closest("#page-scrubber")) return;
      setScrubberOpen(false);
      return;
    }
    if (suppressNextWordClick || suppressNextStageClick) return;
    if (elModeSwitchMenu.classList.contains("is-open")) return;
    if (!elWeakWordPopover.classList.contains("hidden")) return;
    if (target?.closest("#footer-page-num, #page-scrubber, .ayah-number, button, a, input")) return;
    setFocusMode(!isFocusMode);
  });

  setupSheetDragDismiss();
  setupSwipeNavigation();
  const handleViewportChange = () => {
    const w = elMushafContent.clientWidth;
    const h = elMushafContent.clientHeight;
    if (w > 0 && h > 0 && (w !== lastFittedStageW || h !== lastFittedStageH)) {
      clearFontSizeCache();
      fitMushafToScreen();
      invalidateNeighborPages();
    } else {
      fitMushafToScreen();
    }
  };
  window.addEventListener("resize", () => requestAnimationFrame(handleViewportChange));
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      if (suppressResizeFit) return;
      requestAnimationFrame(() => {
        if (!suppressResizeFit) handleViewportChange();
      });
    });
    ro.observe(elMushafStage);
  }
  if (document.fonts?.ready) {
    void document.fonts.ready.then(() => {
      clearFontSizeCache();
      fitMushafToScreen();
      invalidateNeighborPages();
    });
  }
}

// يحمّل خط المصحف المدني (مجمع الملك فهد) إن وُضع في public/fonts — هو الأدق في مواضع علامات الوقف والحروف الصغيرة.
// إن لم يوجد الملف يبقى التطبيق على خط Amiri Quran دون أي خطأ.
// معطّل افتراضياً: بعض نسخ الخط لا تدعم كل علامات النص (مثل علامة الألف الساكنة) فتظهر كنقاط ◉.
// فعّله فقط إذا جرّبت ملف خط وتأكدت أنه يعرض النص كاملاً: غيّر القيمة إلى true.
const ENABLE_HAFS_FONT = false;

async function loadAuthenticMushafFont(): Promise<void> {
  if (!ENABLE_HAFS_FONT || typeof FontFace === "undefined") return;
  const candidates = ["./fonts/UthmanicHafs.woff2", "./fonts/UthmanicHafs.ttf", "./fonts/UthmanicHafs.otf"];
  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: "force-cache" });
      const type = res.headers.get("content-type") ?? "";
      if (!res.ok || type.includes("text/html")) continue; // 404 أو صفحة بديلة وليست خطاً
      const buf = await res.arrayBuffer();
      const face = new FontFace("MushafHafs", buf, { display: "swap" });
      await face.load();
      document.fonts.add(face);
      document.documentElement.classList.add("hafs-font");
      return;
    } catch {
      // جرّب الصيغة التالية
    }
  }
}

async function init(): Promise<void> {
  await Promise.race([loadAuthenticMushafFont(), new Promise<void>((r) => window.setTimeout(r, 1500))]);
  applyTheme(settings.theme);
  applyDarkLowContrast(settings.darkLowContrast);
  applyFontSize(settings.fontSize);
  applyHideMode(settings.hideMode, false);
  updateWeakBadges();
  bindEvents();
  updateAppModeUi();
  setupInstallPrompt();
  registerServiceWorker();

  try {
    repo = await loadQuranRepository((label, fraction) => {
      setDownloadProgress(true, label, fraction);
    });
    setDownloadProgress(false);
    renderPage(settings.lastPage);
    setStatus(repo.fromCache ? "جاهز للمراجعة (دون إنترنت)" : "تم حفظ المصحف — جاهز للمراجعة");
    if (!settings.onboardingDone) {
      renderOnboardingStep(0);
      openModal(elModalOnboarding);
    }
  } catch (err) {
    setDownloadProgress(false);
    const msg = err instanceof Error ? err.message : "تعذر تحميل المصحف";
    elMushafContent.innerHTML = `<div class="loading-placeholder">${msg}</div>`;
    showToast(msg, true);
  }
}

void init();
