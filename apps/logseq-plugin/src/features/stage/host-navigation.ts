import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import type { ActiveFocusSession, StageAdvancementItem, StageAreaNode, StageWorkTarget } from "@task-copilot/stage-runtime";
import type { SourceScope } from "../../workspace/source-protocol.ts";

export function focusSessionForGraph(
  session: ActiveFocusSession,
  graphId: string,
  catalog?: Pick<CatalogSnapshot, "graphId" | "works">,
): ActiveFocusSession | null {
  if (session.workRef) {
    return session.workRef.kind === "logseq" && session.workRef.graphId === graphId &&
      (!session.projectWorkKey || workKey(session.workRef) === session.projectWorkKey) &&
      session.workRef.rootUuid.trim() ? session : null;
  }
  if (!session.projectWorkKey || catalog?.graphId !== graphId) return null;
  const found = catalog.works.find(entry => entry.workRef.kind === "logseq" &&
    entry.workRef.graphId === graphId && workKey(entry.workRef) === session.projectWorkKey);
  return found ? { ...session, workRef: found.workRef } : null;
}

/** The open right-hand project is never authority to write a different item's TODO. */
export function advancementTarget(
  item: Pick<StageAdvancementItem, "projectWorkKey" | "areaId">,
  project: StageWorkTarget | null,
  area?: Pick<StageAreaNode, "id" | "name" | "areaWorkRef">,
): StageWorkTarget {
  if (item.projectWorkKey !== null) {
    if (project?.workRef.kind !== "logseq" || project.workKey !== item.projectWorkKey
      || workKey(project.workRef) !== item.projectWorkKey) throw Error("没有确认对应项目，未写入 TODO");
    return { workRef: project.workRef, workKey: project.workKey, title: project.title };
  }
  if (!item.areaId || area?.id !== item.areaId || area.areaWorkRef?.kind !== "logseq") {
    throw Error("没有确认对应领域页，未写入 TODO");
  }
  return { workRef: area.areaWorkRef, workKey: workKey(area.areaWorkRef), title: area.name };
}

/** Verify the route immediately before the append and the native parent on read-back. */
export async function appendVerifiedTodo(
  source: SourceScope,
  text: string,
  valid: () => Promise<boolean>,
): Promise<void> {
  const page = source.kind === "page" ? source.pageName : undefined;
  const owner = page ? await logseq.Editor.getPage(page) : await logseq.Editor.getBlock(source.rootUuid);
  if ((source.kind === "page" && !page) || owner?.uuid !== source.rootUuid || !owner.id || !await valid()) {
    throw Error("没有确认原文位置，未写入 TODO");
  }
  const quiet: { focus: false; properties?: Record<string, unknown> } = { focus: false };
  const created = page
    ? await logseq.Editor.appendBlockInPage(page, text, quiet)
    : await logseq.Editor.insertBlock(source.rootUuid, text, { ...quiet, sibling: false });
  if (created?.uuid && await valid()) {
    const actual = await logseq.Editor.getBlock(created.uuid).catch(() => null);
    if (actual?.uuid === created.uuid && actual.content === text && actual.parent?.id === owner.id && await valid()) return;
  }
  throw Error("未能确认 TODO 已写入，请先查看原处，避免重写");
}

/** Do not let an invalid or missing date silently redirect a save to today. */
export function explicitJournalDay(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(value);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  if (year < 1000) return null;
  const checked = new Date(Date.UTC(year, month - 1, day));
  return checked.getUTCFullYear() === year && checked.getUTCMonth() === month - 1 &&
    checked.getUTCDate() === day ? year * 10000 + month * 100 + day : null;
}
