import { workKey, type WorkRef } from "@task-copilot/contracts";
import type { StageProjectNode, StageSnapshot, StageUnassignedWork, StageUserAction, StageWorkTarget } from "./types.ts";

export interface WorkHint {
  title: string;
  projectWorkKey?: string | null;
  workRef?: WorkRef | null;
  lastBlockUuid?: string;
}

/** Never promise a paragraph when all we know is the page. */
export function workDestination(target?: StageWorkTarget): "block" | "page" | "missing" {
  const ref = target?.workRef;
  if (ref?.kind !== "logseq" || !ref.graphId?.trim() || !ref.rootUuid?.trim()) return "missing";
  if (target?.workKey && target.workKey !== workKey(ref)) return "missing";
  if (target?.lastBlockUuid?.trim() || ref.sourceKind === "block") return "block";
  return ref.sourceKind === "page" ? "page" : "missing";
}

export function workDestinationLabel(target?: StageWorkTarget): "回原段" | "打开项目页" | "没留位置" {
  switch (workDestination(target)) {
    case "block": return "回原段";
    case "page": return "打开项目页";
    default: return "没留位置";
  }
}

type WorkIndex = ReadonlyMap<string, StageProjectNode | StageUnassignedWork>;

/** Build once per inventory. As in the single-row lookup, a primary
 * assignment wins over an unassigned copy; snapshots are never cached. */
export function workIndex(snap: StageSnapshot): WorkIndex {
  const index = new Map<string, StageProjectNode | StageUnassignedWork>();
  for (const area of snap.areas) {
    for (const project of area.projects) if (!index.has(project.workKey)) index.set(project.workKey, project);
  }
  for (const work of snap.unassignedWorks) if (!index.has(work.workKey)) index.set(work.workKey, work);
  return index;
}

/** No title matching: identical names occur across graphs and project copies. */
export function resolveWork(snap: StageSnapshot, hint: WorkHint, byKey?: WorkIndex): StageWorkTarget | undefined {
  const key = hint.projectWorkKey ?? (hint.workRef ? workKey(hint.workRef) : null);
  if (!key || (hint.workRef && workKey(hint.workRef) !== key)) return;
  const project = byKey ? byKey.get(key) : snap.areas.flatMap((a) => a.projects).find((p) => p.workKey === key)
    ?? snap.unassignedWorks.find((p) => p.workKey === key);
  const ref = hint.workRef ?? project?.workRef;
  if (!ref || workKey(ref) !== key || (project && workKey(project.workRef) !== key)) return;
  if (ref.kind === "logseq" && snap.reflection?.graphId && snap.reflection.graphId !== ref.graphId) return;
  return {
    workKey: key, workRef: ref, title: project?.title ?? hint.title,
    ...(project && "directory" in project && typeof project.directory === "string" ? { directory: project.directory } : {}),
    ...(project && ref.kind === "logseq" && ref.sourceKind === "page" ? { pageTitle: project.title } : {}),
    ...(ref.kind === "logseq" && hint.lastBlockUuid?.trim() ? { lastBlockUuid: hint.lastBlockUuid.trim() } : {}),
  };
}

/** Repair older key-only proposals at the last point where the real catalog is available. */
export function withWorkRef(snap: StageSnapshot | null, request: StageUserAction): StageUserAction {
  if (!snap || request.type !== "time") return request;
  const action = request.action;
  if (action.type !== "add-week-move" && action.type !== "place-day-item" && action.type !== "start-focus") return request;
  const day = action.type === "start-focus" && action.dayItemId
    ? snap.time?.todaySlots.flatMap((s) => s.items).find((i) => i.id === action.dayItemId)
    : undefined;
  const weekId = "weekMoveId" in action ? action.weekMoveId ?? day?.weekMoveId : day?.weekMoveId;
  const week = weekId ? [...(snap.time?.weekMoves ?? []), ...(snap.time?.nextWeekMoves ?? [])].find((move) => move.id === weekId) : undefined;
  const key = action.projectWorkKey ?? day?.projectWorkKey ?? week?.projectWorkKey;
  const ref = action.workRef ?? day?.workRef ?? week?.workRef;
  if (!key && !ref) return request;
  const identity = key ?? (ref ? workKey(ref) : null);
  if ([action, day, week].some((source) =>
    (source?.projectWorkKey && source.projectWorkKey !== identity) ||
    (source?.workRef && workKey(source.workRef) !== identity))) {
    throw new Error("安排和原文指向不同的项目，请重新选择。");
  }
  const target = resolveWork(snap, {
    title: action.title ?? day?.title ?? week?.title ?? "",
    projectWorkKey: key ?? null, workRef: ref ?? null,
  });
  if (!target) throw new Error("没有找到当前图谱的原文，请重新选择项目。");
  return { type: "time", action: { ...action, workRef: target.workRef, projectWorkKey: target.workKey ?? key ?? null } };
}
