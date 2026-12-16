import { StageConnection } from "./connection.ts";
import { advancementTarget } from "./host-navigation.ts";
import { WorkspaceError, type CatalogSnapshot } from "@task-copilot/contracts";
import {
  mountSharedStageView,
  type ActiveFocusSession,
  type JournalTraceSource,
  type MountedStageView,
  type StageAdvancementItem,
  type StageProjectNode,
  type StageSnapshot,
  type StageUserAction,
  type StageWorkTarget,
} from "@task-copilot/stage-runtime";

export interface GlobalStageRemotePort {
  stageState(): Promise<StageSnapshot>;
  stageAction(action: StageUserAction): Promise<{ snapshot: StageSnapshot; archivedInboxIds: string[]; warning?: string }>;
  stageAnchor(workKey: string): Promise<StageSnapshot>;
}

export interface GlobalStageHostPort {
  remote?: GlobalStageRemotePort | null;
  readLocalCatalog(): Promise<CatalogSnapshot>;
  readGraphId?(): Promise<string | null> | string | null;
  onGraphChange?(invalidate: () => void): () => void;
  openJournal?(): boolean | Promise<boolean>;
  readProjectFreeNotes?(input: { graphId: string; date: string }): Promise<readonly {
    blockUuid: string; text: string; at: number; title?: string;
  }[]>;
  openProject(project: StageProjectNode): Promise<void>;
  openInDsh?(target: StageWorkTarget): Promise<void>;
  openTargetInLogseq?(target: StageWorkTarget): Promise<boolean | void>;
  discussInDsh?(summary: string, snapshot: StageSnapshot): Promise<void>;
  openFocusWork?(session: ActiveFocusSession): Promise<boolean | void>;
  onSnapshot?(snapshot: StageSnapshot): void;
  promoteTodo(item: StageAdvancementItem, project: StageProjectNode | null, target: StageWorkTarget): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  onOpenSurface?(): void;
  onCloseSurface?(restoreFocus: boolean): void;
  readLocalTodayJournal?(): Promise<{ graphId: string; date: string; blocks: JournalTraceSource[] } | null>;
  saveLocalEveningNote?(input: { requestId: string; date: string; graphId?: string; text: string }): Promise<void>;
  notify(message: string, status?: "success" | "warning"): void;
}

// The transport returns immutable JSON values. Compare all fields, including
// same-version time, inbox, undo and navigation changes. The two observation
// stamps are the shared renderer’s only exclusions. No large JSON string or
// lossy digest on an unchanged poll, and no dependence on property order.
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!sameValue(a[i], b[i])) return false;
    return true;
  }
  if (Array.isArray(b)) return false;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  for (const key in left) {
    if (key === "generatedAt" || key === "checkedAt" || !Object.hasOwn(left, key)) continue;
    if (!sameValue(left[key], right[key])) return false;
  }
  for (const key in right) {
    if (key === "generatedAt" || key === "checkedAt" || !Object.hasOwn(right, key)) continue;
    if (!Object.hasOwn(left, key) && right[key] !== undefined) return false;
  }
  return true;
}

