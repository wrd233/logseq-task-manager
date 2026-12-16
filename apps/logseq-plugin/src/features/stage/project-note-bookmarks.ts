import { hostDocument } from "../../host/panel-host.ts";
import type { FreeNotesScope } from "./free-notes.ts";

// Some Desktop file graphs omit both timestamps. Keep short-lived pointers, not a
// second notebook. Every lookup still needs a live block in the original graph.
interface Bookmark {
  uuid: string;
  parent: string;
  source: string;
  kind: "block" | "page";
  at: number;
}

const MAX_ROWS = 256;
const RETENTION_MS = 72 * 60 * 60 * 1000;
const fallback = new Map<string, Bookmark[]>();
const uuid = (id: unknown): id is string =>
  typeof id === "string" && /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu.test(id);

function persist(key: string, rows: Bookmark[]): void {
  try {
    const storage = hostDocument()?.defaultView?.localStorage;
    if (!storage) throw new Error("本地暂存不可用");
    if (rows.length) storage.setItem(key, JSON.stringify(rows));
    else storage.removeItem(key);
    fallback.delete(key);
  } catch {
    // The native block was already saved: unavailable storage must never
    // turn that success into another append.
    fallback.set(key, rows);
  }
}

const keyFor = (graphId: string) => "tc/project-note-refs/v1/" + graphId;

export function recentProjectNotes(graphId: string): Bookmark[] {
  const key = keyFor(graphId);
  let saved: unknown = fallback.get(key);
  if (!saved) {
    try { saved = JSON.parse(hostDocument()?.defaultView?.localStorage.getItem(key) ?? "[]"); }
    catch { return []; }
  }
  if (!Array.isArray(saved)) return [];
  const now = Date.now();
  const rows: Bookmark[] = [];
  for (const item of saved.slice(0, MAX_ROWS)) {
    if (item && uuid(item.uuid) && uuid(item.parent) && uuid(item.source)
      && (item.kind === "page" || item.kind === "block")
      && Number.isSafeInteger(item.at) && item.at > now - RETENTION_MS && item.at <= now) {
      rows.push({ uuid: item.uuid, parent: item.parent, source: item.source, kind: item.kind, at: item.at });
    }
  }
  if (saved.length !== rows.length) persist(key, rows);
  return rows;
}

export function rememberProjectNote(scope: FreeNotesScope, parent: string, blockUuid: string): void {
  if (scope.kind === "journals" || !scope.graphId || !uuid(scope.uuid) || !uuid(parent) || !uuid(blockUuid)) return;
  const rows = recentProjectNotes(scope.graphId).filter((row) => row.uuid !== blockUuid);
  rows.unshift({ uuid: blockUuid, parent, source: scope.uuid, kind: scope.kind, at: Date.now() });
  persist(keyFor(scope.graphId), rows.slice(0, MAX_ROWS));
}
