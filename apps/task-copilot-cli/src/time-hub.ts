import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { WorkspaceError } from "@task-copilot/contracts";
import {
  TimeEngine,
  dateKeyFromMs,
  parseTimeRegistry,
  offsetDate,
  weekKeyFor,
  validDate,
  validPlacementRequestId,
  type ActiveFocusSession,
  type CalendarDiagnostics,
  type CalendarShieldInfo,
  type CompletedFocusRecord,
  type StageFocusRole,
  type TimeGhostProposal,
  type TimeResolveDecision,
  type TimeSlotId,
  type TimeSnapshot,
  type TimeUserAction,
} from "@task-copilot/stage-runtime";
import { AppleCalendarBridge, type AppleCalendarBridgeOptions } from "./apple-calendar.ts";
import { activateRunningLogseq } from "./macos-focus.ts";
import { atomicJson } from "./workspace-files.ts";
import {
  digest, planInboxPlacement, readFlowFile, rejectFlow, withdrawInboxPlacement,
  type FlowFileChange, type InboxPlacement, type PlacementTarget, type StoredFlow,
} from "./stage-inbox-flow.ts";

interface PlacementScope { principal: "logseq" | "standalone"; graphId: string }
type PlacementReceipt = [requestId: string, digest: string];
const MAX_PLACEMENT_RECEIPTS = 512;

// Bind the complete command (including its destination and optional replacement) to
// the authenticated caller. No text or graph name is copied into the receipt table.
function placementReceipt(action: TimeUserAction, scope?: PlacementScope): PlacementReceipt | undefined {
  if ((action.type !== "place-day-item" && action.type !== "add-week-move") || action.requestId === undefined) return;
  const validDestination = action.type === "add-week-move"
    ? validDate(action.weekKey) && weekKeyFor(action.weekKey) === action.weekKey
    : validDate(action.date) && ["morning", "afternoon", "evening"].includes(action.slotId);
  if (!validPlacementRequestId(action.requestId) || !validDestination ||
      typeof action.title !== "string" || !action.title.trim() || action.title.trim().length > 200) {
    throw new WorkspaceError("INVALID_INPUT", "请核对日期和安排，标题最多 200 字。");
  }
  if (!scope || (scope.principal === "logseq" && !scope.graphId) ||
      (action.workRef?.kind === "logseq" && action.workRef.graphId !== scope.graphId)) {
    throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "请先确认当前图谱，再放入安排。");
  }
  const canonical = JSON.stringify([scope.principal, scope.graphId, action], (_, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value);
  return [action.requestId, createHash("sha256").update(canonical).digest("hex")];
}

export interface TimeHubOptions {
  stateDirectory: string;
  appleCalendar?: AppleCalendarBridgeOptions;
  activateLogseq?: (options: {
    stateDirectory?: string;
    graphId?: string;
  }) => Promise<{ activated: boolean; appPath: string | null; pid: number | null }>;
}

export class TimeHub {
  private readonly stateDirectory: string;
  private readonly registryPath: string;
  private engine = new TimeEngine();
  private readonly calendar: AppleCalendarBridge;
  private readonly activateLogseqFn: NonNullable<TimeHubOptions["activateLogseq"]>;
  private loadPromise: Promise<void> | undefined;
  private stateQueue: Promise<void> = Promise.resolve();
  private checkpoint: TimeEngine | undefined;
  private placementDigests = new Map<string, string>();
  private registryDigest: string | null = null;
  private readMetadata?: {
    digest: string | null;
    calendarName: string;
    enabled: boolean;
    focus: CompletedFocusRecord[];
  };
  private carried?: { day: string; digest: string | null };
  private recoverPending: (() => Promise<void>) | undefined;

  constructor(options: TimeHubOptions) {
    this.stateDirectory = resolve(options.stateDirectory);
    this.registryPath = join(this.stateDirectory, "time-stage.json");
    this.calendar = new AppleCalendarBridge(options.appleCalendar);
    this.activateLogseqFn = options.activateLogseq ?? activateRunningLogseq;
  }

