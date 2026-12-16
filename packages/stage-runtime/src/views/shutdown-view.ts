import { datedDestination } from "../attention-facts.ts";
import { closurePane } from "../closure-pane.ts";
import { captureText, escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { dateKeyFromMs, durationLabel, offsetDate, slotShortLabel } from "../time-model.ts";
import type { DaySlotItem, MorningPreview, TimeSnapshot } from "../time-types.ts";
import type { StageSnapshot } from "../types.ts";
import { dailyGroup, dailyNotes, inspectLine, unknownDay, type DailyLine } from "./daily-inventory.ts";
import { calendarThread } from "./morning-view.ts";

/** Never focus or replace the writing node when enabling the submit affordance. */
export function syncShutdownForm(root: HTMLElement, composing: boolean) {
  const form = root.querySelector<HTMLFormElement>("[data-shutdown-form]");
  if (!form) return;
  const text = form.querySelector<HTMLTextAreaElement>("textarea")?.value.trim();
  const change = form.querySelector<HTMLDetailsElement>("[data-change-first]");
  if (text && !composing && change) change.open = true;
  for (const button of Array.from(form.querySelectorAll<HTMLButtonElement>("button[type=submit],[data-shutdown-week]"))) {
    button.disabled = composing || !text || form.dataset.readOnly === "true";
  }
  const close = form.querySelector<HTMLButtonElement>("[data-close-paper]");
  if (close && !composing) close.textContent = text ? "暂不排，先合上" : "收工完毕";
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

function shutdownForm(snap: StageSnapshot, time: TimeSnapshot) {
  const target = datedDestination(time.tomorrowDate, time.today, "morning");
  const placed = morningRows(time);
  const first = placed[0];
  const next = first && displacedTo(time, first);
  const prompt = first && !next ? "另写一件，留在本周" : first ? "改成先做什么？" : "明早先做什么？";
  const week = time.tomorrowDate === offsetDate(time.weekKey, 7) ? "留在本周（今天结束）" : "留在本周，不定哪天";
  const form = `${first ? `<p class="tcs-effect" id="tcs-displacement">${next ? `若替换，「${esc(captureText(first.title))}」${next}。`
        : first.calendarShield ? "原定已写入日历，这里不替换。" : "未能核对原来的周安排，这里不替换。"}</p>` : ""}
      <textarea class="tcs-ruled" id="tcs-first-step" rows="1" name="title"
        data-plan-draft="shutdown:${esc(time.tomorrowDate)}" aria-label="${prompt}"${first ? ' aria-describedby="tcs-displacement"' : ""}
        maxlength="200" placeholder="${prompt}"></textarea>
      <div class="tcs-next">${!first || next ? `<button type="submit" class="tcs-btn tcs-btn-primary" disabled>
        ${first ? "改先做这件" : "定为明早第一件"}</button>` : ""}
        <button type="button" class="tcs-link" data-shutdown-week="${esc(time.weekKey)}" disabled>${week}</button></div>`;
  return `<form data-shutdown-form="${esc(time.tomorrowDate)}" data-morning-preview="${esc(JSON.stringify(morningPreview(placed)))}"
      data-read-only="${snap.connection?.status === "offline"}" class="tcs-sheet">
      <p class="tcs-eyebrow"><span class="tcs-ink">${target}</span>${placed.length ? `已排 ${placed.length} 件` : ""}</p>
      <div class="tcs-thread">${calendarThread(snap, "tomorrow")}</div>
      ${first ? `<h2 data-first-step>${sculpt(captureText(first.title))}</h2>
        ${placed.length > 1 ? `<details class="tcs-fold" data-morning-rest open><summary>随后 ${placed.length - 1} 件</summary>
          <ul>${placed.slice(1).map(item => `<li>${sculpt(captureText(item.title))}</li>`).join("")}</ul></details>` : ""}
        <details class="tcs-fold" data-change-first><summary>${next ? "调整第一件" : "另写一件留在本周"}</summary>${form}</details>` : form}
      <button type="button" class="tcs-paper-lead" data-close-paper>收工完毕</button>
    </form>`;
}

function shutdownTally(snap: StageSnapshot, time: TimeSnapshot) {
  const done: DailyLine[] = [], open: DailyLine[] = [];
  const today = time.today;
  const active = time.activeFocus;
  for (const day of time.todaySlots.flatMap(s => s.items)) {
    if (day.state === "dropped") continue;
    const complete = day.state === "done";
    const live = active?.dayItemId === day.id;
    const progress = live ? active.status === "paused" ? "计时暂停" : "正在计时" : "";
    const slot = slotShortLabel(day.slotId);
    const minutes = day.actualMinutes > 0 ? "已投入 " + durationLabel(day.actualMinutes) : "";
    (complete ? done : open).push({
      day, id: (complete ? "done:" : "day:") + day.id, title: day.title,
      meta: progress || minutes || slot,
      source: [slot, complete ? "已完成" : "明天仍可在「先前安排」找到", progress, minutes].filter(Boolean).join(" · "),
      note: stopText(day.lastStopNote),
    });
  }
  // Completed sweeps are facts; Undo removes them. A timer is evidence of
  // attention, not evidence of completion, and a page edit proves neither.
  for (const row of snap.flowLedger ?? []) {
    if (row.destination !== "sweep-done" || row.undone || dateKeyFromMs(row.at) !== today) continue;
    done.push({ id: "sweep:" + row.id, title: row.text, meta: "已划掉", source: "今日划掉 · " + row.sourceLabel });
  }
  const sessions = new Map<string, DailyLine>();
  const finishedMoves = new Set(time.weekMoves.filter(move => move.state === "done").map(move => move.id));
  const traces = snap.reflection?.date === today ? snap.reflection.traces : [];
  for (const trace of traces) {
    if (!trace.id.startsWith("focus:")) continue;
    sessions.set(trace.id, { id: trace.id, title: trace.summary, source: "今天的专注记录",
      meta: "专注", note: stopText(trace.original.split("\n").slice(1).join("\n")) });
  }
  for (const rec of time.recentFocusRecords) {
    if (dateKeyFromMs(rec.endedAt) !== today) continue;
    const id = "focus:" + rec.id;
    const duration = rec.durationMinutes ? durationLabel(rec.durationMinutes) : "不到 1 分钟";
    const completed = rec.weekMoveId && !rec.dayItemId && finishedMoves.has(rec.weekMoveId);
    sessions.set(id, {
      id, title: rec.title, meta: duration,
      source: "今天的专注记录 · " + duration + (completed ? " · 本周已完成" : ""), note: stopText(rec.stopNote),
    });
  }
  if (active && ![...done, ...open].some(row => row.day?.id === active.dayItemId)) {
    const status = active.status === "paused" ? "计时暂停" : "正在计时";
    sessions.set(active.id, { id: active.id, title: active.title, meta: status, source: status, note: stopText(active.stopNote) });
  }
  return { done, open, sessions: [...sessions.values()] };
}

export function shutdownView(snap: StageSnapshot, selectedId?: string) {
  const time = snap.time;
  if (!time || unknownDay(snap)) return "<p>尚未读取明早的安排。</p>";
  const { done, open, sessions } = shutdownTally(snap, time);
  const notes = dailyNotes(snap, "shutdown");
  const current = [...done, ...open, ...sessions, ...notes.near, ...notes.later, ...notes.voices, ...notes.reminders].find(row => row.id === selectedId);
  const inspect = current ? inspectLine(current,
    current.day?.state === "open" && current.day.id !== time.activeFocus?.dayItemId && snap.connection?.status !== "offline"
      ? `<button type="button" class="tcs-link" data-day-toggle="${esc(current.day.id)}">标为完成</button>` : "") : "";
  const summary = [notes.summary, sessions.length ? `专注 ${sessions.length} 次` : ""].filter(Boolean).join(" · ");
  const overview = `<header class="tcs-day-heading"><h1>今日清点</h1>
      <span>已完成 ${done.length} · 未完 ${open.length}</span>
      ${summary ? `<p>${summary}</p>` : ""}
    </header>${notes.issue}` +
    '<div class="tcs-day-periods tcs-day-tally">' +
    dailyGroup("已完成", done, selectedId) +
    dailyGroup("未完", open, selectedId, "明天归入先前安排") +
    dailyGroup("外部承诺", notes.near, selectedId) +
    dailyGroup("之后的约定", notes.later, selectedId) +
    dailyGroup("提醒", notes.reminders, selectedId) +
    dailyGroup("今日随口记", notes.voices, selectedId) +
    dailyGroup("专注记录", sessions, selectedId) + "</div>";
  return closurePane(overview, inspect + shutdownForm(snap, time), "明早安排");
}
