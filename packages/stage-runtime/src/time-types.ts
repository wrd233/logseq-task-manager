import type { WorkRef } from "@task-copilot/contracts";
import type { StageFocusRole } from "./types.ts";

export type StageViewTab = "season" | "week" | "today" | "reflect";
export type TimeSlotId = "morning" | "afternoon" | "evening";

export interface SemanticSlotSpec {
  id: TimeSlotId;
  name: string;
  subtitle: string;
  softCap: number;
  allowEmptyHint?: string;
  nominalHours: number;
  startHour: number;
  endHour: number;
}

export interface CalendarHardEvent {
  id: string;
  title: string;
  calendarName: string;
  date: string; // YYYY-MM-DD local date
  startTime: string; // HH:mm
  endTime: string; // HH:mm
  startAt: string; // YYYY-MM-DDTHH:mm
  endAt: string; // YYYY-MM-DDTHH:mm
  durationMinutes: number;
  slotId: TimeSlotId;
  isShield?: boolean;
}

export interface CalendarDiagnostics {
  /** End of the actual calendar read, inclusive. Never infer future coverage from today's result. */
  throughDate?: string;
  availability?: "ok" | "unconnected" | "denied" | "error";
  status: "ok" | "permission-denied" | "unavailable" | "disabled" | "error";
  eventCount: number;
  footprintCalendarName: string;
  footprintCalendarEnabled: boolean;
  errorCode?: string;
  message?: string;
  guidance?: string;
  checkedAt: number;
}

export interface CalendarShieldInfo {
  eventId: string;
  calendarName: string;
  date: string;
  startTime: string;
  endTime: string;
  createdAt: number;
}

export interface WeekMoveItem {
  id: string;
  weekKey: string; // Monday YYYY-MM-DD of that week
  title: string;
  areaId?: string | null;
  projectWorkKey?: string | null;
  workRef?: WorkRef | null;
  sourceAdvancementId?: string;
  sourceInboxId?: string;
  state: "open" | "done" | "dropped";
  actualMinutes: number;
  lastStopNote?: string;
  lastBlockUuid?: string;
  createdAt: number;
  updatedAt: number;
}

export interface DaySlotItem {
  id: string;
  sourceInboxId?: string;
  date: string; // YYYY-MM-DD
  slotId: TimeSlotId;
  title: string;
  weekMoveId?: string | null;
  areaId?: string | null;
  projectWorkKey?: string | null;
  workRef?: WorkRef | null;
  state: "open" | "done" | "dropped";
  actualMinutes: number;
  carryoverCount: number;
  lastCarryoverDate?: string;
  lastStopNote?: string;
  lastBlockUuid?: string;
  calendarShield?: CalendarShieldInfo;
  createdAt: number;
  updatedAt: number;
}

export interface ActiveFocusSession {
  id: string;
  title: string;
  slotId: TimeSlotId;
  roleLabel: string; // e.g. "主线" | "支线" | "维护" | "推进"
  date: string;
  dayItemId?: string | null;
  weekMoveId?: string | null;
  areaId?: string | null;
  projectWorkKey?: string | null;
  workRef?: WorkRef | null;
  status: "running" | "paused";
  startedAt: number;
  resumedAt: number;
  pausedAt?: number;
  accumulatedSeconds: number;
  pendingNavigationAt?: number;
  stopNote?: string;
  lastBlockUuid?: string;
}

export interface CompletedFocusRecord {
  id: string;
  title: string;
  slotId: TimeSlotId;
  date: string;
  weekKey: string;
  dayItemId?: string | null;
  weekMoveId?: string | null;
  areaId?: string | null;
  projectWorkKey?: string | null;
  startedAt: number;
  endedAt: number;
  durationMinutes: number;
  stopNote?: string;
  lastBlockUuid?: string;
  workRef?: WorkRef;
  footprintEventId?: string;
}

export interface TimeGhostProposal {
  id: string;
  kind: "week-add-move" | "day-place-item" | "carryover-triage" | "day-rescue";
  agent: string;
  createdAt: number;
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
  frictionWarning?: string;
}

export interface GentleFrictionInfo {
  scope: "week" | "day-slot";
  targetId: string; // weekKey or TimeSlotId
  currentCount: number;
  softCap: number;
  existingTitles: string[];
  message: string;
}

export interface TimeRegistryFile {
  schemaVersion: 1;
  weekMoves: WeekMoveItem[];
  dayItems: DaySlotItem[];
  activeFocus: ActiveFocusSession | null;
  focusHistory: CompletedFocusRecord[];
  footprintCalendarEnabled: boolean;
  footprintCalendarName: string;
  lastWorkbenchActiveAt?: number;
  restartDismissedDate?: string;
  updatedAt: number;
}

export interface DayCalendarOverviewEntry {
  date: string;
  weekdayLabel: string;
  isToday: boolean;
  eventCount: number;
  busyMinutes: number;
  summary: string;
}

export interface SlotSnapshot {
  spec: SemanticSlotSpec;
  items: DaySlotItem[];
  hardEvents: CalendarHardEvent[];
  busyMinutes: number;
  remainingMinutes: number;
  overSoftCap: boolean;
  frictionMessage?: string;
}

export interface WeekCapacitySummary {
  weekKey: string;
  dates: string[];
  recommendedMin: number;
  recommendedMax: number;
  isDenseWeek: boolean;
  totalHardEventMinutes: number;
  denseDayCount: number;
  openMoveCount: number;
  overCapacity: boolean;
  summary: string;
  dailyOverview: DayCalendarOverviewEntry[];
}

