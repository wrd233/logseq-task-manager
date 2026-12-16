import { workKey } from "@task-copilot/contracts";
import { inactive, shortDate, type Choice } from "../attention-facts.ts";
import { stopText } from "../keyword-sculpt.ts";
import { dateKeyFromMs, offsetDate, slotShortLabel, weekdayShortLabel } from "../time-model.ts";
import type { DaySlotItem, TimeSnapshot, WeekMoveItem } from "../time-types.ts";
import type { StageAreaNode, StageProjectNode, StageSnapshot } from "../types.ts";
import { resolveWork, workIndex, type WorkHint } from "../work-target.ts";

type Planned = DaySlotItem | WeekMoveItem;
export type WeekendChoice = Choice & { sourceAdvancementId?: string };
type WeekFact = { plan: Planned; origin: string; candidate?: WeekendChoice; reason?: string };

function keyOf(item: WorkHint) {
  return item.projectWorkKey ?? (item.workRef ? workKey(item.workRef) : undefined);
}

export function weekDays(time: TimeSnapshot) {
  const next = offsetDate(time.weekKey, 7);
  const days = new Map<string, DaySlotItem>();
  for (const day of [...time.todaySlots.flatMap(slot => slot.items), ...time.tomorrowSlots.flatMap(slot => slot.items),
    ...time.carryoverItems, ...(time.otherWeekDays ?? [])]) {
    if (day.date < time.weekKey || day.date >= next) continue;
    const seen = days.get(day.id);
    if (!seen || day.updatedAt > seen.updatedAt || (day.updatedAt === seen.updatedAt && day.state !== "open")) days.set(day.id, day);
  }
  return [...days.values()].filter(day => day.state !== "dropped").sort((a, b) => a.date.localeCompare(b.date));
}

function origin(plan: Planned) {
  return "date" in plan ? weekdayShortLabel(plan.date) + slotShortLabel(plan.slotId) : "本周计划";
}

/** A timed session is evidence for a live plan, not another opportunity to
 * schedule its old title. Build the pool from current sources, not history. */
