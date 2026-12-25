// خريطة المحفوظ: حالة كل صفحة في أقسام الخطة
import { pools } from "./plan";
import { loadPlan } from "./planView";

type State = "good" | "weak" | "forgotten" | "unseen";
const LABELS: Record<State, string> = { good: "متقن", weak: "ضعيف", unseen: "لم يُراجَع بعد", forgotten: "منسي" };

export function planStates(): Map<number, State> {
  const states = new Map<number, State>();
  const plan = loadPlan();
  if (!plan) return states;
  const { recent, graduated, forgotten, restored } = pools(plan);
  const of = (p: number): State => (plan.pages[p]?.weak ? "weak" : plan.pages[p] ? "good" : "unseen");
  forgotten.forEach((p) => states.set(p, plan.pages[p]?.weak ? "weak" : "forgotten"));
  [...restored, ...graduated, ...recent].forEach((p) => states.set(p, of(p)));
  return states;
}

export function summaryText(ar: (n: number) => string): string {
  const all = [...planStates().values()];
  return (Object.keys(LABELS) as State[])
    .map((k) => [LABELS[k], all.filter((s) => s === k).length] as const)
    .filter(([, n]) => n)
    .map(([label, n]) => `${label} ${ar(n)}`)
    .join(" · ");
}

export function renderMap(list: HTMLElement, ar: (n: number) => string, open: (page: number) => void): void {
  const states = planStates();
  list.innerHTML = states.size ? "" : '<div class="empty-index">ابنِ خطتك من «خطتي» لتظهر خريطة محفوظك.</div>';
  if (!states.size) return;
  const legend = Object.assign(document.createElement("p"), { className: "plan-note", textContent: summaryText(ar) });
  list.append(legend);
  let juz = 0;
  let grid: HTMLElement | null = null;
  for (const page of [...states.keys()].sort((a, b) => a - b)) {
    const current = Math.min(30, Math.max(1, Math.floor((page - 2) / 20) + 1));
    if (current !== juz || !grid) {
      juz = current;
      grid = Object.assign(document.createElement("div"), { className: "page-map" });
      list.append(Object.assign(document.createElement("h3"), { textContent: `الجزء ${ar(juz)}` }), grid);
    }
    const state = states.get(page)!;
    const cell = Object.assign(document.createElement("button"), { type: "button", className: `map-cell is-${state}`, textContent: ar(page) });
    cell.setAttribute("aria-label", `صفحة ${page}: ${LABELS[state]}`);
    cell.addEventListener("click", () => open(page));
    grid.append(cell);
  }
}
