import type { WorkRef } from "@task-copilot/contracts";
import { commitments, recordedDate } from "./attention-facts.ts";
import { calendarIssue, dateKeyFromMs, offsetDate } from "./time-model.ts";
import { resolveWork, workDestination, workDestinationLabel, type WorkHint } from "./work-target.ts";
import type { TimeSnapshot } from "./time-types.ts";
import type { StageAreaNode, StageFocusRole, StageProjectNode, StageSnapshot } from "./types.ts";

export const WORKBENCH_GAP_RESTART_DAYS = 3;
export const WORK_RESUME_RESTART_DAYS = 7;

export type RestartDeckKind = "workbench-gap" | "work-resume";
export type RestartTone = "focus" | "risk";

export interface RestartLine {
  source: "user" | "record";
  meta?: string;
  fragments: Array<{ text: string; tone?: RestartTone }>;
}

export interface RestartSlide {
  index: number; // 1-based
  total: number; // one sheet; keep the existing transport shape for older hosts
  kicker: string;
  heading: string;
  lines: string[]; // strictly <= 3 lines
  emphasis?: RestartLine[];
  directLinkLabel?: string;
}

export interface RestartDeck {
  id: string;
  kind: RestartDeckKind;
  title: string;
  gapDays: number;
  hasObjectiveChanges: boolean;
  areaId?: string | null;
  projectWorkKey?: string | null;
  workRef?: WorkRef | null;
  pageTitle?: string;
  lastBlockUuid?: string;
  focusRole?: StageFocusRole;
  suggestedActionTitle: string;
  primaryActionLabel: string;
  canSettleCarryover: boolean;
  /** Never populated: a single-work view cannot change an area's role. */
  exitAreaId?: never;
  exitAreaName?: never;
  promises?: Array<{ id: string; text: string; date?: string; recorded?: string }>;
  changes?: Array<{ kind: "project" | "note"; id: string; title: string; updatedAt: number }>;
  carryover?: {
    label: string;
    expectedCarryoverIds: string[];
    expectedWeekOpenCount: number;
    expectedToday: string;
    expectedWeekKey: string;
  };
  slides: RestartSlide[];
}

interface RawRestartLine {
  text: string;
  source: "user" | "record";
  meta?: string;
  focus?: string;
  risk?: string;
}

