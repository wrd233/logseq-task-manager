import { WorkspaceError } from "@task-copilot/contracts";
import {
  StageEngine, dateKeyFromMs, reflectToday, validDate,
  type StageSnapshot, type StageUserAction,
} from "@task-copilot/stage-runtime";
import type { GlobalStageHostPort } from "./overlay.ts";

const disconnected = () => new WorkspaceError("COMPANION_OFFLINE", "伴随服务未连接，未保存。输入还在，可复制或重新连接后再试。");
const changedGraph = () => new WorkspaceError("GRAPH_SCOPE_CHANGED", "图谱已切换，请回到原图谱核对。");

/** One session per graph. No outbox: a lost response is never a reason to resend a write. */
export class StageConnection {
  readonly drafts = new Map<string, string>();
  snapshot: StageSnapshot | undefined;
  private confirmedAt: number | undefined;
  private reconnectViewportAt: number | undefined;
  private queue = Promise.resolve();
  private pending = 0;

  constructor(private readonly port: GlobalStageHostPort, readonly graphId: string | null) {}

  get busy(): boolean { return this.pending > 0; }

  private run<T>(operation: () => Promise<T>): Promise<T> {
    this.pending++;
    const result = this.queue.then(operation).finally(() => { this.pending--; });
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async verifyGraph(): Promise<void> {
    if (this.port.readGraphId && (!this.graphId || await this.port.readGraphId() !== this.graphId)) throw changedGraph();
  }

  private async confirm(snap: StageSnapshot, explicitNavigation = false): Promise<StageSnapshot> {
    await this.verifyGraph();
    if (!snap?.viewport || !Array.isArray(snap.areas) || !Array.isArray(snap.inbox) ||
        !Number.isFinite(snap.version) || snap.connection?.status === "offline") throw new Error("缺少最新安排");
    // Restart resets Companion's in-memory viewport. Preserve the user's paper, not the
    // server default, until a genuine navigation by this host or an external viewer.
    const old = this.snapshot;
    if (!explicitNavigation && old && (old.connection?.status === "offline" || snap.version < old.version)) {
      this.reconnectViewportAt = snap.viewport.updatedAt;
    }
    if (explicitNavigation || this.reconnectViewportAt !== snap.viewport.updatedAt) {
      this.reconnectViewportAt = undefined;
    }
    const viewport = old && this.reconnectViewportAt !== undefined ? old.viewport : snap.viewport;
    this.confirmedAt = Date.now();
    this.snapshot = { ...snap, viewport, connection: { status: "online" } };
    return this.snapshot;
  }

  private async offline(): Promise<StageSnapshot> {
    const now = Date.now();
    const date = dateKeyFromMs(now);
    const previous = this.snapshot?.reflection;
    // Only the native Journal can advance on its own. The date on the last
    // confirmed plan stays put, and an open sheet retains its original owner.
    if (!this.snapshot || previous?.date !== date) {
      const source = await this.port.readLocalTodayJournal?.().catch(() => null);
      await this.verifyGraph();
      const journal = source && source.date === date && (!this.graphId || source.graphId === this.graphId)
        ? { graphId: source.graphId, blocks: source.blocks } : undefined;
      const graphId = this.graphId ?? journal?.graphId;
      const reflection = reflectToday({
        date, ...(graphId ? { graphId } : {}), ...(journal ? { journal } : {}),
        ...(previous && graphId && previous.graphId === graphId
          ? { ideas: previous.ideas, pendingNoteIds: previous.pendingNoteIds } : {}),
      });
      if (this.snapshot) {
        this.snapshot = { ...this.snapshot, reflection };
      } else {
        // No plan, inbox or hours are known.
        const shell = new StageEngine().buildSnapshot([], [], now, undefined, undefined, undefined, { reflection });
        this.snapshot = { ...shell, needsColdStart: false, viewport: { ...shell.viewport, activeTab: "today" } };
      }
    }
    if (this.snapshot?.connection?.status === "offline") return this.snapshot;
    this.snapshot = {
      ...this.snapshot,
      connection: { status: "offline", ...(this.confirmedAt !== undefined ? { lastSyncedAt: this.confirmedAt } : {}) },
    };
    return this.snapshot;
  }

  read(anchorWorkKey?: string | null): Promise<StageSnapshot> {
    return this.run(async () => {
      await this.verifyGraph();
      if (!this.port.remote) return this.offline();
      try {
        const next = anchorWorkKey ? await this.port.remote.stageAnchor(anchorWorkKey) : await this.port.remote.stageState();
        return await this.confirm(next, Boolean(anchorWorkKey));
      } catch (error) {
        if (error instanceof WorkspaceError && error.code === "GRAPH_SCOPE_CHANGED") throw error;
        return this.offline();
      }
    });
  }

  dispatch(action: StageUserAction): Promise<StageSnapshot> {
    return this.run(async () => {
      await this.verifyGraph();
      if (action.type === "save-evening-note" && this.port.saveLocalEveningNote) {
        const { requestId, date, text } = action;
        const visibleGraph = this.snapshot?.reflection?.graphId;
        const graphId = action.graphId ?? this.graphId ?? visibleGraph;
        if (!graphId || (this.graphId && this.graphId !== graphId) || (visibleGraph && visibleGraph !== graphId)) {
          throw changedGraph();
        }
        if (!requestId || !validDate(date) || !text.trim() || text.length > 32_000) {
          throw new WorkspaceError("INVALID_INPUT", "请检查日期和手记内容，未写入日记。");
        }
        await this.port.saveLocalEveningNote({ requestId, date, text, graphId });
        await this.verifyGraph();
        // The host resolved only after rereading this exact native block. Return
        // proof to this caller, never record it as a new Companion snapshot.
        const current = this.snapshot ?? await this.offline();
        const reflection = current.reflection ?? reflectToday({ date, graphId });
        return {
          ...current,
          reflection: {
            ...reflection, graphId,
            acknowledgedNoteIds: [...new Set([...(reflection.acknowledgedNoteIds ?? []), requestId])],
          },
        };
      }
      if (action.type === "time" && "requestId" in action.action && this.graphId &&
          this.snapshot?.reflection?.graphId && this.snapshot.reflection.graphId !== this.graphId) {
        throw changedGraph();
      }
      if (this.port.remote && this.snapshot?.connection?.status !== "offline") {
        try {
          const result = await this.port.remote.stageAction(action);
          const confirmed = await this.confirm(result.snapshot, action.type === "set-viewport");
          if (result.warning) this.port.notify(result.warning, "warning");
          return confirmed;
        } catch (error) {
          const code = error instanceof WorkspaceError ? error.code : error instanceof Error ? error.message : "";
          if (["GRAPH_SCOPE_CHANGED", "TIME_WRITE_FAILED", "TIME_ACTION_REJECTED", "INVALID_INPUT", "CALENDAR_WRITE_FAILED"].includes(code)) {
            throw error;
          }
          await this.offline();
          if (action.type !== "set-viewport" && !["PLUGIN_DESCRIPTOR_REQUIRED", "COMPANION_OFFLINE"].includes(code)) {
            throw new WorkspaceError("SAVE_UNCONFIRMED", "伴随服务中断，未能确认是否保存。请重连核对后再试，避免重复。");
          }
        }
      }

      if (action.type !== "set-viewport") throw disconnected();
      // The user can still browse a stale plan without treating navigation as a saved edit.
      const current = await this.offline();
      this.snapshot = { ...current, viewport: { ...current.viewport, ...action.viewport, updatedAt: Date.now() } };
      return this.snapshot;
    });
  }
}
