import type { JuzMeta, MushafPageData, PageAyah, SurahMeta, WordToken } from "./types";

const DB_NAME = "mushaf-tilawa-db";
const DB_VERSION = 1;
const STORE_NAME = "quran";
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

export interface QuranRepository {
  pages: Map<number, MushafPageData>;
  surahs: SurahMeta[];
  juzs: JuzMeta[];
  fromCache: boolean;
}

const ARABIC_LETTER_RE = /[\u0621-\u064A\u0671]/;
// Tanzil Uthmani prefixes Basmala to ayah 1 of surahs other than 1 and 9
const BASMALA_PREFIX_RE = /^بِسْمِ\s+ٱللَّهِ\s+ٱلرَّحْمَٰنِ\s+ٱلرَّحِيمِ\s*/u;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function readCachedSurahs(): Promise<RawSurah[] | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readonly");
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(QURAN_KEY);
      req.onsuccess = () => resolve((req.result as RawSurah[] | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
  } catch {
    return null;
  }
}

async function saveCachedSurahs(surahs: RawSurah[]): Promise<void> {
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, "readwrite");
      const store = tx.objectStore(STORE_NAME);
      const req = store.put(surahs, QURAN_KEY);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch {
    // Non-fatal if storage quota is blocked
  }
}

export async function isQuranCached(): Promise<boolean> {
  const cached = await readCachedSurahs();
  return Array.isArray(cached) && cached.length === 114;
}

function tokenizeAyah(surah: number, ayah: number, rawText: string): WordToken[] {
  let cleanText = rawText.trim();
  // Remove leading rub-el-hizb symbol if detached
  cleanText = cleanText.replace(/^۞\s*/u, "");

  if (surah !== 1 && surah !== 9 && ayah === 1) {
    cleanText = cleanText.replace(BASMALA_PREFIX_RE, "").trim();
  }

  const rawParts = cleanText.split(/\s+/).filter(Boolean);
  const tokens: WordToken[] = [];

  for (const part of rawParts) {
    // Standalone waqf/sajda/hizb marks should not increment Tilawa's word index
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
  const juzMap = new Map<number, JuzMeta>();

  for (const s of rawSurahs) {
    const firstAyah = s.ayahs[0];
    surahs.push({
      number: s.number,
      name: s.name,
      ayahCount: s.ayahs.length,
      startPage: firstAyah ? firstAyah.page : 1,
    });

    for (const a of s.ayahs) {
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
      if (list) {
        list.push(pageAyah);
      } else {
        pageAyahsMap.set(a.page, [pageAyah]);
      }
    }
  }

  const pages = new Map<number, MushafPageData>();
  for (let p = 1; p <= 604; p++) {
    const ayahs = pageAyahsMap.get(p) ?? [];
    const seenSurahs = new Map<number, string>();
    const allWords: WordToken[] = [];

    for (const ay of ayahs) {
      if (!seenSurahs.has(ay.surah)) {
        seenSurahs.set(ay.surah, ay.surahName);
      }
      for (const w of ay.words) {
        allWords.push(w);
      }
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
  return { pages, surahs, juzs, fromCache };
}

export async function loadQuranRepository(
  onProgress?: (label: string, fraction: number) => void
): Promise<QuranRepository> {
  const cached = await readCachedSurahs();
  if (cached && cached.length === 114) {
    onProgress?.("تم تحميل المصحف من الذاكرة المحلية", 1);
    return buildRepository(cached, true);
  }

  onProgress?.("جاري تحميل نص المصحف الشريف (مرة واحدة فقط)...", 0.15);
  const response = await fetch(ALQURAN_CLOUD_URL);
  if (!response.ok) {
    throw new Error("تعذر تحميل نص المصحف. تأكد من اتصالك بالإنترنت في المرة الأولى.");
  }

  onProgress?.("جاري تجهيز صفحات المصحف الـ 604...", 0.65);
  const json = (await response.json()) as RawQuranResponse;
  if (!json?.data?.surahs || json.data.surahs.length !== 114) {
    throw new Error("بيانات المصحف غير مكتملة. حاول إعادة تحميل الصفحة.");
  }

  await saveCachedSurahs(json.data.surahs);
  onProgress?.("تم حفظ المصحف للعمل دون إنترنت", 1);
  return buildRepository(json.data.surahs, false);
}

export function toArabicDigits(num: number): string {
  const digits = ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"];
  return String(num).replace(/\d/g, (d) => digits[Number(d)]);
}
