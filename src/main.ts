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
import { TilawaController, translateErrorClass } from "./tilawaEngine";
import type {
  AppSettings,
  HideMode,
  MistakeItem,
  MushafLine,
  MushafPageData,
  ThemeMode,
} from "./types";

const SETTINGS_KEY = "mushaf-tilawa-settings-v2";

const DEFAULT_SETTINGS: AppSettings = {
  theme: "paper",
  hideMode: "all",
  fontSize: 24,
  showMistakes: true,
  lockToCurrentPage: false,
  lastPage: 1,
  reviewedPages: [],
  layout: "mushaf",
};

function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    if (!raw) return { ...DEFAULT_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<AppSettings>;
    return {
      theme: parsed.theme === "dark" || parsed.theme === "light" ? parsed.theme : "paper",
      hideMode:
        parsed.hideMode === "first-word" || parsed.hideMode === "none" ? parsed.hideMode : "all",
      fontSize:
        typeof parsed.fontSize === "number" ? Math.min(36, Math.max(17, parsed.fontSize)) : 24,
      showMistakes: typeof parsed.showMistakes === "boolean" ? parsed.showMistakes : true,
      lockToCurrentPage:
        typeof parsed.lockToCurrentPage === "boolean" ? parsed.lockToCurrentPage : false,
      lastPage:
        typeof parsed.lastPage === "number" && parsed.lastPage >= 1 && parsed.lastPage <= 604
          ? parsed.lastPage
          : 1,
      reviewedPages: Array.isArray(parsed.reviewedPages) ? parsed.reviewedPages : [],
      layout: parsed.layout === "large" ? "large" : "mushaf",
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function saveSettings(settings: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch {
    // ignore storage failures
  }
}

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

const elMetaSurah = $<HTMLSpanElement>("meta-surah");
const elMetaSub = $<HTMLSpanElement>("meta-sub");
const elStatusDot = $<HTMLSpanElement>("status-dot");
const elStatusText = $<HTMLSpanElement>("status-text");
const elProgressCounter = $<HTMLSpanElement>("progress-counter");
const elMistakeBadge = $<HTMLSpanElement>("mistake-badge");
const elDownloadBanner = $<HTMLDivElement>("download-banner");
const elDownloadLabel = $<HTMLSpanElement>("download-label");
const elDownloadPct = $<HTMLSpanElement>("download-pct");
const elDownloadFill = $<HTMLDivElement>("download-fill");
const elToast = $<HTMLDivElement>("toast");
const elMushafStage = $<HTMLElement>("mushaf-stage");
const elPageFrame = document.querySelector<HTMLDivElement>(".mushaf-page-frame")!;
const elMushafContent = $<HTMLDivElement>("mushaf-content");

const elAppShell = $<HTMLDivElement>("app");
const modalCloseTimers = new WeakMap<HTMLElement, number>();
function openModal(modal: HTMLElement): void {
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
  }, 300);
  modalCloseTimers.set(modal, t);
}

function animatePageTurn(direction: "next" | "prev" | "fade"): void {
  elPageFrame.classList.remove("anim-next", "anim-prev", "anim-fade");
  // Force reflow so the animation replays cleanly even on rapid page flips
  void elPageFrame.offsetWidth;
  elPageFrame.classList.add(
    direction === "next" ? "anim-next" : direction === "prev" ? "anim-prev" : "anim-fade"
  );
}
const elFooterPageNum = $<HTMLSpanElement>("footer-page-num");
const elBtnPrevPage = $<HTMLButtonElement>("btn-prev-page");
const elBtnNextPage = $<HTMLButtonElement>("btn-next-page");
const elBtnReviewed = $<HTMLButtonElement>("btn-reviewed");

