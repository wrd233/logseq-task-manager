import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { WorkspaceError } from "@task-copilot/contracts";
import { dateKeyFromMs, type StageInboxFlowLedgerEntry, type TimeEngine, type TimeRegistryFile, type TimeUserAction } from "@task-copilot/stage-runtime";
import type { StageInboxStateFile } from "./icloud-inbox.ts";
import { atomicJson } from "./workspace-files.ts";

/** The ledger sent to stage clients needs the target, not the deletion proof. */
export type StoredFlow = StageInboxFlowLedgerEntry & {
  proof?: {
    digest: string;
    graphId?: string;
    insertedLineBreak?: boolean;
    displaced?: { id: string; date: string; updatedAt: number; digest: string };
  };
};

export type InboxPlacement = Extract<TimeUserAction, { type: "place-day-item" | "add-week-move" }>;
export type PlacementTarget = Pick<StoredFlow, "destination" | "destinationLabel" | "targetId" | "targetTitle" | "proof">;

function rowDigest(row: unknown): string {
  if (!row) return "";
  return digest(JSON.stringify(row, (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value));
}

function matchesSource(row: {sourceInboxId?: string}, aliases: readonly string[]): boolean {
  return Boolean(row.sourceInboxId && aliases.includes(row.sourceInboxId));
}

export function planInboxPlacement(candidate: TimeEngine, action: InboxPlacement, aliases: readonly string[], now: number): PlacementTarget {
  const before = candidate.getRegistry();
  const planned = [...before.weekMoves, ...before.dayItems].find(row => matchesSource(row, aliases));
  if (planned) {
    const when = "date" in planned ? planned.date : planned.weekKey + " 当周";
    rejectFlow(when + " 已有这条安排，没再放一份。");
  }
  if (!action.sourceInboxId || action.sourceInboxId.length > 128 || !action.title?.trim() ||
      (action.type === "place-day-item" && !["morning", "afternoon", "evening"].includes(action.slotId))) {
    rejectFlow("请刷新收件并核对安排。");
  }
  const result = candidate.applyAction(action, now);
  if (!result.mutatedRegistry) rejectFlow("原安排已变化，请先核对。");
  const after = candidate.getRegistry();
  const row = [...after.weekMoves, ...after.dayItems].find(row => matchesSource(row, aliases));
  if (!row) rejectFlow("没有找到新增的安排，未移走收件。");
  const displaced = action.type === "place-day-item" && action.overflowMode === "replace"
    ? before.dayItems.find(old => old.state === "open" && old.date === (action.date ?? dateKeyFromMs(now)) &&
      old.slotId === action.slotId && (!action.replaceItemId || old.id === action.replaceItemId))
    : undefined;
  const changed = displaced && after.dayItems.find(item => item.id === displaced.id);
  if (displaced && (displaced.calendarShield || before.activeFocus?.dayItemId === displaced.id)) {
    rejectFlow("这件事正在计时或已留出日历时间，请先核对。");
  }
  const destinationLabel = "date" in row
    ? "已排入 " + row.date + " " + ({ morning: "上午", afternoon: "下午", evening: "晚上" }[row.slotId])
    : "已放入周安排 · " + row.weekKey + " 当周";
  return {
    destination: "date" in row ? "day-slot" : "week-move",
    destinationLabel, targetId: row.id, targetTitle: row.title,
    proof: {
      digest: rowDigest(row),
      ...(displaced && changed ? {
        displaced: { id: displaced.id, date: displaced.date, updatedAt: displaced.updatedAt, digest: rowDigest(changed) },
      } : {}),
    },
  };
}

export function withdrawInboxPlacement(
  candidate: TimeEngine, entry: StoredFlow, aliases: readonly string[], now: number, bytes: string | null,
): boolean {
  const registry = candidate.getRegistry();
  const weekly = entry.destination === "week-move";
  const rows = [...registry.weekMoves, ...registry.dayItems];
  const linked = rows.filter(row => matchesSource(row, aliases));
  if (entry.destination === "released") return linked.length === 0; // old clients archived separately
  const id = entry.targetId;
  const proof = entry.proof;
  if (!proof || !id || !bytes || linked.length !== 1 || linked[0]?.id !== id ||
      linked[0]?.sourceInboxId !== entry.inboxId || rows.filter(row => row.id === id).length !== 1) return false;
  const field = weekly ? "weekMoveId" : "dayItemId";
  const referenced = (target: string) => registry.activeFocus?.[field] === target ||
    registry.focusHistory.some(row => row[field] === target) ||
    candidate.getGhostProposals().some(row => row[field] === target);
  const raw = JSON.parse(bytes) as TimeRegistryFile;
  const rawRows = weekly ? raw.weekMoves : raw.dayItems;
  if (referenced(id) || (weekly && registry.dayItems.some(row => row.weekMoveId === id)) ||
      rowDigest(linked[0]) !== proof.digest || rowDigest(rawRows.find(row => row.id === id)) !== proof.digest) return false;
  if (proof.displaced) {
    const old = proof.displaced;
    const row = registry.dayItems.find(item => item.id === old.id);
    if (!row || referenced(old.id) || rowDigest(row) !== old.digest ||
        rowDigest(raw.dayItems.find(item => item.id === old.id)) !== old.digest) return false;
    Object.assign(row, { state: "open", date: old.date, updatedAt: old.updatedAt });
  }
  if (weekly) registry.weekMoves = registry.weekMoves.filter(row => row.id !== id);
  else registry.dayItems = registry.dayItems.filter(row => row.id !== id);
  registry.updatedAt = now;
  candidate.replaceRegistry(registry);
  return true;
}

export interface FlowFileChange {
  path: string;
  before: string | null;
  after: string;
}

export function digest(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export function rejectFlow(message: string): never {
  throw new WorkspaceError("TIME_ACTION_REJECTED", message);
}

export async function readFlowFile(path: string): Promise<string | null> {
  try {
    const details = await lstat(path);
    if (!details.isFile() || details.nlink !== 1) rejectFlow("文件位置已变化，请先核对原处。");
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = await file.readFile();
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    } finally {
      await file.close();
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new WorkspaceError("TIME_WRITE_FAILED", "读不到原文件，未改动收件。请检查文件后再试。");
  }
}

// Check the exact bytes again immediately before replacing a file. In particular,
// an editor or sync service may have saved the review after our initial read.
async function replaceChecked(path: string, before: string | null, after: string | null): Promise<void> {
  const temp = join(dirname(path), ".flow-" + randomUUID() + ".tmp");
  try {
    if (after !== null) {
      const mode = before === null ? 0o600 : (await lstat(path)).mode & 0o777;
      await writeFile(temp, after, { flag: "wx", mode });
    }
    if (await readFlowFile(path) !== before) rejectFlow("原文件刚有改动，请核对后再试。");
    if (after === null) await unlink(path);
    else await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

interface TransferIntent {
  file: string;
  pathHash: string;
  oldTarget: string | null;
  newTarget: string;
  oldInbox: string | null;
  nextInbox: StageInboxStateFile;
}

const hashOrNull = (body: string | null) => body === null ? null : digest(body);
const intentPath = (inbox: string) => join(dirname(inbox), "stage-inbox-transfer.json");
const interrupted = () => new WorkspaceError("TIME_WRITE_FAILED", "上次收件与原处没能核对，请先检查周安排和复盘，不要重复写入。");

/**
 * Only the two owning stores call this, under their write queues. Retain a
 * short-lived intent, not a second copy of the review. A normal error rolls
 * the target back; a process exit between the renames is settled on startup.
 */
export async function commitInboxFlow(inbox: string, next: StageInboxStateFile, target?: FlowFileChange): Promise<void> {
  const marker = intentPath(inbox);
  const prev = await readFlowFile(inbox);
  if (await readFlowFile(marker) !== null) throw interrupted();
  try {
    if (!target) {
      await replaceChecked(inbox, prev, JSON.stringify(next));
      return;
    }
    const intent: TransferIntent = {
      file: basename(target.path), pathHash: digest(target.path),
      oldTarget: hashOrNull(target.before), newTarget: digest(target.after),
      oldInbox: hashOrNull(prev), nextInbox: next,
    };
    await atomicJson(marker, intent);
    let targetWritten = false;
    try {
      await replaceChecked(target.path, target.before, target.after);
      targetWritten = true;
      await replaceChecked(inbox, prev, JSON.stringify(next));
    } catch (error) {
      if (targetWritten) {
        try {
          await replaceChecked(target.path, target.after, target.before);
        } catch {
          throw interrupted();
        }
      }
      await unlink(marker);
      throw error;
    }
    // After both renames the operation succeeded, even if cleanup is interrupted.
    await unlink(marker).catch(() => undefined);
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError("TIME_WRITE_FAILED", "没能同时保存收件和去向，请检查文件后再试。");
  }
}

export async function recoverInboxFlow(inbox: string, reviews: () => Promise<string>): Promise<void> {
  const marker = intentPath(inbox);
  const pending = await readFlowFile(marker);
  if (pending === null) return;
  const intent = JSON.parse(pending) as TransferIntent;
  const current = await readFlowFile(inbox);
  const next = JSON.stringify(intent.nextInbox);
  if (next !== current) {
    if (intent.nextInbox?.schemaVersion !== 2 || hashOrNull(current) !== intent.oldInbox) throw interrupted();
    const path = intent.file === "time-stage.json" ? join(dirname(inbox), intent.file)
      : /^复盘___\d{4}-W\d{2}\.md$/u.test(intent.file) ? join(await reviews(), intent.file) : null;
    if (!path || digest(path) !== intent.pathHash) throw interrupted();
    const actual = hashOrNull(await readFlowFile(path));
    if (actual === intent.newTarget) await replaceChecked(inbox, current, next);
    else if (actual !== intent.oldTarget) throw interrupted();
  }
  await unlink(marker);
}
