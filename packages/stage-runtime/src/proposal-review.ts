import { datedDestination } from "./attention-facts.ts";
import { areaDomainLabel, focusRoleLabel } from "./pulse.ts";
import type { TimeGhostProposal, TimeSnapshot } from "./time-types.ts";
import type { StageGhostProposal, StageSnapshot, StageUserAction } from "./types.ts";

export interface ProposalReview {
  kind: "review";
  domain: "area" | "week";
  heading: string;
  rows: string[];
  action: StageUserAction;
  version: number;
}

function areaEffects(snap: StageSnapshot, p: StageGhostProposal): string[] {
  if (p.kind === "propose-areas") {
    const previous = snap.areas.length + snap.dormantAreas.length;
    const headings = [...(p.proposedAreas ?? []), ...(p.proposedDormantAreas ?? [])];
    return [
      previous ? `将替换原有 ${previous} 个领域、归类和季度设置。日记不变。` : "只改变工作台里的分组。",
      ...headings.map((a) => `${a.name} · ${a.workKeys.length} 项${p.proposedDormantAreas?.includes(a) ? " · 暂放" : ""}`),
    ];
  }
  const area = snap.areas.find((a) => a.id === (p.targetAreaId ?? p.areaId));
  if (!area) return [];
  if (p.kind === "propose-area-role") {
    const main = snap.areas.find((a) => a.focusRole === "main" && a.id !== area.id);
    const effects = [
      `「${area.name}」 · ${area.scopeSize ?? area.projects.length} 个项目${area.focusRole === "main" ? "，含当前主线" : ""}`,
    ];
    if (p.proposedRole) effects.push(`${focusRoleLabel(area.focusRole)} 改为 ${focusRoleLabel(p.proposedRole)}`);
    if (p.proposedRole === "main" && main) {
      effects.push(`现主线「${main.name}」的 ${main.scopeSize ?? main.projects.length} 个项目将转为${focusRoleLabel(p.demoteCurrentMainTo ?? "side")}。`);
    }
    if (p.proposedDomain) effects.push("归入：" + areaDomainLabel(p.proposedDomain));
    if (p.proposedQuarterGoal !== undefined) effects.push("季度目标：" + (p.proposedQuarterGoal || "清空"));
    if (p.proposedAntiGoal !== undefined) effects.push("明确不做：" + (p.proposedAntiGoal || "清空"));
    if (p.proposedWeeklyMinimum !== undefined) effects.push("每周底线：" + (p.proposedWeeklyMinimum || "清空"));
    return effects;
  }
  const project = area.projects.find((item) => item.workKey === (p.targetProjectWorkKey ?? p.projectWorkKey));
  if ((p.targetProjectWorkKey || p.projectWorkKey) && !project) return [];
  const place = project ? area.name + " / " + project.title : area.name;
  if (p.kind === "propose-move") {
    const moved = [...snap.areas.flatMap((a) => a.projects), ...snap.unassignedWorks].find((w) => w.workKey === p.moveWorkKey);
    return moved ? [`「${moved.title}」移入「${area.name}」`] : [];
  }
  return [`${place} · ${p.title}${p.sourceInboxId ? "（原卡移出收件）" : ""}`];
}

function timeEffects(time: TimeSnapshot, p: TimeGhostProposal): string[] {
  const date = p.date ?? time.today;
  const when = (key: string) => datedDestination(key, time.today);
  const week = when(time.weekKey) + "这一周";
  if (p.kind === "week-add-move") return [`${when(p.weekKey ?? time.weekKey)}这一周 · ${p.title}`];
  if (p.kind === "carryover-triage") {
    const target = time.carryoverItems.find((i) => i.id === p.dayItemId);
    if (!target) return [];
    const destination = p.triageAction === "drop" ? "从安排移除"
      : p.triageAction === "to-today" ? datedDestination(time.today, time.today, p.slotId) : "放回" + week;
    return [`${target.title} · ${destination}`];
  }
  const rows = (date === time.today ? time.todaySlots : date === time.tomorrowDate ? time.tomorrowSlots : [])
    .flatMap((s) => s.items).filter((i) => i.state === "open");
  if (p.kind === "day-rescue") {
    if ((date !== time.today && date !== time.tomorrowDate) || (p.dayItemId && !rows.some(i => i.id === p.dayItemId))) return [];
    const moved = rows.filter((i) => i.id !== p.dayItemId);
    if (moved.some(i => i.calendarShield)) return [];
    return [`${when(date)}只留「${p.title}」，其余 ${moved.length} 件放回${week}。`, ...moved.map(i => i.title)];
  }
  const prior = rows.find((i) => i.id === p.replaceItemId && i.slotId === (p.slotId ?? "morning"));
  if (p.replaceItemId && (!prior || prior.calendarShield)) return [];
  const label = datedDestination(date, time.today, p.slotId ?? "morning");
  return [`${label} · ${p.title}${prior ? "，替换「" + prior.title + "」" : ""}`];
}

/** Only the exact set the user saw can be accepted. Room-wide role changes never ride in a batch. */
export function proposalReview(snap: StageSnapshot, domain: "area" | "week", ids: string[]): ProposalReview | null {
  if (!ids.length || new Set(ids).size !== ids.length) return null;
  const decisions = ids.map((proposalId) => ({ proposalId, action: "accept" as const }));
  const rows: string[] = [];
  let heading = `这 ${ids.length} 条建议的去向`;
  for (const id of ids) {
    if (domain === "area") {
      const item = snap.ghostProposals.find((p) => p.id === id);
      if (!item) return null;
      if (item.kind === "propose-area-role") {
        if (ids.length !== 1 || snap.viewport.zoomLevel !== 1 || snap.viewport.areaId !== item.areaId) return null;
        heading = "调整这个领域";
      } else if (item.kind === "propose-areas") {
        if (ids.length !== 1) return null;
        heading = "确认新的分组";
      } else if (ids.length > 1 && snap.viewport.zoomLevel !== 0) return null;
      const effects = areaEffects(snap, item);
      if (!effects.length) return null;
      rows.push(...effects);
    } else {
      const item = snap.time?.ghostProposals.find((p) => p.id === id);
      if (!item || !snap.time) return null;
      if (item.kind === "day-rescue" && ids.length > 1) return null;
      const effects = timeEffects(snap.time, item);
      if (!effects.length) return null;
      rows.push(...effects);
    }
  }
  const action: StageUserAction = domain === "area"
    ? { type: "resolve-proposals", decisions, expectedVersion: snap.version }
    : { type: "time", action: { type: "resolve-time-proposals", decisions } };
  return { kind: "review", domain, heading, rows, action, version: snap.version };
}
