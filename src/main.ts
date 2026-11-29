import "./styles.css";
import {
  isQuranCached,
  loadQuranRepository,
  toArabicDigits,
  type QuranRepository,
} from "./quranData";
import { TilawaController, translateErrorClass } from "./tilawaEngine";
import type { AppSettings, HideMode, MistakeItem, MushafPageData, ThemeMode } from "./types";

const SETTINGS_KEY = "mushaf-tilawa-settings-v1";

const DEFAULT_SETTINGS: AppSettings = {
  theme: "paper",
  hideMode: "all",
  fontSize: 26,
  showMistakes: true,
  lastPage: 1,
  reviewedPages: [],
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
      fontSize: typeof parsed.fontSize === "number" ? Math.min(38, Math.max(19, parsed.fontSize)) : 26,
      showMistakes: typeof parsed.showMistakes === "boolean" ? parsed.showMistakes : true,
      lastPage:
        typeof parsed.lastPage === "number" && parsed.lastPage >= 1 && parsed.lastPage <= 604
          ? parsed.lastPage
          : 1,
      reviewedPages: Array.isArray(parsed.reviewedPages) ? parsed.reviewedPages : [],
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

// DOM References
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
const elMushafContent = $<HTMLDivElement>("mushaf-content");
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
const elFontSizeRange = $<HTMLInputElement>("font-size-range");
const elFontSizeVal = $<HTMLSpanElement>("font-size-val");
const elToggleMistakes = $<HTMLInputElement>("toggle-mistakes");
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

function showToast(msg: string, isError = false): void {
  elToast.textContent = msg;
  elToast.classList.remove("hidden", "toast-error");
  if (isError) elToast.classList.add("toast-error");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    elToast.classList.add("hidden");
  }, 3600);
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
  elStatusDot.className = `status-dot ${dotClass}`.trim();
}

function applyTheme(theme: ThemeMode): void {
  settings.theme = theme;
  document.documentElement.setAttribute("data-theme", theme);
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
  const total = currentPage.allWords.length;
  const revealed = revealedKeys.size;
  elProgressCounter.textContent = `${toArabicDigits(revealed)} / ${toArabicDigits(total)} كلمة`;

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

function renderPage(pageNum: number): void {
  if (!repo) return;
  const safePage = Math.max(1, Math.min(604, pageNum));
  const data = repo.pages.get(safePage);
  if (!data) return;

  currentPage = data;
  settings.lastPage = safePage;
  saveSettings(settings);

  resetPageRevealState();

  // Header metadata
  const surahNames = data.surahs.map((s) => s.name).join(" · ");
  elMetaSurah.textContent = surahNames || "المصحف الشريف";
  elMetaSub.textContent = `صفحة ${toArabicDigits(safePage)} · الجزء ${toArabicDigits(data.juz)}`;
  elFooterPageNum.textContent = toArabicDigits(safePage);
  elBtnPrevPage.disabled = safePage <= 1;
  elBtnNextPage.disabled = safePage >= 604;

  // Build Mushaf page DOM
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
      const span = document.createElement("span");
      span.className = "word-token";
      span.dataset.key = w.key;
      span.dataset.surah = String(w.surah);
      span.dataset.ayah = String(w.ayah);
      span.textContent = w.trailingMark ? `${w.text} ${w.trailingMark}` : w.text;

      // Tap any hidden word to reveal it manually
      span.addEventListener("click", () => {
        if (!revealedKeys.has(w.key)) {
          revealedKeys.add(w.key);
          activeWordKey = w.key;
          renderWordStates();
        }
      });

      currentParagraph.appendChild(span);
      currentParagraph.appendChild(document.createTextNode(" "));
    }

    const ayahEnd = document.createElement("span");
    ayahEnd.className = "ayah-number";
    ayahEnd.textContent = `﴿${toArabicDigits(ay.ayah)}﴾`;
    currentParagraph.appendChild(ayahEnd);
    currentParagraph.appendChild(document.createTextNode(" "));
  }

  elMushafContent.innerHTML = "";
  elMushafContent.appendChild(frag);
  elMushafStage.scrollTop = 0;

  renderWordStates();
}

