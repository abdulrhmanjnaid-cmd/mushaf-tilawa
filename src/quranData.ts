import type {
  JuzMeta,
  MushafLine,
  MushafLineItem,
  MushafPageData,
  PageAyah,
  SurahMeta,
  WordToken,
} from "./types";

const DB_NAME = "mushaf-tilawa-db";
const DB_VERSION = 2;
const STORE_QURAN = "quran";
const STORE_LINES = "mushaf_lines";
const QURAN_KEY = "uthmani-v1";
const ALQURAN_CLOUD_URL = "https://api.alquran.cloud/v1/quran/quran-uthmani";

interface RawAyah {
  number: number;
  text: string;
  numberInSurah: number;
  juz: number;
  page: number;
}

interface RawSurah {
  number: number;
  name: string;
  ayahs: RawAyah[];
}

interface RawQuranResponse {
  code: number;
  data: {
    surahs: RawSurah[];
  };
}

interface QComWord {
  position: number;
  text_uthmani?: string;
  line_number?: number;
  char_type_name: string;
}

interface QComVerse {
  verse_key: string; // e.g. "2:255"
  words: QComWord[];
}

interface QComPageResponse {
  verses?: QComVerse[];
}

export interface QuranRepository {
  pages: Map<number, MushafPageData>;
  surahs: SurahMeta[];
  juzs: JuzMeta[];
  ayahToPage: Map<string, number>; // `${surah}:${ayah}` -> pageNumber
  surahNames: Map<number, string>;
  fromCache: boolean;
  getPageForAyah: (surah: number, ayah: number) => number | undefined;
}

const ARABIC_LETTER_RE = /[\u0621-\u064A\u0671]/;
const BASMALA_PREFIX_RE = /^بِسْمِ\s+ٱللَّهِ\s+ٱلرَّحْمَٰنِ\s+ٱلرَّحِيمِ\s*/u;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_QURAN)) {
        db.createObjectStore(STORE_QURAN);
      }
      if (!db.objectStoreNames.contains(STORE_LINES)) {
        db.createObjectStore(STORE_LINES);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function idbPut<T>(storeName: string, key: IDBValidKey, value: T): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeName, "readwrite");
      const store = tx.objectStore(storeName);
      const req = store.put(value, key);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Non-fatal
  }
}

export async function isQuranCached(): Promise<boolean> {
  const cached = await idbGet<RawSurah[]>(STORE_QURAN, QURAN_KEY);
  return Array.isArray(cached) && cached.length === 114;
}

function tokenizeAyah(surah: number, ayah: number, rawText: string): WordToken[] {
  let cleanText = rawText.trim().replace(/^۞\s*/u, "");

  if (surah !== 1 && surah !== 9 && ayah === 1) {
    cleanText = cleanText.replace(BASMALA_PREFIX_RE, "").trim();
  }

  const rawParts = cleanText.split(/\s+/).filter(Boolean);
  const tokens: WordToken[] = [];

  for (const part of rawParts) {
    if (!ARABIC_LETTER_RE.test(part)) {
      if (tokens.length > 0) {
        const prev = tokens[tokens.length - 1];
        prev.trailingMark = prev.trailingMark ? `${prev.trailingMark} ${part}` : part;
      }
      continue;
    }

    const wordIndex = tokens.length + 1;
    tokens.push({
      key: `${surah}:${ayah}:${wordIndex}`,
      surah,
      ayah,
      wordIndex,
      text: part,
    });
  }

  return tokens;
}

