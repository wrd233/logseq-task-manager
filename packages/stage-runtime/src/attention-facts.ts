import { workKey } from "@task-copilot/contracts";
import { calendarIssue, dateKeyFromMs, destinationLabel, offsetDate, shortMonthDayLabel, slotShortLabel, validDate, weekKeyFor } from "./time-model.ts";
import { stopText } from "./keyword-sculpt.ts";
import { resolveWork, workIndex, type WorkHint } from "./work-target.ts";
import type { TimeSnapshot } from "./time-types.ts";
import type { StageFocusRole, StageInboxViewItem, StageSnapshot, StageWorkTarget } from "./types.ts";

export interface Choice {
  id: string;
  title: string;
  provenance: string;
  note: string;
  evidence?: "stop" | "update" | "note";
  target?: StageWorkTarget;
  areaId?: string;
  role?: StageFocusRole;
  dayItemId?: string;
  weekMoveId?: string;
}

export function datedDestination(date: string, today: string, slot?: "morning" | "afternoon" | "evening") {
  return (date.slice(0, 4) !== today.slice(0, 4) ? date.slice(0, 4) + " 年 " : "") + destinationLabel(date, slot);
}

export function shortDate(date: string, today: string) {
  return (date.slice(0, 4) !== today.slice(0, 4) ? date.slice(0, 4) + "年" : "") + shortMonthDayLabel(date);
}

/** Intent before recency. An exact work key, never a title or a fuzzy inbox match,
 * may carry the last stopping point from one day to another. */
export function buildMorningChoices(snap: StageSnapshot): Choice[] {
  const time = snap.time;
  const today = time?.today ?? dateKeyFromMs(snap.generatedAt);
  const choices: Choice[] = [];
  const seen = new Set<string>();
  const scheduledWeeks = new Set<string>();
  const byKey = workIndex(snap);
  const catalog = new Map(snap.areas.flatMap(area => area.projects.map(project => [project.workKey, project] as const)));
  const add = (hint: WorkHint, id: string, provenance: string, note: string | undefined,
    areaId?: string | null, links: Pick<Choice, "dayItemId" | "weekMoveId"> = {}, updatedAt?: number) => {
    const key = hint.projectWorkKey ?? (hint.workRef ? workKey(hint.workRef) : undefined);
    const specific = Boolean(links.dayItemId || links.weekMoveId);
    if (!specific && key && seen.has(key)) return;
    if (!links.dayItemId && links.weekMoveId && scheduledWeeks.has(links.weekMoveId)) return;
    const ownStop = stopText(note);
    const ownAnchor = hint.lastBlockUuid?.trim();
    // A dated row may share both title and project (even a parent week item)
    // with another row. Prefer the most specific identity, and don't combine a
    // local stop with a location from a separate history entry.
    const previous = key && !ownStop && !ownAnchor && time?.activeFocus?.id !== id
      ? time?.recentFocusRecords.find(rec =>
        (links.dayItemId ? rec.dayItemId === links.dayItemId
          : links.weekMoveId ? rec.weekMoveId === links.weekMoveId : true) &&
        (!rec.projectWorkKey || rec.projectWorkKey === key) && (!rec.workRef || workKey(rec.workRef) === key) &&
        (rec.projectWorkKey || rec.workRef) && (rec.stopNote || rec.lastBlockUuid))
      : undefined;
    const anchor = ownAnchor || previous?.lastBlockUuid;
    const target = resolveWork(snap, { ...hint, ...(anchor ? { lastBlockUuid: anchor } : {}) }, byKey);
    if (!target && !links.dayItemId && !links.weekMoveId && time?.activeFocus?.id !== id) return;
    // Two dated actions can belong to the same project. Their IDs, not their
    // project, distinguish them. Don't offer the linked week row a second time.
    if (target?.workKey) seen.add(target.workKey);
    if (links.weekMoveId) scheduledWeeks.add(links.weekMoveId);
    const area = areaId ? snap.areas.find(a => a.id === areaId) : undefined;
    const project = target?.workKey ? catalog.get(target.workKey) : undefined;
    const stop = ownStop || (target ? stopText(previous?.stopNote) : "");
    const annotation = stopText(project?.annotation);
    const modified = project?.updatedAt ?? updatedAt;
    const update = modified && modified > 0 && modified <= snap.generatedAt
      ? shortDate(dateKeyFromMs(modified), today) + " 有更新" : "";
    const detail = stop && stop !== hint.title ? { note: stop, evidence: "stop" as const }
      : annotation && annotation !== hint.title ? { note: annotation, evidence: "note" as const }
        : update ? { note: update, evidence: "update" as const } : { note: "" };
    choices.push({ id, title: hint.title, provenance, ...detail,
      ...(target ? { target } : {}), ...(area ? { areaId: area.id, role: area.focusRole } : {}), ...links });
  };
  const active = time?.activeFocus;
  if (active) add(active, active.id, active.status === "paused" ? "上次暂停" : "正在计时", active.stopNote, active.areaId,
    { ...(active.dayItemId ? { dayItemId: active.dayItemId } : {}), ...(active.weekMoveId ? { weekMoveId: active.weekMoveId } : {}) });
  for (const slot of time?.todaySlots ?? []) {
    for (const item of slot.items) {
      if (item.state === "open" && item.id !== active?.dayItemId) {
        add(item, item.id, "今天" + slotShortLabel(slot.spec.id), item.lastStopNote, item.areaId,
          { dayItemId: item.id, ...(item.weekMoveId ? { weekMoveId: item.weekMoveId } : {}) });
      }
    }
  }
  for (const move of time?.weekMoves ?? []) {
    if (move.state === "open") add(move, move.id, "本周安排", move.lastStopNote, move.areaId, { weekMoveId: move.id });
  }
  for (const record of time?.recentFocusRecords ?? []) {
    if (record.lastBlockUuid || record.stopNote) add(record, record.id, shortDate(record.date, today) + " · 上次停处", record.stopNote, record.areaId);
  }
  const projects = snap.areas.filter(area => !area.parked && area.focusRole !== "parked")
    .flatMap(area => area.projects.filter(p => !inactive(p.lifecycleState)).map(project => ({ project, area })))
    .sort((a, b) => Number(b.area.focusRole === "main") - Number(a.area.focusRole === "main") ||
      b.project.updatedAt - a.project.updatedAt);
  for (const { project, area } of projects) add(project, project.workKey, area.name, undefined, area.id);
  if (!snap.areas.length) {
    for (const item of [...snap.unassignedWorks].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (/project|项目/iu.test(item.objectType) && !inactive(item.lifecycleState)) add(item, item.workKey, "项目", undefined, undefined, {}, item.updatedAt);
    }
  }
  return choices;
}