  // MCP can read time before any Stage request arrives. Both readers must
  // join the same recovery rather than caching a temporarily absent file.
  beforeFirstRead(recover: () => Promise<void>): void {
    this.recoverPending = recover;
  }

  private ensureLoaded(): Promise<void> {
    this.loadPromise ??= this.loadRegistry().catch((error: unknown) => {
      this.loadPromise = undefined; // A repaired file should be readable without another restart.
      throw error;
    });
    return this.loadPromise;
  }

  private async loadRegistry(): Promise<void> {
    await this.recoverPending?.();
    this.recoverPending = undefined;
    try {
      const bytes = await readFile(this.registryPath, "utf8");
      this.registryDigest = digest(bytes);
      const raw = JSON.parse(bytes) as unknown;
      const next = parseTimeRegistry(raw);
      const file = raw as Record<string, unknown> | null;
      if (
        file?.schemaVersion !== 1 ||
        (["weekMoves", "dayItems", "focusHistory"] as const).some(key => {
          const rows = file[key];
          if (rows === undefined) return false;
          if (!Array.isArray(rows)) return true;
          // The existing reader retains the last 400 sessions from older registries.
          return next[key].length !== (key === "focusHistory" ? Math.min(400, rows.length) : rows.length);
        }) ||
        (file.activeFocus != null && !next.activeFocus)
      ) {
        throw new Error("invalid time-stage");
      }
      if (file.placementDigests !== undefined) {
        if (!Array.isArray(file.placementDigests) || file.placementDigests.some(pair =>
          !Array.isArray(pair) || pair.length !== 2 || !validPlacementRequestId(pair[0]) ||
          typeof pair[1] !== "string" || !/^[0-9a-f]{64}$/u.test(pair[1]))) {
          throw new Error("invalid placement receipts");
        }
        this.placementDigests = new Map(file.placementDigests.slice(-MAX_PLACEMENT_RECEIPTS) as PlacementReceipt[]);
      }
      this.engine.replaceRegistry(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw new WorkspaceError("TIME_DATA_UNREADABLE", "时间安排暂时读不到，原文件未改动。请检查后重试。");
      }
    }
  }

  // Serialize reads as well as writes: a poll must never publish an uncommitted plan.
  // Save the full engine including its undo/proposal state, not just the JSON registry.
  private withState<T>(operation: () => Promise<T>): Promise<T> {
    const run = this.stateQueue.then(async () => {
      await this.ensureLoaded();
      try {
        return await operation();
      } catch (error) {
        if (this.checkpoint) this.engine = this.checkpoint;
        throw error;
      } finally {
        this.checkpoint = undefined;
      }
    });
    this.stateQueue = run.then(() => undefined, () => undefined);
    return run;
  }

  private async verifyCurrentRegistry(): Promise<void> {
    const current = await readFlowFile(this.registryPath);
    if ((current === null ? null : digest(current)) !== this.registryDigest) {
      throw new WorkspaceError("TIME_ACTION_REJECTED", "安排已在别处改动，请重新打开并核对。");
    }
  }

  private async persist(receipt?: PlacementReceipt): Promise<void> {
    await this.verifyCurrentRegistry();
    try {
      const receipts = [...this.placementDigests];
      if (receipt) receipts.push(receipt);
      const placementDigests = receipts.slice(-MAX_PLACEMENT_RECEIPTS);
      const file = { ...this.engine.getRegistry(), ...(placementDigests.length ? { placementDigests } : {}) };
      await atomicJson(this.registryPath, file);
      this.registryDigest = digest(JSON.stringify(file));
      if (receipt) this.placementDigests = new Map(placementDigests);
      this.checkpoint = undefined;
    } catch {
      throw new WorkspaceError("TIME_WRITE_FAILED", "未能保存这次安排，请检查磁盘后重试。");
    }
  }

