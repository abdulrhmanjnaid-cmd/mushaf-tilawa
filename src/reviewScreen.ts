// سجل الجلسات المعروض في تبويب «مراجعتي»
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

export function renderSessions(list: HTMLElement, ar: (n: number) => string): void {
  const sessions = loadSessions();
  list.innerHTML = sessions.length ? "" : '<div class="empty-index">ستظهر جلساتك القادمة هنا.</div>';
  for (const s of sessions) {
    const sec = Math.round(s.ms / 1000);
    const row = document.createElement("div");
    row.className = "review-row";
    const date = new Date(s.at).toLocaleDateString("ar", { day: "numeric", month: "short" });
    const time = `${ar(Math.floor(sec / 60))}:${sec % 60 < 10 ? ar(0) : ""}${ar(sec % 60)}`;
    for (const text of [date, `${time} · صفحات: ${ar(s.pages)}`, `${ar(s.accuracy)}٪`]) {
      row.append(Object.assign(document.createElement("span"), { textContent: text }));
    }
    list.append(row);
  }
}
