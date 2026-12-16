import { workKey } from "@task-copilot/contracts";
import { calendarIssue, dateKeyFromMs, offsetDate, validDate, weekKeyFor } from "./time-model.ts";
import { stopText } from "./keyword-sculpt.ts";
import { resolveWork, type WorkHint } from "./work-target.ts";
import type { TimeSnapshot } from "./time-types.ts";
import type { StageFocusRole, StageInboxViewItem, StageSnapshot, StageWorkTarget } from "./types.ts";

export interface Choice {
  id: string;
  title: string;
  provenance: string;
  note: string;
  target?: StageWorkTarget;
  areaId?: string;
  role?: StageFocusRole;
  dayItemId?: string;
  weekMoveId?: string;
}

/** Intent wins over recency: an explicit morning plan > this week > last stopping point
 * > a project on the main line > another active project. Never promote overdue plans. */
export function buildMorningChoices(snap: StageSnapshot): Choice[] {
  const time = snap.time;
  const choices: Choice[] = [];
  const seen = new Set<string>();
  const add = (hint: WorkHint, id: string, provenance: string, note: string | undefined,
    areaId?: string | null, links: Pick<Choice, "dayItemId" | "weekMoveId"> = {}) => {
    const key = hint.projectWorkKey ?? (hint.workRef ? workKey(hint.workRef) : undefined);
    const previous = key && time?.recentFocusRecords.find((rec) =>
      (rec.projectWorkKey === key || (rec.workRef && workKey(rec.workRef) === key)) && (rec.stopNote || rec.lastBlockUuid));
    const anchor = hint.lastBlockUuid ?? (previous ? previous.lastBlockUuid : undefined);
    const target = resolveWork(snap, { ...hint, ...(anchor ? { lastBlockUuid: anchor } : {}) });
    // Never replace a missing project link by opening a different project with the same title.
    if (!target && !links.dayItemId && !links.weekMoveId) return;
    const dedupe = target?.workKey ?? id;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    const area = areaId ? snap.areas.find((a) => a.id === areaId) : undefined;
    choices.push({ id, title: hint.title, provenance, note: stopText(note ?? (previous ? previous.stopNote : undefined)),
      ...(target ? { target } : {}), ...(area ? { areaId: area.id, role: area.focusRole } : {}), ...links });
  };
  const active = time?.activeFocus;
  if (active) add(active, active.id, active.status === "paused" ? "上次暂停" : "正在进行", active.stopNote, active.areaId);
  for (const slot of time?.todaySlots ?? []) {
    for (const item of slot.items) {
      if (item.state === "open") add(item, item.id, slot.spec.name, item.lastStopNote, item.areaId, { dayItemId: item.id });
    }
  }
  for (const move of time?.weekMoves ?? []) {
    if (move.state === "open") add(move, move.id, "本周安排", move.lastStopNote, move.areaId, { weekMoveId: move.id });
  }
  for (const record of time?.recentFocusRecords ?? []) {
    if (record.lastBlockUuid || record.stopNote) add(record, record.id, "上次停在这里", record.stopNote, record.areaId);
  }
  for (const area of [...snap.areas].sort((a, b) => Number(b.focusRole === "main") - Number(a.focusRole === "main"))) {
    if (area.parked) continue;
    for (const project of area.projects) {
      if (inactive(project.lifecycleState)) continue;
      add(project, project.workKey, area.name, project.annotation, area.id);
    }
  }
  // A first visit should not require a course in portfolio setup.
  if (!snap.areas.length) {
    for (const item of [...snap.unassignedWorks].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (/project|项目/iu.test(item.objectType)) add(item, item.workKey, "最近的项目", undefined);
    }
  }
  return choices;
}

function inactive(state?: string) {
  return /^(?:done|cancelled|archived|completed|paused|closed|已完成|暂停|归档)$/iu.test(state ?? "");
}

/** Calendar absence is a different observation from looking and seeing no appointments. */
export function nextConstraint(time: TimeSnapshot | undefined, when: "today" | "tomorrow", now: number) {
  const issue = calendarIssue(time?.calendarDiagnostics);
  if (issue || !time) return { label: issue ?? "日历未连接", clock: "", known: false };
  const day = when === "today" ? time.today : time.tomorrowDate;
  if (time.calendarDiagnostics?.throughDate && day > time.calendarDiagnostics.throughDate) {
    return { label: "这天的日程尚未读取", clock: "", known: false };
  }
  const slots = when === "today" ? time.todaySlots : time.tomorrowSlots;
  const first = slots.flatMap((slot) => slot.hardEvents)
    .filter((event) => !event.isShield && event.date === day && Date.parse(event.endAt) > now)
    .sort((left, right) => left.startAt.localeCompare(right.startAt))[0];
  return first ? { clock: first.startTime, label: first.title, known: true }
    : { clock: "", label: when === "today" ? "今天没有后续日程" : "这天还没有固定日程", known: true };
}

// Only lift explicit words. Relative dates are relative to the note, never the currently viewed day.
function statedDate(item: StageInboxViewItem): string | undefined {
  const text = item.text;
  const base = item.journalDate && validDate(item.journalDate) ? item.journalDate
    : item.createdAt > 0 ? dateKeyFromMs(item.createdAt) : null;
  const iso = text.match(/(?:^|\D)(\d{4}-\d{2}-\d{2})(?!\d)/u)?.[1];
  if (iso && validDate(iso)) return iso;
  const date = text.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/u);
  if (date && (date[1] || base)) {
    const key = `${date[1] ?? base!.slice(0, 4)}-${date[2]!.padStart(2, "0")}-${date[3]!.padStart(2, "0")}`;
    return validDate(key) ? key : undefined;
  }
  if (!base || !validDate(base)) return;
  if (/后天|后早|后晚/u.test(text)) return offsetDate(base, 2);
  if (/明天|明早|明晚|明日/u.test(text)) return offsetDate(base, 1);
  if (/今天|今早|今晚|今日|下班前/u.test(text)) return base;
  const dow = text.match(/(本周|下周)([一二三四五六日天])/u);
  if (dow) return offsetDate(weekKeyFor(base), (dow[1] === "下周" ? 7 : 0) + Math.min(6, "一二三四五六日天".indexOf(dow[2]!)));
}

/** Distinguish an external promise from a private deadline. Ambiguous notes stay in the inbox. */
export function commitments(snap: StageSnapshot) {
  const external = /承诺|答应|说好|约好|已约|交付|交给|发给|答复|回电|汇报给|确认给|回复|承接|交代|拜托|要给|负责把|约定|约了/u;
  return snap.inbox.filter((item) => !item.cooled && item.pocket === "commit"
    && (external.test(item.text) || external.test(item.prefixDetected ?? "")))
    .map((item) => ({ item, date: statedDate(item) }))
    .sort((a, b) => (a.date ?? "未定").localeCompare(b.date ?? "未定") || a.item.createdAt - b.item.createdAt);
}
