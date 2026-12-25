// خطة الحفظ: جديد، مراجعة القريب، استرجاع المنسي، وتثبيت ما استُرجع
export type Kind = "new" | "recent" | "restore" | "old";
export interface PlanConfig {
  recentFrom: number; recentTo: number; oldFrom: number; oldTo: number;
  newAmount: number; recentPerDay: number; restorePerDay: number; oldCycle: number; minutes?: number;
}
export interface PageRec { d: number; weak?: boolean; n?: number }
const EARLY = [1, 3, 7]; // مراجعات مبكرة بعد استرجاع الصفحة (بالأيام)
export interface Item { kind: Kind; page: number; half?: number; state?: "ok" | "weak"; prev?: PageRec }
export interface Plan {
  config: PlanConfig;
  pages: Record<number, PageRec>;
  halves: number; // أنصاف صفحات جديدة أُتمّت بعد recentTo
  day: number;
  items: Item[];
}

export const ITEM_MINUTES = { new: 10, recent: 2, restore: 10, old: 2 } as const; // تقدير لكل بند
const RECENT_SIZE = 20; // آخر 20 صفحة محفوظة تبقى في «القريب»
const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a + 1) }, (_, i) => a + i);

export function pools(plan: Plan): { recent: number[]; graduated: number[]; restored: number[]; forgotten: number[] } {
  const c = plan.config;
  const lastNew = c.recentTo + Math.floor(plan.halves / 2);
  const memorized = range(c.recentFrom, lastNew);
  const old = range(c.oldFrom, c.oldTo);
  return {
    recent: memorized.slice(-RECENT_SIZE),
    graduated: memorized.slice(0, -RECENT_SIZE),
    restored: old.filter((p) => plan.pages[p] && !plan.pages[p].weak),
    forgotten: old.filter((p) => !plan.pages[p] || plan.pages[p].weak),
  };
}

// الضعيفة أولاً ثم الأبعد عهداً؛ فلا تتراكم الأيام الفائتة
function pick(plan: Plan, list: number[], n: number, today: number): number[] {
  const rank = (p: number) => (plan.pages[p]?.weak ? -1 : plan.pages[p]?.d ?? 0);
  return list.filter((p) => plan.pages[p]?.d !== today).sort((a, b) => rank(a) - rank(b) || a - b).slice(0, n);
}

export function buildDay(plan: Plan, today: number): void {
  const c = plan.config;
  const { recent, graduated, restored, forgotten } = pools(plan);
  const done = plan.day === today ? plan.items.filter((i) => i.state) : [];
  const left = (kind: Kind, n: number) => Math.max(0, n - done.filter((i) => i.kind === kind).length);
  const add = (kind: Kind, pages: number[]): Item[] => pages.map((page) => ({ kind, page }));
  const items: Item[] = [...done];
  // الأولوية ضمن الوقت المتاح: القريب ثم الثابت، ثم الجديد والاسترجاع بالتناوب عند الضيق
  let time = (c.minutes ?? 45) - done.reduce((sum, i) => sum + ITEM_MINUTES[i.kind], 0);
  const fit = (list: Item[]) => {
    for (const item of list) {
      if (ITEM_MINUTES[item.kind] > time) break;
      time -= ITEM_MINUTES[item.kind];
      items.push(item);
    }
  };
  fit(add("recent", pick(plan, recent, left("recent", c.recentPerDay), today)));
  // ورد الثابت من دورته، وما استُرجع حديثاً يُراجَع مبكراً
  const pool = [...graduated, ...restored];
  const fresh = restored.filter((p) => {
    const r = plan.pages[p];
    return r.n !== undefined && r.n < EARLY.length && today - r.d >= EARLY[r.n];
  });
  const quota = Math.ceil(pool.length / Math.max(1, c.oldCycle));
  fit(add("old", fresh.slice(0, left("old", fresh.length))));
  fit(add("old", pick(plan, pool.filter((p) => !fresh.includes(p)), left("old", quota), today)));
  const fresher: Item[] = [];
  // إن كثر الضعف في القريب يتوقف الجديد حتى يثبت
  if (recent.filter((p) => plan.pages[p]?.weak).length < 4) {
    for (let i = 0; i < left("new", c.newAmount * 2); i++) {
      const h = plan.halves + i;
      const page = c.recentTo + 1 + Math.floor(h / 2);
      if (page <= 604) fresher.push({ kind: "new", page, half: h % 2 });
    }
  }
  const restore = add("restore", forgotten.filter((p) => plan.pages[p]?.d !== today).slice(0, left("restore", c.restorePerDay)));
  for (const list of today % 2 ? [restore, fresher] : [fresher, restore]) fit(list);
  plan.day = today;
  plan.items = items;
}

export function mark(plan: Plan, item: Item, state: "ok" | "weak"): void {
  item.state = state;
  if (item.kind === "new") {
    if (state === "ok") {
      plan.halves += 1;
      if (item.half === 1) plan.pages[item.page] = { d: plan.day };
    }
    return;
  }
  item.prev = plan.pages[item.page];
  const n = item.kind === "restore" || state === "weak" ? 0 : item.prev?.n === undefined ? undefined : item.prev.n + 1;
  plan.pages[item.page] = { d: plan.day, weak: state === "weak", n };
}

export function undo(plan: Plan, item: Item): void {
  if (item.kind === "new") {
    if (item.state === "ok") {
      plan.halves -= 1;
      if (item.half === 1) delete plan.pages[item.page];
    }
  } else if (item.prev) plan.pages[item.page] = item.prev;
  else delete plan.pages[item.page];
  delete item.state;
}

// ثلاث كلمات خاطئة في صفحة بعد آخر تقييم لها (في أي تسميع أو اختبار) تجعلها ضعيفة
export function syncMistakes(plan: Plan, spots: { page: number; lastAt: number }[]): boolean {
  const offset = new Date().getTimezoneOffset() * 60000;
  const { recent, graduated, restored } = pools(plan);
  let changed = false;
  for (const page of [...recent, ...graduated, ...restored]) {
    const rec = plan.pages[page];
    if (rec?.weak) continue;
    const after = rec ? (rec.d + 1) * 86400000 + offset : 0;
    if (spots.filter((s) => s.page === page && s.lastAt >= after).length >= 3) {
      plan.pages[page] = { d: rec?.d ?? 0, weak: true, n: 0 };
      changed = true;
    }
  }
  return changed;
}
