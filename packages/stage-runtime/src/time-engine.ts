import { parseWorkRef, type WorkRef } from "@task-copilot/contracts";
import {
  DEFAULT_SEMANTIC_SLOTS,
  buildSlotFrictionPrompt,
  buildWeekFrictionPrompt,
  calendarIssue,
  computeSlotRemainingMinutes,
  computeWeekCapacitySummary,
  dateKeyFromMs,
  offsetDate,
  slotDisplayLabel,
  validClockTime,
  validDate,
  weekKeyFor,
} from "./time-model.ts";
import type {
  ActiveFocusSession,
  CalendarDiagnostics,
  CalendarHardEvent,
  CalendarShieldInfo,
  CompletedFocusRecord,
  DaySlotItem,
  GentleFrictionInfo,
  SlotSnapshot,
  TimeGhostProposal,
  TimeRegistryFile,
  TimeResolveDecision,
  TimeResolveResult,
  TimeSlotId,
  TimeSnapshot,
  TimeUserAction,
  WeekMoveItem,
} from "./time-types.ts";
import type { StageFocusRole } from "./types.ts";

const DEFAULT_FOOTPRINT_CALENDAR = "Task Copilot 足迹";

export function validPlacementRequestId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value);
}

function isSlotId(value: unknown): value is TimeSlotId {
  return value === "morning" || value === "afternoon" || value === "evening";
}

function cleanText(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, maxLen) : undefined;
}

function safeWorkRef(value: unknown): WorkRef | null {
  if (!value || typeof value !== "object") return null;
  try {
    return parseWorkRef(value);
  } catch {
    return null;
  }
}

function focusRoleShortLabel(role?: StageFocusRole): string {
  switch (role) {
    case "main":
      return "主线";
    case "side":
      return "支线";
    case "maintenance":
      return "维护";
    case "parked":
      return "搁置";
    default:
      return "推进";
  }
}

export function emptyTimeRegistry(now = Date.now()): TimeRegistryFile {
  return {
    schemaVersion: 1,
    weekMoves: [],
    dayItems: [],
    activeFocus: null,
    focusHistory: [],
    footprintCalendarEnabled: false,
    footprintCalendarName: DEFAULT_FOOTPRINT_CALENDAR,
    updatedAt: now,
  };
}