export function readWeek(snap: StageSnapshot) {
  const time = snap.time;
  const facts: WeekFact[] = [];
  const candidates: WeekendChoice[] = [];
  if (!time || (snap.connection?.status === "offline" && !snap.connection.lastSyncedAt)) return { facts, candidates };

  const byKey = workIndex(snap);
  const moves = new Map(time.weekMoves.filter(move => move.weekKey === time.weekKey && move.state !== "dropped").map(move => [move.id, move]));
  const days = weekDays(time);
  const following = offsetDate(time.weekKey, 7);
  const booked = (time.nextWeekMoves ?? []).filter(m => m.state !== "dropped" && m.weekKey === following);
  const bookedByTitle = new Map<string, WeekMoveItem[]>();
  const bookedSteps = new Set<string>();
  for (const item of booked) {
    const title = item.title.trim();
    const rows = bookedByTitle.get(title) ?? [];
    rows.push(item);
    bookedByTitle.set(title, rows);
    if (item.sourceAdvancementId) bookedSteps.add(item.sourceAdvancementId);
  }
  const catalog = new Map<string, { project: StageProjectNode; area: StageAreaNode }>();
  const areas = new Map(snap.areas.map(area => [area.id, area]));
  const quiet = new Set(snap.dormantAreas.map(area => area.id));
  const children = new Set<string>();
  const blocked = new Set<string>();
  const closedSteps = new Set<string>();
  const plannedSteps = new Set<string>();
  const plannedProjects = new Set<string>();
  const plannedTitles = new Map<string, Set<string | null>>();
  const alreadyPlanned = (work: { workKey: string; title: string }, areaId: string | null) => {
    if (plannedProjects.has(work.workKey)) return true;
    const scopes = plannedTitles.get(work.title.trim());
    return scopes?.has(null) || scopes?.has(areaId);
  };
  const register = (item: Planned) => {
    const key = keyOf(item);
    if (key) plannedProjects.add(key);
    else {
      const title = item.title.trim();
      const scopes = plannedTitles.get(title) ?? new Set<string | null>();
      scopes.add(item.areaId ?? null);
      plannedTitles.set(title, scopes);
    }
    if ("sourceAdvancementId" in item && item.sourceAdvancementId) plannedSteps.add(item.sourceAdvancementId);
  };
  for (const area of snap.areas) {
    if (area.parked || area.focusRole === "parked") quiet.add(area.id);
    for (const project of area.projects) {
      catalog.set(project.workKey, { area, project });
      if (inactive(project.lifecycleState) || quiet.has(area.id)) blocked.add(project.workKey);
      for (const child of project.childWorks) {
        children.add(child.workKey);
        if (blocked.has(project.workKey) || inactive(child.lifecycleState)) blocked.add(child.workKey);
      }
      for (const item of project.advancements) if (item.state === "done") closedSteps.add(item.id);
    }
    for (const item of area.areaAdvancements) if (item.state === "done") closedSteps.add(item.id);
  }
  for (const project of snap.unassignedWorks) if (inactive(project.lifecycleState)) blocked.add(project.workKey);
  for (const item of [...moves.values(), ...days, ...booked]) register(item);

  const offer = (hint: WorkHint, id: string, provenance: string, areaId?: string | null, note = "",
    updatedAt?: number, sourceAdvancementId?: string): WeekendChoice | undefined => {
    const key = keyOf(hint);
    const entry = key && catalog.get(key);
    const area = (areaId && areas.get(areaId)) || (entry && entry.area);
    if ((areaId && quiet.has(areaId)) || (key && blocked.has(key))) return;
    if (sourceAdvancementId && closedSteps.has(sourceAdvancementId)) return;
    if (sourceAdvancementId && bookedSteps.has(sourceAdvancementId)) return;
    if (bookedByTitle.get(hint.title.trim())?.some(m => {
      if (sourceAdvancementId && m.sourceAdvancementId) return false;
      const other = keyOf(m);
      if (key && other && key !== other) return false;
      return !areaId || !m.areaId || areaId === m.areaId;
    })) return;
    const target = key ? resolveWork(snap, hint, byKey) : undefined;
    if (key && !target) return;
    const stop = stopText(note);
    const annotation = entry && stopText(entry.project.annotation);
    const stamp = updatedAt ?? (entry ? entry.project.updatedAt : 0);
    const detail = stop && stop !== hint.title ? { note: stop, evidence: sourceAdvancementId && id === sourceAdvancementId ? "note" as const : "stop" as const }
      : annotation && annotation !== hint.title ? { note: annotation, evidence: "note" as const }
        : stamp > 0 && stamp <= snap.generatedAt
          ? { note: shortDate(dateKeyFromMs(stamp), time.today) + " 有更新", evidence: "update" as const } : { note: "" };
    const choice: WeekendChoice = {
      id, title: hint.title, provenance, ...detail, ...(target ? { target } : {}),
      ...(area ? { areaId: area.id, role: area.focusRole } : {}),
      ...(sourceAdvancementId ? { sourceAdvancementId } : {}),
    };
    candidates.push(choice);
    return choice;
  };

  // A day and its week parent can have opposite states. Show the discrepancy
  // rather than silently rolling the completed action forward. Never join by title alone.
  const linked = new Map<string, DaySlotItem[]>();
  const represented = new Set<string>();
  for (const day of days) {
    if (!day.weekMoveId) continue;
    const parent = moves.get(day.weekMoveId);
    if (!parent || day.title !== parent.title || keyOf(parent) !== keyOf(day)) continue;
    if (day.state === parent.state) represented.add(day.id);
    const list = linked.get(parent.id) ?? [];
    list.push(day);
    linked.set(parent.id, list);
  }
  for (const item of [...moves.values(), ...days]) {
    const parent = "date" in item && item.weekMoveId ? moves.get(item.weekMoveId) : undefined;
    const dates = linked.get(item.id) ?? [];
    if (represented.has(item.id)) continue;
    const slots = dates.filter(day => represented.has(day.id)).map(origin);
    const where = slots.length ? [...new Set(slots)].join("、") : origin(item);
    const fact: WeekFact = { plan: item, origin: where };
    facts.push(fact);
    if (item.state !== "open") continue;
    const key = keyOf(item);
    const stepId = "date" in item ? parent?.sourceAdvancementId : item.sourceAdvancementId;
    if (parent?.state === "done") fact.reason = "对应的周计划已完成";
    else if (dates.length && dates.every(d => d.state === "done")) fact.reason = "已排的日程已完成";
    else if (stepId && closedSteps.has(stepId)) fact.reason = "原待办已完成";
    else if (item.areaId && quiet.has(item.areaId)) fact.reason = "所属领域已搁置或久未动";
    else if (key && blocked.has(key)) fact.reason = "原项目已结束或暂停";
    // A saved workRef outlives the project. It is not proof that an archived
    // or parked project still belongs in the pool when its area link is gone.
    else if (key && !byKey.has(key) && !children.has(key)) fact.reason = "暂未读到原项目";
    else {
      const candidate = offer(item, item.id, where + " · 未完", item.areaId, item.lastStopNote, undefined, stepId);
      if (candidate) fact.candidate = candidate;
      else fact.reason = key && !resolveWork(snap, item, byKey) ? "未找到原项目" : "下周已有安排";
    }
  }

  for (const area of snap.areas) {
    if (quiet.has(area.id)) continue;
    for (const step of [...area.areaAdvancements, ...area.projects.flatMap(p => p.advancements)]) {
      if (step.state !== "active" || plannedSteps.has(step.id)) continue;
      offer(step, step.id, "待办", area.id, step.reason, step.updatedAt, step.id);
    }
    for (const project of area.projects) {
      if (alreadyPlanned(project, area.id)) continue;
      offer(project, project.workKey, "项目", area.id, "", project.updatedAt);
    }
  }
  for (const work of snap.unassignedWorks) {
    if (!/project|项目/iu.test(work.objectType) || alreadyPlanned(work, null)) continue;
    offer(work, work.workKey, "未归类的项目", undefined, "", work.updatedAt);
  }
  return { facts, candidates };
}
