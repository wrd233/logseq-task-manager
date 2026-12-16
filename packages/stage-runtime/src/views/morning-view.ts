import { workKey } from "@task-copilot/contracts";
import { buildMorningChoices, datedDestination, inactive, nextConstraint, type Choice } from "../attention-facts.ts";
import { closurePane } from "../closure-pane.ts";
import { captureText, escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { dateKeyFromMs, durationLabel, offsetDate, slotShortLabel } from "../time-model.ts";
import type { StageSnapshot } from "../types.ts";
import { workDestination, workDestinationLabel } from "../work-target.ts";
import { carryLines, dailyGroup, dailyNotes, inspectLine, unknownDay, type DailyLine } from "./daily-inventory.ts";

interface MorningOptions {
  alternatives: boolean;
  opensOriginal: boolean;
  journal: boolean;
  timerOpensSource: boolean;
}

function fixedEvents(snap: StageSnapshot, when: "today" | "tomorrow") {
  const time = snap.time;
  if (!time) return [];
  const day = when === "today" ? time.today : time.tomorrowDate;
  return (when === "today" ? time.todaySlots : time.tomorrowSlots)
    .flatMap(slot => slot.hardEvents)
    .filter(e => !e.isShield && e.date === day)
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
}

/** A morning decision needs every morning conflict, not an unrelated first afternoon appointment. */
export function calendarThread(snap: StageSnapshot, when: "today" | "tomorrow") {
  const event = nextConstraint(snap.time, when, snap.generatedAt);
  const meetings = fixedEvents(snap, when).filter(e => when === "today" || e.slotId === "morning");
  if (!event.known || !meetings.length) {
    const label = !event.known ? event.label : when === "today" ? "今天没有固定日程" : "明早没有固定日程";
    return `<p class="tcs-source-line" data-constraint="${when}">${esc(label)}</p>`;
  }
  return meetings.map(e => `<p class="tcs-day-interval" data-constraint="${when}">
    <span>${esc(e.startTime)}–${esc(e.endTime)}</span>${esc(e.title)}</p>`).join("");
}

export function choiceNote(choice: Choice) {
  if (!choice.note) return "";
  return `<p class="tcs-context${choice.evidence === "update" ? " is-fact" : ""}">${sculpt(choice.note)}</p>`;
}

/** A finished schedule can still have a recent pause note. It remains readable
 * in the tally; never promote that note back to the morning's first action. */
function morningInventory(snap: StageSnapshot) {
  const time = snap.time;
  const finished = [
    ...(time?.todaySlots.flatMap(slot => slot.items) ?? []),
    ...(time?.tomorrowSlots.flatMap(slot => slot.items) ?? []),
    ...(time?.otherWeekDays ?? []), ...(time?.weekMoves ?? []),
  ].filter(i => i.state === "done");
  const doneIds = new Set(finished.map(row => row.id));
  const doneProjects = new Set(finished.map(row => row.projectWorkKey ?? (row.workRef && workKey(row.workRef))));
  const blocked = new Map([...snap.areas.flatMap(a => a.projects), ...snap.unassignedWorks]
    .filter(p => inactive(p.lifecycleState)).map(p => [p.workKey,
      /paused|暂停/iu.test(p.lifecycleState ?? "") ? "项目已暂停" :
        /done|completed|完成/iu.test(p.lifecycleState ?? "") ? "项目已完成" : "项目已停用"]));
  const review = new Map<string, string>();
  const records = new Map(time?.recentFocusRecords.map(r => [r.id, r]));
  const choices = buildMorningChoices(snap).filter(c => {
    if (c.id === time?.activeFocus?.id) return true;
    const conflict = c.weekMoveId && doneIds.has(c.weekMoveId) ? "周计划已完成"
      : c.target?.workKey && blocked.get(c.target.workKey);
    if (conflict) {
      // Keep contradictory day rows visible as facts, without either mutating
      // the user's plan or suggesting a completed project as the next action.
      if (c.dayItemId) review.set(c.dayItemId, conflict);
      return false;
    }
    if (c.dayItemId || c.weekMoveId) return true;
    const rec = records.get(c.id);
    if (rec?.dayItemId && doneIds.has(rec.dayItemId)) return false;
    if (rec?.weekMoveId && doneIds.has(rec.weekMoveId)) return false;
    return Boolean(rec) || !doneProjects.has(c.id);
  });
  return { choices, review };
}

export function morningSelection(snap: StageSnapshot, id?: string): Choice | undefined {
  if (unknownDay(snap)) return;
  const { choices } = morningInventory(snap);
  return id === undefined ? choices[0] : choices.find(choice => choice.id === id);
}

const journal = '<button type="button" class="tcs-plain" data-journal>只写日记</button>';
const plan = '<button type="button" class="tcs-link" data-choose-plan>看今天的安排</button>';

function workPaper(snap: StageSnapshot, choice: Choice, options: MorningOptions, next?: Choice) {
  const destination = workDestination(choice.target);
  const linked = destination !== "missing";
  const opens = options.opensOriginal && linked;
  const brief = choice.title.length <= 38 && (choice.evidence === "update" || choice.note.length <= 30);
  const label = workDestinationLabel(choice.target);
  const lead = opens
    ? `<button type="button" class="${brief ? "tcs-paper-lead" : "tcs-btn tcs-btn-primary"}" data-continue-work>${label}</button>`
    : options.journal ? '<button type="button" class="tcs-paper-lead" data-journal>只写日记</button>' : plan;
  const timer = snap.time && !snap.time.activeFocus && snap.connection?.status !== "offline"
    ? `<button type="button" class="tcs-plain" data-start-attention>${opens && options.timerOpensSource
      ? destination === "block" ? "继续并计时" : "打开并计时" : "开始计时"}</button>` : "";
  return `<section class="${brief ? "tcs-light-line" : "tcs-sheet"}" data-morning-choice="${esc(choice.id)}" aria-live="polite">
    <p class="tcs-eyebrow">${choice.role === "main" ? '<span class="tcs-ink">本季主线</span>' : ""}${esc(choice.provenance)}
      ${!linked ? `<span>· ${label}</span>` : choice.target?.title && choice.target.title !== choice.title
        ? `<span>· ${esc(captureText(choice.target.title))}</span>` : ""}</p>
    <h2>${sculpt(captureText(choice.title))}</h2>${choiceNote(choice)}
    <div class="tcs-next">
      ${lead}${timer}${opens && options.journal ? journal : ""}
      ${next ? `<button type="button" class="tcs-plain" data-choice-next="${esc(next.id)}">下一件</button>` : ""}
    </div>
  </section>`;
}

function workLine(choice: Choice): DailyLine {
  return {
    id: choice.id, title: choice.title, source: choice.provenance,
    meta: choice.evidence === "stop" ? "上次停在这里" : choice.role === "main" ? "主线" : choice.provenance,
  };
}

export function morningView(snap: StageSnapshot, choice: Choice | undefined, options: MorningOptions, selectedId?: string) {
  if (unknownDay(snap)) return `<p>连上伴随服务后再看安排。</p>${options.journal ? journal : ""}`;
  const time = snap.time;
  const today = time?.today ?? dateKeyFromMs(snap.generatedAt);
  const { choices, review } = morningInventory(snap);
  const byItem = new Map(choices.filter(c => c.dayItemId).map(c => [c.dayItemId, c]));
  const slots = time?.todaySlots ?? [];
  const items = slots.flatMap(slot => slot.items).filter(i => i.state !== "dropped");
  const done = items.filter(i => i.state === "done");
  const unresolved: DailyLine[] = items.filter(day => review.has(day.id)).map(day => ({
    id: "check:" + day.id, title: day.title, meta: review.get(day.id)!,
    source: "今天" + slotShortLabel(day.slotId) + "仍有安排 · " + review.get(day.id),
    note: stopText(day.lastStopNote),
  }));
  const finished: DailyLine[] = done.map(day => ({
    day, id: "done:" + day.id, title: day.title, meta: "已完成",
    source: [slotShortLabel(day.slotId), "已完成", day.actualMinutes ? "投入 " + durationLabel(day.actualMinutes) : ""]
      .filter(Boolean).join(" · "), note: stopText(day.lastStopNote),
  }));
  const cal = nextConstraint(time, "today", snap.generatedAt);
  const meetings = cal.known ? fixedEvents(snap, "today") : [];
  const events = meetings.map(event => ({
    slotId: event.slotId,
    id: `event:${event.id}:${event.startAt}`, title: event.title, meta: event.startTime + "–" + event.endTime,
    source: [event.calendarName, datedDestination(event.date, today), event.startTime + "–" + event.endTime].join(" · "),
  }));
  const notes = dailyNotes(snap, "morning");
  const carry = carryLines(snap);
  const yesterday = offsetDate(today, -1);
  const prior = carry.filter(row => row.day?.date === yesterday);
  const older = carry.filter(row => row.day?.date !== yesterday);
  const inspection: DailyLine | undefined = [
    ...events, ...finished, ...unresolved, ...notes.near, ...carry, ...notes.later, ...notes.voices, ...notes.reminders,
  ].find(row => row.id === selectedId) ?? (!choices.length ? unresolved[0] : undefined);
  const focus = inspection ? undefined : choices.find(c => c.id === (selectedId ?? choice?.id)) ?? choices[0];
  const current = inspection?.id ?? focus?.id;
  const following = focus && choices.length > 1 ? choices[(choices.indexOf(focus) + 1) % choices.length] : undefined;
  const active = choices.find(c => c.id === time?.activeFocus?.id);
  const lone = active && !items.some(i => i.id === active.dayItemId) ? [workLine(active)] : [];
  const other = choices.filter(c => !c.dayItemId && c.id !== active?.id);
  const summary = time
    ? [`${items.length} 件安排`, `已完成 ${done.length}`, `待办 ${items.length - done.length}`].join(" · ")
    : "尚未读取今天的安排";
  const counts = [cal.known ? `固定日程 ${events.length}` : "", notes.summary,
    time ? `昨日遗留 ${prior.length}` : "", older.length ? `更早 ${older.length}` : ""].filter(Boolean).join(" · ");
  const overview = `<header class="tcs-day-heading"><h1>今天</h1><span>${summary}</span>
      <p>${counts}</p></header>${notes.issue}` +
    dailyGroup("当前专注", lone, current) +
    (!cal.known ? calendarThread(snap, "today") : "") +
    '<div class="tcs-day-periods">' + slots.map(slot => {
      const rows = slot.items.filter(day => day.state !== "dropped").map(day => {
        const item = byItem.get(day.id);
        const conflict = review.get(day.id);
        const meta = conflict || (day.state === "done" ? "已完成" : item && item === active ? item.provenance
          : day.calendarShield ? day.calendarShield.startTime + "–" + day.calendarShield.endTime
            : item?.evidence === "stop" ? "上次停在这里" : day.actualMinutes ? "已投入 " + durationLabel(day.actualMinutes) : "待办");
        return { id: item?.id ?? (conflict ? "check:" : "done:") + day.id, title: day.title, meta, source: slot.spec.name };
      });
      const fixed = events.filter(event => event.slotId === slot.spec.id);
      return dailyGroup(slotShortLabel(slot.spec.id), [...fixed, ...rows], current, "");
    }).join("") + "</div>" +
    dailyGroup("外部承诺", [...notes.near, ...notes.later], current) +
    dailyGroup("提醒", notes.reminders, current) +
    dailyGroup("昨日遗留", prior, current) +
    dailyGroup("更早的安排", older, current) +
    dailyGroup("本周另有", other.filter(c => c.weekMoveId).map(workLine), current) +
    dailyGroup("项目与停点", other.filter(c => !c.weekMoveId).map(workLine), current) +
    dailyGroup("顺手记下", notes.voices, current);
  const detail = inspection ? inspectLine(inspection, inspection.day?.state === "open" && snap.connection?.status !== "offline" && !inspection.day.id.includes("|")
      ? `<button type="button" class="tcs-paper-lead" data-carryover="${esc(inspection.day.id)}|to-today">放入 ${datedDestination(today, today, inspection.day.slotId)}</button>${plan}`
      : plan + (options.journal ? journal : ""))
    : focus ? workPaper(snap, focus, options, following)
      : `<section class="tcs-light-line"><h2>${time ? done.length ? "今天的安排已完成" : "今天尚未安排" : "今天的安排尚未读取"}</h2>
         <div class="tcs-next">${options.journal ? journal : ""}${plan}</div></section>`;
  return closurePane(overview, detail);
}