export function parseTimeRegistry(input: unknown, now = Date.now()): TimeRegistryFile {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return emptyTimeRegistry(now);
  }
  const raw = input as Record<string, unknown>;
  if (raw.schemaVersion !== 1) return emptyTimeRegistry(now);

  const weekMoves: WeekMoveItem[] = [];
  if (Array.isArray(raw.weekMoves)) {
    for (const item of raw.weekMoves) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const id = cleanText(rec.id, 128);
      const title = cleanText(rec.title, 200);
      const wk = validDate(rec.weekKey) ? weekKeyFor(rec.weekKey) : null;
      if (!id || !title || !wk) continue;
      const state = rec.state === "done" || rec.state === "dropped" ? rec.state : "open";
      const createdAt = typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : now;
      const updatedAt = typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : createdAt;
      const lastStopNote = cleanText(rec.lastStopNote, 240);
      const lastBlockUuid = cleanText(rec.lastBlockUuid, 128);
      const sourceAdvancementId = cleanText(rec.sourceAdvancementId, 128);
      const sourceInboxId = cleanText(rec.sourceInboxId, 128);
      const workRef = safeWorkRef(rec.workRef);
      weekMoves.push({
        id,
        weekKey: wk,
        title,
        areaId: typeof rec.areaId === "string" ? rec.areaId : null,
        projectWorkKey: typeof rec.projectWorkKey === "string" ? rec.projectWorkKey : null,
        ...(workRef ? { workRef } : {}),
        ...(sourceAdvancementId ? { sourceAdvancementId } : {}),
        ...(sourceInboxId ? { sourceInboxId } : {}),
        state,
        actualMinutes: typeof rec.actualMinutes === "number" && Number.isFinite(rec.actualMinutes) ? Math.max(0, Math.round(rec.actualMinutes)) : 0,
        ...(lastStopNote ? { lastStopNote } : {}),
        ...(lastBlockUuid ? { lastBlockUuid } : {}),
        createdAt,
        updatedAt,
      });
    }
  }

  const dayItems: DaySlotItem[] = [];
  if (Array.isArray(raw.dayItems)) {
    for (const item of raw.dayItems) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const id = cleanText(rec.id, 128);
      const title = cleanText(rec.title, 200);
      const date = validDate(rec.date) ? rec.date : null;
      const slotId = isSlotId(rec.slotId) ? rec.slotId : null;
      if (!id || !title || !date || !slotId) continue;
      const state = rec.state === "done" || rec.state === "dropped" ? rec.state : "open";
      const createdAt = typeof rec.createdAt === "number" && Number.isFinite(rec.createdAt) ? rec.createdAt : now;
      const updatedAt = typeof rec.updatedAt === "number" && Number.isFinite(rec.updatedAt) ? rec.updatedAt : createdAt;
      const lastStopNote = cleanText(rec.lastStopNote, 240);
      const lastBlockUuid = cleanText(rec.lastBlockUuid, 128);
      const sourceInboxId = cleanText(rec.sourceInboxId, 128);
      const lastCarryoverDate = validDate(rec.lastCarryoverDate) ? rec.lastCarryoverDate : undefined;
      const workRef = safeWorkRef(rec.workRef);
      let calendarShield: CalendarShieldInfo | undefined;
      if (rec.calendarShield && typeof rec.calendarShield === "object" && !Array.isArray(rec.calendarShield)) {
        const sh = rec.calendarShield as Record<string, unknown>;
        const eventId = cleanText(sh.eventId, 200);
        const calendarName = cleanText(sh.calendarName, 120);
        if (eventId && calendarName && validDate(sh.date) && validClockTime(sh.startTime) && validClockTime(sh.endTime)) {
          calendarShield = {
            eventId,
            calendarName,
            date: sh.date,
            startTime: sh.startTime,
            endTime: sh.endTime,
            createdAt: typeof sh.createdAt === "number" && Number.isFinite(sh.createdAt) ? sh.createdAt : updatedAt,
          };
        }
      }
      dayItems.push({
        id,
        ...(sourceInboxId ? { sourceInboxId } : {}),
        date,
        slotId,
        title,
        weekMoveId: typeof rec.weekMoveId === "string" ? rec.weekMoveId : null,
        areaId: typeof rec.areaId === "string" ? rec.areaId : null,
        projectWorkKey: typeof rec.projectWorkKey === "string" ? rec.projectWorkKey : null,
        ...(workRef ? { workRef } : {}),
        state,
        actualMinutes: typeof rec.actualMinutes === "number" && Number.isFinite(rec.actualMinutes) ? Math.max(0, Math.round(rec.actualMinutes)) : 0,
        carryoverCount: typeof rec.carryoverCount === "number" && Number.isFinite(rec.carryoverCount) ? Math.max(0, Math.floor(rec.carryoverCount)) : 0,
        ...(lastCarryoverDate ? { lastCarryoverDate } : {}),
        ...(lastStopNote ? { lastStopNote } : {}),
        ...(lastBlockUuid ? { lastBlockUuid } : {}),
        ...(calendarShield ? { calendarShield } : {}),
        createdAt,
        updatedAt,
      });
    }
  }

  let activeFocus: ActiveFocusSession | null = null;
  if (raw.activeFocus && typeof raw.activeFocus === "object" && !Array.isArray(raw.activeFocus)) {
    const af = raw.activeFocus as Record<string, unknown>;
    const id = cleanText(af.id, 128);
    const title = cleanText(af.title, 200);
    const date = validDate(af.date) ? af.date : dateKeyFromMs(now);
    const slotId = isSlotId(af.slotId) ? af.slotId : "morning";
    if (id && title) {
      const startedAt = typeof af.startedAt === "number" && Number.isFinite(af.startedAt) ? af.startedAt : now;
      const resumedAt = typeof af.resumedAt === "number" && Number.isFinite(af.resumedAt) ? af.resumedAt : startedAt;
      const workRef = safeWorkRef(af.workRef);
      const stopNote = cleanText(af.stopNote, 240);
      const lastBlockUuid = cleanText(af.lastBlockUuid, 128);
      activeFocus = {
        id,
        title,
        slotId,
        roleLabel: cleanText(af.roleLabel, 24) ?? "推进",
        date,
        dayItemId: typeof af.dayItemId === "string" ? af.dayItemId : null,
        weekMoveId: typeof af.weekMoveId === "string" ? af.weekMoveId : null,
        areaId: typeof af.areaId === "string" ? af.areaId : null,
        projectWorkKey: typeof af.projectWorkKey === "string" ? af.projectWorkKey : null,
        ...(workRef ? { workRef } : {}),
        status: af.status === "paused" ? "paused" : "running",
        startedAt,
        resumedAt,
        ...(typeof af.pausedAt === "number" && Number.isFinite(af.pausedAt) ? { pausedAt: af.pausedAt } : {}),
        accumulatedSeconds: typeof af.accumulatedSeconds === "number" && Number.isFinite(af.accumulatedSeconds) ? Math.max(0, Math.floor(af.accumulatedSeconds)) : 0,
        ...(typeof af.pendingNavigationAt === "number" && Number.isFinite(af.pendingNavigationAt) ? { pendingNavigationAt: af.pendingNavigationAt } : {}),
        ...(stopNote ? { stopNote } : {}),
        ...(lastBlockUuid ? { lastBlockUuid } : {}),
      };
    }
  }

  const focusHistory: CompletedFocusRecord[] = [];
  if (Array.isArray(raw.focusHistory)) {
    for (const item of raw.focusHistory.slice(-400)) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      const id = cleanText(rec.id, 128);
      const title = cleanText(rec.title, 200);
      const date = validDate(rec.date) ? rec.date : null;
      const slotId = isSlotId(rec.slotId) ? rec.slotId : "morning";
      if (!id || !title || !date) continue;
      const startedAt = typeof rec.startedAt === "number" && Number.isFinite(rec.startedAt) ? rec.startedAt : now;
      const endedAt = typeof rec.endedAt === "number" && Number.isFinite(rec.endedAt) ? rec.endedAt : startedAt;
      const stopNote = cleanText(rec.stopNote, 240);
      const lastBlockUuid = cleanText(rec.lastBlockUuid, 128);
      const workRef = safeWorkRef(rec.workRef);
      const footprintEventId = cleanText(rec.footprintEventId, 200);
      focusHistory.push({
        id,
        title,
        slotId,
        date,
        weekKey: validDate(rec.weekKey) ? weekKeyFor(rec.weekKey) : weekKeyFor(date),
        dayItemId: typeof rec.dayItemId === "string" ? rec.dayItemId : null,
        weekMoveId: typeof rec.weekMoveId === "string" ? rec.weekMoveId : null,
        areaId: typeof rec.areaId === "string" ? rec.areaId : null,
        projectWorkKey: typeof rec.projectWorkKey === "string" ? rec.projectWorkKey : null,
        startedAt,
        endedAt,
        durationMinutes: typeof rec.durationMinutes === "number" && Number.isFinite(rec.durationMinutes) ? Math.max(0, Math.round(rec.durationMinutes)) : 0,
        ...(stopNote ? { stopNote } : {}),
        ...(lastBlockUuid ? { lastBlockUuid } : {}),
        ...(workRef ? { workRef } : {}),
        ...(footprintEventId ? { footprintEventId } : {}),
      });
    }
  }

  const lastWorkbenchActiveAt =
    typeof raw.lastWorkbenchActiveAt === "number" && Number.isFinite(raw.lastWorkbenchActiveAt)
      ? raw.lastWorkbenchActiveAt
      : undefined;
  const restartDismissedDate = validDate(raw.restartDismissedDate) ? raw.restartDismissedDate : undefined;

  return {
    schemaVersion: 1,
    weekMoves,
    dayItems,
    activeFocus,
    focusHistory,
    footprintCalendarEnabled: raw.footprintCalendarEnabled === true,
    footprintCalendarName: cleanText(raw.footprintCalendarName, 80) ?? DEFAULT_FOOTPRINT_CALENDAR,
    ...(lastWorkbenchActiveAt !== undefined ? { lastWorkbenchActiveAt } : {}),
    ...(restartDismissedDate ? { restartDismissedDate } : {}),
    updatedAt: typeof raw.updatedAt === "number" && Number.isFinite(raw.updatedAt) ? raw.updatedAt : now,
  };
}

function makeId(prefix: string, seq: number, now: number): string {
  return `${prefix}-${now.toString(36)}-${seq.toString(36)}`;
}

export class TimeEngine {
  private registry: TimeRegistryFile;
  private ghostProposals: TimeGhostProposal[] = [];
  private undoSnapshot: {
    registry: TimeRegistryFile;
    restoredProposals: TimeGhostProposal[];
    token: string;
    origin?: string;
  } | null = null;
  private seq = 1;

  constructor(initial?: TimeRegistryFile, now = Date.now()) {
    this.registry = initial ? structuredClone(initial) : emptyTimeRegistry(now);
  }

  /** Isolate a tentative write, including undo and proposal state, until the host commits it. */
  fork(): TimeEngine {
    const next = new TimeEngine(this.registry);
    next.ghostProposals = structuredClone(this.ghostProposals);
    next.undoSnapshot = structuredClone(this.undoSnapshot);
    next.seq = this.seq;
    return next;
  }

  getRegistry(): TimeRegistryFile {
    return structuredClone(this.registry);
  }

  replaceRegistry(next: TimeRegistryFile): void {
    this.clearUndo();
    this.registry = structuredClone(next);
  }

  getGhostProposals(): TimeGhostProposal[] {
    return structuredClone(this.ghostProposals);
  }

