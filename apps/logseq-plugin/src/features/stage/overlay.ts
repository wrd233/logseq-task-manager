import type { CatalogSnapshot } from "@task-copilot/contracts";
import {
  StageEngine,
  TimeEngine,
  dateKeyFromMs,
  growIdea,
  mountSharedStageView,
  reflectToday,
  stageRenderSignature,
  type ActiveFocusSession,
  type GrowingIdea,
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
  openProject(project: StageProjectNode): Promise<void>;
  openInDsh?(target: StageWorkTarget): Promise<void>;
  openTargetInLogseq?(target: StageWorkTarget): Promise<void>;
  discussInDsh?(summary: string, snapshot: StageSnapshot): Promise<void>;
  openFocusWork?(session: ActiveFocusSession): Promise<void>;
  onSnapshot?(snapshot: StageSnapshot): void;
  promoteTodo(item: StageAdvancementItem, project: StageProjectNode | null): Promise<void>;
  openExternalUrl(url: string): Promise<void>;
  onOpenSurface?(): void;
  onCloseSurface?(): void;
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
  private localEngine = new StageEngine();
  private localTimeEngine = new TimeEngine();
  private localIdeas: GrowingIdea[] = [];
  private usingLocal = false;
  private pollTimer: number | null = null;
  private lastPollSignature = "";
  private lastAppliedVersion = -1;
  private inFlightDispatches = 0;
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

  private async fetchSnapshot(anchorWorkKey?: string | null): Promise<StageSnapshot> {
    if (this.port.remote) {
      try {
        const snap = anchorWorkKey
          ? await this.port.remote.stageAnchor(anchorWorkKey)
          : await this.port.remote.stageState();
        this.usingLocal = false;
        this.port.onSnapshot?.(snap);
        return snap;
      } catch {
        // Companion offline -> fail open cleanly to local catalog snapshot
      }
    }
    this.usingLocal = true;
    const now = Date.now();
    const catalog = await this.port.readLocalCatalog();
    const todayJournal = await this.port.readLocalTodayJournal?.().catch(() => null);
    if (anchorWorkKey) this.localEngine.anchorFromWorkKey(anchorWorkKey, "logseq", now);
    const timeSnap = this.localTimeEngine.buildSnapshot(now);
    const today = dateKeyFromMs(now);
    const reflection = reflectToday({
      date: today,
      ...(todayJournal?.graphId || catalog.graphId ? { graphId: todayJournal?.graphId ?? catalog.graphId } : {}),
      focus: timeSnap.recentFocusRecords,
      ...(todayJournal && todayJournal.date === today ? { journal: { graphId: todayJournal.graphId, blocks: todayJournal.blocks } } : {}),
      ideas: this.localIdeas,
    });
    const snap = this.localEngine.buildSnapshot([catalog], [], now, undefined, undefined, timeSnap, { reflection });
    this.port.onSnapshot?.(snap);
    return snap;
  }

  async dispatchAction(action: StageUserAction): Promise<StageSnapshot> {
    this.inFlightDispatches += 1;
    try {
      if (!this.usingLocal && this.port.remote) {
        try {
          const out = await this.port.remote.stageAction(action);
          if (out.warning) this.port.notify(out.warning, "warning");
          this.lastAppliedVersion = Math.max(this.lastAppliedVersion, out.snapshot.version);
          this.lastPollSignature = stageRenderSignature(out.snapshot);
          this.port.onSnapshot?.(out.snapshot);
          return out.snapshot;
        } catch {
          this.usingLocal = true;
        }
      }
      const now = Date.now();
      const catalog = await this.port.readLocalCatalog();
      if (action.type === "time") {
        this.localTimeEngine.applyAction(action.action, now);
        this.localEngine.touchVersion();
      } else if (action.type === "append-idea-note") {
        this.localIdeas = growIdea(this.localIdeas, {
          ...(action.ideaId ? { ideaId: action.ideaId } : {}),
          id: action.entryId,
          date: dateKeyFromMs(now),
          text: action.text.trim().slice(0, 600),
        });
        this.localEngine.touchVersion();
      } else if (action.type === "save-evening-note") {
        if (this.port.saveLocalEveningNote) {
          await this.port.saveLocalEveningNote(action);
        }
        this.localEngine.touchVersion();
      } else {
        this.localEngine.applyUserAction(action, { catalog: [catalog], inbox: [], now });
      }
      const timeSnap = this.localTimeEngine.buildSnapshot(now);
      const todayJournal = await this.port.readLocalTodayJournal?.().catch(() => null);
      const today = dateKeyFromMs(now);
      const reflection = reflectToday({
        date: today,
        ...(todayJournal?.graphId || catalog.graphId ? { graphId: todayJournal?.graphId ?? catalog.graphId } : {}),
        focus: timeSnap.recentFocusRecords,
        ...(todayJournal && todayJournal.date === today ? { journal: { graphId: todayJournal.graphId, blocks: todayJournal.blocks } } : {}),
        ideas: this.localIdeas,
      });
      const snap = this.localEngine.buildSnapshot([catalog], [], now, undefined, undefined, timeSnap, { reflection });
      this.lastAppliedVersion = Math.max(this.lastAppliedVersion, snap.version);
      this.lastPollSignature = stageRenderSignature(snap);
      this.port.onSnapshot?.(snap);
      return snap;
    } finally {
      this.inFlightDispatches = Math.max(0, this.inFlightDispatches - 1);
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
        openWorkLabel: "回到 Logseq 原文现场",
        openDshLabel: "在 DSH 打开",
        showStandaloneButton: true,
        showCloseButton: true,
        dispatch: (action) => this.dispatchAction(action),
        onOpenWork: async (project) => {
          this.close();
          await this.port.openProject(project);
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
                this.close();
                await this.port.openTargetInLogseq!(target);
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
          await this.port.promoteTodo(item, project);
          this.port.notify(`已写入 Logseq TODO：${item.title}`, "success");
        },
        onOpenStandalone: (url) => {
          void this.port.openExternalUrl(url);
        },
        onFocusStarted: async (session) => {
          this.close();
          if (this.port.openFocusWork) {
            await this.port.openFocusWork(session).catch(() => undefined);
          }
          this.port.notify(`已进入专注：${session.title}`, "success");
        },
        onRequestClose: () => this.close(),
      });
      window.addEventListener("keydown", this.onKeyDown, true);
    }

    const snap = await this.fetchSnapshot(anchorWorkKey);
    if (this.disposed || !this.backdrop) return;
    this.lastAppliedVersion = Math.max(this.lastAppliedVersion, snap.version);
    this.lastPollSignature = stageRenderSignature(snap);
    this.mounted?.update(snap);

    this.ensurePolling();
  }

  private ensurePolling(): void {
    if (this.pollTimer !== null || this.usingLocal || !this.port.remote || !this.backdrop) return;
    this.pollTimer = window.setInterval(() => {
      if (!this.backdrop || this.disposed || this.usingLocal || !this.port.remote || this.inFlightDispatches > 0) return;
      void this.port.remote
        .stageState()
        .then((latest) => {
          if (this.disposed || !this.backdrop || this.inFlightDispatches > 0) return;
          if (latest.version < this.lastAppliedVersion) return;
          const sig = stageRenderSignature(latest);
          if (sig === this.lastPollSignature) return;
          this.lastAppliedVersion = Math.max(this.lastAppliedVersion, latest.version);
          this.lastPollSignature = sig;
          this.mounted?.update(latest);
        })
        .catch(() => undefined);
    }, 2400);
  }

  close(): void {
    const wasOpen = this.backdrop !== null;
    if (this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.lastAppliedVersion = -1;
    this.lastPollSignature = "";
    this.inFlightDispatches = 0;
    window.removeEventListener("keydown", this.onKeyDown, true);
    this.mounted?.dispose();
    this.mounted = null;
    this.backdrop?.remove();
    this.backdrop = null;
    if (wasOpen) {
      this.port.onCloseSurface?.();
    }
    if (this.previousFocus && document.contains(this.previousFocus)) {
      this.previousFocus.focus({ preventScroll: true });
    }
    this.previousFocus = null;
  }

  dispose(): void {
    this.disposed = true;
    this.close();
  }
}
