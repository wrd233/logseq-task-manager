import { shortDate } from "../attention-facts.ts";
import { slotShortLabel } from "../time-model.ts";
import type { SlotSnapshot } from "../time-types.ts";

/** The week move ID, not a title, connects a dated row to a candidate. */
export function scheduledAt(slots: SlotSnapshot[], weekMoveId: string, today: string) {
  return slots.flatMap(s => s.items.filter(i => i.weekMoveId === weekMoveId && i.state !== "dropped")
    .map(i => shortDate(i.date, today) + slotShortLabel(i.slotId) + (i.state === "done" ? "（已完成）" : ""))).join("、");
}

export function renderCapDots(count: number, limit: number, accent = false): string {
  const safeLimit = Math.max(1, limit);
  const total = Math.max(count, safeLimit);
  let html = "";
  for (let i = 0; i < total; i++) {
    const cls =
      i < count
        ? i >= safeLimit
          ? "tcs-cap-dot over"
          : accent
            ? "tcs-cap-dot filled"
            : "tcs-cap-dot filled soft"
        : "tcs-cap-dot";
    html += `<span class="${cls}"></span>`;
  }
  return `<span class="tcs-cap-dots" title="${count} / ${safeLimit}" aria-label="容量 ${count} / ${safeLimit}">${html}</span>`;
}