  // Same exclusion as every other time write, including MCP. The StageHub
  // callback publishes the two files together before this candidate goes live.
  async transferInbox(
    request: InboxPlacement | StoredFlow, aliases: readonly string[], now: number, scope: PlacementScope,
    commit: (file?: FlowFileChange, destination?: PlacementTarget) => Promise<void>,
  ): Promise<string | undefined> {
    return this.withState(async () => {
      const before = await readFlowFile(this.registryPath);
      if ((before === null ? null : digest(before)) !== this.registryDigest) {
        if ("destination" in request) return "周计划文件已在别处改动。";
        rejectFlow("原安排已在别处改动，请重新打开后核对。");
      }
      const candidate = this.engine.fork();
      let destination: PlacementTarget | undefined;
      let receipt: PlacementReceipt | undefined;
      if ("destination" in request) {
        const conflict = withdrawInboxPlacement(candidate, request, aliases, now, before);
        if (conflict) return conflict;
        if (request.destination === "released") {
          await commit();
          return undefined;
        }
      } else {
        receipt = placementReceipt(request, scope);
        if (receipt && this.placementDigests.has(receipt[0])) rejectFlow("这笔安排已经处理过，请先核对原处。");
        destination = planInboxPlacement(candidate, request, aliases, now);
      }
      candidate.clearUndo();
      const placements = new Map(this.placementDigests);
      if (receipt) placements.set(...receipt);
      const placementDigests = [...placements].slice(-MAX_PLACEMENT_RECEIPTS);
      const after = JSON.stringify({ ...candidate.getRegistry(), ...(placementDigests.length ? { placementDigests } : {}) });
      await commit({ path: this.registryPath, before, after }, destination);
      this.engine = candidate;
      this.registryDigest = digest(after);
      this.placementDigests = new Map(placementDigests);
      return undefined;
    });
  }

  // Metadata comes only from a committed registry. Keep the clone private;
  // returning focus records directly would allow a caller to poison future polls.
  private metadata() {
    if (this.readMetadata?.digest !== this.registryDigest) {
      const reg = this.engine.getRegistry();
      this.readMetadata = {
        digest: this.registryDigest, calendarName: reg.footprintCalendarName,
        enabled: reg.footprintCalendarEnabled, focus: reg.focusHistory,
      };
    }
    return this.readMetadata;
  }

  private readWeekCalendar(now: number, forceRefresh = false) {
    const today = dateKeyFromMs(now);
    const { calendarName, enabled } = this.metadata();
    return this.calendar.readHardEvents({
      dayKey: today,
      startDate: weekKeyFor(today),
      endDate: offsetDate(weekKeyFor(today), 11), // next Mon–Fri, not just this week
      footprintCalendarName: calendarName,
      footprintCalendarEnabled: enabled,
      now,
      forceRefresh,
    });
  }

  // Capture a committed configuration in the queue but never let an explicit
  // refresh or a permission prompt keep unrelated snapshots/writes behind it.
  private async probeCalendar(now: number, forceRefresh: boolean) {
    const { probe } = await this.withState(async () => ({ probe: this.readWeekCalendar(now, forceRefresh) }));
    return probe;
  }

  async calendarStatus(forceRefresh = true): Promise<CalendarDiagnostics> {
    return (await this.probeCalendar(Date.now(), forceRefresh)).diagnostics;
  }

  async snapshot(now = Date.now(), forceRefreshCalendar = false): Promise<TimeSnapshot> {
    if (forceRefreshCalendar) await this.probeCalendar(now, true);
    return this.withState(() => this.readSnapshot(now));
  }

  private async readSnapshot(now: number): Promise<TimeSnapshot> {
    const day = dateKeyFromMs(now);
    if (this.carried?.day !== day || this.carried.digest !== this.registryDigest) {
      // Carry-over runs on a candidate copy. Unchanged polls need no undo clone.
      const candidate = this.engine.fork();
      if (candidate.syncCarryover(now)) {
        this.checkpoint = this.engine;
        this.engine = candidate;
        await this.persist();
      }
      this.carried = { day, digest: this.registryDigest };
    }
    const { events, diagnostics } = await this.readWeekCalendar(now);
    return this.engine.buildSnapshot(now, events, diagnostics);
  }