export function inactive(state?: string) {
  return /^(?:done|cancelled|canceled|archived|completed|paused|closed|已?完成|已?暂停|已?归档|已?取消|已?关闭)$/iu.test(state?.trim() ?? "");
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
  return first ? { clock: first.startTime + "–" + first.endTime, label: first.title, known: true }
    : { clock: "", label: when === "today" ? "今天没有后续日程" : "这天还没有固定日程", known: true };
}

/** A relative date belongs to the original sentence, not to the day it was synced. */
export function recordedDate(item: StageInboxViewItem): string | undefined {
  if (item.journalDate) return validDate(item.journalDate) ? item.journalDate : undefined;
  const created = item.createdAt > 0 ? dateKeyFromMs(item.createdAt) : null;
  return validDate(created) ? created : undefined;
}

export function statedDate(item: StageInboxViewItem): string | undefined {
  const base = recordedDate(item);
  const text = item.text;
  // An incomplete alternative ("3 日或 4 日") is not a single, certain date.
  if (/(?:年|月|日|号)\s*(?:或(?:者)?|还是|、|至|到|[~—～])\s*(?:\d|[今明去后]\s*年)/u.test(text)) return;
  const seen = new Set<string>();
  for (const match of text.matchAll(/(?<!\d)\d{4}-\d{2}-\d{2}(?!\d)/gu)) {
    if (!validDate(match[0])) return;
    seen.add(match[0]);
  }
  for (const match of text.matchAll(/(?<!\d)(?:(\d{4}|[今明后去])\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/gu)) {
    const [, word, month, day] = match;
    const delta: Record<string, number> = { 今: 0, 明: 1, 后: 2, 去: -1 };
    const year = word && /^\d{4}$/u.test(word) ? Number(word)
      : base ? Number(base.slice(0, 4)) + (delta[word ?? "今"] ?? 0) : 0;
    const key = [String(year), month!.padStart(2, "0"), day!.padStart(2, "0")].join("-");
    // “1 月 3 日” in December could be a past example or next January. Don't decide for them.
    if (!validDate(key) || (!word && base && (key < base || /[今明后去]年/u.test(text)))) return;
    seen.add(key);
  }
  for (const match of text.matchAll(/后天|后早|后晚|明天|明早|明晚|明日|今天|今早|今晚|今日|(本周|下周)([一二三四五六日天])/gu)) {
    if (!base) return;
    if (match[1]) {
      seen.add(offsetDate(weekKeyFor(base), (match[1] === "下周" ? 7 : 0) + Math.min(6, "一二三四五六日天".indexOf(match[2]!))));
    } else {
      seen.add(offsetDate(base, match[0].startsWith("后") ? 2 : match[0].startsWith("明") ? 1 : 0));
    }
  }
  if (!seen.size && base && /下班前/u.test(text) && !/[今明后去]年|下周|下月/u.test(text)) return base;
  return seen.size === 1 ? [...seen][0] : undefined;
}

function clockOrder(text: string) {
  const time = text.match(/(?<!\d)([01]?\d|2[0-3])[:：]([0-5]\d)(?!\d)/u);
  return time ? Number(time[1]) * 60 + Number(time[2]) : 1440;
}

/** Keep a past date as evidence, never as proof that a promise is broken. */
export function commitments(snap: StageSnapshot, today = snap.time?.today ?? dateKeyFromMs(snap.generatedAt)) {
  const external = /承诺|答应|说好|说过了|[跟和][^\s，。；,.;]{1,8}说过|约好|已约|交付|交给|发给|答复|回电|汇报给|确认给|回复|承接|交代|拜托|要给|负责把|约定|约了|确认边界|兜底|一起把|\[责任\]/u;
  const group = (date?: string) => !date ? 2 : date < today ? 1 : 0;
  return snap.inbox.filter((item) => !item.cooled && item.pocket === "commit"
    && (external.test(item.text) || external.test(item.prefixDetected ?? "")))
    .map((item) => ({ item, date: statedDate(item) }))
    .sort((a, b) => group(a.date) - group(b.date) ||
      (a.date && b.date ? a.date.localeCompare(b.date) * (a.date < today ? -1 : 1) ||
        clockOrder(a.item.text) - clockOrder(b.item.text) : 0) ||
      a.item.createdAt - b.item.createdAt);
}