  private captureUndo(restoredProposals: TimeGhostProposal[] = [], origin?: string): void {
    const cleanOrigin = cleanText(origin, 128);
    // getRandomValues also works on a local HTTP host without randomUUID.
    const token = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)),
      byte => byte.toString(16).padStart(2, "0")).join("");
    this.undoSnapshot = {
      registry: structuredClone(this.registry),
      restoredProposals: structuredClone(restoredProposals),
      token,
      ...(cleanOrigin ? { origin: cleanOrigin } : {}),
    };
  }

  /**
   * Idempotently marks open past-date day items as carryover items (incrementing carryoverCount at most once per calendar day).
   * Never snowballs unfinished items into today's 3 semantic slots!
   */
  syncCarryover(now = Date.now()): boolean {
    const today = dateKeyFromMs(now);
    let mutated = false;
    if (this.registry.lastWorkbenchActiveAt === undefined) {
      const timestamps: number[] = [];
      for (const r of this.registry.focusHistory) timestamps.push(r.endedAt);
      for (const i of this.registry.dayItems) timestamps.push(i.updatedAt);
      for (const m of this.registry.weekMoves) timestamps.push(m.updatedAt);
      if (timestamps.length > 0) {
        this.registry.lastWorkbenchActiveAt = Math.max(...timestamps);
      }
    }
    for (const item of this.registry.dayItems) {
      if (item.state !== "open") continue;
      if (item.date < today && item.lastCarryoverDate !== today) {
        item.carryoverCount = (item.carryoverCount ?? 0) + 1;
        item.lastCarryoverDate = today;
        item.updatedAt = now;
        mutated = true;
      }
    }
    if (mutated) {
      this.clearUndo();
      this.registry.updatedAt = now;
    }
    return mutated;
  }

  checkSlotFriction(date: string, slotId: TimeSlotId): GentleFrictionInfo | null {
    const openTitles = this.registry.dayItems
      .filter((i) => i.state === "open" && i.date === date && i.slotId === slotId)
      .map((i) => i.title);
    return buildSlotFrictionPrompt(slotId, openTitles, date);
  }

  checkWeekFriction(weekKey: string, recommendedMax = 5): GentleFrictionInfo | null {
    const wk = weekKeyFor(weekKey);
    const openTitles = this.registry.weekMoves
      .filter((m) => m.state === "open" && m.weekKey === wk)
      .map((m) => m.title);
    return buildWeekFrictionPrompt(wk, recommendedMax, openTitles);
  }

  // ==================== DIRECT USER MUTATIONS (WITH 1-STEP UNDO) ====================

  // Replays are resolved by the owning TimeHub before any undo or overflow side effects.
  // A bare engine must not insert a duplicate, even if the other kind of row holds the ID.
  private placementId(kind: "wmove" | "ditem", requestId: string | undefined, now: number): string {
    if (requestId === undefined) return makeId(kind, this.seq++, now);
    if (!validPlacementRequestId(requestId) ||
        this.registry.weekMoves.some(move => move.id === "wmove-" + requestId) ||
        this.registry.dayItems.some(item => item.id === "ditem-" + requestId)) {
      throw new Error("INVALID_PLACEMENT_ID");
    }
    return kind + "-" + requestId;
  }

  addWeekMove(
    input: {
      requestId?: string;
      title: string;
      weekKey?: string;
      areaId?: string | null;
      projectWorkKey?: string | null;
      workRef?: WorkRef | null;
      sourceAdvancementId?: string;
      sourceInboxId?: string;
      lastBlockUuid?: string;
      lastStopNote?: string;
    },
    now = Date.now(),
    recordUndo = true,
  ): WeekMoveItem {
    const title = cleanText(input.title, 200);
    if (!title) throw new Error("WEEK_MOVE_TITLE_REQUIRED");
    const id = this.placementId("wmove", input.requestId, now);
    if (recordUndo) this.captureUndo();
    const wk = input.weekKey && validDate(input.weekKey) ? weekKeyFor(input.weekKey) : weekKeyFor(dateKeyFromMs(now));
    const item: WeekMoveItem = {
      id,
      weekKey: wk,
      title,
      areaId: input.areaId ?? null,
      projectWorkKey: input.projectWorkKey ?? null,
      ...(input.workRef ? { workRef: input.workRef } : {}),
      ...(input.sourceAdvancementId ? { sourceAdvancementId: input.sourceAdvancementId } : {}),
      ...(input.sourceInboxId ? { sourceInboxId: input.sourceInboxId } : {}),
      ...(input.lastBlockUuid ? { lastBlockUuid: input.lastBlockUuid } : {}),
      ...(input.lastStopNote ? { lastStopNote: input.lastStopNote } : {}),
      state: "open",
      actualMinutes: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.registry.weekMoves.push(item);
    this.registry.lastWorkbenchActiveAt = now;
    this.registry.updatedAt = now;
    return structuredClone(item);
  }

  toggleWeekMoveState(moveId: string, state?: "open" | "done" | "dropped", now = Date.now()): boolean {
    const move = this.registry.weekMoves.find((m) => m.id === moveId);
    if (!move) return false;
    this.captureUndo();
    move.state = state ?? (move.state === "done" ? "open" : "done");
    move.updatedAt = now;
    this.registry.updatedAt = now;
    return true;
  }

  removeWeekMove(moveId: string, now = Date.now()): boolean {
    const idx = this.registry.weekMoves.findIndex((m) => m.id === moveId);
    if (idx === -1) return false;
    this.captureUndo();
    this.registry.weekMoves.splice(idx, 1);
    this.registry.updatedAt = now;
    return true;
  }

  placeDayItem(
    input: {
      requestId?: string;
      sourceInboxId?: string;
      title: string;
      date?: string;
      slotId: TimeSlotId;
      weekMoveId?: string | null;
      areaId?: string | null;
      projectWorkKey?: string | null;
      workRef?: WorkRef | null;
      overflowMode?: "stack" | "replace" | "defer-tomorrow";
      replaceItemId?: string;
    },
    now = Date.now(),
    recordUndo = true,
  ): { item: DaySlotItem; friction: GentleFrictionInfo | null; displacedItemId?: string } {
    const title = cleanText(input.title, 200);
    if (!title) throw new Error("DAY_ITEM_TITLE_REQUIRED");
    const id = this.placementId("ditem", input.requestId, now);
    if (recordUndo) this.captureUndo();

    const baseDate = input.date && validDate(input.date) ? input.date : dateKeyFromMs(now);
    const targetDate = input.overflowMode === "defer-tomorrow" ? offsetDate(baseDate, 1) : baseDate;
    const friction = this.checkSlotFriction(targetDate, input.slotId);
    let displacedItemId: string | undefined;

    if (input.overflowMode === "replace") {
      const existing = input.replaceItemId
        ? this.registry.dayItems.find((i) => i.id === input.replaceItemId && i.state === "open")
        : this.registry.dayItems.find((i) => i.state === "open" && i.date === targetDate && i.slotId === input.slotId);
      if (existing) {
        displacedItemId = existing.id;
        if (existing.weekMoveId) {
          // Linked week move stays intact in 本周容器; drop today's duplicate slot instance
          existing.state = "dropped";
        } else {
          existing.date = offsetDate(targetDate, 1);
        }
        existing.updatedAt = now;
      }
    }

    const linkedMove = input.weekMoveId ? this.registry.weekMoves.find((m) => m.id === input.weekMoveId) : undefined;
    const item: DaySlotItem = {
      id,
      ...(input.sourceInboxId ? { sourceInboxId: input.sourceInboxId } : {}),
      date: targetDate,
      slotId: input.slotId,
      title,
      weekMoveId: input.weekMoveId ?? null,
      areaId: input.areaId ?? linkedMove?.areaId ?? null,
      projectWorkKey: input.projectWorkKey ?? linkedMove?.projectWorkKey ?? null,
      ...(input.workRef ?? linkedMove?.workRef ? { workRef: (input.workRef ?? linkedMove?.workRef)! } : {}),
      ...(linkedMove?.lastBlockUuid ? { lastBlockUuid: linkedMove.lastBlockUuid } : {}),
      ...(linkedMove?.lastStopNote ? { lastStopNote: linkedMove.lastStopNote } : {}),
      state: "open",
      actualMinutes: 0,
      carryoverCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    // The stored row order drives both tomorrow's view and the next morning's choice.
    // Replacing the first of three must not make the former second first.
    if (displacedItemId) {
      const index = this.registry.dayItems.findIndex(row => row.id === displacedItemId);
      this.registry.dayItems.splice(index, 0, item);
    } else this.registry.dayItems.push(item);
    this.registry.lastWorkbenchActiveAt = now;
    this.registry.updatedAt = now;
    return {
      item: structuredClone(item),
      friction,
      ...(displacedItemId ? { displacedItemId } : {}),
    };
  }

  moveDayItem(
    input: {
      itemId: string;
      date?: string;
      slotId: TimeSlotId;
      overflowMode?: "stack" | "replace" | "defer-tomorrow";
      replaceItemId?: string;
    },
    now = Date.now(),
  ): boolean {
    const item = this.registry.dayItems.find((i) => i.id === input.itemId);
    if (!item) return false;
    this.captureUndo();
    const baseDate = input.date && validDate(input.date) ? input.date : dateKeyFromMs(now);
    const targetDate = input.overflowMode === "defer-tomorrow" ? offsetDate(baseDate, 1) : baseDate;

    if (input.overflowMode === "replace") {
      const existing = input.replaceItemId
        ? this.registry.dayItems.find((i) => i.id === input.replaceItemId && i.id !== item.id && i.state === "open")
        : this.registry.dayItems.find((i) => i.id !== item.id && i.state === "open" && i.date === targetDate && i.slotId === input.slotId);
      if (existing) {
        if (existing.weekMoveId) existing.state = "dropped";
        else existing.date = offsetDate(targetDate, 1);
        existing.updatedAt = now;
      }
    }

    item.date = targetDate;
    item.slotId = input.slotId;
    item.state = "open";
    item.updatedAt = now;
    this.registry.updatedAt = now;
    return true;
  }

  toggleDayItemDone(itemId: string, now = Date.now()): boolean {
    const item = this.registry.dayItems.find((i) => i.id === itemId);
    if (!item) return false;
    this.captureUndo();
    item.state = item.state === "done" ? "open" : "done";
    item.updatedAt = now;
    this.registry.updatedAt = now;
    return true;
  }

  removeDayItem(itemId: string, now = Date.now()): boolean {
    const idx = this.registry.dayItems.findIndex((i) => i.id === itemId);
    if (idx === -1) return false;
    this.captureUndo();
    this.registry.dayItems.splice(idx, 1);
    this.registry.updatedAt = now;
    return true;
  }

  triageCarryover(
    input: { itemId: string; decision: "to-today" | "to-week" | "drop"; slotId?: TimeSlotId },
    now = Date.now(),
    recordUndo = true,
  ): boolean {
    const item = this.registry.dayItems.find((i) => i.id === input.itemId && i.state === "open");
    if (!item) return false;
    if (recordUndo) this.captureUndo();
    const today = dateKeyFromMs(now);
    const wk = weekKeyFor(today);

    if (input.decision === "to-today") {
      item.date = today;
      if (input.slotId) item.slotId = input.slotId;
      item.updatedAt = now;
    } else if (input.decision === "to-week") {
      const existingMove = item.weekMoveId
        ? this.registry.weekMoves.find((m) => m.id === item.weekMoveId && m.weekKey === wk && m.state === "open")
        : undefined;
      if (!existingMove) {
        this.addWeekMove(
          {
            title: item.title,
            weekKey: wk,
            areaId: item.areaId ?? null,
            projectWorkKey: item.projectWorkKey ?? null,
            workRef: item.workRef ?? null,
            ...(item.sourceInboxId ? { sourceInboxId: item.sourceInboxId } : {}),
            ...(item.lastBlockUuid ? { lastBlockUuid: item.lastBlockUuid } : {}),
            ...(item.lastStopNote ? { lastStopNote: item.lastStopNote } : {}),
          },
          now,
          false,
        );
      }
      item.state = "dropped";
      item.updatedAt = now;
    } else {
      item.state = "dropped";
      item.updatedAt = now;
    }
    this.registry.lastWorkbenchActiveAt = now;
    this.registry.updatedAt = now;
    return true;
  }

  ackWorkbenchRestart(
    options: Omit<Extract<TimeUserAction, { type: "ack-workbench-restart" }>, "type"> = {},
    now = Date.now(),
  ): boolean {
    const today = dateKeyFromMs(now);
    const openCarryover = options.settleCarryoverToWeek
      ? this.registry.dayItems.filter((i) => i.state === "open" && i.date < today)
      : [];
    if (options.settleCarryoverToWeek) {
      const week = weekKeyFor(today);
      const planned = this.registry.weekMoves.filter(m => m.weekKey === week && m.state === "open").length;
      if ((options.expectedToday !== undefined && today !== options.expectedToday) ||
          (options.expectedWeekKey !== undefined && week !== options.expectedWeekKey) ||
          (options.expectedWeekOpenCount !== undefined && planned !== options.expectedWeekOpenCount)) return false;
      const ids = options.expectedCarryoverIds;
      if (ids !== undefined) {
        if (!Array.isArray(ids) || openCarryover.length !== ids.length) return false;
        const seen = new Set(ids);
        if (seen.size !== ids.length || openCarryover.some(item => !seen.has(item.id))) return false;
      }
    }
    if (openCarryover.length > 0) {
      this.captureUndo([], options.undoOrigin);
      for (const item of openCarryover) {
        this.triageCarryover({ itemId: item.id, decision: "to-week" }, now, false);
      }
    } else {
      this.clearUndo();
    }
    this.registry.lastWorkbenchActiveAt = now;
    this.registry.restartDismissedDate = today;
    this.registry.updatedAt = now;
    return true;
  }

  setCalendarShield(itemId: string, shield: CalendarShieldInfo, now = Date.now()): boolean {
    const item = this.registry.dayItems.find((i) => i.id === itemId);
    if (!item) return false;
    this.clearUndo();
    item.calendarShield = shield;
    item.updatedAt = now;
    this.registry.updatedAt = now;
    return true;
  }

  setFootprintCalendar(enabled: boolean, calendarName?: string, now = Date.now()): void {
    this.clearUndo();
    this.registry.footprintCalendarEnabled = enabled;
    const clean = cleanText(calendarName, 80);
    if (clean) this.registry.footprintCalendarName = clean;
    this.registry.updatedAt = now;
  }

  // ==================== FOCUS MICRO-CONTAINER ====================

  startFocus(
    input: {
      dayItemId?: string;
      weekMoveId?: string;
      title?: string;
      slotId?: TimeSlotId;
      areaId?: string | null;
      projectWorkKey?: string | null;
      workRef?: WorkRef | null;
      focusRole?: StageFocusRole;
      lastBlockUuid?: string;
    },
    now = Date.now(),
  ): { session: ActiveFocusSession; autoFinished?: CompletedFocusRecord } {
    let autoFinished: CompletedFocusRecord | undefined;
    if (this.registry.activeFocus) {
      autoFinished = this.finishFocus({}, now) ?? undefined;
    }

    const dayItem = input.dayItemId ? this.registry.dayItems.find((i) => i.id === input.dayItemId) : undefined;
    const weekMove =
      input.weekMoveId
        ? this.registry.weekMoves.find((m) => m.id === input.weekMoveId)
        : dayItem?.weekMoveId
          ? this.registry.weekMoves.find((m) => m.id === dayItem.weekMoveId)
          : undefined;

    const title = cleanText(input.title ?? dayItem?.title ?? weekMove?.title, 200);
    if (!title) throw new Error("FOCUS_TITLE_REQUIRED");

    const slotId: TimeSlotId = input.slotId ?? dayItem?.slotId ?? "morning";
    const workRef = input.workRef ?? dayItem?.workRef ?? weekMove?.workRef ?? null;
    const projectWorkKey = input.projectWorkKey ?? dayItem?.projectWorkKey ?? weekMove?.projectWorkKey ?? null;
    const areaId = input.areaId ?? dayItem?.areaId ?? weekMove?.areaId ?? null;
    const lastBlockUuid = cleanText(input.lastBlockUuid ?? dayItem?.lastBlockUuid ?? weekMove?.lastBlockUuid, 128);

    const session: ActiveFocusSession = {
      id: makeId("focus", this.seq++, now),
      title,
      slotId,
      roleLabel: focusRoleShortLabel(input.focusRole),
      date: dateKeyFromMs(now),
      dayItemId: dayItem?.id ?? null,
      weekMoveId: weekMove?.id ?? null,
      areaId,
      projectWorkKey,
      ...(workRef ? { workRef } : {}),
      status: "running",
      startedAt: now,
      resumedAt: now,
      accumulatedSeconds: 0,
      ...(workRef || projectWorkKey ? { pendingNavigationAt: now } : {}),
      ...(lastBlockUuid ? { lastBlockUuid } : {}),
    };

    this.clearUndo();
    this.registry.activeFocus = session;
    this.registry.lastWorkbenchActiveAt = now;
    this.registry.updatedAt = now;
    return {
      session: structuredClone(session),
      ...(autoFinished ? { autoFinished } : {}),
    };
  }

  pauseFocus(
    nowOrInput: number | { stopNote?: string; lastBlockUuid?: string; sessionId?: string } = Date.now(),
    maybeNow?: number,
  ): ActiveFocusSession | null {
    const active = this.registry.activeFocus;
    if (!active) return null;
    const input = typeof nowOrInput === "number" ? {} : nowOrInput;
    const now = typeof nowOrInput === "number" ? nowOrInput : (maybeNow ?? Date.now());
    if (input.sessionId && active.id !== input.sessionId) return null;
    const stopNote = cleanText(input.stopNote, 240);
    const lastBlockUuid = cleanText(input.lastBlockUuid, 128);
    if (active.status === "paused" && !stopNote && !lastBlockUuid) {
      return structuredClone(active);
    }
    this.clearUndo();
    if (active.status === "running") {
      const deltaSec = Math.max(0, Math.floor((now - active.resumedAt) / 1000));
      active.accumulatedSeconds += deltaSec;
      active.status = "paused";
      active.pausedAt = now;
    }
    if (stopNote) active.stopNote = stopNote;
    if (lastBlockUuid) active.lastBlockUuid = lastBlockUuid;
    if (active.dayItemId && (stopNote || lastBlockUuid)) {
      const dayItem = this.registry.dayItems.find((i) => i.id === active.dayItemId);
      if (dayItem) {
        if (stopNote) dayItem.lastStopNote = stopNote;
        if (lastBlockUuid) dayItem.lastBlockUuid = lastBlockUuid;
        dayItem.updatedAt = now;
      }
    }
    if (active.weekMoveId && (stopNote || lastBlockUuid)) {
      const move = this.registry.weekMoves.find((m) => m.id === active.weekMoveId);
      if (move) {
        if (stopNote) move.lastStopNote = stopNote;
        if (lastBlockUuid) move.lastBlockUuid = lastBlockUuid;
        move.updatedAt = now;
      }
    }
    this.registry.updatedAt = now;
    return structuredClone(active);
  }

  resumeFocus(now = Date.now()): ActiveFocusSession | null {
    const active = this.registry.activeFocus;
    if (!active || active.status === "running") return active ? structuredClone(active) : null;
    this.clearUndo();
    active.status = "running";
    active.resumedAt = now;
    delete active.pausedAt;
    this.registry.updatedAt = now;
    return structuredClone(active);
  }

  ackFocusNavigation(sessionId?: string): boolean {
    const active = this.registry.activeFocus;
    if (!active || active.pendingNavigationAt === undefined) return false;
    if (sessionId && active.id !== sessionId) return false;
    this.clearUndo();
    delete active.pendingNavigationAt;
    return true;
  }

  finishFocus(
    input: { stopNote?: string; lastBlockUuid?: string; sessionId?: string; markDayItemDone?: boolean },
    now = Date.now(),
  ): CompletedFocusRecord | null {
    const active = this.registry.activeFocus;
    if (!active) return null;
    if (input.sessionId && active.id !== input.sessionId) return null;
    this.clearUndo();
    const runningSec = active.status === "running" ? Math.max(0, Math.floor((now - active.resumedAt) / 1000)) : 0;
    const totalSeconds = active.accumulatedSeconds + runningSec;
    const durationMinutes = totalSeconds >= 30 ? Math.max(1, Math.round(totalSeconds / 60)) : 0;
    const stopNote = cleanText(input.stopNote, 240) ?? active.stopNote;
    const lastBlockUuid = cleanText(input.lastBlockUuid, 128) ?? active.lastBlockUuid;

    const record: CompletedFocusRecord = {
      id: makeId("flog", this.seq++, now),
      title: active.title,
      slotId: active.slotId,
      date: active.date,
      weekKey: weekKeyFor(active.date),
      dayItemId: active.dayItemId ?? null,
      weekMoveId: active.weekMoveId ?? null,
      areaId: active.areaId ?? null,
      projectWorkKey: active.projectWorkKey ?? null,
      startedAt: active.startedAt,
      endedAt: Math.max(now, active.startedAt),
      durationMinutes,
      ...(stopNote ? { stopNote } : {}),
      ...(lastBlockUuid ? { lastBlockUuid } : {}),
      ...(active.workRef ? { workRef: active.workRef } : {}),
    };

    if (active.dayItemId) {
      const dayItem = this.registry.dayItems.find((i) => i.id === active.dayItemId);
      if (dayItem) {
        dayItem.actualMinutes += durationMinutes;
        if (stopNote) dayItem.lastStopNote = stopNote;
        if (lastBlockUuid) dayItem.lastBlockUuid = lastBlockUuid;
        if (input.markDayItemDone) dayItem.state = "done";
        dayItem.updatedAt = now;
      }
    }
    if (active.weekMoveId) {
      const move = this.registry.weekMoves.find((m) => m.id === active.weekMoveId);
      if (move) {
        move.actualMinutes += durationMinutes;
        if (stopNote) move.lastStopNote = stopNote;
        if (lastBlockUuid) move.lastBlockUuid = lastBlockUuid;
        move.updatedAt = now;
      }
    }

    this.registry.focusHistory.push(record);
    if (this.registry.focusHistory.length > 400) {
      this.registry.focusHistory = this.registry.focusHistory.slice(-400);
    }
    this.registry.activeFocus = null;
    this.registry.lastWorkbenchActiveAt = now;
    this.registry.updatedAt = now;
    return structuredClone(record);
  }

  attachFootprintEventId(recordId: string, eventId: string): boolean {
    const rec = this.registry.focusHistory.find((r) => r.id === recordId);
    if (!rec) return false;
    this.clearUndo();
    rec.footprintEventId = eventId;
    return true;
  }

  // ==================== GHOST PROPOSALS (TIER 2 DRAFT -> TIER 3 COMMIT) ====================

  proposeTimePlan(
    input: {
      agent: string;
      recommendedWeekMax?: number;
      proposals: Array<{
        kind: TimeGhostProposal["kind"];
        title: string;
        reason: string;
        weekKey?: string;
        date?: string;
        slotId?: TimeSlotId;
        areaId?: string | null;
        projectWorkKey?: string | null;
        weekMoveId?: string | null;
        dayItemId?: string | null;
        replaceItemId?: string | null;
        triageAction?: "to-today" | "to-week" | "drop";
      }>;
    },
    now = Date.now(),
  ): TimeGhostProposal[] {
    const today = dateKeyFromMs(now);
    const created: TimeGhostProposal[] = [];

    for (const p of input.proposals.slice(0, 10)) {
      const title = cleanText(p.title, 160);
      const reason = cleanText(p.reason, 320);
      if (!title || !reason) continue;

      let frictionWarning: string | undefined;
      if (p.kind === "week-add-move") {
        const wk = p.weekKey && validDate(p.weekKey) ? weekKeyFor(p.weekKey) : weekKeyFor(today);
        const f = this.checkWeekFriction(wk, input.recommendedWeekMax ?? 5);
        if (f) frictionWarning = f.message;
      } else if (p.kind === "day-place-item" && p.slotId && !p.replaceItemId) {
        const d = p.date && validDate(p.date) ? p.date : today;
        const f = this.checkSlotFriction(d, p.slotId);
        if (f) frictionWarning = f.message;
      }

      const proposal: TimeGhostProposal = {
        id: makeId("tghost", this.seq++, now),
        kind: p.kind,
        agent: input.agent,
        createdAt: now,
        title,
        reason,
        ...(p.weekKey && validDate(p.weekKey) ? { weekKey: weekKeyFor(p.weekKey) } : {}),
        ...(p.date && validDate(p.date) ? { date: p.date } : {}),
        ...(p.slotId ? { slotId: p.slotId } : {}),
        ...(p.areaId !== undefined ? { areaId: p.areaId } : {}),
        ...(p.projectWorkKey !== undefined ? { projectWorkKey: p.projectWorkKey } : {}),
        ...(p.weekMoveId !== undefined ? { weekMoveId: p.weekMoveId } : {}),
        ...(p.dayItemId !== undefined ? { dayItemId: p.dayItemId } : {}),
        ...(p.replaceItemId !== undefined ? { replaceItemId: p.replaceItemId } : {}),
        ...(p.triageAction ? { triageAction: p.triageAction } : {}),
        ...(frictionWarning ? { frictionWarning } : {}),
      };
      this.ghostProposals.push(proposal);
      created.push(structuredClone(proposal));
    }
    return created;
  }

  resolveTimeProposals(decisions: readonly TimeResolveDecision[], now = Date.now(), undoOrigin?: string): TimeResolveResult {
    const previousUndo = this.undoSnapshot;
    const committedIds: string[] = [];
    const dismissedIds: string[] = [];
    const affected: TimeGhostProposal[] = [];

    for (const d of decisions) {
      const found = this.ghostProposals.find((g) => g.id === d.proposalId);
      if (found) affected.push(found);
    }
    if (affected.some((p) => decisions.find((d) => d.proposalId === p.id)?.action === "accept")) {
      this.captureUndo(affected, undoOrigin);
    }

    const today = dateKeyFromMs(now);
    const wk = weekKeyFor(today);

    for (const decision of decisions) {
      const idx = this.ghostProposals.findIndex((g) => g.id === decision.proposalId);
      if (idx === -1) continue;
      const [proposal] = this.ghostProposals.splice(idx, 1);
      if (!proposal) continue;

      if (decision.action === "dismiss") {
        dismissedIds.push(proposal.id);
        continue;
      }

      const finalTitle = cleanText(decision.title, 200) ?? proposal.title;

      if (proposal.kind === "week-add-move") {
        this.addWeekMove(
          {
            title: finalTitle,
            weekKey: proposal.weekKey ?? wk,
            areaId: proposal.areaId ?? null,
            projectWorkKey: proposal.projectWorkKey ?? null,
          },
          now,
          false,
        );
        committedIds.push(proposal.id);
        continue;
      }

      if (proposal.kind === "day-place-item") {
        this.placeDayItem(
          {
            title: finalTitle,
            date: proposal.date ?? today,
            slotId: proposal.slotId ?? "morning",
            weekMoveId: proposal.weekMoveId ?? null,
            areaId: proposal.areaId ?? null,
            projectWorkKey: proposal.projectWorkKey ?? null,
            overflowMode: proposal.replaceItemId ? "replace" : "stack",
            ...(proposal.replaceItemId ? { replaceItemId: proposal.replaceItemId } : {}),
          },
          now,
          false,
        );
        committedIds.push(proposal.id);
        continue;
      }

      if (proposal.kind === "carryover-triage" && proposal.dayItemId) {
        const ok = this.triageCarryover(
          {
            itemId: proposal.dayItemId,
            decision: proposal.triageAction ?? "to-week",
            ...(proposal.slotId ? { slotId: proposal.slotId } : {}),
          },
          now,
          false,
        );
        if (ok) committedIds.push(proposal.id);
        continue;
      }

      if (proposal.kind === "day-rescue") {
        const targetDate = proposal.date ?? today;
        // Move other open items of targetDate back to current week, keeping only the rescued item!
        const keepId = proposal.dayItemId ?? null;
        for (const item of this.registry.dayItems) {
          if (item.state !== "open" || item.date !== targetDate) continue;
          if (keepId && item.id === keepId) continue;
          if (!item.weekMoveId) {
            this.addWeekMove(
              {
                title: item.title,
                weekKey: wk,
                areaId: item.areaId ?? null,
                projectWorkKey: item.projectWorkKey ?? null,
                workRef: item.workRef ?? null,
              },
              now,
              false,
            );
          }
          item.state = "dropped";
          item.updatedAt = now;
        }
        if (!keepId) {
          this.placeDayItem(
            {
              title: finalTitle,
              date: targetDate,
              slotId: proposal.slotId ?? "afternoon",
              areaId: proposal.areaId ?? null,
              projectWorkKey: proposal.projectWorkKey ?? null,
              overflowMode: "stack",
            },
            now,
            false,
          );
        }
        this.registry.updatedAt = now;
        committedIds.push(proposal.id);
      }
    }

    if (!committedIds.length) this.undoSnapshot = previousUndo;
    return {
      committedIds,
      dismissedIds,
      canUndo: this.undoSnapshot !== null,
    };
  }

  dismissAllTimeProposals(): number {
    const count = this.ghostProposals.length;
    this.ghostProposals = [];
    return count;
  }

  findMissingProposalIds(decisions: readonly TimeResolveDecision[]): string[] {
    const pending = new Set(this.ghostProposals.map((g) => g.id));
    return decisions.map((d) => d.proposalId).filter((id) => !pending.has(id));
  }

  // A cross-file inbox transfer has its own undo. Do not replay an older time-only
  // snapshot over a successful transfer/withdrawal and resurrect the other copy.
  clearUndo(): void {
    this.undoSnapshot = null;
  }

  canUndo(): boolean {
    return this.undoSnapshot !== null;
  }

  getActiveFocus(): ActiveFocusSession | null {
    return this.registry.activeFocus ? structuredClone(this.registry.activeFocus) : null;
  }

  undoLastCommit(expectedUndoToken?: string): boolean {
    if (!this.undoSnapshot ||
        (expectedUndoToken !== undefined && this.undoSnapshot.token !== expectedUndoToken)) return false;
    this.registry = structuredClone(this.undoSnapshot.registry);
    for (const p of this.undoSnapshot.restoredProposals) {
      if (!this.ghostProposals.some((g) => g.id === p.id)) {
        this.ghostProposals.push(structuredClone(p));
      }
    }
    this.undoSnapshot = null;
    return true;
  }

  private matchesMorning(action: Extract<TimeUserAction, { type: "place-day-item" }>): boolean {
    const expected = action.expectedMorning;
    if (!Array.isArray(expected) || !validDate(action.date) || action.slotId !== "morning") return false;
    const actual = this.registry.dayItems.filter(i =>
      i.date === action.date && i.slotId === action.slotId && i.state === "open");
    if (actual.length !== expected.length || !actual.every((row, index) => {
      const seen = expected[index];
      return seen && seen.id === row.id && seen.updatedAt === row.updatedAt &&
        seen.title === row.title && seen.weekMoveId === (row.weekMoveId ?? null);
    })) return false;
    const first = actual[0];
    if (!first) return !action.overflowMode && !action.replaceItemId;
    return action.overflowMode === "replace" && first.id === action.replaceItemId;
  }

  private canReplace(action: Extract<TimeUserAction, { type: "place-day-item" }>, now: number): boolean {
    const date = action.date ?? dateKeyFromMs(now);
    const item = this.registry.dayItems.find(row => row.id === action.replaceItemId);
    if (!item || item.state !== "open" || item.date !== date || item.slotId !== action.slotId || item.calendarShield) return false;
    return !item.weekMoveId || this.registry.weekMoves.some(move =>
      move.id === item.weekMoveId && move.state === "open");
  }

  applyAction(
    action: TimeUserAction,
    now = Date.now(),
  ): {
    mutatedRegistry: boolean;
    startedFocus?: ActiveFocusSession;
    finishedFocus?: CompletedFocusRecord;
    resolved?: TimeResolveResult;
  } {
    switch (action.type) {
      case "add-week-move":
        this.addWeekMove(action, now);
        return { mutatedRegistry: true };
      case "toggle-week-move-state":
        return { mutatedRegistry: this.toggleWeekMoveState(action.moveId, action.state, now) };
      case "remove-week-move": {
        const expected = action.expectedUnscheduled;
        if (expected) {
          const move = this.registry.weekMoves.find(m => m.id === action.moveId);
          if (!move || move.state !== "open" || move.title !== expected.title ||
              move.weekKey !== expected.weekKey || move.updatedAt !== expected.updatedAt ||
              move.weekKey !== offsetDate(weekKeyFor(dateKeyFromMs(now)), 7) ||
              move.actualMinutes || move.sourceInboxId || move.lastStopNote || move.lastBlockUuid ||
              this.registry.activeFocus?.weekMoveId === move.id ||
              this.registry.dayItems.some(i => i.weekMoveId === move.id && i.state !== "dropped")) {
            return { mutatedRegistry: false };
          }
        }
        return { mutatedRegistry: this.removeWeekMove(action.moveId, now) };
      }
      case "place-day-item":
        if (action.expectedMorning !== undefined && !this.matchesMorning(action)) return { mutatedRegistry: false };
        if (action.overflowMode === "replace" && action.replaceItemId !== undefined &&
            !this.canReplace(action, now)) return { mutatedRegistry: false };
        this.placeDayItem(action, now);
        return { mutatedRegistry: true };
      case "move-day-item":
        return { mutatedRegistry: this.moveDayItem(action, now) };
      case "toggle-day-item-done":
        return { mutatedRegistry: this.toggleDayItemDone(action.itemId, now) };
      case "remove-day-item":
        return { mutatedRegistry: this.removeDayItem(action.itemId, now) };
      case "triage-carryover":
        return { mutatedRegistry: this.triageCarryover(action, now) };
      case "start-focus": {
        const res = this.startFocus(action, now);
        return {
          mutatedRegistry: true,
          startedFocus: res.session,
          ...(res.autoFinished ? { finishedFocus: res.autoFinished } : {}),
        };
      }
      case "pause-focus":
        return {
          mutatedRegistry:
            this.pauseFocus(
              {
                ...(action.stopNote !== undefined ? { stopNote: action.stopNote } : {}),
                ...(action.lastBlockUuid !== undefined ? { lastBlockUuid: action.lastBlockUuid } : {}),
                ...(action.sessionId !== undefined ? { sessionId: action.sessionId } : {}),
              },
              now,
            ) !== null,
        };
      case "resume-focus":
        return { mutatedRegistry: this.resumeFocus(now) !== null };
      case "finish-focus": {
        const finished = this.finishFocus(
          {
            ...(action.stopNote !== undefined ? { stopNote: action.stopNote } : {}),
            ...(action.lastBlockUuid !== undefined ? { lastBlockUuid: action.lastBlockUuid } : {}),
            ...(action.sessionId !== undefined ? { sessionId: action.sessionId } : {}),
            ...(action.markDayItemDone !== undefined ? { markDayItemDone: action.markDayItemDone } : {}),
          },
          now,
        );
        return { mutatedRegistry: finished !== null, ...(finished ? { finishedFocus: finished } : {}) };
      }
      case "ack-focus-navigation":
        return { mutatedRegistry: this.ackFocusNavigation(action.sessionId) };
      case "set-footprint-calendar":
        this.setFootprintCalendar(action.enabled, action.calendarName, now);
        return { mutatedRegistry: true };
      case "create-calendar-shield":
        // Handled asynchronously by TimeHub with AppleCalendarBridge; engine state updated via setCalendarShield
        return { mutatedRegistry: false };
      case "resolve-time-proposals": {
        const resolved = this.resolveTimeProposals(action.decisions, now, action.undoOrigin);
        return { mutatedRegistry: resolved.committedIds.length > 0, resolved };
      }
      case "dismiss-all-time-proposals":
        this.dismissAllTimeProposals();
        return { mutatedRegistry: false };
      case "ack-workbench-restart":
        return { mutatedRegistry: this.ackWorkbenchRestart(action, now) };
      case "undo-time":
        return { mutatedRegistry: this.undoLastCommit(action.expectedUndoToken) };
    }
  }

  // ==================== SNAPSHOT ====================

  buildSnapshot(
    now = Date.now(),
    hardEvents: readonly CalendarHardEvent[] = [],
    calendarDiagnostics?: CalendarDiagnostics,
  ): TimeSnapshot {
    this.syncCarryover(now);
    const today = dateKeyFromMs(now);
    const tomorrowDate = offsetDate(today, 1);
    const wk = weekKeyFor(today);

    const weekMoves = this.registry.weekMoves
      .filter((m) => m.weekKey === wk && m.state !== "dropped")
      .map((m) => structuredClone(m));

    const openMoveCount = weekMoves.filter((m) => m.state === "open").length;
    const weekCapacity = computeWeekCapacitySummary({
      today,
      weekKey: wk,
      hardEvents,
      openMoveCount,
    });

    // Calendar coverage is a fact, not a default. Older adapters have only the current week.
    const issue = calendarIssue(calendarDiagnostics);
    if (issue) {
      weekCapacity.summary = issue;
      for (const day of weekCapacity.dailyOverview) day.summary = issue;
    }
    const followingMonday = offsetDate(wk, 7);
    const nextWeekMoves = this.registry.weekMoves
      .filter((m) => m.weekKey === followingMonday && m.state !== "dropped")
      .map((m) => structuredClone(m));
    const through = !issue && validDate(calendarDiagnostics?.throughDate) ? calendarDiagnostics.throughDate : "";
    const next = through >= followingMonday
      ? computeWeekCapacitySummary({
          today, weekKey: followingMonday, hardEvents,
          openMoveCount: nextWeekMoves.filter((m) => m.state === "open").length,
        })
      : undefined;
    const nextWeekCapacity = through >= offsetDate(followingMonday, 4) ? next : undefined;
    const partial = !nextWeekCapacity && next?.dailyOverview.filter(day => day.date <= through);

    const busiest = next?.dailyOverview.slice(0, 5)
      .filter(day => day.date <= through && day.eventCount > 0)
      .sort((a, b) => b.busyMinutes - a.busyMinutes)[0];
    const meeting = busiest && hardEvents.filter(e => e.date === busiest.date && !e.isShield)
      .sort((a, b) => b.durationMinutes - a.durationMinutes || a.startTime.localeCompare(b.startTime))[0];

    // recents is deliberately capped at ten. Derive last week's facts from all
    // records still held, not the ten newest sessions of an unrelated week.
    const lastMonday = offsetDate(wk, -7);
    const prior = this.registry.focusHistory.filter(rec => rec.weekKey === lastMonday);
    const latest = prior.at(-1);

    const buildSlotsForDate = (targetDate: string): SlotSnapshot[] => {
      const dateHardEvents = hardEvents.filter((e) => e.date === targetDate);
      return DEFAULT_SEMANTIC_SLOTS.map((spec) => {
        const items = this.registry.dayItems
          .filter((i) => i.date === targetDate && i.slotId === spec.id && i.state !== "dropped")
          .map((i) => structuredClone(i));
        const openItems = items.filter((i) => i.state === "open");
        const slotEvents = dateHardEvents
          .filter((e) => e.slotId === spec.id)
          .sort((a, b) => a.startTime.localeCompare(b.startTime));
        const { busyMinutes, remainingMinutes } = computeSlotRemainingMinutes(spec, slotEvents);
        const overSoftCap = openItems.length > spec.softCap;
        const frictionMessage = overSoftCap
          ? `${slotDisplayLabel(spec.id)}当前放入 ${openItems.length} 项（建议上限 ${spec.softCap} 项），可顺延 1 项或退回本周`
          : undefined;
        return {
          spec,
          items,
          hardEvents: slotEvents,
          busyMinutes,
          remainingMinutes,
          overSoftCap,
          ...(frictionMessage ? { frictionMessage } : {}),
        };
      });
    };

    const todaySlots = buildSlotsForDate(today);
    const tomorrowSlots = buildSlotsForDate(tomorrowDate);

    const carryoverItems = this.registry.dayItems
      .filter((i) => i.state === "open" && i.date < today)
      .sort((a, b) => b.carryoverCount - a.carryoverCount || a.date.localeCompare(b.date))
      .map((i) => structuredClone(i));

    const repeatCarryoverItems = carryoverItems.filter((i) => i.carryoverCount >= 3);

    // Add only the missing part of the current week. Never clone the entire
    // day history or infer completion from a truncated list of focus records.
    const otherWeekDays: DaySlotItem[] = [];
    const nextIds = new Set(nextWeekMoves.map(move => move.id));
    const nextWeekPlacements: NonNullable<TimeSnapshot["nextWeekPlacements"]> = [];
    const placementKeys = new Set<string>();
    for (const item of this.registry.dayItems) {
      if (item.state === "dropped") continue;
      if (item.weekMoveId && nextIds.has(item.weekMoveId)) {
        // A linked item can be rescheduled outside that week. Removal still
        // depends on the real link, not on the title or an assumed date range.
        const slot = item.weekMoveId + ":" + item.date + ":" + item.slotId;
        if (!placementKeys.has(slot)) {
          placementKeys.add(slot);
          nextWeekPlacements.push({ weekMoveId: item.weekMoveId, date: item.date, slotId: item.slotId });
        }
      }
      if (item.date < wk || item.date >= followingMonday || item.date === today || item.date === tomorrowDate) continue;
      if (item.date < today && item.state === "open") continue;
      otherWeekDays.push(structuredClone(item));
    }

    const weeklyAreaFocusMinutes: Record<string, number> = {};
    for (const rec of this.registry.focusHistory) {
      if (rec.weekKey !== wk || !rec.areaId) continue;
      weeklyAreaFocusMinutes[rec.areaId] = (weeklyAreaFocusMinutes[rec.areaId] ?? 0) + rec.durationMinutes;
    }

    let effectiveLastActiveAt = this.registry.lastWorkbenchActiveAt;
    if (effectiveLastActiveAt === undefined) {
      const timestamps: number[] = [];
      for (const r of this.registry.focusHistory) timestamps.push(r.endedAt);
      for (const i of this.registry.dayItems) timestamps.push(i.updatedAt);
      for (const m of this.registry.weekMoves) timestamps.push(m.updatedAt);
      if (timestamps.length > 0) {
        effectiveLastActiveAt = Math.max(...timestamps);
      }
    }
    const workbenchGapDays =
      effectiveLastActiveAt !== undefined ? Math.max(0, Math.floor((now - effectiveLastActiveAt) / 86_400_000)) : 0;
    const restartDismissedToday = this.registry.restartDismissedDate === today;

    return {
      today,
      tomorrowDate,
      weekKey: wk,
      weekCapacity,
      weekMoves,
      nextWeekMoves,
      otherWeekDays,
      nextWeekPlacements,
      ...(nextWeekCapacity ? { nextWeekCapacity } : {}),
      ...(partial ? { nextWeekKnownDays: partial } : {}),
      ...(meeting ? { nextWeekConstraint: {
        date: meeting.date, title: meeting.title, startTime: meeting.startTime, endTime: meeting.endTime,
      } } : {}),
      ...(latest ? { previousWeekFocus: {
        sessionCount: prior.length, minutes: prior.reduce((sum, row) => sum + row.durationMinutes, 0),
        latest: structuredClone(latest),
      } } : {}),
      todaySlots,
      tomorrowSlots,
      carryoverItems,
      repeatCarryoverItems,
      activeFocus: this.registry.activeFocus ? structuredClone(this.registry.activeFocus) : null,
      recentFocusRecords: this.registry.focusHistory.slice(-10).reverse().map((r) => structuredClone(r)),
      weeklyAreaFocusMinutes,
      ghostProposals: structuredClone(this.ghostProposals),
      footprintCalendarEnabled: this.registry.footprintCalendarEnabled,
      footprintCalendarName: this.registry.footprintCalendarName,
      ...(calendarDiagnostics ? { calendarDiagnostics } : {}),
      ...(effectiveLastActiveAt !== undefined ? { lastWorkbenchActiveAt: effectiveLastActiveAt } : {}),
      workbenchGapDays,
      restartDismissedToday,
      canUndo: this.undoSnapshot !== null,
      ...(this.undoSnapshot ? {
        undoToken: this.undoSnapshot.token,
        ...(this.undoSnapshot.origin ? { undoOrigin: this.undoSnapshot.origin } : {}),
      } : {}),
    };
  }
}
