import type { WorkRef } from "@task-copilot/contracts";
import { dateKeyFromMs } from "./time-model.ts";
import type { CompletedFocusRecord } from "./time-types.ts";
import type { StageInboxFlowLedgerEntry, StageInboxRawItem } from "./types.ts";

export interface JournalTraceSource {
  blockUuid: string;
  text: string;
  at?: number;
}

export interface ProjectNoteSource extends JournalTraceSource {
  title?: string;
  at: number;
}

export interface ReflectionTrace {
  id: string;
  at?: number;
  label: string;
  summary: string;
  original: string;
  workRef?: WorkRef;
}

export interface IdeaEntry {
  id: string;
  date: string;
  text: string;
}

export interface GrowingIdea {
  id: string;
  title: string;
  entries: IdeaEntry[];
}

export interface ReflectionSnapshot {
  date: string;
  graphId?: string;
  journalAvailable: boolean;
  traces: ReflectionTrace[];
  ideas: GrowingIdea[];
  pendingNoteIds: string[];
  /** Confirmed native writes, scoped by the publisher to this graph. Absence is not proof. */
  acknowledgedNoteIds?: string[];
}

export type ReflectionAction =
  | { type: "save-evening-note"; requestId: string; date: string; graphId?: string; text: string }
  | { type: "append-idea-note"; ideaId?: string; entryId: string; text: string };

function summarizeTrace(text: string): string {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > 92 ? `${line.slice(0, 91)}…` : line;
}

/** A project reference is not copied into the note or put on the Companion wire. */
export function projectNoteTraces(
  scope: { graphId: string; date: string },
  records: readonly ProjectNoteSource[],
): ReflectionTrace[] {
  const seen = new Set<string>();
  const rows: ReflectionTrace[] = [];
  for (const record of records) {
    if (!record.blockUuid || !record.text.trim() || seen.has(record.blockUuid)
      || !Number.isFinite(record.at) || dateKeyFromMs(record.at) !== scope.date) continue;
    seen.add(record.blockUuid);
    rows.push({
      id: `project:${record.blockUuid}`,
      at: record.at,
      label: record.title ? `项目随记 · ${record.title}` : "项目随记",
      summary: summarizeTrace(record.text),
      original: record.text,
      workRef: { kind: "logseq", graphId: scope.graphId, sourceKind: "block", rootUuid: record.blockUuid },
    });
  }
  return rows;
}

/**
 * Pure objective aggregator for the evening Reflection Room:
 * collects only real occurrences from today (focus sessions, iPhone voice quotes,
 * completed sweep items, today's Logseq journal blocks) — zero AI commentary or opinions.
 */
export function reflectToday(input: {
  date: string;
  graphId?: string;
  focus?: readonly CompletedFocusRecord[];
  voice?: readonly StageInboxRawItem[];
  ledger?: readonly StageInboxFlowLedgerEntry[];
  journal?: { graphId: string; blocks: JournalTraceSource[] };
  ideas?: GrowingIdea[];
  pendingNoteIds?: string[];
  acknowledgedNoteIds?: string[];
}): ReflectionSnapshot {
  const traces: ReflectionTrace[] = [];

  for (const item of input.focus ?? []) {
    if (dateKeyFromMs(item.endedAt) !== input.date) continue;
    traces.push({
      id: `focus:${item.id}`,
      at: item.endedAt,
      label: "专注",
      summary: `${item.title}${item.durationMinutes ? ` · ${item.durationMinutes} 分钟` : ""}`,
      original: item.stopNote ? `${item.title}\n${item.stopNote}` : item.title,
      ...(item.workRef ? { workRef: item.workRef } : {}),
    });
  }

  for (const item of input.voice ?? []) {
    if (item.sourceType !== "ios-shortcut" || dateKeyFromMs(item.createdAt) !== input.date) continue;
    const verbatim = item.rawText ?? item.text;
    traces.push({
      id: `voice:${item.id}`,
      at: item.createdAt,
      label: "随口记",
      summary: summarizeTrace(verbatim),
      original: verbatim,
    });
  }

  for (const item of input.ledger ?? []) {
    if (item.destination !== "sweep-done" || item.undone || dateKeyFromMs(item.at) !== input.date) continue;
    traces.push({
      id: `sweep:${item.id}`,
      at: item.at,
      label: "清扫",
      summary: summarizeTrace(item.text),
      original: item.text,
    });
  }

  const sameGraphJournal = Boolean(input.journal && (!input.graphId || input.journal.graphId === input.graphId));
  if (input.journal && sameGraphJournal) {
    for (const item of input.journal.blocks) {
      traces.push({
        id: `journal:${item.blockUuid}`,
        ...(item.at !== undefined ? { at: item.at } : {}),
        label: "日记",
        summary: summarizeTrace(item.text),
        original: item.text,
        workRef: {
          kind: "logseq",
          sourceKind: "block",
          graphId: input.journal.graphId,
          rootUuid: item.blockUuid,
        },
      });
    }
  }

  traces.sort((left, right) => (left.at ?? -1) - (right.at ?? -1) || left.id.localeCompare(right.id));
  return {
    date: input.date,
    ...(input.graphId ? { graphId: input.graphId } : {}),
    journalAvailable: sameGraphJournal,
    traces,
    ideas: input.ideas ? structuredClone(input.ideas) : [],
    pendingNoteIds: input.pendingNoteIds ? [...input.pendingNoteIds] : [],
    ...(input.acknowledgedNoteIds ? { acknowledgedNoteIds: [...input.acknowledgedNoteIds] } : {}),
  };
}

/**
 * Append-only dated timeline updater for growing ideas; strictly idempotent by entry.id.
 */
export function growIdea(
  existing: GrowingIdea[],
  entry: IdeaEntry & { ideaId?: string },
): GrowingIdea[] {
  if (existing.some((item) => item.entries.some((e) => e.id === entry.id))) return existing;
  const { ideaId, ...record } = entry;
  if (ideaId) {
    if (!existing.some((item) => item.id === ideaId)) {
      throw new Error("找不到这个想法");
    }
    return existing.map((item) =>
      item.id === ideaId ? { ...item, entries: [...item.entries, record] } : item,
    );
  }
  return [...existing, { id: record.id, title: summarizeTrace(record.text), entries: [record] }];
}