function localStamp(ms: number): string {
  const date = new Date(ms);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${two(date.getHours())}:${two(date.getMinutes())}`;
}

const OVERLAY_CSS = `
.tcs-lsq-backdrop {
  position: fixed;
  inset: 0;
  z-index: 1200;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(15, 20, 28, 0.34);
}
.tcs-lsq-backdrop > [data-tcs-refreshing] {
  position: absolute;
  top: 2px;
  line-height: 20px;
  padding: 0 10px;
  border-radius: 8px;
  pointer-events: none;
  color: #f4f1e9;
  background: #25272b;
  font-size: 12px;
}
.tcs-lsq-dialog {
  width: min(1160px, calc(100vw - 48px));
  height: min(740px, calc(100vh - 48px));
  border-radius: 14px;
  overflow: hidden;
  border: 1px solid rgba(128, 128, 128, 0.22);
  box-shadow: 0 24px 60px -16px rgba(15, 20, 28, 0.42);
  background: transparent;
  display: flex;
  flex-direction: column;
}
`;

export class GlobalStageOverlay {
  private backdrop: HTMLDivElement | null = null;
  private mounted: MountedStageView | null = null;
  private readonly sessions = new Map<string | null, StageConnection>();
  private current: StageConnection | null = null;
  private pollTimer: number | null = null;
  private lastShown: StageSnapshot | null = null;
  private refreshing: HTMLElement | null = null;
  private readonly stopWatching: (() => void) | undefined;
  private generation = 0;
  private graphEpoch = 0;
  private needsCapsuleSync = true;
  private previousFocus: HTMLElement | null = null;
  private disposed = false;

  constructor(private readonly port: GlobalStageHostPort) {
    this.stopWatching = port.onGraphChange?.(() => {
      // Also fence an A → B → A round trip while a Promise is suspended.
      this.graphEpoch++;
      this.needsCapsuleSync = true;
      for (const session of this.sessions.values()) session.invalidateGraph();
      this.close(false);
    });
  }

  get isOpen(): boolean {
    return this.backdrop !== null;
  }

  private ensureStyle(): void {
    if (typeof document === "undefined" || document.getElementById("tcs-lsq-overlay-style")) return;
    const style = document.createElement("style");
    style.id = "tcs-lsq-overlay-style";
    style.textContent = OVERLAY_CSS;
    document.head.appendChild(style);
  }

  private async session(): Promise<StageConnection> {
    const graphId = await this.port.readGraphId?.() ?? null;
    let session = this.sessions.get(graphId);
    if (!session) {
      session = new StageConnection(this.port, graphId);
      if (this.graphEpoch) session.invalidateGraph();
      this.sessions.set(graphId, session);
    }
    return session;
  }

  /** Reuse the capsule's existing startup probe as an in-memory prewarm.
   * While the desk is up its own poll already forwards fresh snapshots. */
  async fetchForCapsule(): Promise<StageSnapshot | null> {
    if (this.disposed || this.current || !this.port.remote) return null;
    const generation = this.generation;
    const session = await this.session();
    if (generation !== this.generation || this.disposed) return null;
    const snap = await session.read(null, false);
    if (generation !== this.generation || snap?.connection?.status !== "online") return null;
    this.needsCapsuleSync = false;
    return snap;
  }

  private finishRefresh(): void {
    if (!this.refreshing) return;
    this.refreshing.remove();
    this.refreshing = null;
  }

  private show(snap: StageSnapshot): void {
    this.finishRefresh();
    if (!sameValue(this.lastShown, snap)) {
      this.mounted?.update(snap);
      this.lastShown = snap;
    } else if (!this.needsCapsuleSync) return;
    this.publish(snap);
  }

  private publish(snap: StageSnapshot): void {
    // After a graph switch the capsule is empty, even on an unchanged paper.
    if (snap.connection?.status === "offline") return;
    this.needsCapsuleSync = false;
    this.port.onSnapshot?.(snap);
  }

  private async refresh(session: StageConnection, anchor?: string | null): Promise<void> {
    const generation = this.generation;
    const snap = await session.read(anchor);
    if (!snap || session.snapshot !== snap || generation !== this.generation || this.current !== session || !this.backdrop) return;
    this.show(snap);
  }

  async dispatchAction(action: StageUserAction): Promise<StageSnapshot> {
    return this.dispatch(action);
  }

  private async dispatch(action: StageUserAction, fromView?: StageConnection): Promise<StageSnapshot> {
    if (this.disposed || (fromView && fromView !== this.current)) throw Error("工作台已关闭");
    if (fromView && !this.lastShown) throw Error("正在读取安排，请稍后再试");
    // A capsule command can begin before we even know its graph. A later
    // graph lookup (including A → B → A) cannot grant it a fresh lease.
    const epoch = this.graphEpoch;
    const check = () => {
      if (this.disposed) throw Error("工作台已关闭");
      if (this.graphEpoch !== epoch) throw new WorkspaceError("GRAPH_SCOPE_CHANGED", "图谱已切换，请回到原图谱核对。");
    };
    const session = this.current ?? await this.session();
    check();
    const owner = this.mounted;
    try {
      // A capsule may outlive the overlay: re-probe instead of leaving it permanently offline.
      if (!this.current && session.snapshot?.connection?.status === "offline") await session.read();
      check();
      const next = await session.dispatch(action);
      check();
      if (next !== session.snapshot) return next;
      if (this.current === session) {
        if (!fromView || owner !== this.mounted) {
          this.show(next);
          return next;
        }
        // The shared renderer consumes this receipt itself. Do not paint twice.
        this.finishRefresh();
        this.lastShown = next;
      }
      this.publish(next);
      return next;
    } catch (error) {
      if (this.current === session && session.snapshot?.connection?.status === "offline") this.show(session.snapshot);
      throw error;
    }
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && !event.isComposing && this.backdrop) {
      event.preventDefault();
      event.stopPropagation();
      if (this.lastShown) this.mounted?.focusZoomOut();
      else this.close();
    }
  };

  async open(anchorWorkKey?: string | null): Promise<void> {
    if (this.disposed) return;
    const opening = ++this.generation;
    const session = await this.session();
    if (this.disposed || opening !== this.generation) return;
    if (this.current && this.current !== session) this.close();
    const generation = this.generation;
    this.current = session;
    this.ensureStyle();
    if (!this.backdrop) {
      this.port.onOpenSurface?.();
      this.previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const backdrop = document.createElement("div");
      backdrop.className = "tcs-lsq-backdrop";
      backdrop.setAttribute("role", "dialog");
      backdrop.setAttribute("aria-label", "全局态势与共视活画布");
      backdrop.addEventListener("click", (event) => {
        if (event.target === backdrop) this.close();
      });

      const dialog = document.createElement("div");
      dialog.className = "tcs-lsq-dialog";
      backdrop.appendChild(dialog);
      this.backdrop = backdrop;

      this.mounted = mountSharedStageView(dialog, {
        source: "logseq",
        drafts: session.drafts,
        retryConnection: async () => {
          await this.refresh(session);
          if (session.snapshot?.connection?.status === "offline") throw new Error("仍未连接");
        },
        ...(this.port.readProjectFreeNotes ? { readProjectFreeNotes: this.port.readProjectFreeNotes } : {}),
        ...(this.port.openJournal ? { onOpenJournal: async () => {
          this.close(false);
          const opened = await Promise.resolve().then(() => this.port.openJournal!()).catch(() => false);
          if (!opened) this.port.notify("没能确认今日日记已打开", "warning");
          return opened;
        } } : {}),
        openWorkLabel: "回到 Logseq 原文现场",
        openDshLabel: "在 DSH 打开",
        showStandaloneButton: true,
        showCloseButton: true,
        dispatch: (action) => this.backdrop === backdrop
          ? this.dispatch(action, session) : Promise.reject(Error("工作台已关闭")),
        onOpenWork: async (project) => {
          this.close(false);
          try { await this.port.openProject(project); }
          catch { this.port.notify("没能确认原文位置，请先核对项目页", "warning"); }
        },
        ...(this.port.openInDsh
          ? {
              onOpenInDsh: async (target) => {
                await this.port.openInDsh!(target);
              },
            }
          : {}),
        ...(this.port.openTargetInLogseq
          ? {
              onOpenTargetInLogseq: async (target) => {
                // Give up the fullscreen iframe before asking the native editor for focus.
                // Hiding it after editBlock can blur the newly focused textarea on Desktop.
                this.close(false);
                try {
                  const reached = await this.port.openTargetInLogseq!(target);
                  if (reached !== false) return;
                } catch { /* Report in the native host, not in the dismissed overlay. */ }
                if (!this.disposed) this.port.notify("没能确认原文位置，请先核对项目页", "warning");
              },
            }
          : {}),
        ...(this.port.discussInDsh
          ? {
              onDiscussInDsh: async (summary, snap) => {
                await this.port.discussInDsh!(summary, snap);
              },
            }
          : {}),
        onPromoteTodo: async (item, project) => {
          await session.verifyGraph();
          if (this.current !== session || this.refreshing || session.snapshot?.connection?.status !== "online") {
            throw Error("请先重新连接，尚未写入 TODO");
          }
          const area = session.snapshot.areas.find(row => row.id === item.areaId);
          const source = advancementTarget(item, project, area);
          await this.port.promoteTodo(item, project, source);
          this.port.notify(`已写入 Logseq TODO：${item.title}`, "success");
        },
        onOpenStandalone: (url) => {
          void this.port.openExternalUrl(url);
        },
        onFocusStarted: async (session) => {
          if (this.backdrop !== backdrop) return;
          this.close(false);
          if (!session.workRef && !session.projectWorkKey && !session.lastBlockUuid) {
            this.port.notify(`已开始计时：${session.title}`, "success");
            return;
          }
          const reached = await this.port.openFocusWork?.(session).catch(() => false);
          if (reached === false || !this.port.openFocusWork) {
            this.port.notify("已开始计时，未能定位原文。", "warning");
          } else {
            this.port.notify(`已进入专注：${session.title}`, "success");
          }
        },
        onRequestClose: () => this.close(),
      });
      // Show the last *confirmed* paper for this graph before starting IPC.
      // Never pass a provisional value to the capsule as a new receipt.
      this.refreshing = document.createElement("div");
      this.refreshing.setAttribute("role", "status");
      this.refreshing.dataset.tcsRefreshing = "";
      const stamp = session.lastSyncedAt;
      this.refreshing.textContent = stamp !== undefined
        ? `上次同步于 ${localStamp(stamp)}，正在核对安排…`
        : "正在读取安排…";
      backdrop.appendChild(this.refreshing);
      if (session.snapshot) {
        this.mounted.update(session.snapshot);
        this.lastShown = session.snapshot;
      }
      // Commit the whole surface at once, avoiding an empty mounted pass.
      document.body.appendChild(backdrop);
      window.addEventListener("keydown", this.onKeyDown, true);
    }

    this.startPolling();
    try {
      await this.refresh(session, anchorWorkKey);
    } catch (error) {
      if (generation === this.generation && this.current === session) this.close();
      throw error;
    }
  }

  private startPolling(): void {
    if (!this.port.remote || this.pollTimer !== null) return;
    this.pollTimer = window.setInterval(() => {
      if (this.disposed || !this.current || this.current.busy || document.hidden) return;
      const active = this.current;
      const polling = this.generation;
      void this.refresh(active).catch(() => {
        if (this.generation === polling && this.current === active) this.close();
      });
    }, 2400);
  }

  close(restoreFocus = true): void {
    this.generation++;
    this.current?.dismissRead();
    this.current = null;
    const wasOpen = this.backdrop !== null;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.lastShown = null;
    this.finishRefresh();
    window.removeEventListener("keydown", this.onKeyDown, true);
    this.mounted?.dispose();
    this.mounted = null;
    this.backdrop?.remove();
    this.backdrop = null;
    if (wasOpen) {
      this.port.onCloseSurface?.(restoreFocus);
    }
    if (restoreFocus && this.previousFocus && document.contains(this.previousFocus)) {
      this.previousFocus.focus({ preventScroll: true });
    }
    this.previousFocus = null;
  }

  dispose(): void {
    this.disposed = true;
    this.stopWatching?.();
    for (const session of this.sessions.values()) session.invalidateGraph();
    this.close();
    this.sessions.clear();
  }
}
