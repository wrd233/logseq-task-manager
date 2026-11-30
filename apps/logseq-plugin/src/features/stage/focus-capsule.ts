import {
  slotShortLabel,
  type ActiveFocusSession,
  type StageSnapshot,
  type StageUserAction,
  type TimeUserAction,
} from "@task-copilot/stage-runtime";
import { hostDocument } from "../../host/panel-host.ts";
import type { FocusAnchor } from "./focus-anchor.ts";

export interface QuietFocusCapsulePort {
  fetchSnapshot(): Promise<StageSnapshot | null>;
  dispatch(action: StageUserAction): Promise<StageSnapshot | null>;
  onOpenStage(): void;
  onNavigateWork(session: ActiveFocusSession): Promise<boolean | void>;
  onEnterFocusMode?(session: ActiveFocusSession): void | Promise<void>;
  onZenModeChange?(enabled: boolean, session: ActiveFocusSession | null): void | Promise<void>;
  onExitFocusMode?(previousSession: ActiveFocusSession | null): void | Promise<void>;
  onCaptureAnchor?(): FocusAnchor | null | Promise<FocusAnchor | null>;
  onReturnToAnchor?(anchor: FocusAnchor | null, session: ActiveFocusSession | null): void | Promise<void>;
  onSaveStop?(session: ActiveFocusSession, stopNote: string, anchor: FocusAnchor | null): void | Promise<void>;
  onReadAnchorDraft?(uuid: string, session: ActiveFocusSession | null): Promise<string | undefined>;
  isComposing?(): boolean;
  isParagraphFocusEnabled?(): boolean;
  onToggleParagraphFocus?(): boolean;
  onShowChrome?(): void;
  onRunningStateChange?(running: boolean, session: ActiveFocusSession | null): void;
  notify(message: string, status?: "success" | "warning"): void;
  pollIntervalMs?: number;
}

