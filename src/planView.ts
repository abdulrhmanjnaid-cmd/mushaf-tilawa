import { ITEM_MINUTES, syncMistakes, buildDay, mark, pools, undo, type Item, type Plan, type PlanConfig } from "./plan";

export const PLAN_KEY = "mushaf-plan";
const DEFAULTS: PlanConfig = { recentFrom: 221, recentTo: 241, oldFrom: 1, oldTo: 201, newAmount: 0.5, recentPerDay: 3, restorePerDay: 1, oldCycle: 30, minutes: 45 };
const FIELDS: [keyof PlanConfig, string][] = [
  ["minutes", "دقائق الورد اليومي"],
  ["recentFrom", "أول صفحة في حفظك الحديث"], ["recentTo", "آخر صفحة أتممت حفظها"],
  ["oldFrom", "القديم المنسي من صفحة"], ["oldTo", "إلى صفحة"],
  ["newAmount", "الجديد يومياً (صفحة: 0.5 أو 1)"], ["recentPerDay", "مراجعة القريب (صفحات يومياً)"],
  ["restorePerDay", "استرجاع المنسي (صفحات يومياً)"], ["oldCycle", "مراجعة كل المحفوظ الثابت خلال (يوماً)"],
];
export { ITEM_MINUTES };
export const KIND_NAMES = { new: "حفظ جديد", recent: "مراجعة القريب", restore: "استرجاع المنسي", old: "المحفوظ الثابت" } as const;

interface Api { ar: (n: number) => string; surah: (page: number) => string; open: (page: number) => void }

function el(tag: string, cls = "", text = ""): HTMLElement {
  return Object.assign(document.createElement(tag), { className: cls, textContent: text });
}
function btn(cls: string, text: string, fn: () => void): HTMLElement {
  const b = el("button", cls, text);
  b.setAttribute("type", "button");
  b.addEventListener("click", fn);
  return b;
}

export function loadPlan(): Plan | null {
  try {
    const p = JSON.parse(localStorage.getItem(PLAN_KEY) ?? "null") as Plan | null;
    return p && p.config && p.pages && Array.isArray(p.items) ? p : null;
  } catch {
    return null;
  }
}

export const dayNumber = () => Math.floor((Date.now() - new Date().getTimezoneOffset() * 60000) / 86400000);
export function savePlan(p: Plan): void {
  try { localStorage.setItem(PLAN_KEY, JSON.stringify(p)); } catch { /* التخزين ممتلئ */ }
}

export function syncPlan(spots: { page: number; lastAt: number }[]): void {
  const plan = loadPlan();
  if (plan && syncMistakes(plan, spots)) savePlan(plan);
}

export function renderPlan(list: HTMLElement, api: Api): void {
  const plan = loadPlan();
  const today = dayNumber();
  const save = (p: Plan) => {
    savePlan(p);
    renderKeepingSwitch();
  };
  const renderKeepingSwitch = () => {
    const bar = list.querySelector(".review-switch");
    renderPlan(list, api);
    if (bar) list.prepend(bar);
  };

  const settings = (current: Plan | null) => {
    const box = el("div", "plan-form");
    const inputs = FIELDS.map(([key, label]) => {
      const row = el("label", "", label);
      const input = document.createElement("input");
      input.type = "number";
      input.step = key === "newAmount" ? "0.5" : "1";
      input.min = key.endsWith("PerDay") || key === "newAmount" ? "0" : key === "oldCycle" ? "7" : "1";
      input.max = key === "minutes" ? "180" : key.endsWith("PerDay") ? "20" : key === "newAmount" ? "2" : key === "oldCycle" ? "90" : "604";
      input.value = String((current?.config ?? DEFAULTS)[key]);
      row.append(input);
      box.append(row);
      return [key, input] as const;
    });
    box.append(btn("review-start", current ? "حفظ التعديلات" : "ابنِ خطتي", () => {
      if (inputs.some(([, i]) => !i.value || !i.checkValidity())) return void inputs.find(([, i]) => !i.checkValidity() || !i.value)?.[1].reportValidity();
      const config = Object.fromEntries(inputs.map(([k, i]) => [k, Number(i.value)])) as unknown as PlanConfig;
      const next: Plan = current ?? { config, pages: {}, halves: 0, day: 0, items: [] };
      if (next.config.recentTo !== config.recentTo) next.halves = 0;
      next.config = config;
      buildDay(next, today);
      save(next);
    }));
    return box;
  };

  if (!plan) {
    list.replaceChildren(el("p", "empty-index", "حدّد أقسام حفظك مرة واحدة، وتأكد من أرقام الصفحات قبل البناء."), settings(null));
    return;
  }
  if (plan.day !== today) buildDay(plan, today);

  const { recent, graduated, restored, forgotten } = pools(plan);
  const minutes = plan.items.filter((i) => !i.state).reduce((sum, i) => sum + ITEM_MINUTES[i.kind], 0);
  const done = plan.items.filter((i) => i.state).length;
  const nodes: HTMLElement[] = [el("strong", "", `ورد اليوم: ${api.ar(done)} من ${api.ar(plan.items.length)} · المتبقي نحو ${api.ar(minutes)} دقيقة`)];

  const row = (item: Item) => {
    const box = el("div", `plan-item${item.state ? " is-" + item.state : ""}`);
    const part = item.half === undefined ? "" : item.half ? " · النصف الثاني" : " · النصف الأول";
    box.append(btn("plan-open", `ص ${api.ar(item.page)} · ${api.surah(item.page)}${part}`, () => api.open(item.page)));
    if (item.state) {
      box.append(btn("filter-pill", item.state === "ok" ? "✓ تراجع" : "ضعيفة · تراجع", () => { undo(plan, item); save(plan); }));
    } else {
      box.append(
        btn("filter-pill", "متقن", () => { mark(plan, item, "ok"); save(plan); }),
        btn("filter-pill", "ضعيف", () => { mark(plan, item, "weak"); save(plan); }),
      );
    }
    return box;
  };
  for (const kind of ["new", "recent", "restore", "old"] as const) {
    const items = plan.items.filter((i) => i.kind === kind);
    if (items.length) nodes.push(el("h3", "", KIND_NAMES[kind]), ...items.map(row));
  }
  const c = plan.config;
  const days = (n: number, per: number) => (per > 0 ? api.ar(Math.ceil(n / per)) : "—");
  nodes.push(
    el("p", "plan-note", `دورة القريب كل ${days(recent.length, c.recentPerDay)} أيام · المحفوظ الثابت كل ${api.ar(c.oldCycle)} يوماً`),
    el("p", "plan-note", `استُرجع ${api.ar(restored.length)} من ${api.ar(restored.length + forgotten.length)} صفحة · المتبقي نحو ${days(forgotten.length, c.restorePerDay)} يوماً`),
    btn("filter-pill", "تعديل الأقسام والمقادير", () => { list.querySelector(".plan-form")?.remove(); list.append(settings(plan)); }),
  );
  list.replaceChildren(...nodes);
}
