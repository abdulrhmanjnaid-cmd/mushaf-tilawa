export type ThemeMode = "paper" | "light" | "dark";
export type HideMode = "all" | "first-word" | "none";
export type HideStyle = "blocks" | "dots" | "first-letter";
export type TestMode = "sequential" | "random";
export type ReciterId = "Husary_64kbps" | "Minshawy_Murattal_128kbps" | "Alafasy_64kbps";
export type ModelTier = "auto" | "full";

export interface WordToken {
  key: string; // `${surah}:${ayah}:${wordIndex}`
  surah: number;
  ayah: number;
  wordIndex: number; // 1-based Uthmani word index matching @tilawa/core
  text: string;
  trailingMark?: string;
}

export interface PageAyah {
  surah: number;
  surahName: string;
  ayah: number;
  juz: number;
  page: number;
  showSurahHeader: boolean;
  showBasmala: boolean;
  words: WordToken[];
}

export interface MushafLineItem {
  kind: "word" | "ayah-end";
  token?: WordToken;
  ayahNumber?: number;
  surah?: number;
}

export interface MushafLine {
  lineNumber: number; // 1..15 in Madinah Mushaf
  surahHeaderBefore?: { surah: number; name: string; showBasmala: boolean };
  items: MushafLineItem[];
}

export interface MushafPageData {
  pageNumber: number;
  juz: number;
  surahs: { number: number; name: string }[];
  ayahs: PageAyah[];
  allWords: WordToken[];
  lines?: MushafLine[]; // Authentic 15-line Madinah Mushaf layout when cached/fetched
}

export interface SurahMeta {
  number: number;
  name: string;
  ayahCount: number;
  startPage: number;
}

export interface JuzMeta {
  number: number;
  startPage: number;
  firstSurahName: string;
}

export interface MistakeItem {
  id: string;
  wordKey: string;
  surah: number;
  ayah: number;
  word: number;
  errorClass: string;
}

export interface WeakSpotRecord {
  wordKey: string;
  surah: number;
  ayah: number;
  word: number;
  page: number;
  wordText: string;
  surahName: string;
  errorClass: string;
  count: number;
  lastAt: number;
  box?: number;
  dueAt?: number;
}

export interface PageReviewMeta {
  count: number;
  lastReviewedAt: number;
}

export interface ProgressStore {
  weakSpots: Record<string, WeakSpotRecord>;
  reviewMeta: Record<string, PageReviewMeta>;
  dailyGoal: number;
  dailyHistory: Record<string, number[]>;
}

export interface AppSettings {
  theme: ThemeMode;
  hideMode: HideMode;
  hideStyle: HideStyle;
  fontSize: number;
  showMistakes: boolean;
  lockToCurrentPage: boolean;
  lastPage: number;
  reviewedPages: number[];
  layout: "mushaf" | "large";
  reciter: ReciterId;
  mistakeSoundEnabled: boolean;
  modelTier: ModelTier;
  vadEnabled: boolean;
  darkLowContrast: boolean;
  onboardingDone: boolean;
}
