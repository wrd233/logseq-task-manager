import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, lstat, open, rename, unlink, writeFile } from "node:fs/promises";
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
  if (action.type === "place-day-item" && action.overflowMode === "replace" && action.replaceItemId &&
      !before.dayItems.some(item => item.id === action.replaceItemId && item.state === "open" &&
        item.date === (action.date ?? dateKeyFromMs(now)) && item.slotId === action.slotId)) {
    rejectFlow("被换下的安排已变化，请重新选择。");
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
): string | undefined {
  const registry = candidate.getRegistry();
  const weekly = entry.destination === "week-move";
  const rows = [...registry.weekMoves, ...registry.dayItems];
  const linked = rows.filter(row => matchesSource(row, aliases));
  if (entry.destination === "released") return linked.length ? "旧记录没有标明对应安排。" : undefined;
  const id = entry.targetId;
  const proof = entry.proof;
  if (!proof || !id) return "旧记录没有标明对应安排。";
  if (!bytes || !rows.some(row => row.id === id)) return "没找到原安排。";
  if (linked.length !== 1 || linked[0]?.id !== id ||
      linked[0]?.sourceInboxId !== entry.inboxId || rows.filter(row => row.id === id).length !== 1) return "无法确认对应的安排。";
  const field = weekly ? "weekMoveId" : "dayItemId";
  const referenced = (target: string) => registry.activeFocus?.[field] === target ||
    registry.focusHistory.some(row => row[field] === target) ||
    candidate.getGhostProposals().some(row => row[field] === target);
  const raw = JSON.parse(bytes) as TimeRegistryFile;
  const rawRows = weekly ? raw.weekMoves : raw.dayItems;
  if (weekly && registry.dayItems.some(row => row.weekMoveId === id)) return "这件事已排进日程。";
  if (referenced(id)) return "这件事已用于计时或其他安排。";
  if (rowDigest(linked[0]) !== proof.digest || rowDigest(rawRows?.find(row => row.id === id)) !== proof.digest) {
    return linked[0].state === "done" ? "这件事已标为完成。" : "这条安排已改过。";
  }
  if (proof.displaced) {
    const old = proof.displaced;
    const row = registry.dayItems.find(item => item.id === old.id);
    if (!row || referenced(old.id) || rowDigest(row) !== old.digest ||
        rowDigest(raw.dayItems.find(item => item.id === old.id)) !== old.digest) return "被换下的安排已有变化。";
    Object.assign(row, { state: "open", date: old.date, updatedAt: old.updatedAt });
  }
  if (weekly) registry.weekMoves = registry.weekMoves.filter(row => row.id !== id);
  else registry.dayItems = registry.dayItems.filter(row => row.id !== id);
  registry.updatedAt = now;
  candidate.replaceRegistry(registry);
  return undefined;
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

// The private inbox is owned by one queued writer. Markdown is not: Logseq
// and file sync can save by renaming a sibling over our path. A read followed
// by rename(temp, path) would silently replace such a save in the gap.
async function replaceInbox(path: string, before: string | null, after: string): Promise<void> {
  const temp = join(dirname(path), ".flow-" + randomUUID() + ".tmp");
  try {
    await writeFile(temp, after, { flag: "wx", mode: 0o600 });
    if (await readFlowFile(path) !== before) rejectFlow("收件刚有改动，请核对后再试。");
    await rename(temp, path);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

function slots(path: string, nonce: string) {
  if (!/^[a-f0-9-]{36}$/u.test(nonce)) throw interrupted();
  const stem = join(dirname(path), ".flow-" + nonce);
  return { stage: stem + ".tmp", saved: stem + ".previous" };
}

/**
 * Move, then verify the actual old inode, then publish without overwriting.
 * A sync writer winning either race keeps its bytes. The old name can be
 * absent briefly; recoverInboxFlow uses the same private slots after a crash.
 * This is not a lock on a foreign process retaining an open file descriptor.
 */
async function publishTarget(path: string, before: string | null, after: string | null, nonce: string) {
  const { stage, saved } = slots(path, nonce);
  let moved = false;
  let installed = false;
  try {
    if (after !== null) {
      const mode = before === null ? 0o600 : (await lstat(path)).mode & 0o777;
      await writeFile(stage, after, { flag: "wx", mode });
    }
    if (await readFlowFile(path) !== before) rejectFlow("原文件刚有改动，请核对后再试。");
    if (before !== null) {
      await rename(path, saved);
      moved = true;
      if (await readFlowFile(saved) !== before) rejectFlow("原文件刚有改动，请核对后再试。");
    }
    if (after !== null) {
      await link(stage, path); // fails with EEXIST rather than replacing the other writer
      installed = true;
      await unlink(stage);
    }
    if (moved) {
      if (await readFlowFile(saved) !== before) throw interrupted();
      await unlink(saved);
    }
  } catch (error) {
    if (installed) throw interrupted();
    if (moved) {
      try {
        await link(saved, path);
      } catch (restore) {
        // The sync winner owns the name. Only discard our known, unmodified
        // preimage. An independently modified old inode must remain recoverable.
        if ((restore as NodeJS.ErrnoException).code !== "EEXIST" || await readFlowFile(saved) !== before) throw interrupted();
      }
      await unlink(saved);
    }
    if ((error as NodeJS.ErrnoException).code === "EEXIST") rejectFlow("原文件已同步新版本，未覆盖。请核对后再试。");
    throw error;
  } finally {
    await unlink(stage).catch(() => undefined);
  }
}

async function recoverSlots(path: string, intent: TransferIntent): Promise<void> {
  if (!intent.nonce) return;
  const { stage, saved } = slots(path, intent.nonce);
  for (const candidate of [stage, saved]) {
    const info = await lstat(candidate).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (!info) continue;
    const live = await lstat(path).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (live && live.dev === info.dev && live.ino === info.ino && info.isFile()) {
      // Interrupted between link and unlink: the same complete inode has two names.
      await unlink(candidate);
      continue;
    }
    const bytes = await readFlowFile(candidate);
    if (candidate === saved && !live) await link(saved, path);
    else if (bytes === null) throw interrupted();
    else if (![intent.oldTarget, intent.newTarget].includes(digest(bytes))) throw interrupted();
    await unlink(candidate);
  }
}

interface TransferIntent {
  nonce?: string;
  file: string;
  pathHash: string;
  oldTarget: string | null;
  newTarget: string;
  oldInbox: string | null;
  nextInbox: StageInboxStateFile;
}

const hashOrNull = (body: string | null) => body === null ? null : digest(body);
const intentPath = (inbox: string) => join(dirname(inbox), "stage-inbox-transfer.json");
class FlowInterrupted extends WorkspaceError {}
const interrupted = () => new FlowInterrupted("TIME_WRITE_FAILED", "上次收件与原处没能核对，请先检查周安排和复盘，不要重复写入。");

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
      await replaceInbox(inbox, prev, JSON.stringify(next));
      return;
    }
    const nonce = randomUUID();
    const intent: TransferIntent = {
      nonce,
      file: basename(target.path), pathHash: digest(target.path),
      oldTarget: hashOrNull(target.before), newTarget: digest(target.after),
      oldInbox: hashOrNull(prev), nextInbox: next,
    };
    await atomicJson(marker, intent);
    let targetWritten = false;
    try {
      await publishTarget(target.path, target.before, target.after, nonce);
      targetWritten = true;
      await replaceInbox(inbox, prev, JSON.stringify(next));
    } catch (error) {
      if (error instanceof FlowInterrupted) throw error;
      if (targetWritten) {
        try {
          await publishTarget(target.path, target.after, target.before, nonce);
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
  // The inbox rename is last. If it already landed, a newer target is
  // the user's subsequent edit. Clean only the intent; never replay a write.
  if (next !== current) {
    if (intent.nextInbox?.schemaVersion !== 2 || hashOrNull(current) !== intent.oldInbox) throw interrupted();
    const path = intent.file === "time-stage.json" ? join(dirname(inbox), intent.file)
      : /^复盘___\d{4}-W\d{2}\.md$/u.test(intent.file) ? join(await reviews(), intent.file) : null;
    if (!path || digest(path) !== intent.pathHash) throw interrupted();
    await recoverSlots(path, intent);
    const actual = hashOrNull(await readFlowFile(path));
    if (actual === intent.newTarget) await replaceInbox(inbox, current, next);
    else if (actual !== intent.oldTarget) throw interrupted();
  }
  await unlink(marker);
}