function buildRepository(rawSurahs: RawSurah[], fromCache: boolean): QuranRepository {
  const pageAyahsMap = new Map<number, PageAyah[]>();
  const surahs: SurahMeta[] = [];
  const surahNames = new Map<number, string>();
  const juzMap = new Map<number, JuzMeta>();
  const ayahToPage = new Map<string, number>();

  for (const s of rawSurahs) {
    surahNames.set(s.number, s.name);
    const firstAyah = s.ayahs[0];
    surahs.push({
      number: s.number,
      name: s.name,
      ayahCount: s.ayahs.length,
      startPage: firstAyah ? firstAyah.page : 1,
    });

    for (const a of s.ayahs) {
      ayahToPage.set(`${s.number}:${a.numberInSurah}`, a.page);

      if (!juzMap.has(a.juz)) {
        juzMap.set(a.juz, {
          number: a.juz,
          startPage: a.page,
          firstSurahName: s.name,
        });
      }

      const words = tokenizeAyah(s.number, a.numberInSurah, a.text);
      const pageAyah: PageAyah = {
        surah: s.number,
        surahName: s.name,
        ayah: a.numberInSurah,
        juz: a.juz,
        page: a.page,
        showSurahHeader: a.numberInSurah === 1,
        showBasmala: a.numberInSurah === 1 && s.number !== 1 && s.number !== 9,
        words,
      };

      const list = pageAyahsMap.get(a.page);
      if (list) list.push(pageAyah);
      else pageAyahsMap.set(a.page, [pageAyah]);
    }
  }

  const pages = new Map<number, MushafPageData>();
  for (let p = 1; p <= 604; p++) {
    const ayahs = pageAyahsMap.get(p) ?? [];
    const seenSurahs = new Map<number, string>();
    const allWords: WordToken[] = [];

    for (const ay of ayahs) {
      if (!seenSurahs.has(ay.surah)) seenSurahs.set(ay.surah, ay.surahName);
      for (const w of ay.words) allWords.push(w);
    }

    pages.set(p, {
      pageNumber: p,
      juz: ayahs[0]?.juz ?? 1,
      surahs: Array.from(seenSurahs.entries()).map(([number, name]) => ({ number, name })),
      ayahs,
      allWords,
    });
  }

  const juzs = Array.from(juzMap.values()).sort((a, b) => a.number - b.number);
  return {
    pages,
    surahs,
    juzs,
    ayahToPage,
    surahNames,
    fromCache,
    getPageForAyah: (surah: number, ayah: number) => ayahToPage.get(`${surah}:${ayah}`),
  };
}

async function fetchSurahs(): Promise<RawSurah[]> {
  // 1) النسخة المضمّنة مع التطبيق (تعمل دون إنترنت)
  try {
    const res = await fetch("./data/quran.json");
    if (res.ok) {
      const list = (await res.json()) as RawSurah[];
      if (Array.isArray(list) && list.length === 114) return list;
    }
  } catch {
    // ننتقل للمصدر الاحتياطي
  }
  // 2) احتياطي: الجلب من الإنترنت
  const response = await fetch(ALQURAN_CLOUD_URL);
  if (!response.ok) {
    throw new Error("تعذر تحميل نص المصحف. تأكد من اتصالك بالإنترنت في المرة الأولى.");
  }
  const json = (await response.json()) as RawQuranResponse;
  if (!json?.data?.surahs || json.data.surahs.length !== 114) {
    throw new Error("بيانات المصحف غير مكتملة. حاول إعادة تحميل الصفحة.");
  }
  return json.data.surahs;
}

let bundledLayout: Record<string, MushafLine[]> | null | undefined;
async function loadBundledLayout(): Promise<Record<string, MushafLine[]> | null> {
  if (bundledLayout !== undefined) return bundledLayout;
  try {
    const res = await fetch("./data/layout.json");
    bundledLayout = res.ok ? ((await res.json()) as Record<string, MushafLine[]>) : null;
  } catch {
    bundledLayout = null;
  }
  return bundledLayout;
}

