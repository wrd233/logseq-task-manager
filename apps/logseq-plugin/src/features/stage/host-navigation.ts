import { workKey, type CatalogSnapshot } from "@task-copilot/contracts";
import type { ActiveFocusSession } from "@task-copilot/stage-runtime";

export function focusSessionForGraph(
  session: ActiveFocusSession,
  graphId: string,
  catalog?: Pick<CatalogSnapshot, "graphId" | "works">,
): ActiveFocusSession | null {
  if (session.workRef) {
    return session.workRef.kind === "logseq" && session.workRef.graphId === graphId &&
      session.workRef.rootUuid.trim() ? session : null;
  }
  if (!session.projectWorkKey || catalog?.graphId !== graphId) return null;
  const found = catalog.works.find(entry => entry.workRef.kind === "logseq" &&
    entry.workRef.graphId === graphId && workKey(entry.workRef) === session.projectWorkKey);
  return found ? { ...session, workRef: found.workRef } : null;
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