const CAPSULE_CSS = `
body.tc-focus-zen::before {
  content: "";
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 2px;
  background: var(--ls-link-text-color, #316292);
  opacity: 0.55;
  z-index: 9998;
  pointer-events: none;
  transition: opacity 600ms ease;
}
body.tc-focus-zen.tc-in-flow::before {
  opacity: 0.12;
}
body.tc-focus-zen .cp__header .l,
body.tc-focus-zen .cp__header .r {
  opacity: 0.18;
  transition: opacity 220ms ease;
}
body.tc-focus-zen .cp__header:hover .l,
body.tc-focus-zen .cp__header:hover .r,
body.tc-focus-zen .cp__header:focus-within .l,
body.tc-focus-zen .cp__header:focus-within .r {
  opacity: 1;
}
body.tc-focus-zen .cp__sidebar-help-btn {
  opacity: 0.14;
  transition: opacity 220ms ease;
}
body.tc-focus-zen .cp__sidebar-help-btn:hover {
  opacity: 0.9;
}

/* Frameless centered ribbon: left/right + margin-inline auto (NEVER transform: translateX)
   so fixed bottom-right 10-Second Slip anchors cleanly to the viewport. */
.tcs-lsq-focus-bar {
  position: fixed;
  z-index: 9999;
  top: 8px;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: fit-content;
  max-width: calc(100vw - 260px);
  height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  border: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: var(--ls-primary-background-color, #faf9f5);
  color: var(--ls-secondary-text-color, #626872);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
  font-size: 12.5px;
  line-height: 1.4;
  white-space: nowrap;
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
  pointer-events: auto;
  user-select: none;
  transition: opacity 600ms ease;
}
.tcs-lsq-focus-bar *,
.tcs-lsq-focus-bar button,
.tcs-lsq-focus-bar input {
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
  pointer-events: auto;
}
.tcs-lsq-focus-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  flex-shrink: 0;
  margin-inline-end: 4px;
  background: var(--ls-link-text-color, #316292);
  opacity: 0.85;
}
.tcs-lsq-focus-dot.is-paused {
  background: var(--ls-secondary-text-color, #8a919c);
  opacity: 0.65;
}
.tcs-lsq-focus-state {
  font-size: 12px;
  color: var(--ls-secondary-text-color, #626872);
  margin-inline-end: 2px;
  max-width: min(26vw, 220px);
  overflow: hidden;
  text-overflow: ellipsis;
}
.tcs-lsq-focus-bar button {
  border: 0;
  background: transparent;
  padding: 4px 7px;
  border-radius: 5px;
  color: inherit;
  font: inherit;
  cursor: pointer;
  white-space: nowrap;
  transition: color 140ms ease, background-color 140ms ease, opacity 140ms ease;
}
.tcs-lsq-focus-bar button:hover,
.tcs-lsq-focus-bar button:focus-visible {
  color: var(--ls-primary-text-color, #1e2124);
  background: color-mix(in srgb, var(--ls-primary-text-color, #1e2124) 6%, transparent);
  outline: none;
}
.tcs-lsq-focus-bar button[aria-pressed="true"] {
  color: var(--ls-link-text-color, #316292);
  font-weight: 500;
}
.tcs-lsq-focus-bar button[data-fc-last-stop] {
  max-width: min(24vw, 210px);
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--ls-primary-text-color, #1e2124);
}

/* 10-Second Slip: docked cleanly at bottom-right, never covering page title */
.tcs-lsq-focus-slip {
  position: fixed;
  right: 28px;
  bottom: 68px;
  left: auto;
  top: auto;
  z-index: 10004;
  width: min(410px, calc(100vw - 32px));
  padding: 16px 18px;
  border: 1px solid var(--ls-border-color, #dad6cb);
  border-radius: 10px;
  box-shadow: 0 18px 42px -16px rgba(15, 20, 28, 0.28);
  background: var(--ls-primary-background-color, #faf9f5);
  color: var(--ls-primary-text-color, #1e2124);
  font-size: 13px;
  line-height: 1.65;
  white-space: normal;
  overflow-wrap: anywhere;
  -webkit-app-region: no-drag !important;
  animation: tcs-slip-in 160ms ease-out;
}
@keyframes tcs-slip-in {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
}
.tcs-lsq-slip-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 12px;
}
.tcs-lsq-slip-title {
  font-size: 13.5px;
  font-weight: 500;
  color: var(--ls-primary-text-color, #1e2124);
}
.tcs-lsq-slip-meta {
  font-size: 12px;
  color: var(--ls-secondary-text-color, #626872);
  opacity: 0.85;
}
.tcs-lsq-focus-slip p {
  margin: 0 0 12px;
  font-size: 12.5px;
  color: var(--ls-secondary-text-color, #626872);
}
.tcs-lsq-focus-slip ul {
  margin: 0 0 14px;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.tcs-lsq-focus-slip li {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding: 2px 0 2px 11px;
  border-left: 2px solid var(--ls-border-color, #dad6cb);
}
.tcs-lsq-focus-slip li > span {
  flex: 1;
  min-width: 0;
  font-size: 13.5px;
}
.tcs-lsq-focus-slip form {
  display: flex;
  flex-direction: column;
  gap: 14px;
  margin: 0;
}
.tcs-lsq-focus-slip input {
  width: 100%;
  min-width: 0;
  padding: 6px 0 !important;
  outline: none !important;
  box-shadow: none !important;
  border: 0 !important;
  border-bottom: 1px solid var(--ls-border-color, #dad6cb) !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: inherit;
  font: inherit;
  font-size: 14px;
  user-select: text;
}
.tcs-lsq-focus-slip input:focus {
  border-bottom-color: var(--ls-link-text-color, #316292) !important;
  box-shadow: none !important;
  outline: none !important;
}
.tcs-lsq-slip-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 2px;
}
.tcs-lsq-focus-bar .tcs-lsq-slip-accent {
  color: var(--ls-link-text-color, #316292);
  font-weight: 500;
}
.tcs-lsq-focus-bar .tcs-lsq-slip-solid {
  border: 1px solid var(--ls-link-text-color, #316292);
  background: var(--ls-link-text-color, #316292);
  color: #ffffff;
  padding: 4px 13px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 500;
}
.tcs-lsq-focus-bar .tcs-lsq-slip-solid:hover {
  opacity: 0.9;
  color: #ffffff;
  background: var(--ls-link-text-color, #316292);
}
html:is(.dark, [data-theme="dark"]) .tcs-lsq-focus-bar .tcs-lsq-slip-solid,
html:is(.dark, [data-theme="dark"]) .tcs-lsq-focus-bar .tcs-lsq-slip-solid:hover,
body.dark-theme .tcs-lsq-focus-bar .tcs-lsq-slip-solid,
body.dark-theme .tcs-lsq-focus-bar .tcs-lsq-slip-solid:hover {
  color: var(--ls-primary-background-color, #0f1419);
}
.tcs-lsq-focus-draft {
  display: block;
  width: 100%;
  padding: 4px 0 4px 11px !important;
  margin-top: 10px;
  border-left: 1px dashed var(--ls-border-color, #dad6cb) !important;
  border-radius: 0 !important;
  color: var(--ls-secondary-text-color, #626872) !important;
  text-align: left;
  font-size: 12.5px !important;
}
@media (prefers-reduced-motion: reduce) {
  .tcs-lsq-focus-slip { animation: none; }
}
`;