export async function loadQuranRepository(
  onProgress?: (label: string, fraction: number) => void
): Promise<QuranRepository> {
  const cached = await idbGet<RawSurah[]>(STORE_QURAN, QURAN_KEY);
  if (cached && cached.length === 114) {
    onProgress?.("تم تحميل المصحف من الذاكرة المحلية", 1);
    return buildRepository(cached, true);
  }

  onProgress?.("جاري تحميل نص المصحف الشريف (مرة واحدة فقط)...", 0.15);
  const surahs = await fetchSurahs();
  onProgress?.("جاري تجهيز صفحات المصحف الـ 604...", 0.65);
  await idbPut(STORE_QURAN, QURAN_KEY, surahs);
  onProgress?.("تم حفظ المصحف للعمل دون إنترنت", 1);
  return buildRepository(surahs, false);
}

/**
 * Fetches & caches the authentic 15-line Madinah Mushaf line breaks for a page
 * from Quran.com API v4, while preserving exact word keys for @tilawa/core.
 */
export async function loadAuthenticPageLines(
  pageNumber: number,
  surahNames: Map<number, string>
): Promise<MushafLine[] | null> {
  const bundled = await loadBundledLayout();
  const fromBundle = bundled?.[String(pageNumber)];
  if (fromBundle && fromBundle.length > 0) return fromBundle;

  const cached = await idbGet<MushafLine[]>(STORE_LINES, pageNumber);
  if (cached && cached.length > 0) {
    return cached;
  }

  try {
    const url = `https://api.quran.com/api/v4/verses/by_page/${pageNumber}?words=true&word_fields=text_uthmani,line_number&per_page=50`;
    const res = await fetch(url);
    if (!res.ok) return null;
    const data = (await res.json()) as QComPageResponse;
    if (!Array.isArray(data.verses) || data.verses.length === 0) return null;

    const lineMap = new Map<number, MushafLine>();
    const headerAttachedForSurah = new Set<number>();

    const getOrCreateLine = (lineNum: number): MushafLine => {
      let line = lineMap.get(lineNum);
      if (!line) {
        line = { lineNumber: lineNum, items: [] };
        lineMap.set(lineNum, line);
      }
      return line;
    };

    for (const v of data.verses) {
      const [sStr, aStr] = v.verse_key.split(":");
      const surah = Number(sStr);
      const ayah = Number(aStr);
      if (!surah || !ayah || !Array.isArray(v.words)) continue;

      let wordCounter = 0;
      for (const w of v.words) {
        const lineNum = typeof w.line_number === "number" && w.line_number > 0 ? w.line_number : 1;
        const line = getOrCreateLine(lineNum);

        if (ayah === 1 && !headerAttachedForSurah.has(surah)) {
          headerAttachedForSurah.add(surah);
          line.surahHeaderBefore = {
            surah,
            name: surahNames.get(surah) ?? `سورة ${surah}`,
            showBasmala: surah !== 1 && surah !== 9,
          };
        }

        if (w.char_type_name === "end") {
          const item: MushafLineItem = {
            kind: "ayah-end",
            ayahNumber: ayah,
            surah,
          };
          line.items.push(item);
        } else {
          const text = (w.text_uthmani ?? "").trim();
          if (!text) continue;
          if (!ARABIC_LETTER_RE.test(text)) {
            const last = line.items[line.items.length - 1];
            if (last?.kind === "word" && last.token) {
              last.token.trailingMark = last.token.trailingMark
                ? `${last.token.trailingMark} ${text}`
                : text;
            }
            continue;
          }

          wordCounter += 1;
          const token: WordToken = {
            key: `${surah}:${ayah}:${wordCounter}`,
            surah,
            ayah,
            wordIndex: wordCounter,
            text,
          };
          line.items.push({ kind: "word", token });
        }
      }
    }

    const lines = Array.from(lineMap.values()).sort((a, b) => a.lineNumber - b.lineNumber);
    if (lines.length > 0) {
      await idbPut(STORE_LINES, pageNumber, lines);
      return lines;
    }
    return null;
  } catch {
    return null;
  }
}

export function toArabicDigits(num: number): string {
  const digits = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
  return String(num).replace(/\d/g, (d) => digits[Number(d)]);
}