const elBtnRevealWord = $<HTMLButtonElement>("btn-reveal-word");
const elBtnRevealAyah = $<HTMLButtonElement>("btn-reveal-ayah");
const elBtnMic = $<HTMLButtonElement>("btn-mic");
const elMicRing = $<HTMLSpanElement>("mic-ring");
const elBtnToggleMode = $<HTMLButtonElement>("btn-toggle-mode");
const elModeLabel = $<HTMLSpanElement>("mode-label");
const elBtnResetPage = $<HTMLButtonElement>("btn-reset-page");

const elModalIndex = $<HTMLDivElement>("modal-index");
const elIndexList = $<HTMLDivElement>("index-list");
const elInputPageJump = $<HTMLInputElement>("input-page-jump");

const elModalSettings = $<HTMLDivElement>("modal-settings");
const elModalTest = $<HTMLDivElement>("modal-test");
const elBtnTest = $<HTMLButtonElement>("btn-test");
let testRange: { from: number; to: number } | null = null;
const testMistakes = new Set<string>();
const elFontSizeRange = $<HTMLInputElement>("font-size-range");
const elFontSizeVal = $<HTMLSpanElement>("font-size-val");
const elToggleMistakes = $<HTMLInputElement>("toggle-mistakes");
const elToggleLockPage = $<HTMLInputElement>("toggle-lock-page");
const elOfflineStatusBox = $<HTMLDivElement>("offline-status-box");
const elBtnPreloadModel = $<HTMLButtonElement>("btn-preload-model");

// App State
const settings: AppSettings = loadSettings();
const tilawa = new TilawaController();
let repo: QuranRepository | null = null;
let currentPage: MushafPageData | null = null;
let revealedKeys = new Set<string>();
let activeWordKey: string | null = null;
let mistakesById = new Map<string, MistakeItem>();
let mistakesByWordKey = new Map<string, MistakeItem>();
let currentIndexTab: "surahs" | "juzs" | "reviewed" = "surahs";
let toastTimer: number | null = null;
let wakeLock: WakeLockSentinel | null = null;
let renderVersion = 0;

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

function setStatus(text: string, dotClass: "" | "listening" | "locked" | "warn" = ""): void {
  elStatusText.textContent = text;
  elStatusDot.title = text;
  elStatusDot.className = `status-dot ${dotClass}`.trim();
}

function applyTheme(theme: ThemeMode): void {
  settings.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
  const themeColors: Record<ThemeMode, string> = {
    paper: "#fbf7ed",
    light: "#ffffff",
    dark: "#141a1e",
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
  elFontSizeRange.value = String(size);
  elFontSizeVal.textContent = String(size);
  saveSettings(settings);
}

function applyHideMode(mode: HideMode, resetCurrentPage = true): void {
  settings.hideMode = mode;
  document.querySelectorAll<HTMLButtonElement>("#hide-mode-selector .seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.hideVal === mode);
  });

  const labelMap: Record<HideMode, string> = {
    all: "مخفي",
    "first-word": "أول كلمة",
    none: "ظاهر",
  };
  elModeLabel.textContent = labelMap[mode];
  saveSettings(settings);

  if (resetCurrentPage && currentPage) {
    resetPageRevealState();
    renderWordStates();
  }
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
  } else if (settings.hideMode === "first-word") {
    for (const ay of currentPage.ayahs) {
      if (ay.words[0]) {
        revealedKeys.add(ay.words[0].key);
      }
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
  const pill = document.getElementById("dock-progress-pill");
  if (pill) pill.textContent = `${toArabicDigits(pct)}٪ · ${toArabicDigits(revealed)}/${toArabicDigits(total)}`;

  const mistakeCount = mistakesById.size;
  if (mistakeCount > 0 && settings.showMistakes) {
    elMistakeBadge.textContent = `${toArabicDigits(mistakeCount)} ملاحظة`;
    elMistakeBadge.classList.remove("hidden");
  } else {
    elMistakeBadge.classList.add("hidden");
  }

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

    el.classList.toggle("revealed", isRevealed);
    el.classList.toggle("hidden-word", !isRevealed);
    el.classList.toggle("active-word", key === activeWordKey);
    el.classList.toggle("mistake-word", Boolean(mistake));

    if (mistake) {
      el.title = translateErrorClass(mistake.errorClass);
    } else {
      el.removeAttribute("title");
    }
  });
  updateProgressAndBadges();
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
  const displayRaw = trailingMark ? `${text} ${trailingMark}` : text;
  // Fix KFGQPC UthmanicHafs.ttf v1 glyph mappings where U+06DF, U+06EB, U+06E3 are 13-contour dotted circles (class 1)
  span.textContent = displayRaw
    .replace(/\u06DF/g, "\u06E0")
    .replace(/\u06EB/g, "\u06EC")
    .replace(/\u06E3/g, "\u06DC");

  span.addEventListener("click", () => {
    if (!revealedKeys.has(key)) {
      revealedKeys.add(key);
      activeWordKey = key;
      renderWordStates();
    }
  });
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
  if (currentPage) fitMushafToScreen();
}