  private focusFor(date: string) {
    return structuredClone(this.metadata().focus.filter(rec => rec.date === date || dateKeyFromMs(rec.endedAt) === date));
  }

  async snapshotWithHistory(now: number) {
    return this.withState(async () => ({
      timeSnapshot: await this.readSnapshot(now),
      todayFocus: this.focusFor(dateKeyFromMs(now)),
    }));
  }

  async focusHistoryForDate(date: string): Promise<CompletedFocusRecord[]> {
    return this.withState(async () => this.focusFor(date));
  }

  onCalendarRefresh(listener: () => void): void {
    this.calendar.onBackgroundResult = listener;
  }

  dispose(): void {
    delete this.calendar.onBackgroundResult;
    this.calendar.invalidateCache();
  }

  async applyAction(action: TimeUserAction, now = Date.now(), scope?: PlacementScope) {
    return this.withState(() => this.applyWithinState(action, now, scope));
  }

  private async applyWithinState(
    action: TimeUserAction,
    now = Date.now(),
    scope?: PlacementScope,
  ): Promise<{
    snapshot: TimeSnapshot;
    replayed?: boolean;
    activatedLogseq?: { activated: boolean; appPath: string | null; pid: number | null };
    shield?: CalendarShieldInfo;
    footprintWritten?: boolean;
    warning?: string;
    finishedFocus?: CompletedFocusRecord;
    startedFocus?: ActiveFocusSession;
  }> {
    const receipt = placementReceipt(action, scope);
    if (receipt && (action.type === "place-day-item" || action.type === "add-week-move")) {
      const [id, digest] = receipt;
      const prior = this.placementDigests.get(id);
      const registry = this.engine.getRegistry();
      const week = registry.weekMoves.find(row => row.id === "wmove-" + id);
      const day = registry.dayItems.find(row => row.id === "ditem-" + id);
      if (prior || week || day) {
        // Undo, removal, editing, a switch of graph, or expired evidence must never
        // resurrect a row, consume the current undo, or match on title alone.
        const here = action.type === "add-week-move"
          ? week && week.weekKey === action.weekKey && week.title === action.title.trim()
          : day && day.slotId === action.slotId && day.title === action.title.trim() &&
            day.date === (action.overflowMode === "defer-tomorrow" ? offsetDate(action.date!, 1) : action.date);
        if (prior !== digest || !here) {
          throw new WorkspaceError("TIME_ACTION_REJECTED", "这笔安排已有变化，请先核对原处。");
        }
        return { snapshot: await this.readSnapshot(now), replayed: true };
      }
    }
    this.checkpoint = this.engine.fork();

    if (action.type === "create-calendar-shield") {
      const reg = this.engine.getRegistry();
      const target = reg.dayItems.find((i) => i.id === action.itemId);
      if (!target) {
        throw new WorkspaceError("INVALID_INPUT", `未找到对应的今日事项：${action.itemId}`);
      }
      if (target.calendarShield) {
        return { snapshot: await this.readSnapshot(now), shield: target.calendarShield };
      }
      await this.verifyCurrentRegistry();
      const created = await this.calendar.createShieldEvent({
        date: target.date,
        startTime: action.startTime ?? "09:30",
        endTime: action.endTime ?? "11:30",
        title: target.title,
        now,
      });
      if (!created.ok) {
        return {
          snapshot: await this.readSnapshot(now),
          warning: created.guidance ? `${created.message} ${created.guidance}` : created.message,
        };
      }
      this.engine.setCalendarShield(target.id, created.shield, now);
      try {
        await this.persist();
      } catch {
        throw new WorkspaceError("CALENDAR_WRITE_FAILED", "日历已写入，但没能记下这次安排。请先核对日历，不要重复添加。");
      }
      return { snapshot: await this.readSnapshot(now), shield: created.shield };
    }

    const res = this.engine.applyAction(action, now);
    if (!res.mutatedRegistry && !["dismiss-all-time-proposals", "resolve-time-proposals", "ack-focus-navigation"].includes(action.type)) {
      throw new WorkspaceError("TIME_ACTION_REJECTED", "这项安排已变化，未能保存。请刷新后再试。");
    }
    // Only a durable transition may activate another app or write a calendar footprint.
    if (res.mutatedRegistry) await this.persist(receipt);
    let activatedLogseq: { activated: boolean; appPath: string | null; pid: number | null } | undefined;
    let footprintWritten: boolean | undefined;
    let warning: string | undefined;

    if (action.type === "start-focus" && res.startedFocus) {
      const workRef = res.startedFocus.workRef;
      if (workRef?.kind === "logseq" || res.startedFocus.projectWorkKey) {
        const graphId = workRef?.kind === "logseq" ? workRef.graphId : undefined;
        activatedLogseq = await this.activateLogseqFn({
          stateDirectory: this.stateDirectory,
          ...(graphId ? { graphId } : {}),
        }).catch(() => ({ activated: false, appPath: null, pid: null }));
      }
    }

    if (action.type === "finish-focus" && res.finishedFocus) {
      const reg = this.engine.getRegistry();
      const shouldWriteFootprint =
        action.writeFootprint === true || (action.writeFootprint !== false && reg.footprintCalendarEnabled);
      if (shouldWriteFootprint && res.finishedFocus.durationMinutes >= 1) {
        const fp = await this.calendar.writeFocusFootprint({
          title: res.finishedFocus.title,
          startedAt: res.finishedFocus.startedAt,
          endedAt: res.finishedFocus.endedAt,
          ...(res.finishedFocus.stopNote ? { stopNote: res.finishedFocus.stopNote } : {}),
          calendarName: reg.footprintCalendarName,
        });
        if (fp.ok) {
          this.checkpoint = this.engine.fork();
          this.engine.attachFootprintEventId(res.finishedFocus.id, fp.eventId);
          footprintWritten = true;
        } else {
          footprintWritten = false;
          warning = fp.message;
        }
      }
    }

    if (footprintWritten) {
      try {
        await this.persist();
      } catch {
        if (this.checkpoint) this.engine = this.checkpoint;
        warning = "专注已结束，日历也已写入，但没能记下日历中的位置。";
      }
    }

    const snapshot = await this.readSnapshot(now);
    return {
      snapshot,
      ...(activatedLogseq ? { activatedLogseq } : {}),
      ...(footprintWritten !== undefined ? { footprintWritten } : {}),
      ...(warning ? { warning } : {}),
      ...(res.finishedFocus ? { finishedFocus: res.finishedFocus } : {}),
      ...(res.startedFocus ? { startedFocus: res.startedFocus } : {}),
    };
  }