export function elapsedFocusMinutes(session: ActiveFocusSession, now = Date.now()): number {
  const runningSec =
    session.status === "running" ? Math.max(0, Math.floor((now - session.resumedAt) / 1000)) : 0;
  return Math.floor((session.accumulatedSeconds + runningSec) / 60);
}

export function formatFocusStatusLine(session: ActiveFocusSession, now = Date.now()): string {
  const elapsedMinutes = elapsedFocusMinutes(session, now);
  const pausedSuffix = session.status === "paused" ? "（已暂停）" : "";
  return `${slotShortLabel(session.slotId)} · ${session.roleLabel}：${session.title} · 已进行 ${elapsedMinutes}m${pausedSuffix}`;
}

function targetDocument(): Document | null {
  return hostDocument() ?? (typeof document !== "undefined" ? document : null);
}

const IDLE_POLL_INTERVAL_MS = 20_000;
const ACTIVE_POLL_INTERVAL_MS = 4_000;

/**
 * Quiet Logseq focus ribbon + bottom-right 10-Second Slip:
 * - Mounted ONLY while an activeFocus session exists (zero floating bar on ordinary pages).
 * - Hides constant ticking minutes during focus; reveals elapsed time calmly inside 抬头换气.
 * - Uses left/right + margin-inline auto (never transform) so fixed slips dock to viewport.
 */
export class QuietFocusCapsule {
  private el: HTMLDivElement | null = null;
  private snapshot: StageSnapshot | null = null;
  private session: ActiveFocusSession | null = null;
  private slip: "breathe" | "pause" | null = null;
  private anchor: FocusAnchor | null = null;
  private draft = "";
  private renderKey = "";
  private zenEnabled = true;
  private localParagraphFocus = false;
  private saving = false;
  private navigatingKey: string | null = null;
  private lastNavigatedKey: string | null = null;
  private pollTimer: number | null = null;
  private pollWin: Window | null = null;
  private pollDoc: Document | null = null;
  private pollStarted = false;
  private currentPollDelayMs = 0;
  private lastNotifiedRunning = false;
  private disposed = false;

  constructor(private readonly port: QuietFocusCapsulePort) {}

  get activeSession(): ActiveFocusSession | null {
    return this.session;
  }

  get isZenActive(): boolean {
    return Boolean(this.session && this.session.status === "running" && this.zenEnabled);
  }

  get openSlip(): "breathe" | "pause" | null {
    return this.slip;
  }

