import { workKey } from "@task-copilot/contracts";
import { buildMorningChoices, datedDestination, shortDate } from "../attention-facts.ts";
import { captureText, escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { calendarIssue, offsetDate, slotShortLabel, weekdayShortLabel } from "../time-model.ts";
import type { TimeSnapshot, WeekMoveItem } from "../time-types.ts";
import type { StageSnapshot } from "../types.ts";
import { choiceNote } from "./morning-view.ts";

export function weekendCandidates(snap: StageSnapshot) {
  const booked = snap.time?.nextWeekMoves ?? [];
  const options = buildMorningChoices(snap).filter(choice => !booked.some(move => {
    if (move.state === "dropped" || move.title !== choice.title) return false;
    const key = move.projectWorkKey ?? (move.workRef && workKey(move.workRef));
    return !key || !choice.target?.workKey || key === choice.target.workKey;
  }));
  const first = options[0];
  if (!first) return [];
  // A weekend is a comparison, not a second trip through the same ordered project list.
  const alternative = options.find(c => c.areaId && c.areaId !== first.areaId) ?? options[1];
  return alternative ? [first, alternative] : [first];
}

export function canTakeBack(time: TimeSnapshot, move: WeekMoveItem) {
  return move.state === "open" && !move.actualMinutes && !move.sourceInboxId && !move.lastStopNote &&
    !move.lastBlockUuid && time.activeFocus?.weekMoveId !== move.id &&
    ![...time.todaySlots, ...time.tomorrowSlots].some(s => s.items.some(i => i.weekMoveId === move.id));
}

/** Bars show measured occupancy on the same scale, never inferred availability. */
function weekStrip(time: TimeSnapshot, monday: string) {
  const issue = calendarIssue(time.calendarDiagnostics);
  if (issue) return `<p class="tcs-cal-issue">${esc(issue)}</p>`;
  const week = time.nextWeekCapacity;
  const known = week?.weekKey === monday ? week.dailyOverview : time.nextWeekKnownDays ?? [];
  const days = Array.from({ length: 5 }, (_, i) => offsetDate(monday, i));
  if (!known.length) return '<p class="tcs-cal-issue">下周日程尚未读取</p>';
  const meeting = time.nextWeekConstraint;
  const example = meeting && known.some(day => day.date === meeting.date && day.eventCount)
    ? `<p class="tcs-week-constraint"><span>${weekdayShortLabel(meeting.date)} ${esc(meeting.startTime)}–${esc(meeting.endTime)}</span>${esc(meeting.title)}</p>` : "";
  return `<div class="tcs-week-mist" data-week-mist aria-label="下周固定日程，横条以八小时为满格">${days.map(date => {
    const day = known.find(d => d.date === date);
    if (!day) return `<div><span>${weekdayShortLabel(date)}</span><span>未读取</span></div>`;
    const minutes = Math.max(0, day.busyMinutes);
    const duration = minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ""}`;
    return `<div title="${esc(day.summary)}"><span>${weekdayShortLabel(date)}</span>
      <i aria-hidden="true"><b style="width:${Math.min(100, minutes / 4.8)}%"></b></i>
      <span>${minutes ? duration : day.eventCount ? `${day.eventCount} 项日程` : "无固定日程"}</span></div>`;
  }).join("")}</div>${example}`;
}

function priorWeek(time: TimeSnapshot, candidates: ReturnType<typeof weekendCandidates>) {
  const last = offsetDate(time.weekKey, -7);
  const full = time.previousWeekFocus;
  const recent = full?.latest ?? time.recentFocusRecords.find(rec => rec.weekKey === last);
  if (!recent) return "";
  const note = stopText(recent.stopNote);
  const repeated = candidates.some(c => c.title === recent.title && (!note || c.note === note));
  const detail = [shortDate(recent.date, time.today), recent.title, note].filter(Boolean).join(" · ");
  const summary = full ? `上周计时 ${full.sessionCount} 次 · ${full.minutes} 分钟`
    : `上周 · ${shortDate(recent.date, time.today)} 计时 ${recent.durationMinutes} 分钟`;
  if (repeated) return `<p class="tcs-prior-fact">${summary}</p>`;
  return `<details class="tcs-recent"><summary><span>${summary}</span></summary>
    <p>${sculpt(detail)}</p></details>`;
}

export function weekendView(snap: StageSnapshot) {
  const time = snap.time;
  if (!time) return "<p>尚未读取本周的安排。</p>";
  const monday = offsetDate(time.weekKey, 7);
  const booked = (time.nextWeekMoves ?? []).filter(move => move.state === "open");
  const candidates = weekendCandidates(snap);
  const interval = shortDate(monday, time.today) + "至" + shortDate(offsetDate(monday, 6), time.today);
  const custom = `<form data-weekend-form="${esc(monday)}" class="tcs-next">
    <input class="tcs-line-input" name="title" aria-label="另写一件" placeholder="下周要做的事" maxlength="200" data-plan-draft="week:${esc(monday)}">
    <button type="submit" class="tcs-link">放入下周，稍后定哪天</button></form>`;
  return `<div class="tcs-intro"><h1>下周</h1>
      <button type="button" class="tcs-plain" data-close-paper>${booked.length ? "合上" : "先空着"}</button></div>
    <section class="tcs-sheet">
      <p class="tcs-eyebrow"><span class="tcs-ink">${datedDestination(monday, time.today)} 起</span>
        ${time.nextWeekCapacity || time.nextWeekKnownDays?.length ? "固定日程" : ""}</p>
      ${weekStrip(time, monday)}
      ${booked.length ? `<div class="tcs-booked" data-picked-week><span>下周已选 ${booked.length} 件</span>
        ${booked.map(move => {
          const slot = time.tomorrowSlots.find(s => s.items.some(i => i.weekMoveId === move.id));
          return `<p>${esc(captureText(move.title))}${slot ? `<span> · 已排${weekdayShortLabel(time.tomorrowDate)}${slotShortLabel(slot.spec.id)}</span>` : ""}
            ${canTakeBack(time, move) ? `<button type="button" class="tcs-plain" data-week-remove-next="${esc(move.id)}"
             aria-label="移出下周：${esc(captureText(move.title))}">移出</button>` : ""}</p>`;
        }).join("")}</div>` : ""}
      ${priorWeek(time, candidates)}
      ${candidates.map(choice => `<div class="tcs-week-choice">
        <div><p class="tcs-eyebrow">${choice.role === "main" ? '<span class="tcs-ink">本季主线</span>' : ""}${esc(choice.provenance)}</p>
          <h2>${sculpt(captureText(choice.title))}</h2>${choiceNote(choice)}</div>
        <button type="button" class="tcs-link" data-week-pick="${esc(choice.id)}" title="${interval}，不指定哪天">放入下周</button>
      </div>`).join("")}
      ${candidates.length || booked.length ? `<details class="tcs-custom-week"><summary>另写一件</summary>${custom}</details>` : custom}
    </section>`;
}
