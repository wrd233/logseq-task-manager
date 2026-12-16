import {
  slotShortLabel,
  type ActiveFocusSession,
  type StageSnapshot,
  type StageUserAction,
  type TimeUserAction,
} from "@task-copilot/stage-runtime";
import { hostDocument } from "../../host/panel-host.ts";
import type { FocusAnchor, FocusNavigationResult } from "./focus-anchor.ts";

export interface QuietFocusCapsulePort {
  fetchSnapshot(): Promise<StageSnapshot | null>;
  dispatch(action: StageUserAction): Promise<StageSnapshot | null>;
  onOpenStage(): void;
  onNavigateWork(session: ActiveFocusSession): Promise<boolean | void>;
  onEnterFocusMode?(session: ActiveFocusSession): void | Promise<void>;
  onZenModeChange?(enabled: boolean, session: ActiveFocusSession | null): void | Promise<void>;
  onExitFocusMode?(previousSession: ActiveFocusSession | null): boolean | void | Promise<boolean | void>;
  onCaptureAnchor?(): FocusAnchor | null | Promise<FocusAnchor | null>;
  readGraphId?(): Promise<string | null>;
  onReturnToAnchor?(anchor: FocusAnchor | null, session: ActiveFocusSession | null): void | Promise<FocusNavigationResult | void>;
  onSaveStop?(session: ActiveFocusSession, stopNote: string, anchor: FocusAnchor | null): boolean | void | Promise<boolean | void>;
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
  background: var(--ls-link-text-color, #847968);
  opacity: 0.35;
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

/* A quiet toolbar, without a transform that would trap the fixed paper. */
.tcs-lsq-focus-bar {
  --fc-paper: #fff;
  --fc-ink: #24221f;
  --fc-subtle: #656058;
  --fc-amber: #94601b;
  --fc-link: #275d72;
  --fc-rule: #e6e0d5;
}
:is(html.dark, html[data-theme="dark"], body.dark-theme) .tcs-lsq-focus-bar {
  --fc-paper: #211f1c;
  --fc-ink: #eae5dc;
  --fc-subtle: #b5aea1;
  --fc-amber: #e6b871;
  --fc-link: #84b6e0;
  --fc-rule: #433f38;
}
.tcs-lsq-focus-bar {
  position: fixed;
  z-index: 9999;
  top: 8px;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: fit-content;
  max-width: calc(100vw - clamp(24px, 21vw, 260px));
  height: 32px;
  padding: 0 10px;
  border-radius: 6px;
  border: 0;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  background: transparent;
  color: var(--fc-subtle);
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
.tcs-lsq-focus-bar textarea {
  -webkit-app-region: no-drag !important;
  app-region: no-drag !important;
  pointer-events: auto;
}
.tcs-lsq-focus-bar.is-showing {
  z-index: 10002;
}
.tcs-lsq-focus-bar [data-fc-title] {
  max-width: min(31vw, 280px);
  margin-inline-end: 8px;
  color: var(--fc-ink);
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tcs-lsq-focus-bar .tcs-lsq-focus-state.is-running { color: var(--fc-amber); }
.tcs-lsq-focus-bar details { position: relative; }
.tcs-lsq-focus-bar summary {
  cursor: pointer;
  list-style: none;
  padding: 4px 7px;
  border-radius: 5px;
}
.tcs-lsq-focus-bar summary::-webkit-details-marker { display: none; }
.tcs-lsq-focus-bar summary:focus-visible, .tcs-lsq-focus-bar summary:hover {
  background: color-mix(in srgb, var(--fc-ink) 6%, transparent);
  color: var(--fc-ink);
}
.tcs-lsq-focus-bar details[open] > div {
  display: grid;
  gap: 2px;
  position: absolute;
  top: calc(100% + 6px);
  right: 0;
  background: var(--fc-paper);
  border-radius: 8px;
  border: 1px solid var(--fc-rule);
  box-shadow: 0 10px 24px -12px rgb(14 11 9 / 40%);
  padding: 5px;
  z-index: 1;
}
.tcs-lsq-focus-bar details button { text-align: start; min-height: 32px; }
.tcs-lsq-focus-bar details button[aria-pressed="true"]::before { content: "已开 · "; }
.tcs-lsq-focus-bar [data-fc-use-draft][hidden] { display: none; }
.tcs-lsq-focus-state {
  font-size: 12px;
  color: var(--fc-subtle);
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
  color: var(--fc-ink);
  background: color-mix(in srgb, var(--fc-ink) 6%, transparent);
  outline: none;
}
.tcs-lsq-focus-bar button[aria-pressed="true"] {
  color: var(--fc-link);
  font-weight: 500;
}
.tcs-lsq-focus-bar button[data-fc-last-stop] {
  max-width: min(24vw, 210px);
  overflow: hidden;
  text-overflow: ellipsis;
  color: var(--fc-ink);
}

/* Rest sits outside the writing line; leaving a note stays beside the trigger. */
.tcs-lsq-focus-slip {
  position: fixed;
  right: 28px;
  bottom: 68px;
  left: auto;
  top: auto;
  z-index: 10004;
  box-sizing: border-box;
  width: min(410px, calc(100vw - 32px));
  max-height: calc(100vh - 92px);
  overflow: auto;
  padding: 16px 18px;
  border: 1px solid var(--fc-rule);
  border-radius: 10px;
  box-shadow: 0 18px 42px -16px rgba(15, 20, 28, 0.28);
  background: var(--fc-paper);
  color: var(--fc-ink);
  font-size: 13px;
  line-height: 1.65;
  white-space: normal;
  overflow-wrap: anywhere;
  -webkit-app-region: no-drag !important;
  animation: tcs-slip-in 160ms ease-out;
}
.tcs-lsq-focus-slip.is-pause {
  inset: 52px 0 auto;
  margin-inline: auto;
}
.tcs-lsq-focus-slip.is-pause button[data-fc-return] { margin-inline-end: auto; }
.tcs-lsq-focus-slip .tcs-lsq-slip-foot button { min-height: 32px; }
.tcs-lsq-focus-slip .tcs-lsq-peek {
  display: block;
  margin: 0 auto 0 0;
  padding-inline: 0;
  font-size: 12.5px;
  color: var(--fc-subtle);
}
@keyframes tcs-slip-in {
  from { opacity: 0; transform: translateY(-3px); }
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
  color: var(--fc-ink);
}
.tcs-lsq-slip-meta {
  font-size: 12px;
  color: var(--fc-subtle);
  opacity: 0.85;
}
.tcs-lsq-focus-slip p {
  margin: 0 0 12px;
  font-size: 12.5px;
  color: var(--fc-subtle);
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
  border-left: 2px solid var(--fc-rule);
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
.tcs-lsq-focus-slip textarea {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 36px;
  max-height: min(30vh, 10em);
  resize: none;
  overflow-y: auto;
  padding: 6px 0 !important;
  outline: none !important;
  box-shadow: none !important;
  border: 0 !important;
  border-bottom: 1px solid var(--fc-rule) !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: inherit;
  font: inherit;
  font-size: 14px;
  line-height: 1.55;
  user-select: text;
}
.tcs-lsq-focus-slip textarea:focus {
  border-bottom-color: var(--fc-link) !important;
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
.tcs-lsq-focus-bar .tcs-lsq-slip-foot { flex-wrap: wrap; }
.tcs-lsq-focus-bar .tcs-lsq-slip-accent {
  color: var(--fc-link);
  font-weight: 500;
}
.tcs-lsq-focus-bar .tcs-lsq-slip-solid {
  border: 1px solid var(--fc-amber);
  background: var(--fc-amber);
  color: #ffffff;
  padding: 4px 13px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 500;
}
.tcs-lsq-focus-bar .tcs-lsq-slip-solid:hover {
  opacity: 0.9;
  color: #ffffff;
  background: var(--fc-amber);
}
html:is(.dark, [data-theme="dark"]) .tcs-lsq-focus-bar .tcs-lsq-slip-solid,
html:is(.dark, [data-theme="dark"]) .tcs-lsq-focus-bar .tcs-lsq-slip-solid:hover,
body.dark-theme .tcs-lsq-focus-bar .tcs-lsq-slip-solid,
body.dark-theme .tcs-lsq-focus-bar .tcs-lsq-slip-solid:hover {
  color: #211f1c;
}
.tcs-lsq-focus-draft {
  display: block;
  width: 100%;
  padding: 4px 0 4px 11px !important;
  margin-top: 10px;
  border-left: 1px dashed var(--fc-rule) !important;
  border-radius: 0 !important;
  color: var(--fc-subtle) !important;
  text-align: left;
  white-space: normal !important;
  overflow-wrap: anywhere;
  font-size: 12.5px !important;
}
@media (max-width: 600px) {
  .tcs-lsq-focus-bar { max-width: calc(100vw - 16px); padding-inline: 0; gap: 1px; }
  .tcs-lsq-focus-bar button, .tcs-lsq-focus-bar summary { padding-inline: 4px; }
  .tcs-lsq-focus-bar [data-fc-title] { margin-inline-end: 2px; }
  .tcs-lsq-focus-slip { right: 16px; }
  .tcs-lsq-focus-slip li { flex-wrap: wrap; gap: 4px; }
  .tcs-lsq-focus-slip li > span { flex-basis: 100%; text-wrap: pretty; }
  .tcs-lsq-focus-slip li > button { margin-inline-start: auto; }
  .tcs-lsq-focus-slip .tcs-lsq-slip-foot { flex-wrap: wrap; }
  .tcs-lsq-focus-bar button[data-fc-last-stop] { flex: 1; min-width: 0; }
}
@media (pointer: coarse) {
  .tcs-lsq-focus-bar { top: 1px; height: 44px; }
  .tcs-lsq-focus-bar button, .tcs-lsq-focus-slip .tcs-lsq-slip-foot button { min-height: 44px; }
  .tcs-lsq-focus-slip textarea { font-size: 16px; }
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

interface PauseSource {
  key: string;
  route: string;
  label: string;
  graph: string | null;
}

interface StopDraft extends PauseSource {
  text: string;
}

function pageOf(doc: Document): string {
  const route = doc.defaultView?.location.hash.split("?")[0] ?? "";
  return !route || route === "#/" || route === "#/journals" ? "journal:" + new Date().toDateString() : route;
}

function pageLabel(route: string): string {
  if (route.startsWith("journal:")) return "日记";
  if (!route.startsWith("#/page/")) return "上一页";
  try {
    const title = decodeURIComponent(route.slice(7));
    return /^[a-f\d-]{36}$/iu.test(title) ? "原段" : title || "上一页";
  } catch { return "上一页"; }
}

/**
 * Quiet Logseq focus ribbon + two distinct paper slips:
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
  private readonly drafts = new Map<string, StopDraft>();
  private stopSource: PauseSource | null = null;
  private suggestion: StopDraft | null = null;
  private unwatchPaper?: () => void;
  private renderKey = "";
  private zenEnabled = true;
  private localParagraphFocus = false;
  private saving = false;
  private lastAttempt: string | null = null;
  private retryWork = false;
  private peekId: string | null = null;
  private stopInput = "";
  private exit: { id: string; result: Promise<boolean> } | null = null;
  private pollTimer: number | null = null;
  private pollWin: Window | null = null;
  private pollDoc: Document | null = null;
  private pollStarted = false;
  private pendingPoll: Promise<void> | null = null;
  private revision = 0;
  private graphEpoch = 0;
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
    if (this.pendingPoll) return this.pendingPoll;
    const revision = this.revision;
    const pending = this.readPoll(revision);
    this.pendingPoll = pending;
    try { await pending; }
    finally { if (this.pendingPoll === pending) this.pendingPoll = null; }
  }

  private async readPoll(revision: number): Promise<void> {
    // Visibility and timer notifications share this read. It is no longer
    // authoritative if a confirmed action or live update arrived meanwhile.
    let snapshot;
    try { snapshot = await this.port.fetchSnapshot(); }
    catch { return; } // Offline: keep the last confirmed view, never fabricate a change.
    if (snapshot && !this.disposed && this.revision === revision) this.syncFromSnapshot(snapshot);
  }

  /** A graph switch is not a finish action: never restore the old editor. */
  resetForGraphChange(): void {
    if (this.disposed) return;
    this.graphEpoch++;
    this.revision++;
    this.pendingPoll = null;
    this.snapshot = null;
    this.session = null;
    this.exit = null;
    this.clearSessionUi();
    this.render();
    if (this.pollStarted) void this.pollNow().finally(() => this.scheduleNextPoll());
  }

  private clearSessionUi(): void {
    this.slip = null;
    this.peekId = null;
    this.anchor = null;
    this.stopSource = null;
    this.drafts.clear();
    this.suggestion = null;
    this.stopInput = "";
    this.retryWork = false;
    this.lastAttempt = null;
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

    this.revision++;
    this.snapshot = snapshot;
    this.session = next;
    if (this.pollStarted && this.desiredPollIntervalMs() !== this.currentPollDelayMs) {
      this.scheduleNextPoll();
    }
    if (enteredNew || !next) this.clearSessionUi();
    if (enteredNew) {
      this.zenEnabled = true;
      this.exit = null;
    }

    const doc = targetDocument();
    const editingStop = this.slip === "pause" && doc?.activeElement?.matches('textarea[name="stopNote"]')
      && this.el?.contains(doc.activeElement);
    if (!editingStop) {
      this.render();
    }

    const enterPromise = enteredNew && next
      ? Promise.resolve(this.port.onEnterFocusMode?.(next)).catch(() => undefined)
      : Promise.resolve();

    if (prev && !next) {
      this.exit = {
        id: prev.id,
        result: Promise.resolve().then(() => this.port.onExitFocusMode?.(prev))
          .then(restored => restored === true, () => false),
      };
    }

    if (next?.pendingNavigationAt !== undefined && next.status === "running") {
      const navKey = `${next.id}:${next.pendingNavigationAt}`;
      if (this.lastAttempt !== navKey) {
        // A failed or IME-cancelled attempt must not steal the cursor on the next poll.
        this.lastAttempt = navKey;
        if (this.port.isComposing?.()) {
          this.retryWork = true;
        } else {
          const epoch = this.graphEpoch;
          void enterPromise.then(() => epoch === this.graphEpoch ? this.navigateWork(next, navKey) : undefined);
        }
      }
    }
  }

  private async navigateWork(session: ActiveFocusSession, navKey?: string): Promise<void> {
    const epoch = this.graphEpoch;
    const sameRequest = () => !this.disposed && this.graphEpoch === epoch && this.session?.id === session.id
      && this.session.status === "running" && (!navKey || navKey === this.lastAttempt);
    if (!sameRequest()) return;
    const ok = !this.port.isComposing?.() && await this.port.onNavigateWork(session).catch(() => false) !== false;
    if (!sameRequest()) return;
    this.retryWork = !ok;
    if (!this.port.isComposing?.()) this.render();
    if (ok && session.pendingNavigationAt !== undefined) {
      await this.dispatchTime({ type: "ack-focus-navigation", sessionId: session.id });
    }
  }

  private async dispatchTime(action: TimeUserAction): Promise<boolean> {
    const epoch = this.graphEpoch;
    try {
      const next = await this.port.dispatch({ type: "time", action });
      if (next && !this.disposed && this.graphEpoch === epoch) {
        this.syncFromSnapshot(next);
        return true;
      }
    } catch { /* Keep the current state and any editable text in place. */ }
    if (!this.disposed && this.graphEpoch === epoch && action.type !== "ack-focus-navigation") {
      this.port.notify("未能确认计时变化，稍后再试", "warning");
    }
    return false;
  }

  private async restoreAnchor(anchor: FocusAnchor | null, session: ActiveFocusSession | null): Promise<void> {
    if (this.port.isComposing?.() || this.disposed) return;
    const owner = this.session?.id;
    try {
      const result = await this.port.onReturnToAnchor?.(anchor, session);
      if (this.disposed || this.session?.id !== owner || !result || result.status === "aborted") return;
      if (result.message) this.port.notify(result.message, result.status === "located" ? "success" : "warning");
      if (session && this.session?.status === "running") {
        this.retryWork = result.status === "missing" || result.status === "page-only";
        if (!this.port.isComposing?.()) this.render();
      }
    } catch {
      if (!this.disposed && this.session?.id === owner) this.port.notify("未能确认原段的位置", "warning");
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

  private changeStop(text: string): void {
    this.stopInput = text;
    const source = this.stopSource;
    if (!source) return;
    this.drafts.delete(source.key);
    if (text) this.drafts.set(source.key, { ...source, text });
  }

  private alternateDraft(): StopDraft | null {
    const source = this.stopSource;
    if (!source) return null;
    const prior = [...this.drafts.values()].reverse().find(draft =>
      draft.graph === source.graph && draft.key !== source.key && draft.text.trim());
    return prior ?? (this.suggestion?.graph === source.graph ? this.suggestion : null);
  }

  private closeSlip(restoreAnchor: boolean): void {
    const anchor = this.anchor;
    this.slip = null;
    this.anchor = null;
    this.stopSource = null;
    this.peekId = null;
    this.render();
    // Returning from a brief rest is local, including in an unrelated journal.
    if (restoreAnchor && anchor) void this.restoreAnchor(anchor, null);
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
      this.unwatchPaper?.();
      this.el?.remove();
      this.el = null;
      this.renderKey = "";
      return;
    }
    // Only the requested item, or the existence of one item, is visible.
    // A change to some off-screen capture mustn't replace the focused button.
    const peek = this.slip === "breathe" && this.peekId
      ? this.snapshot?.inbox.find(row => row.id === this.peekId && row.pocket === "sweep" && !row.cooled)
      : undefined;
    const canPeek = !peek && this.slip === "breathe" && this.snapshot?.inbox.some(row => row.pocket === "sweep" && !row.cooled);
    const paragraphOn = this.port.isParagraphFocusEnabled
      ? this.port.isParagraphFocusEnabled()
      : this.localParagraphFocus;
    const elapsedBucket = this.slip === "breathe" ? elapsedFocusMinutes(this.session) : -1;
    const nextKey = JSON.stringify([
      this.session.id,
      this.session.status,
      this.session.title,
      this.session.slotId,
      this.session.roleLabel,
      this.session.lastBlockUuid,
      !!(this.session.workRef || this.session.projectWorkKey),
      this.session.stopNote ?? "",
      this.slip,
      this.peekId,
      this.retryWork,
      this.stopSource?.key, this.suggestion?.text,
      elapsedBucket,
      canPeek, peek?.text,
      paragraphOn,
      this.zenEnabled,
    ]);
    if (nextKey === this.renderKey && this.el?.isConnected) return;
    this.ensureStyle(doc);
    this.syncZenClass(doc);
    if (this.el && !this.el.isConnected) this.el = null;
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

    this.unwatchPaper?.();
    this.el.classList.toggle("is-zen", this.isZenActive);
    this.el.classList.toggle("is-showing", !!this.slip);
    const controls: HTMLElement[] = [];
    const state = doc.createElement("span");
    const running = this.session.status === "running";
    state.className = "tcs-lsq-focus-state" + (running ? " is-running" : "");
    state.textContent = running ? "计时中" : "已暂停";
    const title = doc.createElement("span");
    title.dataset.fcTitle = "";
    title.textContent = this.session.title;
    title.title = formatFocusStatusLine(this.session);
    controls.push(state, title);

    const more = doc.createElement("details");
    const trigger = doc.createElement("summary");
    trigger.textContent = "更多";
    const secondary = doc.createElement("div");
    more.append(trigger, secondary);
    more.addEventListener("toggle", () => {
      if (more.isConnected) this.el?.classList.toggle("is-showing", !!this.slip || more.open);
    });
    more.addEventListener("focusout", event => {
      if (!more.contains(event.relatedTarget as Node | null)) more.open = false;
    });
    more.addEventListener("keydown", event => {
      if (event.key === "Escape" && more.open && !event.isComposing && !this.port.isComposing?.()) {
        event.stopPropagation();
        more.open = false;
        trigger.focus();
      }
    });

    if (this.session.status === "running") {
      const paragraphBtn = this.makeButton(
        doc,
        "逐段聚焦",
        "data-fc-paragraph",
        paragraphOn ? "关闭逐段聚焦" : "开启逐段聚焦",
      );
      paragraphBtn.setAttribute("aria-pressed", String(paragraphOn));
      secondary.append(paragraphBtn);
      if (this.retryWork && (this.session.lastBlockUuid || this.session.workRef || this.session.projectWorkKey)) {
        controls.push(this.makeButton(doc, this.session.lastBlockUuid ? "回原段" : "打开原页", "data-fc-retry-work"));
      }
      controls.push(this.makeButton(doc, "抬头换气", "data-fc-breathe", "歇一会儿"));
      controls.push(this.makeButton(doc, "暂停", "data-fc-pause", "暂停并留一句停点"));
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
      }
      controls.push(this.makeButton(doc, "继续", "data-fc-resume", this.session.lastBlockUuid ? "继续计时并回原段" : "继续计时"));
      if (!this.session.stopNote || this.stopInput) {
        controls.push(this.makeButton(doc, "补记停点", "data-fc-pause", "补写一句停点"));
      }
      secondary.append(this.makeButton(doc, "结束专注", "data-fc-finish", "只结束这次专注"));
    }
    secondary.append(this.makeButton(doc, "日程", "data-fc-zoom", "打开日程"));
    controls.push(more);

    if (this.slip) {
      controls.push(this.renderSlip(doc, this.session));
    }

    this.el.replaceChildren(...controls);
    if (this.slip) this.placePaper(doc);
    if (this.slip === "pause") this.wrapStopLine();
  }

  // The plugin iframe is a separate stacking context. Use the host's actual
  // writing column (including Logseq sidebars), not a nominal desktop width.
  private placePaper(doc: Document): void {
    const win = doc.defaultView;
    const main = doc.getElementById("main-content-container");
    const slip = this.el?.querySelector<HTMLElement>(".tcs-lsq-focus-slip");
    const trigger = this.el?.querySelector<HTMLElement>(this.slip === "pause" ? "[data-fc-pause]" : "[data-fc-breathe]");
    if (!win || !slip || !trigger) return;
    let previousPosition = "";
    const position = () => {
      const viewport = win.innerWidth;
      const reserved = doc.body.classList.contains("tc-sidebar-docked")
        ? parseFloat(doc.documentElement.style.getPropertyValue("--tc-sidebar-width")) || 0 : 0;
      const box = main?.getBoundingClientRect();
      const right = Math.min(viewport - reserved, box?.right || viewport);
      const left = Math.max(0, box?.left ?? 0);
      const width = Math.min(410, right - left - 24);
      if (width <= 0) return;
      const button = trigger.getBoundingClientRect();
      const center = button.width ? button.left + button.width / 2 : (left + right) / 2;
      const x = Math.max(left + 12, Math.min(right - 12 - width, center - width / 2));
      const rightInset = Math.round(viewport - x - width);
      const top = Math.max(52, Math.round(button.bottom) + 8);
      const positionKey = [width, rightInset, top].join("/");
      if (positionKey === previousPosition) return;
      previousPosition = positionKey;
      Object.assign(slip.style, {
        width: width + "px", right: rightInset + "px",
        left: "auto", bottom: "auto", top: top + "px",
      });
    };
    position();
    const observer = main && win.ResizeObserver ? new win.ResizeObserver(position) : null;
    if (main) observer?.observe(main);
    const route = pageOf(doc);
    const tuckOnRouteChange = () => {
      if (!this.disposed && this.slip && route !== pageOf(doc) && !this.port.isComposing?.()) this.closeSlip(false);
    };
    win.addEventListener("resize", position);
    win.addEventListener("hashchange", tuckOnRouteChange);
    doc.addEventListener("compositionend", tuckOnRouteChange);
    this.unwatchPaper = () => {
      observer?.disconnect();
      win.removeEventListener("resize", position);
      win.removeEventListener("hashchange", tuckOnRouteChange);
      doc.removeEventListener("compositionend", tuckOnRouteChange);
      delete this.unwatchPaper;
    };
  }

  private wrapStopLine(): void {
    const field = this.el?.querySelector<HTMLTextAreaElement>("[data-fc-stop-input]");
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight + 1}px`;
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
      title.textContent = "抬头换气";
      const minutes = elapsedFocusMinutes(session);
      meta.textContent = minutes ? `已专注 ${minutes} 分钟` : "刚开始计时";
      slip.append(head);

      const item = this.peekId && this.snapshot?.inbox.find(row => row.id === this.peekId && row.pocket === "sweep" && !row.cooled);
      const foot = doc.createElement("div");
      foot.className = "tcs-lsq-slip-foot";
      if (item) {
        const list = doc.createElement("ul");
        const row = doc.createElement("li");
        const label = doc.createElement("span");
        label.textContent = item.text;
        const doneBtn = this.makeButton(doc, "从清单划掉", "data-fc-sweep-done");
        doneBtn.className = "tcs-lsq-slip-accent";
        doneBtn.dataset.fcSweepDone = item.id;
        row.append(label, doneBtn);
        list.append(row);
        slip.append(list);
      } else if (this.snapshot?.inbox.some(row => row.pocket === "sweep" && !row.cooled)) {
        const peek = this.makeButton(doc, "看一件", "data-fc-peek", "只看一件顺手能做的事");
        peek.className = "tcs-lsq-peek";
        foot.append(peek);
      }
      const backBtn = this.makeButton(doc, this.anchor ? "回到刚写的那行" : "继续", "data-fc-return");
      backBtn.className = "tcs-lsq-slip-accent";
      foot.append(backBtn);
      slip.append(foot);
      return slip;
    }

    slip.classList.add("is-pause");
    slip.setAttribute("aria-label", "暂停并留一句停点");
    title.textContent = "下次从哪儿接着写？";
    meta.textContent = "更新原页停点";
    slip.append(head);

    const form = doc.createElement("form");
    form.dataset.fcPauseForm = "";
    const input = doc.createElement("textarea");
    input.rows = 1;
    input.name = "stopNote";
    input.setAttribute("data-fc-stop-input", "");
    input.setAttribute("aria-label", "留一句停点");
    input.placeholder = "下一步";
    input.value = this.stopInput;
    input.addEventListener("input", () => {
      this.changeStop(input.value);
      const reuse = slip.querySelector<HTMLButtonElement>("[data-fc-use-draft]");
      if (reuse) reuse.hidden = !!input.value;
      this.wrapStopLine();
    });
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

    const draft = this.alternateDraft();
    if (draft && !this.stopInput) {
      const same = draft.key === this.stopSource?.key;
      const label = same ? "从这行接着写：" : "沿用「" + draft.label + "」的草稿：";
      const draftBtn = this.makeButton(doc, label + draft.text, "data-fc-use-draft");
      if (!same) draftBtn.dataset.fcReuse = "";
      draftBtn.className = "tcs-lsq-focus-draft";
      slip.append(draftBtn);
    }

    return slip;
  }

  private onClick = (event: MouseEvent): void => {
    const btn = (event.target as Element | null)?.closest("button");
    if (!btn || !this.el?.contains(btn) || !this.session || this.saving || this.port.isComposing?.()) return;
    const epoch = this.graphEpoch;

    if (btn.hasAttribute("data-fc-paragraph")) {
      const enabled = this.port.onToggleParagraphFocus
        ? this.port.onToggleParagraphFocus()
        : (this.localParagraphFocus = !this.localParagraphFocus);
      btn.setAttribute("aria-pressed", String(enabled));
      this.render();
      return;
    }
    if (btn.hasAttribute("data-fc-last-stop")) {
      const session = this.session;
      const anchor = session.lastBlockUuid ? { uuid: session.lastBlockUuid } : null;
      void this.restoreAnchor(anchor, session);
      return;
    }
    if (btn.hasAttribute("data-fc-retry-work")) {
      if (this.session.lastBlockUuid) void this.restoreAnchor({ uuid: this.session.lastBlockUuid }, this.session);
      else void this.navigateWork(this.session);
      return;
    }
    if (btn.hasAttribute("data-fc-zoom")) {
      const more = btn.closest("details");
      if (more) more.open = false;
      this.port.onOpenStage();
      return;
    }
    if (btn.hasAttribute("data-fc-peek")) {
      this.peekId = this.snapshot?.inbox.find(row => row.pocket === "sweep" && !row.cooled)?.id ?? null;
      this.render();
      return;
    }
    if (btn.dataset.fcSweepDone) {
      const inboxId = btn.dataset.fcSweepDone;
      this.saving = true;
      void this.port
        .dispatch({ type: "sweep-complete", inboxId, disposition: "done" })
        .then((next) => {
          if (this.disposed || epoch !== this.graphEpoch) return;
          if (!next || next.inbox.some(row => row.id === inboxId && !row.cooled)) {
            this.port.notify("未能确认划掉，请稍后再试", "warning");
            return;
          }
          this.peekId = null;
          this.syncFromSnapshot(next);
          this.render();
          this.port.notify("已从清单划掉，日记原文保留", "success");
        })
        .catch(() => { if (!this.disposed && epoch === this.graphEpoch) this.port.notify("还没划掉，请稍后再试", "warning"); })
        .finally(() => { this.saving = false; });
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
      const owner = this.session.id;
      void this.captureCurrentAnchor().then((anchor) => {
        if (this.disposed || epoch !== this.graphEpoch || this.session?.id !== owner || this.port.isComposing?.()) return;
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
      const owner = this.session.id;
      const doc = btn.ownerDocument;
      const route = pageOf(doc);
      const readGraph = this.port.readGraphId;
      void Promise.all([this.captureCurrentAnchor(), readGraph?.().catch(() => null)]).then(([anchor, graph]) => {
        if (this.disposed || epoch !== this.graphEpoch || this.session?.id !== owner || this.port.isComposing?.() || pageOf(doc) !== route) return;
        if (readGraph && !graph) {
          this.port.notify("暂时无法确认当前图谱", "warning");
          return;
        }
        this.anchor = anchor;
        const key = JSON.stringify([owner, graph, this.session.projectWorkKey, this.session.workRef, route, anchor?.uuid]);
        this.stopSource = { key, graph: graph ?? null, route, label: pageLabel(route) };
        this.stopInput = this.drafts.get(key)?.text ?? "";
        this.slip = "pause";
        this.render();
        this.el?.querySelector<HTMLTextAreaElement>('textarea[name="stopNote"]')?.focus();
      });
      return;
    }
    if (btn.hasAttribute("data-fc-use-draft")) {
      const input = this.el?.querySelector<HTMLTextAreaElement>('textarea[name="stopNote"]');
      const draft = this.alternateDraft();
      if (input && !input.value && draft) {
        input.value = draft.text;
        this.changeStop(draft.text);
        (btn as HTMLElement).hidden = true;
        this.wrapStopLine();
        input.focus();
      }
      return;
    }
    if (btn.hasAttribute("data-fc-leave")) {
      void this.pauseWithStop("", this.anchor);
      return;
    }
    if (btn.hasAttribute("data-fc-resume")) {
      void this.resume(this.session);
      return;
    }
    if (btn.hasAttribute("data-fc-finish")) {
      void this.finish(this.session);
    }
  };

  private async resume(session: ActiveFocusSession): Promise<void> {
    this.saving = true;
    try {
      if (!await this.dispatchTime({ type: "resume-focus" })) return;
      const active = this.session;
      if (this.disposed || active?.id !== session.id || active.status !== "running" || this.port.isComposing?.()) return;
      if (active.lastBlockUuid) {
        await this.restoreAnchor({ uuid: active.lastBlockUuid }, active);
      } else if (active.workRef || active.projectWorkKey) {
        await this.navigateWork(active);
      }
    } finally { this.saving = false; }
  }

  private async finish(session: ActiveFocusSession): Promise<void> {
    this.saving = true;
    try {
      if (!await this.dispatchTime({
        type: "finish-focus",
        sessionId: session.id,
        ...(session.stopNote ? { stopNote: session.stopNote } : {}),
        ...(session.lastBlockUuid ? { lastBlockUuid: session.lastBlockUuid } : {}),
      })) return;
      if (this.disposed || this.session) return;
      const restored = this.exit?.id === session.id && await this.exit.result;
      if (this.disposed || this.session) return;
      this.exit = null;
      this.port.notify(restored ? "专注已结束，已恢复专注前现场" : "专注已结束", "success");
    } finally { this.saving = false; }
  }

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229 || this.port.isComposing?.() || this.saving || !this.slip) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      this.closeSlip(true);
    } else if (
      this.slip === "pause"
      && event.key === "Enter"
      && (event.target as Element | null)?.tagName === "TEXTAREA"
    ) {
      event.preventDefault();
      event.stopPropagation();
      (event.target as HTMLTextAreaElement).form?.requestSubmit();
    }
  };

  private onSubmit = (event: SubmitEvent): void => {
    event.preventDefault();
    if (this.port.isComposing?.() || this.saving || this.slip !== "pause") return;
    const form = event.target as HTMLFormElement | null;
    if (!form?.hasAttribute("data-fc-pause-form")) return;
    const raw = form.querySelector<HTMLTextAreaElement>('textarea[name="stopNote"]')?.value ?? "";
    const value = raw.trim();
    if (!value) {
      this.port.notify("写一句停点，或点「先走」直接暂停", "warning");
      return;
    }
    this.changeStop(raw);
    if (/[\r\n]/u.test(value)) {
      this.port.notify("停点只记一句，请去掉换行再保存", "warning");
      return;
    }
    void this.pauseWithStop(value, this.anchor);
  };

  private async pauseWithStop(stopNote: string, anchor: FocusAnchor | null): Promise<void> {
    if (!this.session) return;
    const sessionId = this.session.id;
    const source = this.stopSource;
    this.saving = true;
    try {
      const valid = async () => {
        if (!source || (this.port.readGraphId && await this.port.readGraphId().catch(() => null) !== source.graph)) return false;
        const doc = targetDocument();
        return !!doc && !this.disposed && this.session?.id === sessionId && !this.port.isComposing?.()
          && source === this.stopSource && pageOf(doc) === source.route;
      };
      if (!await valid()) {
        this.port.notify("页面已切换，停点没有写入", "warning");
        return;
      }
      if (!await this.dispatchTime({
        type: "pause-focus",
        sessionId,
        ...(stopNote ? { stopNote } : {}),
        ...(anchor?.uuid ? { lastBlockUuid: anchor.uuid } : {}),
      })) return;
      if (this.disposed || this.session?.id !== sessionId || this.session.status !== "paused") return;
      if (stopNote && this.session.stopNote !== stopNote) {
        this.port.notify("已暂停，停点尚未确认，请保留这句话", "warning");
        return;
      }
      if (stopNote && this.port.onSaveStop) {
        const saved = await valid() && await Promise.resolve().then(() => this.port.onSaveStop!(this.session!, stopNote, anchor)).catch(() => false);
        if (this.disposed || this.session?.id !== sessionId) return;
        if (saved !== true) {
          this.port.notify("已暂停，原页停点未确认。文字还在，可重试", "warning");
          return;
        }
        this.port.notify("已暂停，停点已写入原页", "success");
      }
      if (stopNote && this.stopInput.trim() !== stopNote) return;
      if (stopNote) {
        this.changeStop("");
        this.suggestion = null;
      }
      this.closeSlip(false);
      if (!stopNote && anchor?.uuid && this.port.onReadAnchorDraft) {
        const line = await this.port.onReadAnchorDraft(anchor.uuid, this.session).catch(() => undefined);
        if (!this.disposed && this.session?.id === sessionId && line && source) {
          this.suggestion = { ...source, text: line };
          if (!this.port.isComposing?.() && !this.slip) this.render();
        }
      }
    } finally {
      this.saving = false;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.unwatchPaper?.();
    this.drafts.clear();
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