function revealUpToWord(surah: number, ayah: number, wordIndex: number): void {
  if (!currentPage) return;
  const targetKey = `${surah}:${ayah}:${wordIndex}`;
  const targetIdx = currentPage.allWords.findIndex((w) => w.key === targetKey);
  if (targetIdx === -1) return;

  for (let i = 0; i <= targetIdx; i++) {
    revealedKeys.add(currentPage.allWords[i].key);
  }
  activeWordKey = targetKey;
  renderWordStates();

  const activeEl = elMushafContent.querySelector<HTMLElement>(`.word-token[data-key="${targetKey}"]`);
  activeEl?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function revealNextWord(): void {
  if (!currentPage) return;
  const nextHidden = currentPage.allWords.find((w) => !revealedKeys.has(w.key));
  if (!nextHidden) {
    showToast("تم إظهار جميع كلمات هذه الصفحة");
    return;
  }
  revealedKeys.add(nextHidden.key);
  activeWordKey = nextHidden.key;
  renderWordStates();

  const el = elMushafContent.querySelector<HTMLElement>(`.word-token[data-key="${nextHidden.key}"]`);
  el?.scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function revealCurrentAyah(): void {
  if (!currentPage) return;
  const nextHidden = currentPage.allWords.find((w) => !revealedKeys.has(w.key));
  if (!nextHidden) {
    showToast("جميع آيات الصفحة ظاهرة بالفعل");
    return;
  }
  let lastKey = nextHidden.key;
  for (const w of currentPage.allWords) {
    if (w.surah === nextHidden.surah && w.ayah === nextHidden.ayah) {
      revealedKeys.add(w.key);
      lastKey = w.key;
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

async function toggleListening(): Promise<void> {
  if (!currentPage) return;

  if (tilawa.isListening) {
    await stopListening();
    return;
  }

  elBtnMic.classList.add("recording");
  elBtnMic.setAttribute("aria-label", "إيقاف التلاوة");
  setStatus("جاري تجهيز الميكروفون والمحرّك...", "listening");
  await requestWakeLock();

  await tilawa.startForPage(currentPage, {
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
        setStatus("ابدأ التلاوة...", "listening");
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
      mistakesByWordKey.set(mistake.wordKey, mistake);
      if (settings.showMistakes) {
        // Reveal the word so the reciter can see it with their own eyes immediately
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
      // Map dBFS (-60..0) to subtle visual pulse (1.0..1.35)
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
    setStatus("ابدأ التلاوة الآن...", "listening");
    void refreshOfflineStatus();
  }
}

async function navigateToPage(pageNum: number): Promise<void> {
  if (tilawa.isListening) {
    await stopListening();
  }
  renderPage(pageNum);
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
        elModalIndex.classList.add("hidden");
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
        elModalIndex.classList.add("hidden");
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
        elModalIndex.classList.add("hidden");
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

  const lines = [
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

  elMushafStage.addEventListener(
    "touchstart",
    (e) => {
      if (e.touches.length !== 1) return;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    },
    { passive: true }
  );

  elMushafStage.addEventListener(
    "touchend",
    (e) => {
      if (!currentPage || e.changedTouches.length !== 1) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      // Only trigger horizontal swipe if clearly intentional
      if (Math.abs(dx) > 75 && Math.abs(dx) > Math.abs(dy) * 1.8) {
        // In RTL Mushaf: swipe right -> next page; swipe left -> previous page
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
        // Non-fatal in dev or unsupported browsers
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

  // Index modal
  const openIndex = () => {
    elModalIndex.classList.remove("hidden");
    renderIndexList();
  };
  $<HTMLButtonElement>("btn-index").addEventListener("click", openIndex);
  $<HTMLButtonElement>("btn-page-meta").addEventListener("click", openIndex);
  $<HTMLButtonElement>("close-index").addEventListener("click", () => {
    elModalIndex.classList.add("hidden");
  });
  elModalIndex.addEventListener("click", (e) => {
    if (e.target === elModalIndex) elModalIndex.classList.add("hidden");
  });

  $<HTMLButtonElement>("btn-page-jump").addEventListener("click", () => {
    const val = Number(elInputPageJump.value);
    if (val >= 1 && val <= 604) {
      elModalIndex.classList.add("hidden");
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

  // Settings modal
  $<HTMLButtonElement>("btn-settings").addEventListener("click", () => {
    elModalSettings.classList.remove("hidden");
    void refreshOfflineStatus();
  });
  $<HTMLButtonElement>("close-settings").addEventListener("click", () => {
    elModalSettings.classList.add("hidden");
  });
  elModalSettings.addEventListener("click", (e) => {
    if (e.target === elModalSettings) elModalSettings.classList.add("hidden");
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
  });

  elToggleMistakes.checked = settings.showMistakes;
  elToggleMistakes.addEventListener("change", () => {
    settings.showMistakes = elToggleMistakes.checked;
    saveSettings(settings);
    renderWordStates();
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
}

async function init(): Promise<void> {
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