function fitMushafToScreen(): void {
  const large = settings.layout === "large";
  elMushafContent.classList.toggle("large-mode", large);
  if (large) {
    elMushafContent.classList.remove("scrollable-fallback");
    document.documentElement.style.setProperty("--mushaf-font-size", `${settings.fontSize}px`);
    return;
  }
  const grid = elMushafContent.querySelector<HTMLElement>(".mushaf-lines-grid");
  if (!grid) {
    elMushafContent.classList.add("scrollable-fallback");
    return;
  }
  elMushafContent.classList.remove("scrollable-fallback");

  const containerW = elMushafContent.clientWidth;
  const containerH = elMushafContent.clientHeight;
  if (containerW <= 0 || containerH <= 0) return;

  const lines = Array.from(grid.querySelectorAll<HTMLElement>(".mushaf-line"));
  if (lines.length === 0) return;

  // Temporarily release flex-grow so grid.scrollHeight measures true natural content height
  // (previously flex:1 stretched grid to containerH, making scrollHeight <= containerH - 1 always false!)
  const prevFlex = grid.style.flex;
  grid.style.flex = "0 0 auto";

  let lo = 12;
  let hi = 38;
  let best = lo;

  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) / 2;
    document.documentElement.style.setProperty("--mushaf-font-size", `${mid.toFixed(2)}px`);

    let fitsWidth = true;
    for (const line of lines) {
      if (line.scrollWidth > containerW + 1) {
        fitsWidth = false;
        break;
      }
    }
    const fitsHeight = grid.scrollHeight <= containerH + 1;

    if (fitsWidth && fitsHeight) {
      best = mid;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  grid.style.flex = prevFlex;
  const finalSize = Math.max(12, best - 0.2);
  document.documentElement.style.setProperty("--mushaf-font-size", `${finalSize.toFixed(2)}px`);
}

function renderPage(pageNum: number, preserveRevealState = false): void {
  if (!repo) return;
  const safePage = Math.max(1, Math.min(604, pageNum));
  const data = repo.pages.get(safePage);
  if (!data) return;

  const prevPageNum = currentPage?.pageNumber ?? null;
  const myVersion = ++renderVersion;
  currentPage = data;
  if (prevPageNum !== null && prevPageNum !== safePage) {
    const dir =
      Math.abs(safePage - prevPageNum) === 1
        ? safePage > prevPageNum
          ? "next"
          : "prev"
        : "fade";
    animatePageTurn(dir);
  }
  settings.lastPage = safePage;
  saveSettings(settings);

  if (!preserveRevealState) {
    resetPageRevealState();
  }

  const shortName = (n: string) => (data.surahs.length > 1 ? n.replace(/^سُورَةُ\s+/, "") : n);
  const surahNames = data.surahs.map((s) => shortName(s.name)).join(" · ");
  elMetaSurah.textContent = surahNames || "المصحف الشريف";
  elMetaSub.textContent = `صفحة ${toArabicDigits(safePage)} | جزء ${toArabicDigits(data.juz)}`;
  elFooterPageNum.textContent = toArabicDigits(safePage);
  elBtnPrevPage.disabled = safePage <= (testRange?.from ?? 1);
  elBtnNextPage.disabled = safePage >= (testRange?.to ?? 604);

  elMushafContent.innerHTML = "";
  if (data.lines && data.lines.length > 0) {
    elMushafContent.appendChild(renderLinesDom(data.lines, safePage));
    requestAnimationFrame(() => fitMushafToScreen());
  } else {
    elMushafContent.appendChild(renderFallbackFlowDom(data));
  }
  elMushafStage.scrollTop = 0;
  renderWordStates();

  // Load & cache authentic 15-line Madinah Mushaf layout asynchronously if not yet cached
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

  // Prefetch next page's 15-line layout quietly so page turns are instant
  if (safePage < 604 && repo) {
    const nextData = repo.pages.get(safePage + 1);
    if (nextData && !nextData.lines) {
      void loadAuthenticPageLines(safePage + 1, repo.surahNames).then((lines) => {
        if (lines) nextData.lines = lines;
      });
    }
  }
}

