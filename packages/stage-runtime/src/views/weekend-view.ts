import { datedDestination, shortDate } from "../attention-facts.ts";
import { closureGroup, closurePane, closureRow } from "../closure-pane.ts";
import { captureText, escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { calendarIssue, durationLabel, offsetDate, slotShortLabel, weekdayShortLabel } from "../time-model.ts";
import type { TimeSnapshot, WeekMoveItem } from "../time-types.ts";
import type { StageSnapshot } from "../types.ts";
import { readWeek, type WeekendChoice } from "./horizon-week.ts";
import { choiceNote } from "./morning-view.ts";

export function weekendCandidates(snap: StageSnapshot) {
  return readWeek(snap).candidates;
}

function placements(time: TimeSnapshot) {
  const byMove = new Map<string, Set<string>>();
  const rows = [...(time.nextWeekPlacements ?? []), ...[...time.todaySlots, ...time.tomorrowSlots]
    .flatMap(slot => slot.items).filter(item => item.state !== "dropped" && item.weekMoveId)];
  for (const row of rows) {
    if (!row.weekMoveId) continue;
    const slots = byMove.get(row.weekMoveId) ?? new Set<string>();
    slots.add(shortDate(row.date, time.today) + slotShortLabel(row.slotId));
    byMove.set(row.weekMoveId, slots);
  }
  return byMove;
}

function keptReason(time: TimeSnapshot, move: WeekMoveItem, byMove = placements(time)) {
  const slots = byMove.get(move.id);
  if (slots?.size) return "已排 " + [...slots].join("、");
  if (time.activeFocus?.weekMoveId === move.id) return "计时中";
  if (move.sourceInboxId) return "来自收件";
  if (move.state !== "open" || move.actualMinutes || move.lastStopNote || move.lastBlockUuid) return "已有记录";
  if (!time.nextWeekPlacements) return "排期未读全";
  return "";
}

export function canTakeBack(time: TimeSnapshot, move: WeekMoveItem) {
  return move.weekKey === offsetDate(time.weekKey, 7) && !keptReason(time, move);
}

/** Every bar uses the same scale. Unread days never get an empty bar. */
function weekStrip(time: TimeSnapshot, monday: string) {
  const issue = calendarIssue(time.calendarDiagnostics);
  if (issue) return `<p class="tcs-cal-issue">${esc(issue)}</p>`;
  const week = time.nextWeekCapacity;
  const through = time.calendarDiagnostics?.throughDate;
  const known = (week?.weekKey === monday ? week.dailyOverview : time.nextWeekKnownDays ?? [])
    .filter(day => day.date >= monday && day.date <= offsetDate(monday, 4) && (!through || day.date <= through));
  if (!known.length) return '<p class="tcs-cal-issue">下周日程尚未读取</p>';
  const meeting = time.nextWeekConstraint;
  const example = meeting && known.some(day => day.date === meeting.date && day.eventCount)
    ? `<p class="tcs-week-constraint"><span>${weekdayShortLabel(meeting.date)} ${esc(meeting.startTime)}–${esc(meeting.endTime)}</span>${esc(meeting.title)}</p>` : "";
  const days = Array.from({ length: 5 }, (_, i) => offsetDate(monday, i));
  return `<div class="tcs-week-mist" data-week-mist aria-label="下周固定日程，横条以八小时为满格">${days.map(date => {
    const day = known.find(d => d.date === date);
    if (!day) return `<div><span>${weekdayShortLabel(date)}</span><span>未读取</span></div>`;
    const minutes = Math.max(0, day.busyMinutes);
    const duration = minutes ? durationLabel(minutes) : day.eventCount ? `${day.eventCount} 项日程` : "无固定日程";
    return `<div title="${shortDate(date, time.today)} · ${duration}"><span>${weekdayShortLabel(date)}</span>
      <i aria-hidden="true"><b style="width:${Math.min(100, minutes / 4.8)}%"></b></i><span>${duration}</span></div>`;
  }).join("")}</div>${example}`;
}

function priorWeek(time: TimeSnapshot) {
  const last = offsetDate(time.weekKey, -7);
  const full = time.previousWeekFocus;
  const recent = full?.latest ?? time.recentFocusRecords.find(rec => rec.weekKey === last);
  if (!recent) return "";
  const detail = [shortDate(recent.date, time.today), recent.title, stopText(recent.stopNote)].filter(Boolean).join(" · ");
  const summary = full ? `上周计时 ${full.sessionCount} 次 · ${durationLabel(full.minutes)}`
    : `上周 · ${shortDate(recent.date, time.today)} 计时 ${durationLabel(recent.durationMinutes)}`;
  return `<details class="tcs-recent"><summary><span>${summary}</span></summary><p>${sculpt(detail)}</p></details>`;
}

function bookedList(time: TimeSnapshot, monday: string, moves: WeekMoveItem[]) {
  if (!time.nextWeekMoves) return '<p class="tcs-prior-fact">尚未读到下周的安排。</p>';
  const cap = time.nextWeekCapacity;
  const byMove = placements(time);
  const limit = !calendarIssue(time.calendarDiagnostics) && cap?.weekKey === monday &&
    cap.dailyOverview.filter(day => day.date >= monday && day.date <= offsetDate(monday, 4) &&
      (!time.calendarDiagnostics?.throughDate || day.date <= time.calendarDiagnostics.throughDate)).length === 5
    ? ` · ${cap.isDenseWeek ? "日程较密，" : ""}建议不超过 ${cap.recommendedMax} 件` : "";
  return `<div class="tcs-booked" data-picked-week><span>${moves.length ? `下周已选 ${moves.length} 件` : "下周还没选"}${limit}</span>
    ${moves.map(move => {
      const reason = keptReason(time, move, byMove);
      return `<p>${esc(captureText(move.title))}${!reason
        ? `<button type="button" class="tcs-plain" data-week-remove-next="${esc(move.id)}"
             aria-label="移出下周：${esc(captureText(move.title))}">移出</button>`
        : `<span>${esc(reason)}</span>`}</p>`;
    }).join("")}</div>`;
}

function candidateGroups(snap: StageSnapshot, candidates: WeekendChoice[], selected?: string) {
  const groups = new Map<string | undefined, string[]>();
  const areas = new Map(snap.areas.map(area => [area.id, area]));
  for (const choice of candidates) {
    const rows = groups.get(choice.areaId) ?? [];
    rows.push(closureRow(choice.id, captureText(choice.title), selected === choice.id,
      choice.provenance === "项目" || choice.provenance === "未归类的项目" ? "" : choice.provenance));
    groups.set(choice.areaId, rows);
  }
  return Array.from(groups, ([id, rows]) => {
    const area = id ? areas.get(id) : undefined;
    const hint = area?.focusRole === "main" ? `主线 · ${rows.length} 件` : `${rows.length} 件`;
    return closureGroup(area?.name ?? "未归类", rows, hint);
  }).join("");
}

export function weekendView(snap: StageSnapshot, selectedId?: string) {
  const time = snap.time;
  if (!time || (snap.connection?.status === "offline" && !snap.connection.lastSyncedAt)) return "<p>尚未读取本周的安排。</p>";
  const monday = offsetDate(time.weekKey, 7);
  const booked = (time.nextWeekMoves ?? []).filter(move => move.state === "open" && move.weekKey === monday);
  const { facts, candidates } = readWeek(snap);
  const done = facts.filter(f => f.plan.state === "done").length;
  const readOnly = facts.filter(f => !f.candidate);
  const reviewId = (id: string) => "review:" + id;
  const review = readOnly.find(f => reviewId(f.plan.id) === selectedId || f.plan.id === selectedId);
  const choice = review ? undefined : candidates.find(c => c.id === selectedId) ?? candidates[0];
  const fact = review ?? (!choice ? readOnly[0] : undefined);
  const partial = time.otherWeekDays === undefined;
  const tally = partial ? [done && `已完成 ${done}`, facts.length > done && `未完 ${facts.length - done}`]
    .filter(Boolean).join(" · ") || "尚未读全" : `已完成 ${done} · 未完 ${facts.length - done}`;
  const summary = partial ? "本周 · 只读到部分安排" : `本周 · ${facts.length} 件`;
  const pending = readOnly.filter(f => f.plan.state === "open");
  const unfinished = facts.length - done - pending.length;
  const reviewRows = (rows: typeof readOnly) => rows.map(({ plan, origin, reason }) =>
    closureRow(reviewId(plan.id), captureText(plan.title), fact?.plan.id === plan.id, origin, reason));
  const overview = closureGroup(summary, [], tally)
    + closureGroup("下周日程", [weekStrip(time, monday)], datedDestination(monday, time.today) + " 起")
    + `<div data-week-pool><p class="tcs-eyebrow"><span class="tcs-ink">${partial || !time.nextWeekMoves ? "已知候选" : "下周候选"} ${candidates.length} 件</span>${
      unfinished ? `含本周未完 ${unfinished} 件` : ""}</p>${candidateGroups(snap, candidates, choice?.id)}</div>`
    + `<div data-week-review-list>
      ${pending.length ? closureGroup("未完去向", reviewRows(pending), pending.length + " 件") : ""}
      ${done ? closureGroup("本周已完成", reviewRows(readOnly.filter(f => f.plan.state === "done")), done + " 件") : ""}
    </div>`;
  const interval = shortDate(monday, time.today) + "至" + shortDate(offsetDate(monday, 6), time.today);
  const area = choice?.areaId ? snap.areas.find(a => a.id === choice.areaId) : undefined;
  const detail = choice
    ? `<section class="tcs-sheet" data-week-focus="${esc(choice.id)}">
        <p class="tcs-eyebrow">${area ? `<span class="tcs-ink">${esc(area.name)}</span>` : ""}${esc(choice.provenance)}</p>
        <h2>${sculpt(captureText(choice.title))}</h2>${choiceNote(choice)}
        ${time.nextWeekMoves ? `<div class="tcs-next"><button type="button" class="tcs-btn tcs-btn-primary"
         data-week-pick="${esc(choice.id)}" data-week-start="${monday}" title="${interval}，不指定哪天">放入下周</button></div>` : ""}
      </section>`
    : fact ? `<section class="tcs-sheet" data-week-review>
        <p class="tcs-eyebrow">${esc(fact.origin)} · ${fact.plan.state === "done" ? "已完成" : "未完"}${
          fact.plan.actualMinutes ? " · 计时 " + durationLabel(fact.plan.actualMinutes) : ""}</p>
        <h2>${sculpt(captureText(fact.plan.title))}</h2>
        ${fact.plan.lastStopNote ? `<p class="tcs-context">${sculpt(stopText(fact.plan.lastStopNote))}</p>` : ""}
        ${fact.reason ? `<p class="tcs-prior-fact">${esc(fact.reason)}</p>` : ""}
      </section>` : "";
  const custom = time.nextWeekMoves ? `<form data-weekend-form="${monday}" class="tcs-next">
    <input class="tcs-line-input" name="title" aria-label="另写一件" placeholder="另写一件，先不定哪天" maxlength="200" data-plan-draft="week:${monday}">
    <button type="submit" class="tcs-link" aria-label="另写一件放入下周">加入</button></form>` : "";
  return closurePane(overview, `<div class="tcs-intro"><h1>下周</h1>
      <button type="button" class="tcs-plain" data-close-paper>${booked.length || !time.nextWeekMoves ? "合上" : "先空着"}</button></div>
    <p class="tcs-eyebrow">${interval}</p>${detail}${bookedList(time, monday, booked)}
    ${custom}${priorWeek(time)}`, "下周安排");
}
