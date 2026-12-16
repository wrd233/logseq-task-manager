import { WorkspaceError } from "@task-copilot/contracts";
import {
  StageEngine, dateKeyFromMs, reflectToday, validDate,
  type StageSnapshot, type StageUserAction,
} from "@task-copilot/stage-runtime";
import type { GlobalStageHostPort } from "./overlay.ts";

const disconnected = () => new WorkspaceError("COMPANION_OFFLINE", "伴随服务未连接，未保存。输入还在，可复制或重新连接后再试。");
const changedGraph = () => new WorkspaceError("GRAPH_SCOPE_CHANGED", "图谱已切换，请回到原图谱核对。");

interface StateRead {
  foreground: boolean;
  result: Promise<StageSnapshot | null>;
}

/** One session per graph. No outbox: a lost response is never a reason to resend a write. */
export class StageConnection {
  readonly drafts = new Map<string, string>();
  snapshot: StageSnapshot | undefined;
  private confirmedAt: number | undefined;
  private reconnectViewportAt: number | undefined;
  private queue = Promise.resolve();
  private pending = 0;
  private graphEpoch = 0;
  private flight: StateRead | undefined;
  private graphState: "ready" | "switched" | "mismatch" = "ready";

  constructor(private readonly port: GlobalStageHostPort, readonly graphId: string | null) {}

  get busy(): boolean { return this.pending > 0 || !!this.flight; }
  get lastSyncedAt(): number | undefined { return this.confirmedAt; }

  dismissRead(): void { this.flight = undefined; }

  invalidateGraph(): void {
    this.graphEpoch++;
    if (this.graphState !== "mismatch") this.graphState = "switched";
    this.dismissRead();
  }

