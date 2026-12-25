// شاشة «اليوم»: ورد اليوم مربوطاً بالتسميع
import { mark, type Item } from "./plan";
import { loadPlan, savePlan, dayNumber, ITEM_MINUTES, KIND_NAMES } from "./planView";
import { buildDay } from "./plan";

interface Api {
  ar: (n: number) => string;
  surah: (page: number) => string;
  here: () => string;
  summary: () => string;
  khatma: () => HTMLElement;
  start: (page: number, hidden: boolean) => Promise<void>;
  recite: () => Promise<void>;
  stop: () => Promise<void>;
  mistakes: (page: number, since: number) => number;
  review: () => void;
}

const ORDER = ["recent", "old", "new", "restore"] as const;

function el(tag: string, cls = "", text = ""): HTMLElement {
  return Object.assign(document.createElement(tag), { className: cls, textContent: text });
}
function btn(cls: string, text: string, fn: () => void): HTMLElement {
  const b = el("button", cls, text);
  b.setAttribute("type", "button");
  b.addEventListener("click", fn);
  return b;
}

export function initToday(root: HTMLElement, api: Api): () => void {
  const screen = el("div", "today-screen");
  const bar = el("div", "task-bar");
  bar.hidden = true;
  root.append(screen, bar);
  const hide = () => { screen.hidden = true; };
  const engine = el("small", "engine-state");
  window.addEventListener("engine-state", (e) => { engine.textContent = (e as CustomEvent<string>).detail; });

  const plan = () => {
    const p = loadPlan();
    if (p && (p.day !== dayNumber() || p.config.minutes === undefined)) {
      p.config.minutes ??= 45;
      buildDay(p, dayNumber());
      savePlan(p);
    }
    return p;
  };

  async function run(item: Item): Promise<void> {
    hide();
    const since = Date.now();
    const review = item.kind === "recent" || item.kind === "old";
    let heard = false; // لا نقترح «متقن» إلا إذا انكشفت كلمات فعلاً
    const watcher = new MutationObserver((list) => {
      heard ||= list.some((m) => (m.target as Element).classList.contains("word-just-revealed"));
    });
    watcher.observe(root, { subtree: true, attributes: true, attributeFilter: ["class"] });
    const half = item.half === undefined ? "" : item.half ? " · النصف الثاني" : " · النصف الأول";
    const close = async () => { watcher.disconnect(); bar.hidden = true; await api.stop(); show(); };
    const grade = (state: "ok" | "weak") => {
      const p = plan();
      const found = p?.items.find((i) => i.kind === item.kind && i.page === item.page && i.half === item.half && !i.state);
      if (p && found) { mark(p, found, state); savePlan(p); }
      void close();
    };
    const finish = async () => {
      await api.stop();
      const n = api.mistakes(item.page, since);
      const verdict = !heard ? "لم ألتقط تلاوة، قيّم بنفسك" : n ? `رُصدت أخطاء: ${api.ar(n)}` : "لم أرصد أخطاء";
      bar.replaceChildren(
        el("span", "", verdict),
        btn(heard && n < 3 ? "filter-pill active" : "filter-pill", "متقن", () => grade("ok")),
        btn(heard && n >= 3 ? "filter-pill active" : "filter-pill", "ضعيف", () => grade("weak")),
      );
    };
    bar.replaceChildren(
      el("span", "", `${KIND_NAMES[item.kind]} · ص ${api.ar(item.page)}${half}`),
      ...(review ? [] : [btn("filter-pill", "سمّع", () => void api.recite())]),
      btn("filter-pill active", "أنهيت", () => void finish()),
      btn("filter-pill", "✕", () => void close()),
    );
    bar.hidden = false;
    await api.start(item.page, review);
  }

  function show(): void {
    bar.hidden = true;
    const p = plan();
    const nodes: HTMLElement[] = [el("h1", "", "ورد اليوم")];
    if (!p) {
      nodes.push(el("p", "", "حدّد أقسام حفظك مرة واحدة ليُبنى وردك اليومي."),
        btn("review-start", "ابنِ خطتي", () => { hide(); api.review(); }));
    } else {
      const left = p.items.filter((i) => !i.state);
      const minutes = left.reduce((s, i) => s + ITEM_MINUTES[i.kind], 0);
      nodes.push(el("small", "", left.length ? `المتبقي نحو ${api.ar(minutes)} دقيقة` : "أتممت ورد اليوم، تقبّل الله."));
      const progress = document.createElement("progress");
      progress.max = p.items.length || 1;
      progress.value = p.items.length - left.length;
      const card = el("section", "review-card today-card");
      for (const kind of ORDER) {
        const all = p.items.filter((i) => i.kind === kind);
        if (!all.length) continue;
        const todo = all.filter((i) => !i.state);
        const row = btn(`today-task${todo.length ? "" : " is-done"}`, "", () => { if (todo[0]) void run(todo[0]); });
        const pages = [...new Set(all.map((i) => api.ar(i.page)))].join("، ");
        const text = el("span");
        text.append(el("b", "", KIND_NAMES[kind]), el("small", "", `${api.surah(all[0].page)} · ص ${pages}`));
        row.append(text, el("small", "", todo.length ? `${api.ar(todo.length * ITEM_MINUTES[kind])} د` : "✓"));
        card.append(row);
      }
      nodes.push(progress, card, el("small", "engine-state", api.summary()));
      const next = ORDER.flatMap((k) => left.filter((i) => i.kind === k))[0];
      if (next) nodes.push(btn("review-start today-go", `ابدأ: ${KIND_NAMES[next.kind]}`, () => void run(next)));
    }
    nodes.push(api.khatma());
    const nav = el("nav", "review-tabs");
    nav.append(
      btn("is-active", "اليوم", () => {}),
      btn("", "المصحف", hide),
      btn("", "حفظي", () => { hide(); api.review(); }),
    );
    const body = el("div", "review-body");
    body.append(...nodes, engine, btn("filter-pill", `تابع القراءة · ${api.here()}`, hide));
    screen.replaceChildren(body, nav);
    screen.hidden = false;
  }

  show();
  return show;
}
