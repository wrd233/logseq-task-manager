import { StageConnection } from "./connection.ts";
import { advancementTarget } from "./host-navigation.ts";
import type { CatalogSnapshot } from "@task-copilot/contracts";
import {
  mountSharedStageView,
  stageRenderSignature,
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
  backdrop-filter: blur(4px);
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
  private lastPollSignature = "";
  private generation = 0;
  private previousFocus: HTMLElement | null = null;
  private disposed = false;

  constructor(private readonly port: GlobalStageHostPort) {}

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
      this.sessions.set(graphId, session);
    }
    return session;
  }

  private show(snap: StageSnapshot, force = false): void {
    const signature = snap.connection?.status + ":" + stageRenderSignature(snap);
    if (!force && signature === this.lastPollSignature) return;
    this.mounted?.update(snap);
    this.lastPollSignature = signature;
    if (snap.connection?.status !== "offline") this.port.onSnapshot?.(snap);
  }

  private async refresh(session: StageConnection, anchor?: string | null, force = false): Promise<void> {
    const generation = this.generation;
    const snap = await session.read(anchor);
    if (generation !== this.generation || this.current !== session || !this.backdrop) return;
    this.show(snap, force);
  }

  async dispatchAction(action: StageUserAction): Promise<StageSnapshot> {
    const session = this.current ?? await this.session();
    try {
      // A capsule may outlive the overlay: re-probe instead of leaving it permanently offline.
      if (!this.current && session.snapshot?.connection?.status === "offline") await session.read();
      const next = await session.dispatch(action);
      if (this.disposed) return next;
      if (this.current === session) {
        this.lastPollSignature = next.connection?.status + ":" + stageRenderSignature(next);
      }
      if (next.connection?.status !== "offline") this.port.onSnapshot?.(next);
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
      this.mounted?.focusZoomOut();
    }
  };

  async open(anchorWorkKey?: string | null): Promise<void> {
    if (this.disposed) return;
    const opening = ++this.generation;
    const session = await this.session();
    if (this.disposed || opening !== this.generation) return;
    if (this.current && this.current !== session) this.close();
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
      document.body.appendChild(backdrop);
      this.backdrop = backdrop;

      this.mounted = mountSharedStageView(dialog, {
        source: "logseq",
        drafts: session.drafts,
        retryConnection: async () => {
          await this.refresh(session, null, true);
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
        dispatch: (action) => this.dispatchAction(action),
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
          if (this.current !== session || session.snapshot?.connection?.status !== "online") {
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
      window.addEventListener("keydown", this.onKeyDown, true);
    }

    try {
      await this.refresh(session, anchorWorkKey, true);
    } catch (error) {
      if (this.current === session) this.close();
      throw error;
    }
    if (!this.backdrop || !this.port.remote || this.pollTimer !== null) return;
    this.pollTimer = window.setInterval(() => {
      if (this.disposed || !this.current || this.current.busy) return;
      const active = this.current;
      void this.refresh(active).catch(() => {
        if (this.current === active) this.close();
      });
    }, 2400);
  }

  close(restoreFocus = true): void {
    this.generation++;
    this.current = null;
    const wasOpen = this.backdrop !== null;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.lastPollSignature = "";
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
    this.close();
    this.sessions.clear();
  }
}