  // ==================== TIME MCP OPERATIONS ====================

  private formatOverview(snap: TimeSnapshot) {
    const formatSlots = (slots: TimeSnapshot["todaySlots"]) =>
      slots.map((s) => ({
        slotId: s.spec.id,
        name: s.spec.name,
        softCap: s.spec.softCap,
        items: s.items,
        hardEvents: s.hardEvents,
        busyMinutes: s.busyMinutes,
        remainingMinutes: s.remainingMinutes,
        overSoftCap: s.overSoftCap,
        ...(s.frictionMessage ? { frictionMessage: s.frictionMessage } : {}),
      }));
    return {
      today: snap.today,
      tomorrowDate: snap.tomorrowDate,
      weekKey: snap.weekKey,
      weekCapacity: snap.weekCapacity,
      weekMoves: snap.weekMoves,
      todaySlots: formatSlots(snap.todaySlots),
      tomorrowSlots: formatSlots(snap.tomorrowSlots),
      carryoverItems: snap.carryoverItems,
      repeatCarryoverItems: snap.repeatCarryoverItems,
      activeFocus: snap.activeFocus,
      recentFocusRecords: snap.recentFocusRecords,
      weeklyAreaFocusMinutes: snap.weeklyAreaFocusMinutes,
      pendingTimeProposals: snap.ghostProposals,
      footprintCalendarEnabled: snap.footprintCalendarEnabled,
      footprintCalendarName: snap.footprintCalendarName,
      calendarDiagnostics: snap.calendarDiagnostics ?? null,
      workbenchGapDays: snap.workbenchGapDays,
      restartDismissedToday: snap.restartDismissedToday,
      canUndo: snap.canUndo,
    };
  }

