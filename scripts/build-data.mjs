// يجلب نص المصحف وتوزيع الأسطر (604 صفحة) مرة واحدة أثناء البناء ويضعها داخل التطبيق،
// فلا يحتاج التطبيق لأي إنترنت لعرض صفحات المصحف.
import { mkdir, writeFile, access, copyFile, readFile } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const OUT = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "data");
const QURAN_URL = "https://api.alquran.cloud/v1/quran/quran-uthmani";
const LETTER_RE = /[\u0621-\u064A\u0671]/;
const exists = (p) => access(p).then(() => true, () => false);

async function getJson(url, tries = 5) {
  for (let i = 1; i <= tries; i++) {
    try {
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      if (i === tries) throw new Error(`${url} -> ${err.message}`);
      await new Promise((r) => setTimeout(r, 800 * i));
    }
  }
}

// نفس منطق loadAuthenticPageLines في التطبيق، حتى يبقى شكل البيانات كما هو
function toLines(data, names) {
  const map = new Map();
  const attached = new Set();
  const lineOf = (n) => {
    if (!map.has(n)) map.set(n, { lineNumber: n, items: [] });
    return map.get(n);
  };
  for (const v of data.verses ?? []) {
    const [s, a] = v.verse_key.split(":").map(Number);
    let counter = 0;
    for (const w of v.words ?? []) {
      const line = lineOf(w.line_number > 0 ? w.line_number : 1);
      if (a === 1 && !attached.has(s)) {
        attached.add(s);
        line.surahHeaderBefore = { surah: s, name: names.get(s) ?? `سورة ${s}`, showBasmala: s !== 1 && s !== 9 };
      }
      if (w.char_type_name === "end") {
        line.items.push({ kind: "ayah-end", ayahNumber: a, surah: s });
        continue;
      }
      const text = (w.text_uthmani ?? "").trim();
      if (!text) continue;
      if (!LETTER_RE.test(text)) {
        const last = line.items[line.items.length - 1];
        if (last?.kind === "word") {
          last.token.trailingMark = last.token.trailingMark ? `${last.token.trailingMark} ${text}` : text;
        }
        continue;
      }
      counter += 1;
      line.items.push({ kind: "word", token: { key: `${s}:${a}:${counter}`, surah: s, ayah: a, wordIndex: counter, text } });
    }
  }
  return [...map.values()].sort((x, y) => x.lineNumber - y.lineNumber);
}

// ملفات تشغيل المحرك (ONNX Runtime) تُنسخ داخل التطبيق حتى تُخزَّن للعمل دون إنترنت
const ROOT = join(OUT, "..", "..");
const ORT_PKG = join(ROOT, "node_modules", "onnxruntime-web");
const ORT_VERSION = "1.30.0"; // يطابق المسار في src/tilawaEngine.ts
const installed = JSON.parse(await readFile(join(ORT_PKG, "package.json"), "utf8")).version;
if (installed !== ORT_VERSION) throw new Error(`إصدار onnxruntime-web هو ${installed} والمتوقع ${ORT_VERSION}`);
const ortOut = join(ROOT, "public", "ort", ORT_VERSION);
await mkdir(ortOut, { recursive: true });
for (const ext of ["mjs", "wasm"]) {
  const name = `ort-wasm-simd-threaded.jsep.${ext}`;
  await copyFile(join(ORT_PKG, "dist", name), join(ortOut, name));
}

const quranFile = join(OUT, "quran.json");
const layoutFile = join(OUT, "layout.json");
if ((await exists(quranFile)) && (await exists(layoutFile))) {
  console.log("[data] الملفات موجودة، تخطي الجلب.");
  process.exit(0);
}

await mkdir(OUT, { recursive: true });
console.log("[data] جلب نص المصحف...");
const raw = await getJson(QURAN_URL);
const surahs = raw.data.surahs.map((s) => ({
  number: s.number,
  name: s.name,
  ayahs: s.ayahs.map((a) => ({ number: a.number, text: a.text, numberInSurah: a.numberInSurah, juz: a.juz, page: a.page })),
}));
if (surahs.length !== 114) throw new Error("نص المصحف غير مكتمل");
const names = new Map(surahs.map((s) => [s.number, s.name]));

console.log("[data] جلب توزيع الأسطر لـ 604 صفحة...");
const layout = {};
let next = 1;
async function worker() {
  while (next <= 604) {
    const p = next++;
    const url = `https://api.quran.com/api/v4/verses/by_page/${p}?words=true&word_fields=text_uthmani,line_number&per_page=50`;
    const lines = toLines(await getJson(url), names);
    if (!lines.length) throw new Error(`توزيع فارغ للصفحة ${p}`);
    layout[p] = lines;
    if (p % 100 === 0) console.log(`[data] ${p}/604`);
  }
}
await Promise.all(Array.from({ length: 4 }, worker));

await writeFile(quranFile, JSON.stringify(surahs));
await writeFile(layoutFile, JSON.stringify(layout));
console.log("[data] تم.");