  private ensureStyle(doc: Document): void {
    const existing = doc.getElementById("tcs-lsq-focus-style");
    if (existing) {
      if (existing.textContent !== CAPSULE_CSS) existing.textContent = CAPSULE_CSS;
      return;
    }
    const style = doc.createElement("style");
    style.id = "tcs-lsq-focus-style";
    style.textContent = CAPSULE_CSS;
    doc.head.appendChild(style);
  }

  private syncZenClass(doc: Document | null): void {
    const running = this.isZenActive;
    if (doc?.body) {
      doc.body.classList.toggle("tc-focus-zen", running);
    }
    if (running !== this.lastNotifiedRunning) {
      this.lastNotifiedRunning = running;
      this.port.onRunningStateChange?.(running, this.session);
    }
  }

  private desiredPollIntervalMs(): number {
    if (this.port.pollIntervalMs !== undefined) return this.port.pollIntervalMs;
    return this.session ? ACTIVE_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
  }

  private clearPollTimer(): void {
    if (this.pollTimer !== null) {
      (this.pollWin ?? window).clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private scheduleNextPoll(): void {
    if (this.disposed || !this.pollStarted) return;
    this.clearPollTimer();
    const win = this.pollWin ?? targetDocument()?.defaultView ?? (typeof window !== "undefined" ? window : null);
    if (!win) return;
    this.pollWin = win;
    const delayMs = this.desiredPollIntervalMs();
    this.currentPollDelayMs = delayMs;
    this.pollTimer = win.setTimeout(() => {
      this.pollTimer = null;
      if (this.disposed) return;
      const doc = this.pollDoc ?? targetDocument();
      if (doc?.visibilityState === "hidden") {
        this.scheduleNextPoll();
        return;
      }
      void this.pollNow().finally(() => {
        this.scheduleNextPoll();
      });
    }, delayMs);
  }

  private onVisibilityChange = (): void => {
    if (this.disposed || !this.pollStarted) return;
    const doc = this.pollDoc ?? targetDocument();
    if (doc?.visibilityState === "visible") {
      this.clearPollTimer();
      void this.pollNow().finally(() => {
        this.scheduleNextPoll();
      });
    }
  };

  start(): void {
    if (this.disposed) return;
    const doc = targetDocument();
    if (!this.pollStarted) {
      this.pollStarted = true;
      this.pollDoc = doc;
      doc?.addEventListener("visibilitychange", this.onVisibilityChange);
      void this.pollNow().finally(() => {
        this.scheduleNextPoll();
      });
    }
  }

  async pollNow(): Promise<void> {
    if (this.disposed) return;
    const doc = this.pollDoc ?? targetDocument();
    if (doc?.visibilityState === "hidden") return;
    try {
      const snap = await this.port.fetchSnapshot();
      if (snap && !this.disposed) {
        this.syncFromSnapshot(snap);
      }
    } catch {
      // Companion offline -> fail open quietly without disturbing Logseq writing.
    }
  }

  syncFromSnapshot(snapshot: StageSnapshot): void {
    if (this.disposed) return;
    if (
      this.snapshot
      && snapshot.version < this.snapshot.version
      && snapshot.generatedAt <= this.snapshot.generatedAt
    ) {
      return;
    }
    const prev = this.session;
    const next = snapshot.time?.activeFocus ?? null;
    const enteredNew = Boolean(next && (!prev || prev.id !== next.id));
    const exited = Boolean(prev && !next);

    this.snapshot = snapshot;
    this.session = next;
    if (this.pollStarted && this.desiredPollIntervalMs() !== this.currentPollDelayMs) {
      this.scheduleNextPoll();
    }
    if (enteredNew) {
      this.slip = null;
      this.anchor = null;
      this.draft = "";
      this.zenEnabled = true;
    } else if (!next) {
      this.slip = null;
      this.anchor = null;
      this.draft = "";
    }

    const doc = targetDocument();
    const editingStop =
      this.slip === "pause"
      && Boolean(this.el?.querySelector('input[name="stopNote"]'))
      && this.el?.querySelector('input[name="stopNote"]') === doc?.activeElement;
    if (!editingStop) {
      this.render();
    }

    const enterPromise = enteredNew && next
      ? Promise.resolve(this.port.onEnterFocusMode?.(next)).catch(() => undefined)
      : Promise.resolve();

    if (exited) {
      void Promise.resolve(this.port.onExitFocusMode?.(prev)).catch(() => undefined);
    }

    if (next && next.pendingNavigationAt !== undefined) {
      const navKey = `${next.id}:${next.pendingNavigationAt}`;
      if (this.lastNavigatedKey !== navKey && this.navigatingKey !== navKey && !this.port.isComposing?.()) {
        this.navigatingKey = navKey;
        void enterPromise
          .then(async () => {
            const res = await this.port.onNavigateWork(next);
            if (res !== false) {
              this.lastNavigatedKey = navKey;
              await this.dispatchTime({ type: "ack-focus-navigation", sessionId: next.id });
            }
          })
          .catch(() => undefined)
          .finally(() => {
            if (this.navigatingKey === navKey) this.navigatingKey = null;
          });
      }
    }
  }

  private async dispatchTime(action: TimeUserAction): Promise<void> {
    try {
      const next = await this.port.dispatch({ type: "time", action });
      if (next && !this.disposed) {
        this.syncFromSnapshot(next);
      }
    } catch {
      // Fail open quietly
    }
  }

  private makeButton(doc: Document, label: string, attr: string, title?: string): HTMLButtonElement {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.textContent = label;
    btn.setAttribute(attr, "");
    if (title) btn.title = title;
    return btn;
  }

  private closeSlip(restoreAnchor: boolean): void {
    const anchor = this.anchor;
    const session = this.session;
    this.slip = null;
    this.anchor = null;
    this.render();
    if (restoreAnchor && !this.port.isComposing?.()) {
      void Promise.resolve(this.port.onReturnToAnchor?.(anchor, session)).catch(() => undefined);
    }
  }

  private async captureCurrentAnchor(): Promise<FocusAnchor | null> {
    if (!this.port.onCaptureAnchor) return null;
    try {
      return await this.port.onCaptureAnchor();
    } catch {
      return null;
    }
  }

  private render(): void {
    const doc = targetDocument();
    if (!doc || this.disposed) return;
    if (!this.session) {
      this.syncZenClass(doc);
      this.el?.remove();
      this.el = null;
      this.renderKey = "";
      return;
    }
    this.ensureStyle(doc);
    this.syncZenClass(doc);

    const pendingSweepIds =
      this.slip === "breathe"
        ? (this.snapshot?.inbox.filter((item) => item.pocket === "sweep" && !item.cooled).map((item) => item.id) ?? [])
        : [];
    const paragraphOn = this.port.isParagraphFocusEnabled
      ? this.port.isParagraphFocusEnabled()
      : this.localParagraphFocus;
    const elapsedBucket = this.slip === "breathe" ? elapsedFocusMinutes(this.session) : -1;
    const nextKey = JSON.stringify([
      this.session.id,
      this.session.status,
      this.session.title,
      this.session.stopNote ?? "",
      this.slip,
      this.draft,
      elapsedBucket,
      pendingSweepIds,
      paragraphOn,
      this.zenEnabled,
    ]);
    if (nextKey === this.renderKey && this.el) return;
    this.renderKey = nextKey;

    if (!this.el) {
      const div = doc.createElement("div");
      div.className = "tcs-lsq-focus-bar";
      div.setAttribute("role", "toolbar");
      div.setAttribute("aria-label", "当前专注状态");
      div.addEventListener("pointerdown", (event) => {
        const target = event.target as Element | null;
        if (target?.closest("button[data-fc-breathe], button[data-fc-pause], button[data-fc-last-stop]")) {
          event.preventDefault();
        }
      });
      div.addEventListener("click", this.onClick);
      div.addEventListener("keydown", this.onKeyDown);
      div.addEventListener("submit", this.onSubmit);
      doc.body.appendChild(div);
      this.el = div;
    }

    this.el.classList.toggle("is-zen", this.isZenActive);
    const controls: HTMLElement[] = [];

    const dot = doc.createElement("span");
    dot.className = `tcs-lsq-focus-dot${this.session.status === "paused" ? " is-paused" : ""}`;
    dot.title = formatFocusStatusLine(this.session);
    dot.setAttribute("aria-hidden", "true");
    controls.push(dot);

    if (this.session.status === "running") {
      const paragraphBtn = this.makeButton(
        doc,
        "逐段聚焦",
        "data-fc-paragraph",
        paragraphOn ? "关闭逐段聚焦" : "开启逐段聚焦",
      );
      paragraphBtn.setAttribute("aria-pressed", String(paragraphOn));
      controls.push(paragraphBtn);
      controls.push(this.makeButton(doc, "抬头换气", "data-fc-breathe", "查看已专注时长与待清今日小尾巴"));
      controls.push(this.makeButton(doc, "暂停", "data-fc-pause", "暂停并留一句停点"));
      controls.push(this.makeButton(doc, "日程", "data-fc-zoom", "打开全局星图与日程"));
    } else {
      if (this.session.stopNote) {
        controls.push(
          this.makeButton(
            doc,
            this.session.stopNote,
            "data-fc-last-stop",
            `停点：${this.session.stopNote}`,
          ),
        );
      } else {
        const stateLabel = doc.createElement("span");
        stateLabel.className = "tcs-lsq-focus-state";
        stateLabel.textContent = "已暂停";
        controls.push(stateLabel);
      }
      controls.push(this.makeButton(doc, "继续", "data-fc-resume", "继续当前专注并回到停笔行"));
      if (!this.session.stopNote) {
        controls.push(this.makeButton(doc, "补记停点", "data-fc-pause", "补写一句停点"));
      }
      controls.push(this.makeButton(doc, "结束专注", "data-fc-finish", "结束本次专注并恢复现场"));
      controls.push(this.makeButton(doc, "日程", "data-fc-zoom", "打开全局星图与日程"));
    }

    if (this.slip) {
      controls.push(this.renderSlip(doc, this.session));
    }

    this.el.replaceChildren(...controls);
  }

  private renderSlip(doc: Document, session: ActiveFocusSession): HTMLElement {
    const slip = doc.createElement("section");
    slip.className = "tcs-lsq-focus-slip";

    const head = doc.createElement("div");
    head.className = "tcs-lsq-slip-head";
    const title = doc.createElement("span");
    title.className = "tcs-lsq-slip-title";
    const meta = doc.createElement("span");
    meta.className = "tcs-lsq-slip-meta";
    head.append(title, meta);

    if (this.slip === "breathe") {
      slip.setAttribute("aria-label", "抬头换气");
      const pending = this.snapshot?.inbox.filter((item) => item.pocket === "sweep" && !item.cooled) ?? [];
      title.textContent = "抬头换气";
      meta.textContent = `已专注 ${elapsedFocusMinutes(session)} 分钟 · 今日小尾巴 ${pending.length} 项`;
      slip.append(head);

      if (pending.length > 0) {
        const list = doc.createElement("ul");
        for (const item of pending.slice(0, 3)) {
          const row = doc.createElement("li");
          const label = doc.createElement("span");
          label.textContent = item.text;
          const doneBtn = this.makeButton(doc, "划掉", "data-fc-sweep-done");
          doneBtn.className = "tcs-lsq-slip-accent";
          doneBtn.dataset.fcSweepDone = item.id;
          row.append(label, doneBtn);
          list.append(row);
        }
        slip.append(list);
      } else {
        const quiet = doc.createElement("p");
        quiet.textContent = "暂无待清小尾巴，稍歇片刻再继续。";
        slip.append(quiet);
      }

      const foot = doc.createElement("div");
      foot.className = "tcs-lsq-slip-foot";
      const backBtn = this.makeButton(doc, "回到刚写的那行", "data-fc-return");
      backBtn.className = "tcs-lsq-slip-accent";
      foot.append(backBtn);
      slip.append(foot);
      return slip;
    }

    slip.setAttribute("aria-label", "暂停并留一句停点");
    title.textContent = "暂停 · 留一句停点";
    meta.textContent = "写入顶部停点块";
    slip.append(head);

    const form = doc.createElement("form");
    form.dataset.fcPauseForm = "";
    const input = doc.createElement("input");
    input.type = "text";
    input.name = "stopNote";
    input.setAttribute("data-fc-stop-input", "");
    input.setAttribute("aria-label", "留一句停点");
    input.placeholder = "写清做到哪、下一步...";
    input.maxLength = 240;

    const foot = doc.createElement("div");
    foot.className = "tcs-lsq-slip-foot";
    const cancelBtn = this.makeButton(doc, "取消", "data-fc-return");
    const leaveBtn = this.makeButton(doc, "先走", "data-fc-leave", "零等待先去处理急事，稍后可补记停点");
    const submitBtn = this.makeButton(doc, "保存停点", "data-fc-save-stop");
    submitBtn.type = "submit";
    submitBtn.className = "tcs-lsq-slip-solid";
    foot.append(cancelBtn, leaveBtn, submitBtn);
    form.append(input, foot);
    slip.append(form);

    if (this.draft) {
      const draftBtn = this.makeButton(doc, this.draft, "data-fc-use-draft", "后台草拟 · 点击填入停点");
      draftBtn.className = "tcs-lsq-focus-draft";
      slip.append(draftBtn);
    }

    return slip;
  }

  private onClick = (event: MouseEvent): void => {
    const btn = (event.target as Element | null)?.closest("button");
    if (!btn || !this.session || this.saving || this.port.isComposing?.()) return;

    if (btn.hasAttribute("data-fc-paragraph")) {
      const enabled = this.port.onToggleParagraphFocus
        ? this.port.onToggleParagraphFocus()
        : (this.localParagraphFocus = !this.localParagraphFocus);
      btn.setAttribute("aria-pressed", String(enabled));
      this.render();
      return;
    }
    if (btn.hasAttribute("data-fc-last-stop")) {
      const uuid = this.session.lastBlockUuid;
      if (uuid) {
        void Promise.resolve(this.port.onReturnToAnchor?.({ uuid }, this.session)).catch(() => undefined);
      }
      return;
    }
    if (btn.hasAttribute("data-fc-zoom")) {
      this.port.onOpenStage();
      return;
    }
    if (btn.dataset.fcSweepDone) {
      const inboxId = btn.dataset.fcSweepDone;
      this.saving = true;
      void this.port
        .dispatch({ type: "sweep-complete", inboxId, disposition: "done" })
        .then((next) => {
          if (next && !this.disposed) this.syncFromSnapshot(next);
          this.render();
        })
        .catch((err) => this.port.notify(err instanceof Error ? err.message : "小尾巴划掉失败", "warning"))
        .finally(() => {
          this.saving = false;
        });
      return;
    }
    if (btn.hasAttribute("data-fc-return")) {
      this.closeSlip(true);
      return;
    }
    if (btn.hasAttribute("data-fc-breathe")) {
      if (this.slip === "breathe") {
        this.closeSlip(true);
        return;
      }
      this.port.onShowChrome?.();
      void this.captureCurrentAnchor().then((anchor) => {
        if (this.disposed || !this.session) return;
        this.anchor = anchor;
        this.slip = "breathe";
        this.render();
      });
      return;
    }
    if (btn.hasAttribute("data-fc-pause")) {
      if (this.slip === "pause") {
        this.closeSlip(true);
        return;
      }
      this.port.onShowChrome?.();
      void this.captureCurrentAnchor().then((anchor) => {
        if (this.disposed || !this.session) return;
        this.anchor = anchor;
        this.slip = "pause";
        this.render();
        this.el?.querySelector<HTMLInputElement>('input[name="stopNote"]')?.focus();
      });
      return;
    }
    if (btn.hasAttribute("data-fc-use-draft")) {
      const input = this.el?.querySelector<HTMLInputElement>('input[name="stopNote"]');
      if (input) {
        input.value = this.draft;
        input.focus();
      }
      return;
    }
    if (btn.hasAttribute("data-fc-leave")) {
      const anchor = this.anchor;
      const session = this.session;
      this.closeSlip(false);
      void this.pauseWithStop("", anchor);
      if (anchor?.uuid && session && this.port.onReadAnchorDraft) {
        void this.port
          .onReadAnchorDraft(anchor.uuid, session)
          .then((line) => {
            if (!this.disposed && this.session?.id === session.id && line) {
              this.draft = line;
              this.render();
            }
          })
          .catch(() => undefined);
      }
      return;
    }
    if (btn.hasAttribute("data-fc-resume")) {
      const session = this.session;
      const uuid = session.lastBlockUuid;
      void this.dispatchTime({ type: "resume-focus" }).then(() => {
        if (uuid) {
          void Promise.resolve(this.port.onReturnToAnchor?.({ uuid }, this.session)).catch(() => undefined);
        }
      });
      return;
    }
    if (btn.hasAttribute("data-fc-finish")) {
      const session = this.session;
      const restoreSuffix = this.port.onExitFocusMode ? "，已恢复专注前现场" : "";
      void this.dispatchTime({
        type: "finish-focus",
        sessionId: session.id,
        ...(session.stopNote ? { stopNote: session.stopNote } : {}),
        ...(session.lastBlockUuid ? { lastBlockUuid: session.lastBlockUuid } : {}),
      }).then(() => {
        this.port.notify(
          session.stopNote
            ? `已结束专注并记下停点便条${restoreSuffix}`
            : `已结束专注并累计投入时长${restoreSuffix}`,
          "success",
        );
      });
    }
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing || this.port.isComposing?.() || !this.slip) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeSlip(true);
    } else if (
      this.slip === "pause"
      && event.key === "Enter"
      && (event.target as Element | null)?.tagName === "INPUT"
    ) {
      event.preventDefault();
      event.stopPropagation();
      (event.target as HTMLInputElement).form?.requestSubmit();
    }
  };

