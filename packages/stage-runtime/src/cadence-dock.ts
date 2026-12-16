/** The order is muscle memory, not a ranking. Arrow keys browse; only a click, Enter or Space enters. */
export const CADENCES = [
  { id: "morning", title: "晨间定调", short: "晨间", path: "M2 14h16M5 14a5 5 0 0 1 10 0M10 2v3M3 6l2 2m12-2-2 2" },
  { id: "shutdown", title: "傍晚收工", short: "收工", path: "M2 12h16M5 12a5 5 0 0 1 10 0M5 16h10" },
  { id: "reflect", title: "晚间手记", short: "手记", path: "M15 13A7 7 0 0 1 7 3a7.5 7.5 0 1 0 10 10Z" },
  { id: "weekend", title: "周末装盒", short: "下周", path: "M3 6h14v10H3ZM6 4v4m8-4v4M3 10h14M7 13h2" },
  { id: "quarter", title: "季度定向", short: "本季", path: "M10 2a8 8 0 1 0 .01 0M7 13l2-5 4-1-2 5Z" },
] as const;
export type Cadence = (typeof CADENCES)[number]["id"];
export type PaperCadence = Exclude<Cadence, "reflect">;

/** Only used on an intentional opening without a stronger route. There is no
 * interval, forced evening reflection or mid-session switch. */
export function openingCadence(now: number, hasFocus: boolean): PaperCadence {
  if (hasFocus) return "morning";
  const local = new Date(now);
  const minutes = local.getHours() * 60 + local.getMinutes();
  if (minutes >= 17 * 60 + 30 && minutes < 22 * 60) return "shutdown";
  if ([0, 6].includes(local.getDay()) && minutes >= 8 * 60 && minutes < 17 * 60 + 30) return "weekend";
  return "morning";
}

export function nextCadenceIndex(current: number, key: string): number | null {
  const n = CADENCES.length;
  if (key === "ArrowRight") return (current + 1) % n;
  if (key === "ArrowLeft") return (current - 1 + n) % n;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return null;
}

export function renderDock(): string {
  return `<nav class="tcs-cadence" aria-label="时刻" data-cadence-dock>
    ${CADENCES.map(({ id, title, short, path }) => `<button type="button" data-cadence="${id}" aria-label="${title}">
      <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.45"><path d="${path}"/></svg>
      <span>${title}</span><span class="tcs-dock-short">${short}</span>
    </button>`).join("")}
  </nav>`;
}

export function bindDock(root: HTMLElement) {
  const buttons = Array.from(root.querySelectorAll<HTMLButtonElement>("[data-cadence]"));
  buttons.forEach((button, i) => {
    button.addEventListener("keydown", (event) => {
      if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const next = nextCadenceIndex(i, event.key);
      if (next === null) return;
      event.preventDefault();
      buttons[next]?.focus({ preventScroll: true });
    });
  });
  return (current: Cadence | null) => {
    buttons.forEach((button) => {
      if (button.dataset.cadence === current) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
  };
}