  // Reads wait for prior writes, never vice versa. An anchor also changes the
  // server viewport, so it goes through the same ordered lane as a user edit.
  private run<T>(operation: (epoch: number) => Promise<T>): Promise<T> {
    this.dismissRead();
    this.pending++;
    const epoch = this.graphEpoch;
    const result = this.queue.then(() => operation(epoch)).finally(() => { this.pending--; });
    this.queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async verifyGraph(epoch = this.graphEpoch): Promise<void> {
    if (this.port.readGraphId && (!this.graphId || await this.port.readGraphId() !== this.graphId)) throw changedGraph();
    if (epoch !== this.graphEpoch) throw changedGraph();
  }

  private confirm(snap: StageSnapshot, explicitNavigation = false): StageSnapshot {
    if (!snap?.viewport || !Array.isArray(snap.areas) || !Array.isArray(snap.inbox) ||
        !Number.isFinite(snap.version) || snap.connection?.status === "offline") throw new Error("缺少最新安排");
    // The active-graph report can still be in transit. The catalog is global,
    // but the reflection is graph-bound; never pin A's Journal to B's cache.
    const activeGraph = snap.reflection?.graphId;
    if (this.graphId && activeGraph && activeGraph !== this.graphId) this.graphState = "mismatch";
    if (this.graphState === "mismatch" && activeGraph !== this.graphId) throw Error("伴随服务尚未切换至此图谱");
    this.graphState = "ready";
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

  private async offlineSnapshot(epoch: number): Promise<StageSnapshot> {
    const now = Date.now();
    const date = dateKeyFromMs(now);
    let current = this.snapshot;
    const previous = current?.reflection;
    // Only the native Journal can advance on its own. The date on the last
    // confirmed plan stays put, and an open sheet retains its original owner.
    if (!current || previous?.date !== date) {
      const source = await this.port.readLocalTodayJournal?.().catch(() => null);
      await this.verifyGraph(epoch);
      const journal = source && source.date === date && (!this.graphId || source.graphId === this.graphId)
        ? { graphId: source.graphId, blocks: source.blocks } : undefined;
      const graphId = this.graphId ?? journal?.graphId;
      const reflection = reflectToday({
        date, ...(graphId ? { graphId } : {}), ...(journal ? { journal } : {}),
        ...(previous && graphId && previous.graphId === graphId
          ? { ideas: previous.ideas, pendingNoteIds: previous.pendingNoteIds } : {}),
      });
      if (current) {
        current = { ...current, reflection };
      } else {
        // No plan, inbox or hours are known.
        const shell = new StageEngine().buildSnapshot([], [], now, undefined, undefined, undefined, { reflection });
        current = { ...shell, needsColdStart: false, viewport: { ...shell.viewport, activeTab: "today" } };
      }
    }
    if (current?.connection?.status === "offline") return current;
    return {
      ...current,
      connection: { status: "offline", ...(this.confirmedAt !== undefined ? { lastSyncedAt: this.confirmedAt } : {}) },
    };
  }

  private async offline(epoch: number): Promise<StageSnapshot> {
    const next = await this.offlineSnapshot(epoch);
    if (epoch !== this.graphEpoch) throw changedGraph();
    this.snapshot = next;
    return next;
  }

  private async load(epoch: number, anchor: string | null, flight?: StateRead): Promise<StageSnapshot | null> {
    const superseded = () => flight && this.flight !== flight;
    await this.verifyGraph(epoch);
    if (superseded()) return null;
    if (this.port.remote) {
      try {
        const next = anchor ? await this.port.remote.stageAnchor(anchor) : await this.port.remote.stageState();
        await this.verifyGraph(epoch);
        return superseded() ? null : this.confirm(next, Boolean(anchor));
      } catch (error) {
        if (error instanceof WorkspaceError && error.code === "GRAPH_SCOPE_CHANGED") throw error;
        await this.verifyGraph(epoch);
        if (superseded()) return null;
      }
    }
    // A hidden capsule probe must not fetch the user's Journal or invent a
    // cold plan. If the surface joined this read, its ordinary fallback wins.
    if (flight && !flight.foreground) return null;
    const next = await this.offlineSnapshot(epoch);
    if (epoch !== this.graphEpoch) throw changedGraph();
    if (superseded()) return null;
    this.snapshot = next;
    return next;
  }

  read(anchorWorkKey?: string | null, foreground = true): Promise<StageSnapshot | null> {
    if (anchorWorkKey) return this.run(async epoch => {
      if (this.graphState !== "ready") {
        const checked = await this.load(epoch, null);
        if (checked?.connection?.status !== "online") return checked;
      }
      return this.load(epoch, anchorWorkKey);
    });
    if (this.flight) {
      if (foreground) this.flight.foreground = true;
      return this.flight.result;
    }
    const epoch = this.graphEpoch;
    const request: StateRead = {
      foreground,
      result: this.queue.then(() => this.load(epoch, null, request)).finally(() => {
        if (this.flight === request) this.dismissRead();
      }),
    };
    this.flight = request;
    return request.result;
  }

  dispatch(action: StageUserAction): Promise<StageSnapshot> {
    return this.run(async epoch => {
      await this.verifyGraph(epoch);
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
        await this.verifyGraph(epoch);
        // The host resolved only after rereading this exact native block. Return
        // proof to this caller, never record it as a new Companion snapshot.
        const current = this.snapshot ?? await this.offline(epoch);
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
        if (this.graphState !== "ready") throw changedGraph();
        try {
          const result = await this.port.remote.stageAction(action);
          await this.verifyGraph(epoch);
          const confirmed = this.confirm(result.snapshot, action.type === "set-viewport");
          if (result.warning) this.port.notify(result.warning, "warning");
          return confirmed;
        } catch (error) {
          const code = error instanceof WorkspaceError ? error.code : error instanceof Error ? error.message : "";
          if (["GRAPH_SCOPE_CHANGED", "TIME_WRITE_FAILED", "TIME_ACTION_REJECTED", "INVALID_INPUT", "CALENDAR_WRITE_FAILED"].includes(code)) {
            throw error;
          }
          await this.verifyGraph(epoch);
          await this.offline(epoch);
          if (action.type !== "set-viewport" && !["PLUGIN_DESCRIPTOR_REQUIRED", "COMPANION_OFFLINE"].includes(code)) {
            throw new WorkspaceError("SAVE_UNCONFIRMED", "伴随服务中断，未能确认是否保存。请重连核对后再试，避免重复。");
          }
        }
      }

      if (action.type !== "set-viewport") throw disconnected();
      // The user can still browse a stale plan without treating navigation as a saved edit.
      const current = await this.offline(epoch);
      this.snapshot = { ...current, viewport: { ...current.viewport, ...action.viewport, updatedAt: Date.now() } };
      return this.snapshot;
    });
  }
}
