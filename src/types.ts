export type ThemeMode = "paper" | "light" | "dark";
export type HideMode = "all" | "first-word" | "none";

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

export interface MushafPageData {
  pageNumber: number;
  juz: number;
  surahs: { number: number; name: string }[];
  ayahs: PageAyah[];
  allWords: WordToken[];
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

export interface AppSettings {
  theme: ThemeMode;
  hideMode: HideMode;
  fontSize: number;
  showMistakes: boolean;
  lastPage: number;
  reviewedPages: number[];
}