function clampText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/gu, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1))}…`;
}

function trimPhrase(segment: string): string {
  const clean = segment.trim();
  if (clean.length <= 16) return clean;
  const cut = clean.slice(0, 16);
  const boundary =
    /[A-Za-z0-9]$/u.test(cut) && /^[A-Za-z0-9]/u.test(clean.slice(16))
      ? cut.replace(/\s*[A-Za-z0-9]+$/u, "").trim()
      : cut.trim();
  return boundary.length >= 2 ? boundary : cut.trim();
}

function extractPhrase(text: string, preferAction = false): string {
  const clean = clampText(text, 90);
  if (preferAction) {
    const cue = /(?:回来(?:直接)?|下一步|还差|卡在|先补|先修|先做|待补|需要)\s*([^，。；！？\n]{2,16})/u.exec(clean)?.[1];
    if (cue) return trimPhrase(cue);
  }
  const clauses = clean
    .split(/[，。；：、！？/—]+/u)
    .map((part) => part.trim())
    .filter((part) => part.length >= 2);
  if (clauses.length > 1) {
    return trimPhrase((preferAction ? clauses.at(-1) : clauses[0]) ?? clean);
  }
  return trimPhrase(clean);
}

function buildEmphasisLine(line: RawRestartLine, availableBudget: number): RestartLine {
  const candidates = [
    line.focus ? { text: line.focus, tone: "focus" as const } : null,
    line.risk ? { text: line.risk, tone: "risk" as const } : null,
  ]
    .flatMap((mark) => {
      if (!mark || !mark.text) return [];
      const pos = line.text.indexOf(mark.text);
      return pos < 0 ? [] : [{ ...mark, pos }];
    })
    .sort((a, b) => a.pos - b.pos);

  const fragments: RestartLine["fragments"] = [];
  let cursor = 0;
  let used = 0;
  for (const mark of candidates) {
    if (used >= availableBudget || mark.pos < cursor) continue;
    if (mark.pos > cursor) {
      fragments.push({ text: line.text.slice(cursor, mark.pos) });
    }
    fragments.push({ text: mark.text, tone: mark.tone });
    cursor = mark.pos + mark.text.length;
    used += 1;
  }
  if (cursor < line.text.length) {
    fragments.push({ text: line.text.slice(cursor) });
  }
  return {
    source: line.source,
    ...(line.meta ? { meta: line.meta } : {}),
    fragments: fragments.length > 0 ? fragments : [{ text: line.text }],
  };
}

function findLatestStopForProject(
  snapshot: StageSnapshot,
  project: StageProjectNode,
): { stopNote?: string; lastBlockUuid?: string } {
  const time = snapshot.time;
  if (!time) return {};

  // A note and its cursor are a pair. Never graft one from another record,
  // even if that record shares the title or one of two contradictory IDs.
  const candidates = [
    ...time.recentFocusRecords.map((r) => ({ hint: r, note: r.stopNote, at: r.endedAt })),
    ...[...time.todaySlots, ...time.tomorrowSlots].flatMap((s) => s.items)
      .map((i) => ({ hint: i, note: i.lastStopNote, at: i.updatedAt })),
    ...time.weekMoves.map((m) => ({ hint: m, note: m.lastStopNote, at: m.updatedAt })),
  ].filter(({ hint, note }) => (note?.trim() || hint.lastBlockUuid) &&
    resolveWork(snapshot, hint)?.workKey === project.workKey).sort((a, b) => b.at - a.at);
  const last = candidates[0];
  if (last) return {
    ...(last.note?.trim() ? { stopNote: last.note.trim() } : {}),
    ...(last.hint.lastBlockUuid ? { lastBlockUuid: last.hint.lastBlockUuid } : {}),
  };
  return {};
}

function finalizeSlides(
  rawSlides: Array<{ kicker: string; heading: string; lines: RawRestartLine[]; directLinkLabel?: string }>,
): RestartSlide[] {
  const total = rawSlides.length;
  return rawSlides.map((slide, idx) => {
    const valid = slide.lines.filter((line) => line.text.trim().length > 0).slice(0, 3);
    // Strict hard cap: at most 3 colored keyword fragments per slide
    let remaining = 3;
    const emphasis = valid.map((line) => {
      const built = buildEmphasisLine(line, remaining);
      remaining -= built.fragments.filter((f) => f.tone !== undefined).length;
      return built;
    });
    return {
      index: idx + 1,
      total,
      kicker: slide.kicker,
      heading: slide.heading,
      lines: valid.map((l) => l.text),
      emphasis,
      ...(slide.directLinkLabel ? { directLinkLabel: slide.directLinkLabel } : {}),
    };
  });
}

/** Resolve the entire destination from one fact, not "last focus OR next plan OR first area". */
function destination(snapshot: StageSnapshot, hint: WorkHint | undefined) {
  const target = hint && resolveWork(snapshot, hint);
  const label = workDestinationLabel(target);
  if (!target || workDestination(target) === "missing") {
    return { suggestedActionTitle: hint?.title ?? "", primaryActionLabel: label };
  }
  const area = snapshot.areas.find((a) => a.projects.some((p) => p.workKey === target.workKey));
  return {
    ...(area ? { areaId: area.id, focusRole: area.focusRole } : {}),
    ...(target.workKey ? { projectWorkKey: target.workKey } : {}),
    workRef: target.workRef,
    ...(target.pageTitle ? { pageTitle: target.pageTitle } : {}),
    ...(target.lastBlockUuid ? { lastBlockUuid: target.lastBlockUuid } : {}),
    suggestedActionTitle: target.title,
    primaryActionLabel: label,
  };
}

function carryoverPreview(time: TimeSnapshot): RestartDeck["carryover"] {
  if (!time.carryoverItems.length) return;
  const open = new Set(time.weekMoves.filter((m) => m.state === "open" && m.weekKey === time.weekKey).map((m) => m.id));
  // A day entry detached from an existing open weekly plan releases its slot without adding a second plan.
  const added = time.carryoverItems.filter((item) => !item.weekMoveId || !open.has(item.weekMoveId)).length;
  const after = open.size + added;
  const max = time.weekCapacity.recommendedMax;
  const link = calendarIssue(time.calendarDiagnostics);
  const capacity = link ? "日历未核实" : after > max ? `超出建议 ${after - max} 件` : `建议至多 ${max} 件`;
  return {
    label: `${time.carryoverItems.length} 件放回本周，待做 ${open.size} 件${added ? `变 ${after} 件` : "不变"} · ${capacity}`,
    expectedCarryoverIds: time.carryoverItems.map((i) => i.id),
    expectedWeekOpenCount: open.size,
    expectedToday: time.today,
    expectedWeekKey: time.weekKey,
  };
}

type Change = NonNullable<RestartDeck["changes"]>[number];

function changedNotes(snapshot: StageSnapshot, since: number, key?: string): Change[] {
  return snapshot.inbox
    .filter((i) => !i.cooled && Math.max(i.createdAt, i.updatedAt) > since &&
      (!key || i.matchProjectWorkKeys.includes(key)))
    .map((i) => ({ kind: "note", id: i.id, title: i.text, updatedAt: Math.max(i.createdAt, i.updatedAt) }));
}

function stopLine(note: string): RawRestartLine {
  return { text: clampText(note, 108), source: "user", meta: "你留的停点", risk: extractPhrase(note, true) };
}

/** One project, one address, no timer and no area-wide command. */
export function buildWorkRestartDeck(input: {
  project: StageProjectNode;
  area: StageAreaNode;
  snapshot: StageSnapshot;
  now?: number;
  force?: boolean;
}): RestartDeck | null {
  const { project, area, snapshot, force = false } = input;
  if (!area.projects.some((p) => p.workKey === project.workKey) ||
    (!force && project.recencyDays < WORK_RESUME_RESTART_DAYS)) return null;
  const { stopNote, lastBlockUuid } = findLatestStopForProject(snapshot, project);
  const target = destination(snapshot, {
    title: project.title, projectWorkKey: project.workKey, workRef: project.workRef,
    ...(lastBlockUuid ? { lastBlockUuid } : {}),
  });
  const pending = project.advancements.find((a) => a.state === "active");
  const changes = changedNotes(snapshot, project.updatedAt, project.workKey).sort((a, b) => b.updatedAt - a.updatedAt);
  const lines: RawRestartLine[] = [
    { text: `${area.name} · ${project.updatedAt ? dateKeyFromMs(project.updatedAt) + " 更新" : "暂无更新记录"}`, source: "record" },
  ];
  if (stopNote) lines.push(stopLine(stopNote));
  if (pending && pending.title !== project.title && pending.title !== stopNote) {
    lines.push({ text: clampText(pending.title, 90), source: "record", meta: "待办" });
  }
  return {
    id: `restart-work-${project.workKey}`, kind: "work-resume", title: project.title,
    gapDays: project.recencyDays, hasObjectiveChanges: changes.length > 0, canSettleCarryover: false,
    ...target, changes,
    slides: finalizeSlides([{ kicker: "", heading: project.title, lines,
      ...("workRef" in target ? { directLinkLabel: target.primaryActionLabel } : {}) }]),
  };
}

/** Only surface facts that can change today's decision. Opening and closing the sheet never starts a timer. */
export function buildWorkbenchRestartDeck(input: {
  snapshot: StageSnapshot;
  now?: number;
  force?: boolean;
}): RestartDeck | null {
  const { snapshot, force = false } = input;
  const time = snapshot.time;
  if (!time || (!force && (time.workbenchGapDays < WORKBENCH_GAP_RESTART_DAYS || time.restartDismissedToday))) return null;
  const since = time.lastWorkbenchActiveAt ?? 0;
  const focus = time.recentFocusRecords[0];
  const target = destination(snapshot, focus);
  const sinceDay = since > 0 ? dateKeyFromMs(since) : time.today;
  const promises = commitments(snapshot)
    .filter(({ item, date }) => (date && date >= sinceDay && date <= offsetDate(time.today, 1)) ||
      (since > 0 && Math.max(item.createdAt, item.updatedAt) > since))
    .slice(0, 2).map(({ item, date }) => {
      const recorded = recordedDate(item);
      return { id: item.id, text: item.text, ...(date ? { date } : {}), ...(recorded ? { recorded } : {}) };
    });
  const changes: Change[] = since > 0 ? changedNotes(snapshot, since)
    .filter((change) => !promises.some((p) => p.id === change.id)) : [];
  const projects = new Map<string, Change>();
  if (since > 0) {
    for (const p of [...snapshot.areas.flatMap((a) => a.projects), ...snapshot.unassignedWorks]) {
      if (p.updatedAt > since && p.workRef.kind === "logseq" &&
        (!snapshot.reflection?.graphId || p.workRef.graphId === snapshot.reflection.graphId)) {
        projects.set(p.workKey, { kind: "project", id: p.workKey, title: p.title, updatedAt: p.updatedAt });
      }
    }
  }
  changes.push(...projects.values());
  changes.sort((a, b) => b.updatedAt - a.updatedAt || a.title.localeCompare(b.title));
  const carryover = carryoverPreview(time);
  if (!changes.length && !promises.length && !carryover) return null;
  const lines: RawRestartLine[] = [];
  if (focus) {
    lines.push({ text: target.suggestedActionTitle, source: "record", meta: `${focus.date} 专注` });
    if (focus.stopNote?.trim()) lines.push(stopLine(focus.stopNote));
  }
  return {
    id: `restart-workbench-${time.today}`, kind: "workbench-gap", title: "这几天", gapDays: time.workbenchGapDays,
    hasObjectiveChanges: true, ...target, promises, changes,
    canSettleCarryover: Boolean(carryover), ...(carryover ? { carryover } : {}),
    slides: finalizeSlides([{ kicker: "", heading: "这几天", lines,
      ...("workRef" in target ? { directLinkLabel: target.primaryActionLabel } : {}) }]),
  };
}
