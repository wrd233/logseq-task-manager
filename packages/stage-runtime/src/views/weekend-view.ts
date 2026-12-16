import { buildMorningChoices } from "../attention-facts.ts";
import { escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { calendarIssue, destinationLabel, offsetDate, weekdayShortLabel } from "../time-model.ts";
import type { TimeSnapshot } from "../time-types.ts";
import type { StageSnapshot } from "../types.ts";

export function weekendCandidates(snap: StageSnapshot) {
  const booked = snap.time?.nextWeekMoves ?? [];
  return buildMorningChoices(snap).filter((choice) => !booked.some((move) =>
    move.state !== "dropped" && (move.projectWorkKey && choice.target?.workKey
      ? move.projectWorkKey === choice.target.workKey : move.title === choice.title))).slice(0, 2);
}

/** Only measured commitments are drawn. Column width uses a common eight-hour range,
 * not an estimate of what remains available, and is paired with the actual duration. */
function weekStrip(time: TimeSnapshot, monday: string) {
  const issue = calendarIssue(time.calendarDiagnostics);
  const week = time.nextWeekCapacity;
  const days = Array.from({ length: 5 }, (_, i) => offsetDate(monday, i));
  if (issue || !week || week.weekKey !== monday || !days.every((date) => week.dailyOverview.some((d) => d.date === date))) {
    return `<p class="tcs-cal-issue">${issue ?? "尚未读到下周的日程"}，暂不估算空闲。</p>`;
  }
  return `<div class="tcs-week-mist" data-week-mist aria-label="下周已知日程占用">${days.map((date) => {
    const day = week.dailyOverview.find((d) => d.date === date)!;
    const minutes = Math.max(0, day.busyMinutes);
    const duration = minutes < 60 ? `${minutes} 分钟` : `${Math.floor(minutes / 60)} 小时${minutes % 60 || ""}${minutes % 60 ? " 分" : ""}`;
    return `<div title="${esc(day.summary)}"><span>${weekdayShortLabel(date)}</span>
      <i aria-hidden="true"><b style="width:${Math.min(100, minutes / 4.8)}%"></b></i>
      <span>${minutes ? duration : day.eventCount ? `${day.eventCount} 项日程` : "无固定日程"}</span></div>`;
  }).join("")}</div>`;
}

export function weekendView(snap: StageSnapshot) {
  const time = snap.time;
  if (!time) return '<p>尚未读取本周的安排。</p>';
  const monday = offsetDate(time.weekKey, 7);
  const lastWeek = offsetDate(time.weekKey, -7);
  const past = time.recentFocusRecords.find((rec) => rec.weekKey === lastWeek);
  const booked = (time.nextWeekMoves ?? []).filter((move) => move.state !== "dropped");
  const candidates = weekendCandidates(snap);
  const custom = `<form data-weekend-form="${esc(monday)}" class="tcs-next">
    <input class="tcs-line-input" name="title" aria-label="另写一件" placeholder="下周最想推进的一件事" maxlength="200" data-plan-draft="week:${esc(monday)}">
    <button type="submit" class="tcs-link">放到 ${destinationLabel(monday)} 这一周</button></form>`;
  return `<div class="tcs-intro"><h1>下周，要给什么留位置？</h1></div>
    ${past ? `<div class="tcs-recent"><span>上周 · ${destinationLabel(past.date)} 计时记录</span>
      <p>${esc(past.title)}${past.stopNote ? ` · ${sculpt(stopText(past.stopNote))}` : ""}</p></div>` : ""}
    <section class="tcs-sheet">
      <p class="tcs-eyebrow"><span class="tcs-ink">${destinationLabel(monday)} 起</span> 已知日程</p>
      ${weekStrip(time, monday)}
      ${booked.length ? `<div class="tcs-booked" data-picked-week><span>已放入</span>
        ${booked.map((item) => `<p>${esc(item.title)}</p>`).join("")}</div>` : ""}
      ${candidates.map((choice) => `<div class="tcs-week-choice">
        <div><p class="tcs-eyebrow">${esc(choice.provenance)}</p><h2>${sculpt(choice.title)}</h2>
          ${choice.note ? `<p class="tcs-context">${sculpt(choice.note)}</p>` : ""}</div>
        <button type="button" class="tcs-link" data-week-pick="${esc(choice.id)}" title="放到 ${destinationLabel(monday)} 这一周">放入下周</button>
      </div>`).join("")}
      ${candidates.length || booked.length ? `<details class="tcs-custom-week"><summary>另写一件</summary>${custom}</details>` : custom}
    </section>
    <div class="tcs-aside"><button type="button" class="tcs-plain" data-close-paper>${booked.length ? "这些就够了" : "先空着"}</button>
      <button type="button" class="tcs-plain" data-tcs-tab="week">看本周安排</button></div>`;
}