function revealUpToWord(surah: number, ayah: number, wordIndex: number): void {
  if (!repo || !currentPage) return;

  // Auto-jump to the exact Mushaf page if the reciter starts from another page
  // or continues smoothly past the end of the current page!
  const wordPage = repo.getPageForAyah(surah, ayah);
  if (wordPage && wordPage !== currentPage.pageNumber) {
    if (testRange && (wordPage < testRange.from || wordPage > testRange.to)) return;
    renderPage(wordPage, false);
    showToast(`انتقل تلقائياً إلى صفحة ${toArabicDigits(wordPage)}`);
  }

  const targetKey = `${surah}:${ayah}:${wordIndex}`;
  const orderedKeys = getOrderedWordKeysOnPage();
  const targetIdx = orderedKeys.indexOf(targetKey);

  if (targetIdx !== -1) {
    for (let i = 0; i <= targetIdx; i++) {
      revealedKeys.add(orderedKeys[i]);
    }
    activeWordKey = targetKey;
    renderWordStates();

    const activeEl = elMushafContent.querySelector<HTMLElement>(
      `.word-token[data-key="${targetKey}"]`
    );
    activeEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }
}

function revealNextWord(): void {
  if (!currentPage) return;
  const orderedKeys = getOrderedWordKeysOnPage();
  const nextHidden = orderedKeys.find((k) => !revealedKeys.has(k));
  if (!nextHidden) {
    showToast("تم إظهار جميع كلمات هذه الصفحة");
    return;
  }
  revealedKeys.add(nextHidden);
  activeWordKey = nextHidden;
  renderWordStates();

  const el = elMushafContent.querySelector<HTMLElement>(`.word-token[data-key="${nextHidden}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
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

async function stopListening(): Promise<void> {
  await tilawa.stop();
  await releaseWakeLock();
  elBtnMic.classList.remove("recording");
  elBtnMic.setAttribute("aria-label", "بدء التلاوة");
  elMicRing.style.transform = "scale(1)";
  setStatus("توقّف الاستماع", "");
}

async function startListeningSession(): Promise<void> {
  if (!currentPage) return;

  elBtnMic.classList.add("recording");
  elBtnMic.setAttribute("aria-label", "إيقاف التلاوة");
  setStatus("جاري تجهيز الميكروفون والمحرّك...", "listening");

  // Start Tilawa first so prepareMicrophone() runs synchronously inside the tap gesture
  await tilawa.start(currentPage, settings.lockToCurrentPage, {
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
    onWordReached: (word) => {
      revealUpToWord(word.surah, word.ayah, word.word);
    },
    onMistakeConfirmed: (mistake) => {
      mistakesById.set(mistake.id, mistake);
      if (testRange) testMistakes.add(mistake.id);
      mistakesByWordKey.set(mistake.wordKey, mistake);
      if (settings.showMistakes) {
        revealedKeys.add(mistake.wordKey);
        renderWordStates();
        showToast(`${translateErrorClass(mistake.errorClass)} في الآية ${toArabicDigits(mistake.ayah)}`);
      }
    },
    onMistakeResolved: (id) => {
      const existing = mistakesById.get(id);
      if (existing) {
        mistakesById.delete(id);
        mistakesByWordKey.delete(existing.wordKey);
        renderWordStates();
      }
    },
    onMicLevel: (db) => {
      const norm = Math.max(0, Math.min(1, (db + 55) / 45));
      elMicRing.style.transform = `scale(${(1 + norm * 0.35).toFixed(2)})`;
    },
    onError: (msg) => {
      elBtnMic.classList.remove("recording");
      elMicRing.style.transform = "scale(1)";
      setDownloadProgress(false);
      setStatus("تعذّر التشغيل", "warn");
      showToast(msg, true);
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
  if (testRange && (pageNum < testRange.from || pageNum > testRange.to)) {
    showToast("خارج نطاق الاختبار", true);
    return;
  }
  const wasListening = tilawa.isListening;
  const wasLockedMode = tilawa.mode === "memorization";

  renderPage(pageNum, false);

  // Keep the microphone running smoothly when navigating pages!
  // Only re-bind the session automatically if the user explicitly enabled single-page lock mode.
  if (wasListening && wasLockedMode) {
    await startListeningSession();
  }
}

function renderIndexList(): void {
  if (!repo) return;
  elIndexList.innerHTML = "";

  if (currentIndexTab === "surahs") {
    for (const s of repo.surahs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "index-row";
      btn.innerHTML = `
        <span class="index-num">${toArabicDigits(s.number)}</span>
        <span class="index-main">${s.name}</span>
        <span class="index-side">ص ${toArabicDigits(s.startPage)}</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalIndex);
        void navigateToPage(s.startPage);
      });
      elIndexList.appendChild(btn);
    }
  } else if (currentIndexTab === "juzs") {
    for (const j of repo.juzs) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "index-row";
      btn.innerHTML = `
        <span class="index-num">${toArabicDigits(j.number)}</span>
        <span class="index-main">الجزء ${toArabicDigits(j.number)} (${j.firstSurahName})</span>
        <span class="index-side">ص ${toArabicDigits(j.startPage)}</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalIndex);
        void navigateToPage(j.startPage);
      });
      elIndexList.appendChild(btn);
    }
  } else {
    const reviewed = [...settings.reviewedPages].sort((a, b) => a - b);
    if (reviewed.length === 0) {
      elIndexList.innerHTML =
        '<div class="empty-index">لم تميّز أي صفحة كمُراجعة بعد. اضغط على علامة ✓ في الأعلى لحفظ تقدمك.</div>';
      return;
    }
    for (const p of reviewed) {
      const pageData = repo.pages.get(p);
      const surahLabel = pageData?.surahs.map((s) => s.name).join(" · ") ?? "";
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "index-row";
      btn.innerHTML = `
        <span class="index-num">✓</span>
        <span class="index-main">صفحة ${toArabicDigits(p)} — ${surahLabel}</span>
        <span class="index-side">فتح</span>
      `;
      btn.addEventListener("click", () => {
        closeModal(elModalIndex);
        void navigateToPage(p);
      });
      elIndexList.appendChild(btn);
    }
  }
}

async function refreshOfflineStatus(): Promise<void> {
  const quranSaved = await isQuranCached();
  let modelSaved = tilawa.isModelReady;
  if (!modelSaved && "caches" in window) {
    try {
      const cache = await caches.open("tilawa-models");
      const keys = await cache.keys();
      modelSaved = keys.length > 0;
    } catch {
      modelSaved = false;
    }
  }

  let layoutSaved = false;
  try {
    layoutSaved = !!(await caches.match("./data/layout.json"));
  } catch {
    layoutSaved = false;
  }

  const lines = [
    `توزيع الأسطر وخطوط المصحف: ${layoutSaved ? "✓ محفوظ للعمل دون إنترنت" : "✗ غير محفوظ بعد (افتح التطبيق مرة بإنترنت)"}`,
    `نص المصحف (604 صفحة): ${quranSaved ? "✓ محفوظ للعمل دون إنترنت" : "✗ غير محفوظ بعد"}`,
    `محرك التلاوة الصوتي: ${modelSaved ? "✓ محفوظ للعمل دون إنترنت" : "سيُحمّل تلقائياً عند أول تلاوة"}`,
  ];
  if (tilawa.modelInfoSummary) {
    lines.push(`المحرّك النشط: ${tilawa.modelInfoSummary}`);
  }
  elOfflineStatusBox.innerHTML = lines.join("<br />");
}

function setupSwipeNavigation(): void {
  let startX = 0;
  let startY = 0;
  let isHorizontalSwipe = false;

  elMushafStage.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
      isHorizontalSwipe = false;
    },
    { passive: true }
  );

  elMushafStage.addEventListener(
    "touchmove",
    (e) => {
      if (!currentPage || e.touches.length !== 1) return;
      const dx = e.touches[0].clientX - startX;
      const dy = e.touches[0].clientY - startY;
      if (!isHorizontalSwipe && Math.abs(dx) > 14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        isHorizontalSwipe = true;
        elPageFrame.classList.add("is-swiping");
      }
      if (isHorizontalSwipe) {
        const damped = Math.max(-44, Math.min(44, dx * 0.34));
        const fade = Math.max(0.72, 1 - Math.abs(dx) / 360);
        elPageFrame.style.transform = `translateX(${damped.toFixed(1)}px)`;
        elPageFrame.style.opacity = fade.toFixed(2);
      }
    },
    { passive: true }
  );

  const resetSwipeTransform = () => {
    if (isHorizontalSwipe) {
      elPageFrame.classList.remove("is-swiping");
      elPageFrame.style.transform = "";
      elPageFrame.style.opacity = "";
      isHorizontalSwipe = false;
    }
  };

  elMushafStage.addEventListener("touchcancel", resetSwipeTransform, { passive: true });

  elMushafStage.addEventListener(
    "touchend",
    (e) => {
      resetSwipeTransform();
      if (!currentPage || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      if (Math.abs(dx) > 65 && Math.abs(dx) > Math.abs(dy) * 1.6) {
        if (dx > 0 && currentPage.pageNumber < 604) {
          void navigateToPage(currentPage.pageNumber + 1);
        } else if (dx < 0 && currentPage.pageNumber > 1) {
          void navigateToPage(currentPage.pageNumber - 1);
        }
      }
    },
    { passive: true }
  );
}

function registerServiceWorker(): void {
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        // non-fatal
      });
    });
  }
}

function bindEvents(): void {
  elBtnMic.addEventListener("click", () => {
    void toggleListening();
  });

  elBtnRevealWord.addEventListener("click", () => revealNextWord());
  elBtnRevealAyah.addEventListener("click", () => revealCurrentAyah());

  elBtnResetPage.addEventListener("click", () => {
    resetPageRevealState();
    renderWordStates();
    showToast("تمت إعادة إخفاء الصفحة");
  });

  elBtnToggleMode.addEventListener("click", () => {
    const order: HideMode[] = ["all", "first-word", "none"];
    const next = order[(order.indexOf(settings.hideMode) + 1) % order.length];
    applyHideMode(next, true);
  });

  elBtnPrevPage.addEventListener("click", () => {
    if (currentPage && currentPage.pageNumber > 1) {
      void navigateToPage(currentPage.pageNumber - 1);
    }
  });

  elBtnNextPage.addEventListener("click", () => {
    if (currentPage && currentPage.pageNumber < 604) {
      void navigateToPage(currentPage.pageNumber + 1);
    }
  });

  elBtnReviewed.addEventListener("click", () => {
    if (!currentPage) return;
    const p = currentPage.pageNumber;
    const idx = settings.reviewedPages.indexOf(p);
    if (idx === -1) {
      settings.reviewedPages.push(p);
      showToast(`تم تسجيل صفحة ${toArabicDigits(p)} ضمن الصفحات المُراجعة`);
    } else {
      settings.reviewedPages.splice(idx, 1);
      showToast(`تمت إزالة صفحة ${toArabicDigits(p)} من المُراجعة`);
    }
    saveSettings(settings);
    updateProgressAndBadges();
  });

  const openIndex = () => {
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
      currentIndexTab = (btn.dataset.tab as "surahs" | "juzs" | "reviewed") ?? "surahs";
      renderIndexList();
    });
  });

  $<HTMLButtonElement>("btn-settings").addEventListener("click", () => {
    openModal(elModalSettings);
    void refreshOfflineStatus();
  });
  $<HTMLButtonElement>("close-settings").addEventListener("click", () => {
    closeModal(elModalSettings);
  });
  elModalSettings.addEventListener("click", (e) => {
    if (e.target === elModalSettings) closeModal(elModalSettings);
  });

  // ===== تخطيط الصفحة =====
  document.querySelectorAll<HTMLButtonElement>("#layout-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => applyLayout(btn.dataset.layoutVal === "large" ? "large" : "mushaf"));
  });
  applyLayout(settings.layout);

  // ===== وضع الاختبار =====
  const elTestFrom = $<HTMLInputElement>("test-from");
  const elTestTo = $<HTMLInputElement>("test-to");
  const elTestInfo = $<HTMLDivElement>("test-info");
  const elTestStop = $<HTMLButtonElement>("btn-test-stop");
  let testHide: HideMode = "all";
  const setTestHide = (mode: HideMode) => {
    testHide = mode;
    document.querySelectorAll<HTMLButtonElement>("#test-hide-selector .seg-btn").forEach((b) => {
      b.classList.toggle("active", b.dataset.testHide === mode);
    });
  };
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
  elBtnTest.addEventListener("click", () => {
    const p = currentPage?.pageNumber ?? 1;
    elTestFrom.value = String(testRange?.from ?? p);
    elTestTo.value = String(testRange?.to ?? p);
    elTestInfo.textContent = testRange
      ? `الاختبار يعمل الآن على الصفحات ${toArabicDigits(testRange.from)} – ${toArabicDigits(testRange.to)}`
      : "اختر النطاق ثم ابدأ. خارج وضع الاختبار يبقى التتبع الحر كما هو.";
    elTestStop.classList.toggle("hidden", !testRange);
    openModal(elModalTest);
  });
  $<HTMLButtonElement>("close-test").addEventListener("click", closeTest);
  elModalTest.addEventListener("click", (e) => {
    if (e.target === elModalTest) closeTest();
  });
  document.querySelectorAll<HTMLButtonElement>("#test-hide-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => setTestHide(btn.dataset.testHide === "first-word" ? "first-word" : "all"));
  });
  $<HTMLButtonElement>("test-fill-page").addEventListener("click", () => {
    const p = currentPage?.pageNumber ?? 1;
    fillRange([p, p]);
  });
  $<HTMLButtonElement>("test-fill-surah").addEventListener("click", () => {
    const name = currentPage?.surahs[0]?.name;
    fillRange(pagesWhere((d) => d.surahs.some((s) => s.name === name)));
  });
  $<HTMLButtonElement>("test-fill-juz").addEventListener("click", () => {
    const juz = currentPage?.juz;
    fillRange(pagesWhere((d) => d.juz === juz));
  });
  $<HTMLButtonElement>("btn-test-start").addEventListener("click", () => {
    let from = Number(elTestFrom.value);
    let to = Number(elTestTo.value);
    if (!(from >= 1 && from <= 604 && to >= 1 && to <= 604)) {
      showToast("أدخل أرقام صفحات بين 1 و 604", true);
      return;
    }
    if (from > to) [from, to] = [to, from];
    testRange = { from, to };
    testMistakes.clear();
    applyHideMode(testHide, true);
    elBtnTest.classList.add("test-active");
    closeTest();
    void navigateToPage(from);
    showToast(`بدأ الاختبار: الصفحات ${toArabicDigits(from)} – ${toArabicDigits(to)}`);
  });
  elTestStop.addEventListener("click", () => {
    testRange = null;
    elBtnTest.classList.remove("test-active");
    closeTest();
    showToast(`انتهى الاختبار — ${toArabicDigits(testMistakes.size)} ملاحظة`);
    if (currentPage) void navigateToPage(currentPage.pageNumber);
  });

  document.querySelectorAll<HTMLButtonElement>("#theme-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.themeVal as ThemeMode | undefined;
      if (val) applyTheme(val);
    });
  });

  document.querySelectorAll<HTMLButtonElement>("#hide-mode-selector .seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.hideVal as HideMode | undefined;
      if (val) applyHideMode(val, true);
    });
  });

  elFontSizeRange.addEventListener("input", () => {
    applyFontSize(Number(elFontSizeRange.value));
    requestAnimationFrame(() => fitMushafToScreen());
  });

  elToggleMistakes.checked = settings.showMistakes;
  elToggleMistakes.addEventListener("change", () => {
    settings.showMistakes = elToggleMistakes.checked;
    saveSettings(settings);
    renderWordStates();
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
        setDownloadProgress(true, "جاري تحميل وتجهيز نموذج التلاوة...", p.fraction);
      });
      setDownloadProgress(false);
      showToast("تم تجهيز نموذج التلاوة للعمل دون إنترنت!");
      await refreshOfflineStatus();
    } catch {
      setDownloadProgress(false);
      showToast("تعذّر تحميل النموذج. تأكد من اتصالك بالإنترنت.", true);
    } finally {
      elBtnPreloadModel.disabled = false;
    }
  });

  setupSwipeNavigation();
  window.addEventListener("resize", () => requestAnimationFrame(() => fitMushafToScreen()));
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => requestAnimationFrame(() => fitMushafToScreen()));
    ro.observe(elMushafStage);
  }
  if (document.fonts?.ready) { void document.fonts.ready.then(() => fitMushafToScreen()); }
}

async function loadOptionalMushafFont(): Promise<void> {
  for (const file of ["UthmanicHafs.woff2", "UthmanicHafs.ttf", "UthmanicHafs.otf"]) {
    try {
      const res = await fetch(`./fonts/${file}`);
      if (!res.ok || (res.headers.get("content-type") ?? "").includes("text/html")) continue;
      const face = new FontFace("MushafHafs", await res.arrayBuffer());
      await face.load();
      document.fonts.add(face);
      document.documentElement.classList.add("hafs-font");
      if (currentPage) requestAnimationFrame(() => requestAnimationFrame(() => fitMushafToScreen()));
      return;
    } catch {
      // نجرّب الصيغة التالية
    }
  }
}

async function init(): Promise<void> {
  void loadOptionalMushafFont();
  applyTheme(settings.theme);
  applyFontSize(settings.fontSize);
  applyHideMode(settings.hideMode, false);
  bindEvents();
  registerServiceWorker();

  try {
    repo = await loadQuranRepository((label, fraction) => {
      setDownloadProgress(true, label, fraction);
    });
    setDownloadProgress(false);
    renderPage(settings.lastPage);
    setStatus(repo.fromCache ? "جاهز للمراجعة (دون إنترنت)" : "تم حفظ المصحف — جاهز للمراجعة");
  } catch (err) {
    setDownloadProgress(false);
    const msg = err instanceof Error ? err.message : "تعذر تحميل المصحف";
    elMushafContent.innerHTML = `<div class="loading-placeholder">${msg}</div>`;
    showToast(msg, true);
  }
}

void init();