  private onSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (this.port.isComposing?.() || this.saving || this.slip !== "pause") return;
    const form = event.target as HTMLFormElement | null;
    if (!form?.hasAttribute("data-fc-pause-form")) return;
    const value = form.querySelector<HTMLInputElement>('input[name="stopNote"]')?.value.trim() ?? "";
    if (!value) {
      this.port.notify("写一句停点，或点「先走」直接暂停", "warning");
      return;
    }
    void this.pauseWithStop(value, this.anchor);
  };

  private async pauseWithStop(stopNote: string, anchor: FocusAnchor | null): Promise<void> {
    if (!this.session) return;
    const session = this.session;
    const sessionId = session.id;
    this.saving = true;
    try {
      await this.dispatchTime({
        type: "pause-focus",
        sessionId,
        ...(stopNote ? { stopNote } : {}),
        ...(anchor?.uuid ? { lastBlockUuid: anchor.uuid } : {}),
      });
      if (this.disposed || this.session?.id !== sessionId) return;
      this.closeSlip(false);
      if (stopNote && this.port.onSaveStop) {
        await Promise.resolve(this.port.onSaveStop(this.session, stopNote, anchor)).catch(() => undefined);
      }
      if (stopNote) {
        this.port.notify("已暂停专注并写入停点", "success");
      }
    } finally {
      this.saving = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.pollStarted = false;
    this.clearPollTimer();
    this.pollDoc?.removeEventListener("visibilitychange", this.onVisibilityChange);
    this.pollDoc = null;
    this.pollWin = null;
    const doc = targetDocument();
    doc?.body?.classList.remove("tc-focus-zen");
    if (this.lastNotifiedRunning) {
      this.lastNotifiedRunning = false;
      this.port.onRunningStateChange?.(false, null);
    }
    this.el?.remove();
    this.el = null;
    this.renderKey = "";
  }
}
