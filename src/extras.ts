// الختمة، وحفظ تلاوة السور للاستماع دون إنترنت
const KHATMA_KEY = "mushaf-khatma";
export const AUDIO_CACHE = "mushaf-audio";

function el(tag: string, cls = "", text = ""): HTMLElement {
  return Object.assign(document.createElement(tag), { className: cls, textContent: text });
}
function btn(text: string, fn: () => void): HTMLElement {
  const b = el("button", "filter-pill", text);
  b.setAttribute("type", "button");
  b.addEventListener("click", fn);
  return b;
}

export function khatmaCard(ar: (n: number) => string, current: () => number, open: (page: number) => void): HTMLElement {
  let data = { page: 1, count: 0 };
  try {
    data = { ...data, ...JSON.parse(localStorage.getItem(KHATMA_KEY) ?? "{}") };
  } catch {
    /* بيانات تالفة: نبدأ من الأولى */
  }
  const card = el("section", "review-card khatma-card");
  const draw = () => {
    const bar = document.createElement("progress");
    bar.max = 604;
    bar.value = data.page;
    const save = (page: number, count = data.count) => {
      data = { page, count };
      try { localStorage.setItem(KHATMA_KEY, JSON.stringify(data)); } catch { /* التخزين ممتلئ */ }
      draw();
    };
    const actions = el("div", "khatma-actions");
    actions.append(
      btn("اقرأ", () => open(data.page)),
      btn(`وقفتُ عند ص ${ar(current())}`, () => save(current())),
    );
    if (data.page >= 604) actions.append(btn("أتممت الختمة", () => save(1, data.count + 1)));
    const done = data.count ? ` · ختمات: ${ar(data.count)}` : "";
    card.replaceChildren(el("b", "", `ختمة التلاوة · ص ${ar(data.page)} من ${ar(604)}${done}`), bar, actions);
  };
  draw();
  return card;
}

export async function downloadAudio(urls: string[], onProgress: (done: number) => void): Promise<void> {
  const cache = await caches.open(AUDIO_CACHE);
  void navigator.storage?.persist?.().catch(() => false);
  let done = 0;
  for (const url of urls) {
    if (!(await cache.match(url))) await cache.add(url);
    onProgress(++done);
  }
}
