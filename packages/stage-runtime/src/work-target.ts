import { workKey, type WorkRef } from "@task-copilot/contracts";
import type { StageSnapshot, StageUserAction, StageWorkTarget } from "./types.ts";

export interface WorkHint {
  title: string;
  projectWorkKey?: string | null;
  workRef?: WorkRef | null;
  lastBlockUuid?: string;
}

/** No title matching: identical names occur across graphs and project copies. */
export function resolveWork(snap: StageSnapshot, hint: WorkHint): StageWorkTarget | undefined {
  const key = hint.projectWorkKey ?? (hint.workRef ? workKey(hint.workRef) : null);
  if (!key || (hint.workRef && workKey(hint.workRef) !== key)) return;
  const project = snap.areas.flatMap((a) => a.projects).find((p) => p.workKey === key)
    ?? snap.unassignedWorks.find((p) => p.workKey === key);
  const ref = hint.workRef ?? project?.workRef;
  if (!ref || workKey(ref) !== key) return;
  if (ref.kind === "logseq" && snap.reflection?.graphId && snap.reflection.graphId !== ref.graphId) return;
  return {
    workKey: key, workRef: ref, title: project?.title ?? hint.title,
    ...(project && "directory" in project && typeof project.directory === "string" ? { directory: project.directory } : {}),
    ...(hint.lastBlockUuid ? { lastBlockUuid: hint.lastBlockUuid } : {}),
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
  const week = weekId ? snap.time?.weekMoves.find((move) => move.id === weekId) : undefined;
  const key = action.projectWorkKey ?? day?.projectWorkKey ?? week?.projectWorkKey;
  const ref = action.workRef ?? day?.workRef ?? week?.workRef;
  if (!key && !ref) return request;
  const target = resolveWork(snap, {
    title: action.title ?? day?.title ?? week?.title ?? "",
    projectWorkKey: key ?? null, workRef: ref ?? null,
  });
  if (!target) throw new Error("没有找到当前图谱的原文，请重新选择项目。");
  return { type: "time", action: { ...action, workRef: target.workRef } };
}
