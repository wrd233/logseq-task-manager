import { commitments, datedDestination, recordedDate } from "../attention-facts.ts";
import { captureText, escapeText as esc, sculpt } from "../keyword-sculpt.ts";
import { captureLine, promiseLine } from "../promise-line.ts";
import { offsetDate } from "../time-model.ts";
import type { DaySlotItem, MorningPreview, TimeSnapshot } from "../time-types.ts";
import type { StageSnapshot } from "../types.ts";
import { calendarThread } from "./morning-view.ts";

/** Never focus or replace the writing node when enabling the submit affordance. */
export function syncShutdownForm(root: HTMLElement, composing: boolean) {
  const form = root.querySelector<HTMLFormElement>("[data-shutdown-form]");
  if (!form) return;
  const text = form.querySelector<HTMLTextAreaElement>("textarea")?.value.trim();
  const change = form.querySelector<HTMLDetailsElement>("[data-change-first]");
  if (text && !composing && change) change.open = true;
  for (const button of Array.from(form.querySelectorAll<HTMLButtonElement>("button[type=submit],[data-shutdown-week]"))) {
    button.disabled = composing || !text;
  }
  const close = form.querySelector<HTMLButtonElement>("[data-close-paper]");
  if (close && !composing) close.textContent = text ? "暂不排，先合上" : change ? "仍照原定" : "收工";
}

export function morningRows(time: TimeSnapshot) {
  return time.tomorrowSlots.find(s => s.spec.id === "morning")?.items.filter(i => i.state === "open") ?? [];
}

export function morningPreview(rows: DaySlotItem[]): MorningPreview {
  return rows.map(i => ({ id: i.id, title: i.title, updatedAt: i.updatedAt, weekMoveId: i.weekMoveId ?? null }));
}

/** Announce exactly the side effect of the existing replacement command. */
export function displacedTo(time: TimeSnapshot, first: DaySlotItem) {
  if (first.calendarShield) return;
  if (!first.weekMoveId) return "顺延到 " + datedDestination(offsetDate(first.date, 1), time.today, first.slotId);
  const linked = [...time.weekMoves, ...(time.nextWeekMoves ?? [])].find(m => m.id === first.weekMoveId && m.state === "open");
  if (linked) return linked.weekKey === time.weekKey ? "仍留在本周，不占这天" : "仍留在下周，不占这天";
}

export function shutdownView(snap: StageSnapshot) {
  const time = snap.time;
  if (!time) return "<p>尚未读取明早的安排。</p>";
  const target = datedDestination(time.tomorrowDate, time.today, "morning");
  const placed = morningRows(time);
  const first = placed[0];
  const promises = commitments(snap);
  // An explicit later date is useful context, not a constraint on tomorrow.
  // Ambiguous and past promises remain visible for the person to check.
  const near = promises.filter(p => !p.date || p.date <= time.tomorrowDate);
  const later = promises.filter(p => p.date && p.date > time.tomorrowDate);
  const voices = snap.inbox.filter(item =>
    item.sourceType === "ios-shortcut" && !item.cooled && recordedDate(item) === time.today &&
    !promises.some(p => p.item.id === item.id));
  const next = first && displacedTo(time, first);
  const prompt = first && !next ? "另写一件，留在本周" : first ? "改成先做什么？" : "明早先做什么？";
  const week = time.tomorrowDate === offsetDate(time.weekKey, 7) ? "留在本周（今天结束）" : "留在本周，不定哪天";
  const form = `${first ? `<p class="tcs-effect" id="tcs-displacement">${next ? `若替换，「${esc(captureText(first.title))}」${next}。`
        : first.calendarShield ? "原定已写入日历，这里不替换。" : "未能核对原来的周安排，这里不替换。"}</p>` : ""}
      <textarea class="tcs-ruled" id="tcs-first-step" rows="${first ? 1 : 2}" name="title"
        data-plan-draft="shutdown:${esc(time.tomorrowDate)}" aria-label="${prompt}"${first ? ' aria-describedby="tcs-displacement"' : ""}
        maxlength="200" placeholder="${prompt}"></textarea>
      <div class="tcs-next">${!first || next ? `<button type="submit" class="tcs-btn tcs-btn-primary" disabled>
        ${first ? "改先做这件" : "定为明早第一件"}</button>` : ""}
        <button type="button" class="tcs-link" data-shutdown-week="${esc(time.weekKey)}" disabled>${week}</button></div>`;
  return `<div class="tcs-intro"><h1>${target}</h1></div>
    <div class="tcs-thread">${calendarThread(snap, "tomorrow")}${promiseLine(snap, near)}</div>
    <form data-shutdown-form="${esc(time.tomorrowDate)}" data-morning-preview="${esc(JSON.stringify(morningPreview(placed)))}" class="tcs-sheet">
      ${first ? `<p class="tcs-eyebrow"><span class="tcs-ink">明早先做</span>${placed.length > 1 ? `已排 ${placed.length} 件` : ""}</p>
        <h2 data-first-step>${sculpt(captureText(first.title))}</h2>
        ${placed.length > 1 ? `<details class="tcs-fold" data-morning-rest><summary>另有 ${placed.length - 1} 件</summary>
          <ul>${placed.slice(1).map(item => `<li>${sculpt(captureText(item.title))}</li>`).join("")}</ul></details>` : ""}
        <details class="tcs-fold" data-change-first><summary>${next ? "调整第一件" : "另写一件留在本周"}</summary>${form}</details>` : form}
      <button type="button" class="tcs-plain" data-close-paper>${first ? "仍照原定" : "收工"}</button>
    </form>
    ${promiseLine(snap, later, "later")}
    ${voices.length ? `<div class="tcs-footnotes">${voices.length === 1 ? captureLine(voices[0]!, "随口记", time.today)
      : `<details class="tcs-fold"><summary>今天的 ${voices.length} 条随口记</summary>
        ${voices.map(v => `<p data-capture-id="${esc(v.id)}">${sculpt(captureText(v.text))}</p>`).join("")}</details>`}</div>` : ""}`;
}