export interface TimeSnapshot {
  today: string;
  tomorrowDate: string;
  weekKey: string;
  weekCapacity: WeekCapacitySummary;
  nextWeekCapacity?: WeekCapacitySummary;
  /** A partial read never becomes a whole-week estimate or fake empty Fridays. */
  nextWeekKnownDays?: DayCalendarOverviewEntry[];
  /** One verified constraint for the weekend comparison. Not a full calendar export. */
  nextWeekConstraint?: Pick<CalendarHardEvent, "date" | "title" | "startTime" | "endTime">;
  previousWeekFocus?: { sessionCount: number; minutes: number; latest: CompletedFocusRecord };
  nextWeekMoves?: WeekMoveItem[];
  /** Appointments already linked to a next-week move might be beyond tomorrow. */
  nextWeekPlacements?: Array<{ weekMoveId: string; date: string; slotId: TimeSlotId }>;
  /** Other days this week, excluding rows already sent in slots or carryover. */
  otherWeekDays?: DaySlotItem[];
  weekMoves: WeekMoveItem[];
  todaySlots: SlotSnapshot[];
  tomorrowSlots: SlotSnapshot[];
  carryoverItems: DaySlotItem[];
  repeatCarryoverItems: DaySlotItem[]; // carryoverCount >= 3
  activeFocus: ActiveFocusSession | null;
  recentFocusRecords: CompletedFocusRecord[];
  weeklyAreaFocusMinutes: Record<string, number>;
  ghostProposals: TimeGhostProposal[];
  footprintCalendarEnabled: boolean;
  footprintCalendarName: string;
  calendarDiagnostics?: CalendarDiagnostics;
  lastWorkbenchActiveAt?: number;
  workbenchGapDays: number;
  restartDismissedToday: boolean;
  canUndo: boolean;
  /** Ephemeral identity of the one pending restoration, not persisted. */
  undoToken?: string;
  /** The initiating request, only when it owns the offered undo. */
  undoOrigin?: string;
}

export interface TimeResolveDecision {
  proposalId: string;
  action: "accept" | "dismiss";
  title?: string;
}

export interface TimeResolveResult {
  committedIds: string[];
  dismissedIds: string[];
  canUndo: boolean;
}

/** Only the rows that the person saw when choosing the first thing tomorrow.
 * Omitted on ordinary planning, MCP and older clients. */
export type MorningPreview = Array<{
  id: string;
  title: string;
  updatedAt: number;
  weekMoveId: string | null;
}>;

export type TimeUserAction =
  | {
      type: "add-week-move";
      requestId?: string; // Optional UUID for one UI draft revision, never derived from its title.
      title: string;
      weekKey?: string;
      areaId?: string | null;
      projectWorkKey?: string | null;
      workRef?: WorkRef | null;
      sourceAdvancementId?: string;
      sourceInboxId?: string;
    }
  | { type: "toggle-week-move-state"; moveId: string; state?: "open" | "done" | "dropped" }
  | {
      type: "remove-week-move";
      moveId: string;
      expectedUnscheduled?: { weekKey: string; title: string; updatedAt: number };
    }
  | {
      type: "place-day-item";
      sourceInboxId?: string;
      expectedMorning?: MorningPreview;
      requestId?: string; // Optional UUID for one UI draft revision, never derived from its title.
      title: string;
      date?: string;
      slotId: TimeSlotId;
      weekMoveId?: string | null;
      areaId?: string | null;
      projectWorkKey?: string | null;
      workRef?: WorkRef | null;
      overflowMode?: "stack" | "replace" | "defer-tomorrow";
      replaceItemId?: string;
    }
  | {
      type: "move-day-item";
      itemId: string;
      date?: string;
      slotId: TimeSlotId;
      overflowMode?: "stack" | "replace" | "defer-tomorrow";
      replaceItemId?: string;
    }
  | { type: "toggle-day-item-done"; itemId: string }
  | { type: "remove-day-item"; itemId: string }
  | { type: "triage-carryover"; itemId: string; decision: "to-today" | "to-week" | "drop"; slotId?: TimeSlotId }
  | {
      type: "start-focus";
      dayItemId?: string;
      weekMoveId?: string;
      title?: string;
      slotId?: TimeSlotId;
      areaId?: string | null;
      projectWorkKey?: string | null;
      workRef?: WorkRef | null;
      focusRole?: StageFocusRole;
      lastBlockUuid?: string;
    }
  | { type: "pause-focus"; stopNote?: string; lastBlockUuid?: string; sessionId?: string }
  | { type: "resume-focus" }
  | { type: "finish-focus"; stopNote?: string; lastBlockUuid?: string; sessionId?: string; markDayItemDone?: boolean; writeFootprint?: boolean }
  | { type: "ack-focus-navigation"; sessionId?: string }
  | { type: "set-footprint-calendar"; enabled: boolean; calendarName?: string }
  | { type: "create-calendar-shield"; itemId: string; startTime?: string; endTime?: string }
  | { type: "resolve-time-proposals"; decisions: TimeResolveDecision[]; undoOrigin?: string }
  | { type: "dismiss-all-time-proposals" }
  | {
      type: "ack-workbench-restart";
      settleCarryoverToWeek?: boolean;
      expectedToday?: string;
      expectedWeekKey?: string;
      expectedWeekOpenCount?: number;
      expectedCarryoverIds?: string[];
      undoOrigin?: string;
    }
  | { type: "undo-time"; expectedUndoToken?: string };