  async mcpGetOverview(now = Date.now()) {
    const snap = await this.snapshot(now);
    return this.formatOverview(snap);
  }

  async mcpProposePlan(input: {
    agent: string;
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
  }) {
    return this.withState(async () => {
      const now = Date.now();
      const snapBefore = await this.readSnapshot(now);
      const reg = this.engine.getRegistry();
      for (const p of input.proposals) {
        if (p.kind === "carryover-triage") {
          if (!p.dayItemId || !snapBefore.carryoverItems.some((c) => c.id === p.dayItemId)) {
            throw new WorkspaceError("INVALID_INPUT", "carryover-triage 需指定当前遗留抽屉中存在的 dayItemId。");
          }
        }
        if (p.kind === "day-rescue") {
          const targetDate = p.date ?? snapBefore.today;
          const openOnTarget = reg.dayItems.filter((i) => i.state === "open" && i.date === targetDate);
          if (openOnTarget.length === 0) {
            throw new WorkspaceError(
              "INVALID_INPUT",
              `日期 ${targetDate} 的三槽当前为空，没有需要退回本周的事项；请改用 day-place-item 直接安排。`,
            );
          }
          if (p.dayItemId && !openOnTarget.some((i) => i.id === p.dayItemId)) {
            throw new WorkspaceError("INVALID_INPUT", `未在 ${targetDate} 的待办槽位中找到保留项 dayItemId：${p.dayItemId}`);
          }
        }
      }
      const proposals = this.engine.proposeTimePlan(
        {
          agent: input.agent,
          recommendedWeekMax: snapBefore.weekCapacity.recommendedMax,
          proposals: input.proposals,
        },
        now,
      );
      return {
        proposals,
        writesFormalState: false,
        weekCapacitySummary: snapBefore.weekCapacity.summary,
      };
    });
  }

  async mcpResolveProposals(decisions: readonly TimeResolveDecision[]) {
    return this.withState(async () => {
      const missing = this.engine.findMissingProposalIds(decisions);
      if (missing.length > 0) {
        throw new WorkspaceError("PROPOSAL_NOT_FOUND", `未找到待确认的时间虚态提议：${missing.join(", ")}`);
      }
      this.checkpoint = this.engine.fork();
      const result = this.engine.resolveTimeProposals(decisions, Date.now());
      if (result.committedIds.length > 0) {
        await this.persist();
      }
      return { ...result, operationalLayer: "companion-time-stage" };
    });
  }

  async mcpUndoLastCommit() {
    return this.withState(async () => {
      if (!this.engine.canUndo()) {
        throw new WorkspaceError("NOTHING_TO_UNDO", "当前没有可撤销的上一步时间层凝固操作。");
      }
      this.checkpoint = this.engine.fork();
      const undone = this.engine.undoLastCommit();
      if (undone) {
        await this.persist();
      }
      return {
        undone,
        canUndo: this.engine.canUndo(),
        operationalLayer: "companion-time-stage",
      };
    });
  }

