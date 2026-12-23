// شاشة «مراجعتي»: المستحق اليوم، الصفحات المراجَعة، آخر الجلسات
import type { ProgressStore, WeakSpotRecord } from "./types";

const SESSIONS_KEY = "mushaf-sessions";
interface SessionRecord { at: number; ms: number; pages: number; accuracy: number }

function loadSessions(): SessionRecord[] {
  try {
    const list = JSON.parse(localStorage.getItem(SESSIONS_KEY) ?? "[]");
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

export function saveSession(record: SessionRecord): void {
  try {
    localStorage.setItem(SESSIONS_KEY, JSON.stringify([record, ...loadSessions()].slice(0, 20)));
  } catch {
    /* التخزين ممتلئ: نتجاهل السجل */
  }
}

interface ReviewApi {
  root: HTMLElement;
  indexSheet: HTMLElement;
  progress: ProgressStore;
  due: () => WeakSpotRecord[];
  ar: (n: number) => string;
  open: (m: HTMLElement) => void;
  close: (m: HTMLElement) => void;
  closeIndex: () => void;
  openIndex: () => void;
  drill: (items: WeakSpotRecord[]) => void;
  goToPage: (page: number) => void;
}

function el(tag: string, cls = "", text = ""): HTMLElement {
  const node = document.createElement(tag);
  node.className = cls;
  node.textContent = text;
  return node;
}

function button(cls: string, text: string, onClick: () => void): HTMLElement {
  const b = el("button", cls, text);
  b.setAttribute("type", "button");
  b.addEventListener("click", onClick);
  return b;
}

export function initReviewScreen(api: ReviewApi): void {
  const modal = el("div", "modal-backdrop hidden review-screen");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-label", "مراجعتي");
  const body = el("div", "review-body");

  const tabs = (active: "index" | "review") => {
    const nav = el("nav", "review-tabs");
    nav.append(
      button("", "المصحف", () => (active === "index" ? api.closeIndex() : api.close(modal))),
      button(active === "index" ? "is-active" : "", "الفهرس", () => {
        if (active === "review") { api.close(modal); api.openIndex(); }
      }),
      button(active === "review" ? "is-active" : "", "مراجعتي", () => {
        if (active === "index") { api.closeIndex(); show(); }
      }),
    );
    return nav;
  };

  function show(): void {
    const due = api.due();
    const card = el("section", "review-card review-main");
    card.append(el("strong", "", due.length ? `المستحق اليوم: ${api.ar(due.length)}` : "لا شيء مستحق اليوم"));
    for (const w of due.slice(0, 3)) {
      const row = el("div", "review-row");
      row.append(el("span", "review-word", w.wordText), el("small", "", `${w.surahName} ${api.ar(w.ayah)} · ص ${api.ar(w.page)}`));
      card.append(row);
    }
    if (due.length) card.append(button("review-start", "ابدأ جلسة التثبيت", () => { api.close(modal); api.drill(due); }));

    const pages = el("div", "review-pages");
    const recent = Object.entries(api.progress.reviewMeta)
      .sort((a, b) => b[1].lastReviewedAt - a[1].lastReviewedAt)
      .slice(0, 10);
    for (const [page] of recent) {
      pages.append(button("review-card", api.ar(Number(page)), () => { api.close(modal); api.goToPage(Number(page)); }));
    }
    if (!recent.length) pages.append(el("small", "", "لم تسجّل صفحات مراجَعة بعد"));

    const history = el("section", "review-card");
    const sessions = loadSessions().slice(0, 5);
    for (const s of sessions) {
      const sec = Math.round(s.ms / 1000);
      const row = el("div", "review-row");
      row.append(
        el("span", "", new Date(s.at).toLocaleDateString("ar", { day: "numeric", month: "short" })),
        el("small", "", `${api.ar(Math.floor(sec / 60))}:${sec % 60 < 10 ? api.ar(0) : ""}${api.ar(sec % 60)} · صفحات: ${api.ar(s.pages)}`),
        el("b", "", `${api.ar(s.accuracy)}٪`),
      );
      history.append(row);
    }
    if (!sessions.length) history.append(el("small", "", "ستظهر جلساتك القادمة هنا"));

    body.replaceChildren(
      button("close-btn review-close", "✕", () => api.close(modal)),
      el("h1", "", "مراجعتي"), card,
      el("h2", "", "الصفحات المراجَعة"), pages,
      el("h2", "", "آخر الجلسات"), history,
    );
    api.open(modal);
  }

  modal.append(body, tabs("review"));
  api.root.append(modal);
  api.indexSheet.append(tabs("index"));
}
