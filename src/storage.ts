import { type AppSettings, type ProgressStore, type ReciterId, type WeakSpotRecord } from "./types";
import { $ } from "./dom";

export const SETTINGS_KEY = "mushaf-tilawa-settings-v2";
export const PROGRESS_KEY = "mushaf-tilawa-progress-v1";
export const TAFSIR_CACHE_KEY = "mushaf-tilawa-tafsir-v1";

export const MAX_HISTORY_DAYS = 365;
export const MAX_WEAK_SPOTS = 400;
export const MAX_TAFSIR_CACHE = 120;

export const DEFAULT_SETTINGS: AppSettings = {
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

export const DEFAULT_PROGRESS: ProgressStore = {
  weakSpots: {},
  reviewMeta: {},
  dailyGoal: 5,
  dailyHistory: {},
};

export function isValidReciter(val: unknown): val is ReciterId {
  return (
    val === "Husary_64kbps" ||
    val === "Minshawy_Murattal_128kbps" ||
    val === "Alafasy_64kbps"
  );
}

export function loadSettings(): AppSettings {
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

export function saveSettings(s: AppSettings): void {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // ignore storage failures
  }
}

export function getLocalDateKey(date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function pruneProgressStore(store: ProgressStore): void {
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

export function loadProgress(existingReviewed: number[]): ProgressStore {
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

export function saveProgress(store: ProgressStore): void {
  pruneProgressStore(store);
  try {
    localStorage.setItem(PROGRESS_KEY, JSON.stringify(store));
  } catch {
    // ignore storage failures
  }
}

export function loadTafsirCache(): Record<string, string> {
  try {
    const raw = localStorage.getItem(TAFSIR_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, string>;
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function saveTafsirCache(cache: Record<string, string>): void {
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