  async mcpFocusControl(input: {
    command: "start" | "pause" | "resume" | "finish" | "create_shield";
    dayItemId?: string;
    weekMoveId?: string;
    title?: string;
    slotId?: TimeSlotId;
    areaId?: string | null;
    projectWorkKey?: string | null;
    focusRole?: StageFocusRole;
    stopNote?: string;
    markDayItemDone?: boolean;
    writeFootprint?: boolean;
    startTime?: string;
    endTime?: string;
  }) {
    return this.withState(async () => {
      const now = Date.now();
      const formatFocusResult = (
        out: Awaited<ReturnType<TimeHub["applyAction"]>>,
      ) => ({
        command: input.command,
        activeFocus: out.snapshot.activeFocus,
        overview: this.formatOverview(out.snapshot),
        ...(out.startedFocus ? { startedFocus: out.startedFocus } : {}),
        ...(out.finishedFocus ? { finishedFocus: out.finishedFocus } : {}),
        ...(out.shield ? { shield: out.shield } : {}),
        ...(out.activatedLogseq ? { activatedLogseq: out.activatedLogseq } : {}),
        ...(out.footprintWritten !== undefined ? { footprintWritten: out.footprintWritten } : {}),
        ...(out.warning ? { warning: out.warning } : {}),
      });

      if (input.command === "start") {
        const out = await this.applyWithinState(
          {
            type: "start-focus",
            ...(input.dayItemId ? { dayItemId: input.dayItemId } : {}),
            ...(input.weekMoveId ? { weekMoveId: input.weekMoveId } : {}),
            ...(input.title ? { title: input.title } : {}),
            ...(input.slotId ? { slotId: input.slotId } : {}),
            ...(input.areaId !== undefined ? { areaId: input.areaId } : {}),
            ...(input.projectWorkKey !== undefined ? { projectWorkKey: input.projectWorkKey } : {}),
            ...(input.focusRole ? { focusRole: input.focusRole } : {}),
          },
          now,
        );
        return formatFocusResult(out);
      }
      if (input.command === "pause") {
        const active = this.engine.getActiveFocus();
        if (!active) throw new WorkspaceError("NO_ACTIVE_FOCUS", "当前没有进行中的专注会话。");
        if (active.status === "paused") throw new WorkspaceError("FOCUS_ALREADY_PAUSED", "当前专注会话已处于暂停状态。");
        return formatFocusResult(await this.applyWithinState({ type: "pause-focus" }, now));
      }
      if (input.command === "resume") {
        const active = this.engine.getActiveFocus();
        if (!active) throw new WorkspaceError("NO_ACTIVE_FOCUS", "当前没有进行中的专注会话。");
        if (active.status === "running") throw new WorkspaceError("FOCUS_ALREADY_RUNNING", "当前专注会话正在进行中。");
        return formatFocusResult(await this.applyWithinState({ type: "resume-focus" }, now));
      }
      if (input.command === "finish") {
        const active = this.engine.getActiveFocus();
        if (!active) throw new WorkspaceError("NO_ACTIVE_FOCUS", "当前没有进行中的专注会话。");
        return formatFocusResult(
          await this.applyWithinState(
            {
              type: "finish-focus",
              ...(input.stopNote !== undefined ? { stopNote: input.stopNote } : {}),
              ...(input.markDayItemDone !== undefined ? { markDayItemDone: input.markDayItemDone } : {}),
              ...(input.writeFootprint !== undefined ? { writeFootprint: input.writeFootprint } : {}),
            },
            now,
          ),
        );
      }
      if (input.command === "create_shield") {
        if (!input.dayItemId) {
          throw new WorkspaceError("INVALID_INPUT", "create_shield 需要提供目标今日事项 dayItemId。");
        }
        return formatFocusResult(
          await this.applyWithinState(
            {
              type: "create-calendar-shield",
              itemId: input.dayItemId,
              ...(input.startTime ? { startTime: input.startTime } : {}),
              ...(input.endTime ? { endTime: input.endTime } : {}),
            },
            now,
          ),
        );
      }
      throw new WorkspaceError("INVALID_INPUT", `未知的专注控制命令：${String(input.command)}`);
    });
  }

  /** Helper exposing current week key for tests and diagnostics. */
  currentWeekKey(now = Date.now()): string {
    return weekKeyFor(dateKeyFromMs(now));
  }
}
