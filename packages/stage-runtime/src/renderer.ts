import { bindDock, openingCadence, renderDock, type Cadence } from "./cadence-dock.ts";
import { bindClosureKeys, inventoryPosition, replaceDecision, rovingSelection, showPane, singleColumn } from "./closure-pane.ts";
import { bindLocalLayers, bookmark, createDeskHistory, deskLabel, planRoot, restoreBookmark, sameAddress,
  type DeskAddress, type DeskFrame } from "./stage-navigation.ts";
import { CLOSURE_CSS } from "./closure-css.ts";
import { DAILY_CSS } from "./views/daily-css.ts";
import { createAttentionPapers } from "./views/attention.ts";
import { syncShutdownForm } from "./views/shutdown-view.ts";
import { createFieldDrafts, type DraftRevision } from "./field-drafts.ts";
import { captureText, escapeText as esc, sculpt } from "./keyword-sculpt.ts";
import { THEME_CSS } from "./theme-tokens.ts";
import { PLANNING_CSS } from "./planning-css.ts";
import { MOMENT_CSS } from "./moment-css.ts";
import { ATTENTION_CSS } from "./attention-css.ts";
import { renderDayPlan, type PendingFriction } from "./views/day-plan.ts";
import { bindRowTools, collapseRowTools } from "./views/row-tools.ts";
import { renderWeekPlan } from "./views/week-plan.ts";
import { resolveWork, withWorkRef } from "./work-target.ts";
import { DEFAULT_SWEEP_WINDOW_TIME } from "./inbox-classifier.ts";
import { areaDomainLabel, defaultAreaPositionForRole, focusRoleLabel } from "./pulse.ts";
import {
  WORK_RESUME_RESTART_DAYS,
  buildWorkbenchRestartDeck,
  buildWorkRestartDeck,
} from "./restart-deck.ts";
import { proposalReview } from "./proposal-review.ts";
import { areaScope, createReturnSheet, RETURN_SHEET_CSS } from "./return-sheet.ts";
import { parseChildKeys, renderProjectChildren } from "./project-children.ts";
import { datedDestination, recordedDate, shortDate, statedDate } from "./attention-facts.ts";
import { REFLECTION_CSS, createReflectionView, type MountedReflectionView } from "./reflection-view.ts";
import { reflectToday } from "./reflection.ts";
import {
  buildSlotFrictionPrompt,
  destinationLabel,
  offsetDate,
  dateKey,
  dateLabel,
} from "./time-model.ts";
import type {
  ActiveFocusSession,
  StageViewTab,
  TimeSlotId,
  TimeUserAction,
} from "./time-types.ts";
import type {
  StageAdvancementItem,
  StageAreaDomain,
  StageAreaNode,
  StageFocusRole,
  StageGhostProposal,
  StageInboxFlowLedgerEntry,
  StageInboxPocket,
  StageInboxViewItem,
  StageProjectNode,
  StageSnapshot,
  StageUserAction,
  StageViewportSource,
  StageWorkTarget,
  StageZoomLevel,
} from "./types.ts";

export interface StageViewPort {
  source: StageViewportSource;
  retryConnection?(): Promise<void>;
  onOpenJournal?(): boolean | Promise<boolean>;
  /** In-memory, scoped by the host to the current graph. Never a persistence receipt. */
  drafts?: Map<string, string>;
  readProjectFreeNotes?(input: { graphId: string; date: string }): Promise<readonly {
    blockUuid: string; text: string; at: number; title?: string;
  }[]>;
  dispatch(action: StageUserAction): Promise<StageSnapshot | void> | StageSnapshot | void;
  onOpenWork?(project: StageProjectNode): void | Promise<void>;
  onOpenInLogseq?(project: StageProjectNode): void | Promise<void>;
  onOpenInDsh?(target: StageWorkTarget): void | Promise<void>;
  onOpenTargetInLogseq?(target: StageWorkTarget): void | Promise<void>;
  onDiscussInDsh?(summary: string, snapshot: StageSnapshot): void | Promise<void>;
  onPromoteTodo?(item: StageAdvancementItem, project: StageProjectNode | null): void | Promise<void>;
  onQuoteToChat?(text: string): void;
  onOpenStandalone?(url: string): void;
  onRequestClose?(): void;
  onFocusStarted?(session: ActiveFocusSession): void | Promise<void>;
  /** Optional header label for open-work button (e.g. "在 DSH 打开" / "回到 Logseq 原文"). */
  openWorkLabel?: string;
  /** Optional label for the direct DSH handoff button (defaults to "在 DSH 打开"). */
  openDshLabel?: string;
  showStandaloneButton?: boolean;
  showCloseButton?: boolean;
}

export interface MountedStageView {
  update(snapshot: StageSnapshot): void;
  focusZoomOut(): void;
  dispose(): void;
}

export const STAGE_VIEW_CSS = [THEME_CSS, PLANNING_CSS, REFLECTION_CSS, ATTENTION_CSS, MOMENT_CSS, RETURN_SHEET_CSS, CLOSURE_CSS, DAILY_CSS].join("\n");

export function stageRenderSignature(snapshot: StageSnapshot): string {
  return JSON.stringify(snapshot, (key, value) => (key === "generatedAt" || key === "checkedAt" ? undefined : value));
}

// A work key serializes its graph ID. The rest of the address may itself contain "|".
function areaAndProject(value: string): [string, string] {
  const cut = value.indexOf("|");
  return cut < 0 ? [value, ""] : [value.slice(0, cut), value.slice(cut + 1)];
}

function pocketLabel(pocket: StageInboxPocket) {
  return { sweep: "小尾巴", commit: "别忘", spark: "想法" }[pocket];
}

function showSignal(item: StageProjectNode | StageAreaNode) {
  // A dated update in the footer is stronger evidence than a second recency badge.
  return item.signalLabel && item.tone === "amber";
}

function topHostDocument(doc?: Document | null): Document | null {
  try {
    return doc?.defaultView?.top?.document ?? (typeof window !== "undefined" ? window.top?.document ?? null : null);
  } catch {
    return null;
  }
}

function detectDarkTheme(doc?: Document | null): boolean {
  const candidates = [doc, topHostDocument(doc), typeof document !== "undefined" ? document : null];
  for (const candidate of candidates) {
    const html = candidate?.documentElement;
    if (!html) continue;
    const wbTheme = html.dataset.wbTheme;
    if (wbTheme === "dark") return true;
    if (wbTheme === "light") return false;
    if (html.classList.contains("dark") || html.classList.contains("dark-theme") || html.dataset.theme === "dark") return true;
    if (html.classList.contains("light") || html.classList.contains("white-theme") || html.dataset.theme === "light") return false;
  }
  // Default to warm charcoal only when the host has no explicit paper preference.
  return true;
}

export function mountSharedStageView(container: HTMLElement, port: StageViewPort): MountedStageView {
  const ownerDoc = container.ownerDocument ?? (typeof document !== "undefined" ? document : null);
  const root = (ownerDoc ?? document).createElement("div");
  root.className = "tcs-root";
  root.dataset.activeTab = "season";
  let surfaceOverride: "auto" | "light" | "dark" = "auto";
  const applySurfaceTheme = () => {
    const theme = surfaceOverride === "auto" ? (detectDarkTheme(ownerDoc) ? "dark" : "light") : surfaceOverride;
    root.dataset.theme = theme;
    const surfaceBtn = root.querySelector<HTMLButtonElement>("[data-tcs-surface-toggle]");
    if (surfaceBtn) {
      surfaceBtn.textContent = theme === "dark" ? "暖炭" : "浅纸";
      surfaceBtn.title = theme === "dark" ? "当前暗纸深色，点击切至暖白宣纸" : "当前暖白宣纸，点击切至暗纸深色";
    }
  };
  applySurfaceTheme();

  let styleEl: HTMLStyleElement | null = null;
  if (ownerDoc) {
    const existingStyle = ownerDoc.getElementById("tcs-shared-stage-style");
    if (existingStyle) {
      if (existingStyle.textContent !== STAGE_VIEW_CSS) existingStyle.textContent = STAGE_VIEW_CSS;
    } else {
      styleEl = ownerDoc.createElement("style");
      styleEl.id = "tcs-shared-stage-style";
      styleEl.textContent = STAGE_VIEW_CSS;
      ownerDoc.head.appendChild(styleEl);
    }
  }

  let themeObserver: MutationObserver | null = null;
  if (typeof MutationObserver === "function") {
    themeObserver = new MutationObserver(() => {
      if (surfaceOverride === "auto") applySurfaceTheme();
    });
    if (ownerDoc?.documentElement) {
      themeObserver.observe(ownerDoc.documentElement, { attributes: true, attributeFilter: ["data-wb-theme", "data-theme", "class"] });
    }
    const topDoc = topHostDocument(ownerDoc);
    if (topDoc?.documentElement && topDoc !== ownerDoc) {
      themeObserver.observe(topDoc.documentElement, { attributes: true, attributeFilter: ["data-wb-theme", "data-theme", "class"] });
    }
  }

  root.innerHTML = `
    <div class="tcs-bar">
      <button type="button" class="tcs-btn tcs-btn-ghost" data-stage-back hidden>返回</button>
      <time data-time-caption hidden></time>
      <time data-reflect-date hidden></time>
      <button type="button" class="tcs-btn tcs-btn-ghost" data-close-reflect hidden>合上</button>
      <div class="tcs-bar-left">
        <div class="tcs-tabs" role="tablist" aria-label="时间视野切换">
          <button type="button" class="tcs-tab is-active" role="tab" data-tcs-tab="season">领域</button>
          <button type="button" class="tcs-tab" role="tab" data-tcs-tab="week">本周</button>
          <button type="button" class="tcs-tab" role="tab" data-tcs-tab="today">今日</button>
          <button type="button" class="tcs-tab" role="tab" data-tcs-tab="reflect" hidden>手记</button>
        </div>
        <button type="button" class="tcs-btn" data-tcs-zoom-out disabled>返回</button>
        <div class="tcs-bc" data-tcs-bc></div>
      </div>
      <div class="tcs-bar-right">
        <button type="button" class="tcs-btn tcs-btn-ghost" data-open-planning hidden>完整安排</button>
        <button type="button" class="tcs-btn tcs-btn-ghost" data-open-changes hidden>看变化</button>
        <button type="button" class="tcs-btn tcs-btn-ghost" data-tcs-discuss title="${port.onDiscussInDsh ? "在 DSH 讨论当前画面" : "向 Agent 讨论当前画面"}">${port.onDiscussInDsh ? "在 DSH 讨论" : "向 Agent 讨论"}</button>
        <button type="button" class="tcs-btn tcs-btn-ghost" data-tcs-coldstart title="按现有工作重新分组，确认之前不改变原分类">重新分组</button>
        <button type="button" class="tcs-btn tcs-btn-ghost" data-tcs-undo style="display:none">撤销</button>
        <button type="button" class="tcs-btn tcs-btn-ghost" data-tcs-toggle-inbox title="收件">收件</button>
        <button type="button" class="tcs-btn tcs-btn-ghost" data-tcs-surface-toggle>${root.dataset.theme === "dark" ? "暖炭" : "浅纸"}</button>
        ${port.showStandaloneButton ? `<button type="button" class="tcs-btn tcs-btn-ghost" data-tcs-popout title="在独立浏览器窗口打开">独立窗</button>` : ""}
        ${port.showCloseButton ? `<button type="button" class="tcs-btn tcs-btn-ghost" data-tcs-close title="退出工作台" aria-label="退出工作台">退出</button>` : ""}
      </div>
    </div>
    <div class="tcs-connection" data-tcs-connection hidden role="status">
      <span data-connection-message></span>
      ${port.retryConnection ? `<button type="button" class="tcs-btn tcs-btn-ghost" data-retry-connection>重新连接</button>` : ""}
    </div>
    <div class="tcs-body">
      <div class="tcs-stage-wrap">
        <div class="tcs-legend" data-tcs-legend>
          <div class="tcs-legend-group">
            <span class="tcs-legend-item"><span class="tcs-dot" style="background:var(--tcs-primary)"></span>本季主线</span>
            <span class="tcs-legend-item"><span aria-hidden="true" style="height:2px;width:9px;background:var(--tcs-dusk)"></span>主线待调整</span>
            <span class="tcs-legend-item"><span class="tcs-dot" style="background:var(--tcs-success)"></span>近期活跃</span>
            <span class="tcs-legend-item"><span class="tcs-dot" style="border:1.5px dashed var(--tcs-primary);background:color-mix(in srgb, var(--tcs-primary) 24%, transparent)"></span>建议</span>
          </div>
          <span data-tcs-hint style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></span>
        </div>
        <div class="tcs-stage" data-tcs-stage></div>
        ${renderDock()}
        <div class="tcs-radar" data-tcs-radar style="display:none"></div>
        <div class="tcs-change-pill" data-tcs-pill style="display:none"></div>
        <div class="tcs-toast" role="status" aria-live="polite" data-tcs-toast style="display:none"></div>
        <div class="tcs-l3-overlay" data-tcs-l3 style="display:none"></div>
      </div>
      <aside class="tcs-inbox-pane" data-tcs-inbox-pane>
        <div class="tcs-inbox-head">
          <span style="font-weight:600">收件 <span data-tcs-inbox-count class="tcs-badge tcs-badge-mist" style="margin-left:4px"></span></span>
          <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-close-inbox>收起</button>
          <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-refine-inbox-ai title="使用已配置的轻量模型梳理拆分与归类建议（仅提示不改原笔记）">AI 轻梳理</button>
        </div>
        <div class="tcs-pocket-tabs" data-tcs-inbox-tabs></div>
        <div class="tcs-inbox-sub" data-tcs-inbox-sub hidden></div>
        <div data-tcs-inbox-diag></div>
        <div class="tcs-inbox-list" data-tcs-inbox-list></div>
      </aside>
      <svg class="tcs-tether-svg" data-tcs-tether></svg>
    </div>
    <div class="tcs-restart-overlay" data-tcs-restart style="display:none"></div>
    <div class="tcs-restart-overlay" data-exit-warning hidden>
      <div role="alertdialog" aria-modal="true" aria-label="还有未保存的文字" class="tcs-exit-sheet">
        <p>还有未保存的文字，退出后不能恢复。</p>
        <div class="tcs-restart-foot">
          <button type="button" class="tcs-btn tcs-btn-primary" data-keep-writing>继续编辑</button>
          <button type="button" class="tcs-btn tcs-btn-ghost" data-discard-exit>放弃草稿并退出</button>
        </div>
      </div>
    </div>
  `;

  container.replaceChildren(root);
  bindRowTools(root);
  applySurfaceTheme();

  const reflectDate = root.querySelector<HTMLElement>("[data-reflect-date]")!;
  const closeReflect = root.querySelector<HTMLButtonElement>("[data-close-reflect]")!;
  const zoomOutBtn = root.querySelector<HTMLButtonElement>("[data-tcs-zoom-out]")!;
  const bcEl = root.querySelector<HTMLElement>("[data-tcs-bc]")!;
  const discussBtn = root.querySelector<HTMLButtonElement>("[data-tcs-discuss]")!;
  const coldStartBtn = root.querySelector<HTMLButtonElement>("[data-tcs-coldstart]")!;
  const undoBtn = root.querySelector<HTMLButtonElement>("[data-tcs-undo]")!;
  const inboxToggleBtn = root.querySelector<HTMLButtonElement>("[data-tcs-toggle-inbox]")!;
  const changesBtn = root.querySelector<HTMLButtonElement>("[data-open-changes]")!;
  const popoutBtn = root.querySelector<HTMLButtonElement>("[data-tcs-popout]");
  const closeBtn = root.querySelector<HTMLButtonElement>("[data-tcs-close]");
  const legendEl = root.querySelector<HTMLElement>("[data-tcs-legend]")!;
  const hintEl = root.querySelector<HTMLElement>("[data-tcs-hint]")!;
  const stageEl = root.querySelector<HTMLElement>("[data-tcs-stage]")!;
  const radarEl = root.querySelector<HTMLElement>("[data-tcs-radar]")!;
  const pillEl = root.querySelector<HTMLElement>("[data-tcs-pill]")!;
  const toastEl = root.querySelector<HTMLElement>("[data-tcs-toast]")!;
  const l3El = root.querySelector<HTMLElement>("[data-tcs-l3]")!;
  const restartEl = root.querySelector<HTMLElement>("[data-tcs-restart]")!;
  const inboxPaneEl = root.querySelector<HTMLElement>("[data-tcs-inbox-pane]")!;
  const inboxCountEl = root.querySelector<HTMLElement>("[data-tcs-inbox-count]")!;
  const inboxTabsEl = root.querySelector<HTMLElement>("[data-tcs-inbox-tabs]")!;
  const inboxSubEl = root.querySelector<HTMLElement>("[data-tcs-inbox-sub]")!;
  const inboxDiagEl = root.querySelector<HTMLElement>("[data-tcs-inbox-diag]")!;
  const inboxListEl = root.querySelector<HTMLElement>("[data-tcs-inbox-list]")!;
  const tetherSvg = root.querySelector<SVGSVGElement>("[data-tcs-tether]")!;
  const bodyEl = root.querySelector<HTMLElement>(".tcs-body")!;

  const connectionEl = root.querySelector<HTMLElement>("[data-tcs-connection]")!;
  const connectionMessage = connectionEl.querySelector<HTMLElement>("[data-connection-message]")!;
  const sessionDrafts = new Map<string, string>();
  const drafts = createFieldDrafts(root, () => port.drafts ?? sessionDrafts);
  for (const type of ["input", "compositionstart", "compositionend"]) {
    root.addEventListener(type, () => syncShutdownForm(root, drafts.composing));
  }
  const markCadence = bindDock(root);
  const timeCaption = root.querySelector<HTMLTimeElement>("[data-time-caption]")!;
  const planningBtn = root.querySelector<HTMLButtonElement>("[data-open-planning]")!;
  let cadence: Cadence | null = null;
  let snapshot: StageSnapshot | null = null;
  let pendingSnapshot: StageSnapshot | null = null;
  let userDispatchDepth = 0;
  let lastRenderSignature = "";
  let prevViewKey = "";
  let prevZoomLevel: StageZoomLevel = 0;
  let hoveredInboxId: string | null = null;
  let draggingInboxId: string | null = null;
  let inboxCollapsed = true;
  let lastActiveTab: StageViewTab = "season";
  let reflectionView: MountedReflectionView | null = null;
  let activeInboxTab: "sweep" | "commit" | "spark" | "ledger" = "sweep";
  let userPickedInboxTab = false;
  let refiningAi = false;
  let finishingFocusInline = false;
  let dayViewMode: "today" | "tomorrow" = "today";
  let pendingFriction: PendingFriction | null = null;
  let recentlySolidifiedIds = new Set<string>();
  let recentlyPlacedIds = new Set<string>();
  let beaconTimer: ReturnType<typeof setTimeout> | null = null;
  let ledgerConflict: StageSnapshot["ledgerConflict"];

  let toastTimer: ReturnType<typeof setTimeout> | null = null;
  let areaDrag: { areaId: string; startX: number; startY: number; origX: number; origY: number } | null = null;
  let disposed = false;

  const clearFeedback = () => {
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = null;
    toastEl.style.display = "none";
    toastEl.textContent = "";
  };

  const showToast = (msg: string) => {
    if (returnSheet.alert(msg)) return;
    toastEl.textContent = msg;
    toastEl.style.display = "flex";
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.style.display = "none";
    }, 3600);
  };

  const isEditingInsideStage = (): boolean => {
    const active = ownerDoc?.activeElement ?? (typeof document !== "undefined" ? document.activeElement : null);
    if (!active || !root.contains(active)) return false;
    const tag = active.tagName;
    if (tag === "TEXTAREA") return true;
    if (tag === "INPUT") {
      const type = ((active as HTMLInputElement).type || "text").toLowerCase();
      return !["checkbox", "radio", "button", "submit", "reset", "file"].includes(type);
    }
    return (active as HTMLElement).isContentEditable === true;
  };

  // A toggle is not idempotent. Two clicks before the first acknowledgement
  // may otherwise mark the row done and immediately undo the same decision.
  const toggling = new Set<string>();
  const runAction = async (action: StageUserAction, toast?: string, draft?: DraftRevision) => {
    if (disposed || drafts.composing || !drafts.begin(draft)) return false;
    const toggle = action.type !== "time" ? undefined
      : action.action.type === "toggle-day-item-done" ? "day:" + action.action.itemId
        : action.action.type === "toggle-week-move-state" ? "week:" + action.action.moveId : undefined;
    if (toggle && toggling.has(toggle)) return false;
    if (toggle) toggling.add(toggle);
    const owner = cadence;
    userDispatchDepth += 1;
    let confirmed = false;
    try {
      if (draft && action.type === "time" &&
        (action.action.type === "place-day-item" || action.action.type === "add-week-move")) {
        action = { type: "time", action: drafts.attach(draft, action.action) };
      }
      const res = await port.dispatch(withWorkRef(snapshot, action));
      if (!res || (res.connection?.status === "offline" && action.type !== "set-viewport")) {
        showToast("未收到保存确认，请先核对再重试");
        return false;
      }
      if (action.type === "undo-ledger-entry") {
        ledgerConflict = res.ledgerConflict;
        if (!disposed && ledgerConflict) {
          // A repeat refusal can have exactly the same remote signature after local cancellation.
          lastRenderSignature = "";
          pendingSnapshot = null;
          clearFeedback();
          update(res);
          return false;
        }
      }
      confirmed = true;
      drafts.finish(draft, true);
      if (!disposed) {
        pendingSnapshot = null;
        update(res);
        if (toast && cadence === owner) showToast(toast);
      }
      return true;
    } catch (err) {
      if (!disposed) showToast(err instanceof Error ? err.message : "未能保存，请稍后重试");
      return false;
    } finally {
      if (toggle) toggling.delete(toggle);
      if (!confirmed) drafts.finish(draft, false);
      userDispatchDepth = Math.max(0, userDispatchDepth - 1);
    }
  };
  connectionEl.querySelector<HTMLButtonElement>("[data-retry-connection]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      await port.retryConnection?.();
    } catch {
      showToast("仍未连接。输入还在，可以稍后再试。");
    } finally {
      button.disabled = false;
    }
  });

  const promoting = new Set<string>();
  let starting = false;
  const startTimer = async (action: Extract<TimeUserAction, { type: "start-focus" }>) => {
    if (!snapshot || starting || drafts.composing) return;
    if (snapshot.time?.activeFocus) {
      showToast("已有一段计时，请先在安排里结束它。");
      return;
    }
    starting = true;
    try {
      const res = await port.dispatch(withWorkRef(snapshot, { type: "time", action }));
      if (disposed) return;
      if (res) update(res);
      const active = res?.time?.activeFocus;
      if (!active || res?.connection?.status === "offline" || (action.dayItemId && active.dayItemId !== action.dayItemId)) {
        showToast("计时未获确认，请先核对安排。");
      } else if (port.onFocusStarted) {
        await port.onFocusStarted(active);
      } else {
        showToast(`已开始计时：${active.title}`);
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : "未能开始计时");
    } finally {
      starting = false;
    }
  };

  const findArea = (id: string | null): StageAreaNode | undefined =>
    id && snapshot ? snapshot.areas.find((a) => a.id === id) : undefined;
  const findProject = (areaId: string | null, projKey: string | null): StageProjectNode | undefined => {
    const area = findArea(areaId);
    if (area && projKey) return area.projects.find((p) => p.workKey === projKey);
    if (!snapshot || !projKey) return undefined;
    for (const a of snapshot.areas) {
      const found = a.projects.find((p) => p.workKey === projKey);
      if (found) return found;
    }
    return undefined;
  };

  const returnSheet = createReturnSheet({
    element: restartEl,
    current: () => disposed ? null : snapshot,
    composing: () => drafts.composing,
    save: (action) => runAction(action),
    ...(port.onOpenTargetInLogseq ? { open: (target: StageWorkTarget) => port.onOpenTargetInLogseq!(target) } : {}),
    find: () => openPlan("season"),
    notice: showToast,
  });

  function review(domain: "area" | "week", ids: string[]) {
    const preview = snapshot && proposalReview(snapshot, domain, ids);
    if (preview) returnSheet.show(preview);
    else showToast("安排或范围已变，请逐项核对。");
  }

  const drawL2Lines = () => {
    const svg = stageEl.querySelector<SVGSVGElement>("[data-tcs-l2-svg]");
    const wrap = stageEl.querySelector<HTMLElement>("[data-tcs-l2-wrap]");
    const parent = stageEl.querySelector<HTMLElement>("[data-tcs-l2-parent]");
    if (!svg || !wrap || !parent) return;
    const cRect = wrap.getBoundingClientRect();
    const pRect = parent.getBoundingClientRect();
    const sx = pRect.right - cRect.left;
    const sy = pRect.top + pRect.height / 2 - cRect.top;
    const nodes = wrap.querySelectorAll<HTMLElement>("[data-tcs-l2-branch]");
    const out: string[] = [];
    nodes.forEach((node) => {
      const r = node.getBoundingClientRect();
      const ex = r.left - cRect.left;
      const ey = r.top + r.height / 2 - cRect.top;
      const mx = sx + (ex - sx) * 0.52;
      const d = `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ey}, ${ex} ${ey}`;
      const isGhost = node.dataset.tcsGhost === "true";
      out.push(
        isGhost
          ? `<path d="${d}" fill="none" stroke="var(--tcs-primary)" stroke-width="1.8" stroke-dasharray="5 4" opacity="0.86" />`
          : `<path d="${d}" fill="none" stroke="var(--tcs-border)" stroke-width="1.5" />`,
      );
    });
    svg.innerHTML = out.join("");
  };

  const drawTethers = () => {
    if (!snapshot || snapshot.viewport.zoomLevel === 3) {
      tetherSvg.innerHTML = "";
      return;
    }
    const activeId = hoveredInboxId ?? snapshot.viewport.selectedInboxId;
    if (!activeId) {
      tetherSvg.innerHTML = "";
      return;
    }
    const item = snapshot.inbox.find((i) => i.id === activeId);
    const srcEl = inboxListEl.querySelector<HTMLElement>(`[data-inbox-id="${CSS.escape(activeId)}"]`);
    if (!item || !srcEl) {
      tetherSvg.innerHTML = "";
      return;
    }
    const bodyRect = bodyEl.getBoundingClientRect();
    const srcRect = srcEl.getBoundingClientRect();
    const targets = snapshot.viewport.zoomLevel === 0 ? item.matchAreaIds : item.matchProjectWorkKeys;
    const paths: string[] = [];

    for (const targetId of targets) {
      const dstEl = stageEl.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(targetId)}"]`);
      if (!dstEl) continue;
      const dstRect = dstEl.getBoundingClientRect();
      const x1 = srcRect.left - bodyRect.left;
      const y1 = srcRect.top + srcRect.height / 2 - bodyRect.top;
      const x2 = dstRect.right - bodyRect.left;
      const y2 = dstRect.top + dstRect.height / 2 - bodyRect.top;
      const dx = Math.max(50, Math.abs(x1 - x2) * 0.42);
      const d = `M ${x1} ${y1} C ${x1 - dx} ${y1}, ${x2 + dx} ${y2}, ${x2} ${y2}`;
      paths.push(
        `<path d="${d}" fill="none" stroke="var(--tcs-warning)" stroke-width="2" opacity="0.78" class="tcs-dash-flow" />` +
          `<circle cx="${x2}" cy="${y2}" r="4" fill="var(--tcs-warning)" opacity="0.92" />` +
          `<circle cx="${x1}" cy="${y1}" r="3.5" fill="var(--tcs-warning)" opacity="0.92" />`,
      );
    }
    tetherSvg.innerHTML = paths.join("");
  };

  const applyResonanceClasses = () => {
    if (!snapshot) return;
    const activeId = hoveredInboxId ?? snapshot.viewport.selectedInboxId;
    const item = activeId ? snapshot.inbox.find((i) => i.id === activeId) : undefined;
    stageEl.querySelectorAll<HTMLElement>("[data-node-id]").forEach((el) => {
      const nid = el.dataset.nodeId ?? "";
      const hit = Boolean(item && (item.matchAreaIds.includes(nid) || item.matchProjectWorkKeys.includes(nid)));
      el.classList.toggle("tcs-amber-resonate", hit);
    });
  };

  const renderPresence = (targetId: string): string => {
    if (!snapshot) return "";
    const p = snapshot.presence.find((x) => x.targetId === targetId);
    if (!p) return "";
    const label = p.status === "thinking" ? `${p.agent} 正在看这里并思考…` : `${p.agent} 正在看这里`;
    return `<div class="tcs-presence"><span class="tcs-dot" style="background:currentColor"></span><span>${esc(label)}</span></div>`;
  };

  const badgeClassForTone = (tone: StageAreaNode["tone"]): string => {
    if (tone === "mismatch") return "tcs-badge-mismatch";
    if (tone === "amber") return "tcs-badge-amber";
    if (tone === "teal") return "tcs-badge-teal";
    return "tcs-badge-mist";
  };

  const toneClassFor = (tone: StageAreaNode["tone"]): string => {
    if (tone === "mismatch") return "tcs-tone-mismatch";
    if (tone === "amber") return "tcs-tone-amber";
    if (tone === "teal") return "tcs-tone-teal";
    return "";
  };

  const renderColdStart = (proposal: StageGhostProposal) => {
    const drafts = proposal.proposedAreas ?? [];
    const dormantDrafts = proposal.proposedDormantAreas ?? [];
    const unassigned = proposal.unassignedTitles ?? [];
    hintEl.textContent = "确认之前，原来的分类不变。";
    stageEl.innerHTML = `
      <div class="tcs-l1-wrap tcs-anim-out">
        <div class="tcs-tone-ghost" style="border-radius:13px;padding:14px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
          <div>
            <div style="font-weight:600;color:var(--tcs-primary)">先分成 ${drafts.length} 个领域</div>
            <div style="font-size:12px;color:var(--tcs-muted);margin-top:2px;">${snapshot?.areas.length || snapshot?.dormantAreas.length
              ? "确认后将替换现有的领域、归类和季度设置。日记原文不变。"
              : "按现有工作整理。可以先合并相近的领域，日记原文不变。"}</div>
          </div>
          <div style="display:flex;gap:7px;">
            <button type="button" class="tcs-btn tcs-btn-sm" data-cs-dismiss="${esc(proposal.id)}">放弃</button>
            <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-cs-commit="${esc(proposal.id)}">确认这些领域</button>
          </div>
        </div>
        <div class="tcs-grid">
          ${drafts
            .map(
              (d, idx) => `
            <div class="tcs-tone-ghost tcs-anim-sprout ${d.domain === "life" ? "tcs-domain-life" : ""}" style="animation-delay:${idx * 90}ms;border-radius:13px;padding:13px;display:flex;flex-direction:column;justify-content:space-between;gap:10px;">
              <div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:6px;flex-wrap:wrap;">
                  <strong style="font-size:13.5px">${esc(d.name)}</strong>
                  <div style="display:flex;gap:4px;flex-wrap:wrap;">
                    <span class="tcs-badge ${d.focusRole === "main" ? "tcs-badge-main" : "tcs-badge-ghost"}">${esc(focusRoleLabel(d.focusRole ?? "side"))}</span>
                    ${d.domain === "life" ? `<span class="tcs-badge tcs-badge-mist">生活</span>` : ""}
                    <span class="tcs-badge tcs-badge-mist">${d.workKeys.length} 项</span>
                  </div>
                </div>
                ${d.quarterGoal ? `<div style="font-size:11.5px;color:var(--tcs-muted);margin-bottom:4px;">目标：${esc(d.quarterGoal)}</div>` : ""}
                ${d.antiGoal ? `<div style="font-size:11.5px;color:var(--tcs-muted);margin-bottom:4px;">明确不做：${esc(d.antiGoal)}</div>` : ""}
                ${d.weeklyMinimum ? `<div style="font-size:11.5px;color:var(--tcs-muted);margin-bottom:4px;">周底线：${esc(d.weeklyMinimum)}</div>` : ""}
                <div style="display:flex;flex-wrap:wrap;gap:5px;">
                  ${d.anchorTitles.map((t) => `<span style="font-size:11.5px;padding:2px 7px;border-radius:6px;background:var(--tcs-card);border:1px solid var(--tcs-card-border)">${esc(t)}</span>`).join("")}
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;padding-top:7px;border-top:1px solid var(--tcs-card-border);font-size:11.5px;">
                ${
                  idx > 0 && drafts[idx - 1]
                    ? `<button type="button" class="tcs-btn-ghost" style="border:none;background:none;color:var(--tcs-primary);cursor:pointer;padding:0;" data-cs-merge="${esc(proposal.id)}|${esc(d.id)}|${esc(drafts[idx - 1]!.id)}">合并进「${esc(drafts[idx - 1]!.name.slice(0, 6))}」</button>`
                    : `<span style="color:var(--tcs-muted)"></span>`
                }
                <button type="button" style="border:none;background:none;color:var(--tcs-muted);cursor:pointer;padding:0;" data-cs-drop="${esc(proposal.id)}|${esc(d.id)}">移入暂放</button>
              </div>
            </div>`,
            )
            .join("")}
        </div>
        ${
          dormantDrafts.length > 0
            ? `<div style="border-radius:11px;border:1px solid var(--tcs-card-border);background:color-mix(in srgb,var(--tcs-card) 86%,transparent);padding:12px;">
                <div style="font-size:11.5px;color:var(--tcs-muted);margin-bottom:7px;">暂放的领域，之后可以再拿回来：</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;">
                  ${dormantDrafts.map((d) => `<span style="font-size:11.5px;padding:3px 8px;border-radius:7px;background:var(--tcs-bg);border:1px solid var(--tcs-card-border);color:var(--tcs-fg)">${esc(d.name)}${d.domain === "life" ? " · 生活" : ""}（${d.workKeys.length} 项）</span>`).join("")}
                </div>
              </div>`
            : ""
        }
        ${
          unassigned.length > 0
            ? `<div style="border-radius:11px;border:1px solid var(--tcs-card-border);background:color-mix(in srgb,var(--tcs-card) 80%,transparent);padding:12px;">
                <div style="font-size:11.5px;color:var(--tcs-muted);margin-bottom:7px;">先不分类：</div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;">
                  ${unassigned.map((t) => `<span style="font-size:11.5px;padding:3px 8px;border-radius:7px;background:var(--tcs-bg);border:1px solid var(--tcs-card-border);color:var(--tcs-muted)">${esc(t)}</span>`).join("")}
                </div>
              </div>`
            : ""
        }
      </div>
    `;
  };

  const renderL0 = (snap: StageSnapshot, animCls: string) => {
    hintEl.textContent = "";
    if (snap.areas.length === 0 && snap.dormantAreas.length === 0) {
      stageEl.innerHTML = `
        <div class="tcs-empty ${animCls}">
          <div style="font-size:17px;font-weight:500">${snap.catalogCount ? `${snap.catalogCount} 项工作尚未分组` : "还没有项目"}</div>
          ${snap.catalogCount ? '<button type="button" class="tcs-btn tcs-btn-primary" data-tcs-empty-coldstart>预览分组</button>'
            : port.onOpenJournal ? '<button type="button" class="tcs-link" data-journal>只写日记</button>' : ""}
        </div>
      `;
      return;
    }

    const highlightSet = new Set(snap.highlights.map((h) => h.targetId));
    const cards = snap.areas
      .map((area) => {
        const toneCls = toneClassFor(area.tone);
        const badgeCls = badgeClassForTone(area.tone);
        const roleCls =
          area.focusRole === "main"
            ? "tcs-role-main"
            : area.focusRole === "maintenance"
              ? "tcs-role-maintenance"
              : "";
        const domainCls = area.domain === "life" ? "tcs-domain-life" : "";
        const areaGhosts = snap.ghostProposals.filter((g) => g.areaId === area.id || g.targetAreaId === area.id);
        const roleProposal = areaGhosts.find((g) => g.kind === "propose-area-role");
        const hi = highlightSet.has(area.id) ? "tcs-highlight-ring" : "";
        return `
          <div class="tcs-area-card ${roleCls} ${domainCls} ${toneCls} ${hi}"
            data-node-id="${esc(area.id)}"
            data-area-open="${esc(area.id)}"
            data-drop-area="${esc(area.id)}"
            style="left:${area.pos.x}px;top:${area.pos.y}px;">
            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:6px;margin-bottom:5px;">
              <div style="display:flex;align-items:center;gap:4px;min-width:0;">
                <span class="tcs-drag-handle" data-area-drag="${esc(area.id)}" title="拖动调整位置">⋮⋮</span>
                <strong style="font-size:13.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(area.name)}</strong>
              </div>
              <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
                <span class="tcs-badge ${area.focusRole === "main" ? "tcs-badge-main" : "tcs-badge-mist"}">${esc(focusRoleLabel(area.focusRole))}</span>
                ${area.domain === "life" ? `<span class="tcs-badge tcs-badge-mist">生活</span>` : ""}
              </div>
            </div>
            <div style="font-size:11.5px;color:var(--tcs-muted);display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
              <span>${esc(area.pulseLabel)}</span>
              <span>${area.projects.length} 项${area.inboxMatchCount > 0 ? ` · 可能相关的收件 ${area.inboxMatchCount}` : ""}</span>
            </div>
            ${showSignal(area) ? `<div style="margin-bottom:6px;"><span class="tcs-badge ${badgeCls}">${esc(area.signalLabel)}</span></div>` : ""}
            ${area.mismatch ? `<div class="tcs-mismatch-note">${esc(area.mismatch.summary)}</div>` : ""}
            ${area.focusRole === "main" && area.quarterGoal ? `<div class="tcs-meta-line">目标：${esc(area.quarterGoal)}</div>` : ""}
            ${area.focusRole === "maintenance" && area.weeklyMinimum ? `<div class="tcs-meta-line">周底线：${esc(area.weeklyMinimum)}</div>` : ""}
            <div>
              ${area.projects
                .slice(0, 3)
                .map((p) => {
                  const dot =
                    p.tone === "teal" ? "var(--tcs-success)" : p.tone === "amber" ? "var(--tcs-warning)" : "var(--tcs-muted)";
                  return `
                    <div class="tcs-mini-row" data-project-open="${esc(area.id)}|${esc(p.workKey)}">
                      <div style="display:flex;align-items:center;gap:6px;min-width:0;">
                        <span class="tcs-dot" style="background:${dot}"></span>
                        <span style="font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(p.title)}</span>
                      </div>
                      <span style="font-size:11px;color:var(--tcs-muted)">查看</span>
                    </div>`;
                })
                .join("")}
              ${
                roleProposal
                  ? `<div class="tcs-tone-ghost" data-ghost-id="${esc(roleProposal.id)}" style="margin-top:7px;padding:6px 8px;border-radius:7px;font-size:11.5px;">
                      <div style="font-weight:600;color:var(--tcs-primary)">建议调整</div>
                      <div style="color:var(--tcs-fg);margin-top:2px;">${esc(roleProposal.title)}</div>
                      <div style="color:var(--tcs-muted);margin-top:2px;">${esc(roleProposal.reason)}</div>
                      <div style="display:flex;justify-content:flex-end;gap:5px;margin-top:6px;">
                        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-dismiss-ghost="${esc(roleProposal.id)}">先不用</button>
                        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-area-open="${esc(area.id)}">查看范围</button>
                      </div>
                    </div>`
                  : areaGhosts.length > 0
                    ? `<div class="tcs-tone-ghost" style="margin-top:7px;padding:4px 8px;border-radius:7px;font-size:11.5px;color:var(--tcs-primary);display:flex;justify-content:space-between;">
                        <span>${areaGhosts.length} 条建议待定</span><span>进入</span>
                      </div>`
                    : ""
              }
            </div>
            ${area.annotation ? `<div class="tcs-badge-ghost" style="margin-top:8px;padding:5px 8px;border-radius:7px;font-size:11.5px;">注：${esc(area.annotation)}</div>` : ""}
            ${renderPresence(area.id)}
          </div>
        `;
      })
      .join("");

    const estimatedCardHeight = (area: StageAreaNode): number => {
      let h = 112 + Math.min(3, area.projects.length) * 38;
      if (showSignal(area)) h += 28;
      if (area.mismatch) h += 54;
      if (area.focusRole === "main" && area.quarterGoal) h += 38;
      if (area.focusRole === "maintenance" && area.weeklyMinimum) h += 38;
      if (area.annotation) h += 38;
      const areaGhosts = snap.ghostProposals.filter((g) => g.areaId === area.id || g.targetAreaId === area.id);
      if (areaGhosts.some((g) => g.kind === "propose-area-role")) h += 110;
      else if (areaGhosts.length > 0) h += 38;
      return Math.max(256, h);
    };
    const boardHeight = snap.areas.reduce(
      (maxH, area) => Math.max(maxH, Math.round(area.pos.y + estimatedCardHeight(area) + 24)),
      460,
    );
    const boardWidth = snap.areas.reduce(
      (maxW, area) => Math.max(maxW, Math.round(area.pos.x + 296)),
      640,
    );

    const dormantHtml = `
        <div class="tcs-dormant-bar">
          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
            ${snap.dormantAreas.length > 0 ? `<span>搁置 / 休眠：</span>` : ""}
            ${snap.dormantAreas
              .map(
                (d) =>
                  `<button type="button" class="tcs-btn tcs-btn-sm" data-unpark-area="${esc(d.id)}" title="点击唤醒">${esc(d.name)}${d.domain === "life" ? " · 生活" : ""} · ${d.parked ? "已搁置" : `${d.recencyDays}天`}</button>`,
              )
              .join("")}
            ${snap.unassignedWorks.length > 0 ? `<span style="margin-left:${snap.dormantAreas.length > 0 ? "6px" : "0"}">暂放未归类：${snap.unassignedWorks.length} 项</span>` : ""}
            ${snap.dormantAreas.length === 0 && snap.unassignedWorks.length === 0 ? `<span>当前活跃领域：${snap.areas.length} 个</span>` : ""}
          </div>
          <div style="display:flex;align-items:center;gap:8px;">
            ${snap.areas.length > 0 ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-tidy-l0 title="整理领域位置">整理排布</button>` : ""}
          </div>
        </div>`;

    stageEl.innerHTML = `<div class="tcs-l0-shell ${animCls}"><div class="tcs-l0-board" style="min-height:${boardHeight}px;min-width:${boardWidth}px;">${cards}</div>${dormantHtml}</div>`;
  };

  const renderL1 = (snap: StageSnapshot, animCls: string) => {
    const area = findArea(snap.viewport.areaId);
    if (!area) {
      renderL0(snap, animCls);
      return;
    }
    hintEl.textContent = "";
    const highlightSet = new Set(snap.highlights.map((h) => h.targetId));
    const neighbors = snap.areas.filter((a) => a.id !== area.id);
    const areaGhosts = snap.ghostProposals.filter((g) => g.areaId === area.id && !g.projectWorkKey && g.kind !== "propose-area-role");
    const roleGhosts = snap.ghostProposals.filter((g) => g.areaId === area.id && g.kind === "propose-area-role");
    const roleOptions: Array<{ role: StageFocusRole; label: string }> = [
      { role: "main", label: "设为主线" },
      { role: "side", label: "支线" },
      { role: "maintenance", label: "维护" },
      { role: "parked", label: "搁置" },
    ];

    stageEl.innerHTML = `
      <div class="tcs-l1-wrap ${animCls}">
        ${
          neighbors.length > 0
            ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                <span style="font-size:11.5px;color:var(--tcs-muted)">周边领域：</span>
                ${neighbors.map((n) => `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-pill" data-area-open="${esc(n.id)}">${esc(n.name)}</button>`).join("")}
              </div>`
            : ""
        }
        <div class="tcs-l1-hero ${area.domain === "life" ? "tcs-domain-life" : ""} ${highlightSet.has(area.id) ? "tcs-highlight-ring" : ""}" data-node-id="${esc(area.id)}">
          <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:12px;">
            <div>
              <div style="font-size:11.5px;color:var(--tcs-muted)">领域 · ${esc(areaDomainLabel(area.domain))}</div>
              <div style="font-size:17px;font-weight:600;margin-top:2px;">${esc(area.name)}</div>
              <div style="font-size:12px;color:var(--tcs-muted);margin-top:3px;">${esc(area.pulseLabel)} · ${area.projects.length} 项工作</div>
            </div>
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
              <span class="tcs-badge ${area.focusRole === "main" ? "tcs-badge-main" : "tcs-badge-mist"}">${esc(focusRoleLabel(area.focusRole))}</span>
              ${showSignal(area) ? `<span class="tcs-badge ${badgeClassForTone(area.tone)}">${esc(area.signalLabel)}</span>` : ""}
            </div>
          </div>
          ${area.mismatch ? `<div class="tcs-mismatch-note">${esc(area.mismatch.summary)}</div>` : ""}
          ${area.quarterGoal ? `<div class="tcs-meta-line">季度目标：${esc(area.quarterGoal)}</div>` : ""}
          ${area.antiGoal ? `<div class="tcs-meta-line">明确不做：${esc(area.antiGoal)}</div>` : ""}
          ${area.weeklyMinimum ? `<div class="tcs-meta-line">每周底线：${esc(area.weeklyMinimum)}</div>` : ""}
          <div class="tcs-role-bar" style="justify-content:space-between;">
            <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
              ${roleOptions.filter((option) => option.role !== area.focusRole)
                .map(
                  (opt) =>
                    `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-set-role="${esc(area.id)}|${opt.role}">${opt.label}</button>`,
                )
                .join("")}
              <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-set-domain="${esc(area.id)}|${area.domain === "work" ? "life" : "work"}">切至${area.domain === "work" ? "生活" : "工作"}</button>
            </div>
            ${
              area.areaWorkRef && (port.onOpenInDsh || port.onOpenTargetInLogseq)
                ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    ${area.areaDirectory ? `<span class="tcs-badge tcs-badge-mist">已绑定目录</span>` : ""}
                    ${port.onOpenTargetInLogseq && area.areaWorkRef.kind === "logseq" ? `<button type="button" class="tcs-btn tcs-btn-sm" data-open-logseq-area="${esc(area.id)}">领域原文</button>` : ""}
                    ${port.onOpenInDsh ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-open-dsh-area="${esc(area.id)}">${esc(port.source === "dsh" ? "进入领域对话" : "在 DSH 打开此领域")}</button>` : ""}
                  </div>`
                : ""
            }
          </div>
          ${roleGhosts
            .map(
              (g) => `
              <div class="tcs-tone-ghost" data-ghost-id="${esc(g.id)}" style="margin-top:10px;padding:9px 11px;border-radius:9px;">
                <div style="font-size:12px;font-weight:600;color:var(--tcs-primary)">${esc(g.agent)} 提议调整：${esc(g.title)}</div>
                <div style="font-size:11.5px;color:var(--tcs-muted);margin-top:3px;">${esc(g.reason)}</div>
                <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:7px;">
                  <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-dismiss-ghost="${esc(g.id)}">先不用</button>
                  <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-accept-ghost="${esc(g.id)}">查看影响</button>
                </div>
              </div>`,
            )
            .join("")}
          ${area.annotation ? `<div class="tcs-badge-ghost" style="margin-top:10px;padding:6px 10px;border-radius:8px;font-size:12px;">注：${esc(area.annotation)}</div>` : ""}
          ${renderPresence(area.id)}
        </div>

        <div class="tcs-grid">
          ${area.projects
            .map((p) => {
              const toneCls = toneClassFor(p.tone);
              const badgeCls = badgeClassForTone(p.tone);
              const pGhosts = snap.ghostProposals.filter((g) => g.projectWorkKey === p.workKey);
              const hi = highlightSet.has(p.workKey) ? "tcs-highlight-ring" : "";
              const activeAdvCount = p.advancements.filter((a) => a.state === "active").length;
              const secHtml =
                p.secondaryAreas.length > 0
                  ? `<div class="tcs-secondary-row">${p.secondaryAreas
                      .map((ref) =>
                        ref.areaId && snap.areas.some((a) => a.id === ref.areaId)
                          ? `<button type="button" class="tcs-secondary-chip" data-sec-area-open="${esc(ref.areaId)}" title="切换到关联领域">另关联：${esc(ref.areaName)}</button>`
                          : `<span class="tcs-secondary-chip" style="cursor:default;">另关联：${esc(ref.areaName)}</span>`,
                      )
                      .join("")}</div>`
                  : "";
              const dshLabel = port.source === "dsh" ? "进入对话" : (port.openDshLabel ?? "在 DSH 打开");
              return `
                <div class="tcs-proj-card ${toneCls} ${hi}"
                  data-node-id="${esc(p.workKey)}"
                  data-project-open="${esc(area.id)}|${esc(p.workKey)}"
                  data-drop-project="${esc(area.id)}|${esc(p.workKey)}">
                  <div>
                    <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:6px;">
                      <strong style="font-size:13.5px">${esc(p.title)}</strong>
                      ${showSignal(p) ? `<span class="tcs-badge ${badgeCls}">${esc(p.signalLabel)}</span>` : ""}
                    </div>
                    <div class="tcs-card-sub">${esc(p.subtitle)}</div>
                    ${secHtml}
                  </div>
                  <div>
                    <div class="tcs-card-foot">
                      <span>${esc(p.pulseLabel)}${p.childWorks.length > 0 ? ` · ${p.childWorks.length} 子项` : activeAdvCount > 0 ? ` · ${activeAdvCount} 项待办` : ""}</span>
                      ${port.onOpenInDsh ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-open-dsh-proj="${esc(area.id)}|${esc(p.workKey)}">${esc(dshLabel)}</button>` : ""}
                    </div>
                    ${pGhosts.length > 0 ? `<div class="tcs-tone-ghost" style="margin-top:8px;padding:5px 8px;border-radius:7px;font-size:11.5px;color:var(--tcs-primary);display:flex;justify-content:space-between;"><span>${pGhosts.length} 条建议待确认</span><span>查看</span></div>` : ""}
                  </div>
                  ${renderPresence(p.workKey)}
                </div>
              `;
            })
            .join("")}

          ${area.areaAdvancements
            .map(
              (adv) => `
              <div class="tcs-proj-card ${recentlySolidifiedIds.has(adv.id) ? "tcs-anim-solidify" : ""}" style="cursor:default;">
                <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:5px;">
                  <strong style="font-size:13px;${adv.state === "done" ? "text-decoration:line-through;opacity:0.6;" : ""}">${esc(adv.title)}</strong>
                  <span class="tcs-badge ${adv.state === "done" ? "tcs-badge-mist" : "tcs-badge-teal"}">${adv.state === "done" ? "已完成" : "待办"}</span>
                </div>
                <div style="font-size:11.5px;color:var(--tcs-muted);margin-bottom:10px;">${esc(adv.reason || "待办")}</div>
                <div style="display:flex;justify-content:flex-end;gap:6px;">
                  <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-toggle-adv="${esc(adv.id)}">${adv.state === "done" ? "重新打开" : "标记完成"}</button>
                  ${port.onPromoteTodo && area.areaWorkRef?.kind === "logseq" && !adv.promotedToLogseqAt && !promoting.has(adv.id) ? `<button type="button" class="tcs-btn tcs-btn-sm" data-promote-adv="${esc(adv.id)}">写入 Logseq TODO</button>` : ""}
                </div>
              </div>`,
            )
            .join("")}

          ${areaGhosts
            .map(
              (g, idx) => `
              <div class="tcs-tone-ghost tcs-anim-sprout" data-ghost-id="${esc(g.id)}" style="animation-delay:${idx * 120}ms;border-radius:13px;padding:14px;display:flex;flex-direction:column;justify-content:space-between;gap:10px;">
                <div>
                  <span class="tcs-badge tcs-badge-ghost" style="margin-bottom:6px;">${esc(g.agent)} 建议</span>
                  <div style="font-weight:600;font-size:13.5px;">${esc(g.title)}</div>
                  <div style="font-size:12px;color:var(--tcs-muted);margin-top:4px;">${esc(g.reason)}</div>
                </div>
                <div style="display:flex;justify-content:flex-end;gap:6px;padding-top:8px;border-top:1px solid var(--tcs-card-border);">
                  <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-dismiss-ghost="${esc(g.id)}">先不用</button>
                  <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-accept-ghost="${esc(g.id)}">✓ 留下</button>
                </div>
              </div>`,
            )
            .join("")}
        </div>
        ${
          area.crossAreaProjects.length > 0
            ? `<div class="tcs-cross-box">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:9px;">
                  <span style="font-size:12px;font-weight:600;color:var(--tcs-muted)">跨领域关联（${area.crossAreaProjects.length}）</span>
                  <span style="font-size:11px;color:var(--tcs-muted)">主归属在其他领域 · 不重复计入本领域负荷 · 点击进入同一工作对象</span>
                </div>
                <div class="tcs-grid">
                  ${area.crossAreaProjects
                    .map((ref) => {
                      const dshLabel = port.source === "dsh" ? "进入对话" : (port.openDshLabel ?? "在 DSH 打开");
                      return `
                        <div class="tcs-cross-card" data-project-open="${esc(ref.primaryAreaId)}|${esc(ref.workKey)}">
                          <div>
                            <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:5px;">
                              <strong style="font-size:13px">${esc(ref.title)}</strong>
                              <span class="tcs-badge tcs-badge-mist">主归：${esc(ref.primaryAreaName)}</span>
                            </div>
                            <div class="tcs-card-sub" style="margin-bottom:4px;">${esc(ref.subtitle)}</div>
                          </div>
                          <div class="tcs-card-foot" style="padding-top:6px;">
                            <span>${esc(ref.pulseLabel)}${ref.childCount > 0 ? ` · ${ref.childCount} 子项` : ""}</span>
                            ${port.onOpenInDsh ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-open-dsh-cross="${esc(ref.primaryAreaId)}|${esc(ref.workKey)}">${esc(dshLabel)}</button>` : `<span>查看 L2</span>`}
                          </div>
                        </div>`;
                    })
                    .join("")}
                </div>
              </div>`
            : ""
        }
      </div>
    `;
  };

  const renderL2 = (snap: StageSnapshot, animCls: string) => {
    const area = findArea(snap.viewport.areaId);
    const proj = findProject(snap.viewport.areaId, snap.viewport.projectWorkKey);
    if (!area || !proj) {
      renderL1(snap, animCls);
      return;
    }
    hintEl.textContent = "";
    const highlightSet = new Set(snap.highlights.map((h) => h.targetId));
    const ghosts = snap.ghostProposals.filter((g) => g.projectWorkKey === proj.workKey);
    const showSeparateDshBtn = Boolean(port.onOpenInDsh && port.source !== "dsh");
    const dshLabel = port.openDshLabel ?? "在 DSH 打开";
    const childDshLabel = port.source === "dsh" ? "进入对话" : dshLabel;
    const secHtml =
      proj.secondaryAreas.length > 0
        ? `<div class="tcs-secondary-row" style="margin-top:8px;margin-bottom:0;">${proj.secondaryAreas
            .map((ref) =>
              ref.areaId && snap.areas.some((a) => a.id === ref.areaId)
                ? `<button type="button" class="tcs-secondary-chip" data-sec-area-open="${esc(ref.areaId)}">另关联：${esc(ref.areaName)}</button>`
                : `<span class="tcs-secondary-chip" style="cursor:default;">另关联：${esc(ref.areaName)}</span>`,
            )
            .join("")}</div>`
        : "";

    stageEl.innerHTML = `
      <div class="tcs-l2-wrap ${animCls}" data-tcs-l2-wrap>
        <svg class="tcs-l2-svg" data-tcs-l2-svg></svg>
        <div class="tcs-l2-flex">
          <div class="tcs-l2-parent ${highlightSet.has(proj.workKey) ? "tcs-highlight-ring" : ""}"
            data-tcs-l2-parent
            data-node-id="${esc(proj.workKey)}"
            data-drop-project="${esc(area.id)}|${esc(proj.workKey)}">
            <div style="font-size:11px;color:var(--tcs-muted);margin-bottom:4px;">${esc(area.name)} · 项目</div>
            <div style="font-size:15px;font-weight:600;">${esc(proj.title)}</div>
            <div class="tcs-card-sub" style="margin-top:5px;margin-bottom:0;">${esc(proj.subtitle)}</div>
            ${secHtml}
            <div style="margin-top:10px;padding-top:9px;border-top:1px solid var(--tcs-card-border);font-size:11.5px;color:var(--tcs-muted);">${esc(proj.pulseLabel)}</div>
            <div style="margin-top:10px;display:flex;flex-wrap:wrap;gap:6px;">
              ${showSeparateDshBtn ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-l2-open-dsh>${esc(dshLabel)}</button>` : ""}
              ${port.onOpenWork ? `<button type="button" class="tcs-btn tcs-btn-sm ${showSeparateDshBtn ? "" : "tcs-btn-primary"}" data-l2-open-work>${esc(port.openWorkLabel ?? "进入此工作")}</button>` : ""}
              ${port.onOpenInLogseq ? `<button type="button" class="tcs-btn tcs-btn-sm" data-l2-open-logseq>Logseq 原文</button>` : ""}
              ${proj.recencyDays >= WORK_RESUME_RESTART_DAYS ? `<button type="button" class="tcs-btn tcs-btn-sm" data-l2-restart="${esc(proj.workKey)}">上次停在哪</button>` : ""}
              ${port.onQuoteToChat ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-l2-quote>引用到对话</button>` : ""}
            </div>
            ${proj.annotation ? `<div class="tcs-badge-ghost" style="margin-top:9px;padding:5px 8px;border-radius:7px;font-size:11.5px;">注：${esc(proj.annotation)}</div>` : ""}
            ${renderPresence(proj.workKey)}
          </div>

          <div class="tcs-l2-children">
            ${renderProjectChildren(proj, { logseq: Boolean(port.onOpenTargetInLogseq), dsh: port.onOpenInDsh ? childDshLabel : null }, esc)}
            ${
              proj.childWorks.length > 0 && (proj.advancements.length > 0 || ghosts.length > 0)
                ? `<div class="tcs-branch-section" style="margin-top:6px;"><span>下一步</span></div>`
                : ""
            }
            ${proj.advancements
              .map(
                (adv) => `
                <div class="tcs-l2-node ${recentlySolidifiedIds.has(adv.id) ? "tcs-anim-solidify" : ""}" data-tcs-l2-branch data-l3-open="${esc(adv.id)}" style="cursor:pointer;">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;">
                    <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                      <span class="tcs-dot" style="background:${adv.state === "done" ? "var(--tcs-muted)" : "var(--tcs-success)"}"></span>
                      <span style="font-size:12.5px;font-weight:500;${adv.state === "done" ? "text-decoration:line-through;opacity:0.62;" : ""}">${esc(adv.title)}</span>
                    </div>
                    <span class="tcs-badge ${adv.promotedToLogseqAt ? "tcs-badge-teal" : adv.state === "done" ? "tcs-badge-mist" : "tcs-badge-ghost"}">
                      ${adv.promotedToLogseqAt ? "已入 Logseq" : adv.state === "done" ? "已完成" : "待办"}
                    </span>
                  </div>
                  <div style="margin-top:5px;padding-left:14px;font-size:11.5px;color:var(--tcs-muted);display:flex;align-items:center;justify-content:space-between;gap:8px;">
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${esc(adv.reason || "待办")}</span>
                    <span style="color:var(--tcs-primary);flex-shrink:0;">查看</span>
                  </div>
                </div>`,
              )
              .join("")}

            ${ghosts
              .map(
                (g, idx) => `
                <div class="tcs-l2-node tcs-tone-ghost tcs-anim-sprout" data-tcs-l2-branch data-tcs-ghost="true" data-ghost-id="${esc(g.id)}" style="animation-delay:${idx * 130}ms;">
                  <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:8px;margin-bottom:4px;">
                    <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                      <span class="tcs-dot" style="background:var(--tcs-primary)"></span>
                      <strong style="font-size:12.5px;">${esc(g.title)}</strong>
                    </div>
                    <span class="tcs-badge tcs-badge-ghost">${esc(g.agent)} 建议</span>
                  </div>
                  <div style="padding-left:14px;font-size:11.5px;color:var(--tcs-muted);margin-bottom:9px;">${esc(g.reason)}</div>
                  <div style="padding-left:14px;display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;">
                    ${
                      g.sourceInboxText
                        ? `<span class="tcs-badge tcs-badge-amber">源自 Inbox：${esc(g.sourceInboxText.slice(0, 14))}…</span>`
                        : `<span style="font-size:11px;color:var(--tcs-muted)">草稿 · 尚未采用</span>`
                    }
                    <div style="display:flex;gap:5px;">
                      <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-dismiss-ghost="${esc(g.id)}">先不用</button>
                      <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-accept-ghost="${esc(g.id)}">✓ 留下</button>
                    </div>
                  </div>
                </div>`,
              )
              .join("")}
          </div>
        </div>
      </div>
    `;
  };

  const isSweepWindowActive = (sweepWindowTime = DEFAULT_SWEEP_WINDOW_TIME): boolean => {
    const [hh, mm] = sweepWindowTime.split(":").map(Number);
    const nowDt = new Date();
    const curMin = nowDt.getHours() * 60 + nowDt.getMinutes();
    const targetMin = (Number.isFinite(hh) ? hh! : 17) * 60 + (Number.isFinite(mm) ? mm! : 15);
    return curMin >= Math.max(0, targetMin - 15);
  };

  const formatShortTime = (ms: number): string => {
    const d = new Date(ms);
    const mm = String(d.getMonth() + 1).padStart(2, "0");
    const dd = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const min = String(d.getMinutes()).padStart(2, "0");
    return `${mm}-${dd} ${hh}:${min}`;
  };

  const renderInbox = (snap: StageSnapshot) => {
    if (snap.connection?.status === "offline" && !snap.connection.lastSyncedAt) {
      inboxCountEl.textContent = "";
      inboxSubEl.hidden = false;
      inboxSubEl.textContent = "伴随服务未连接，暂时读不到收件。";
      inboxTabsEl.replaceChildren();
      inboxDiagEl.replaceChildren();
      inboxListEl.replaceChildren();
      return;
    }
    const activeItems = snap.inbox.filter((i) => !i.cooled);
    const cooledItems = snap.inbox.filter((i) => i.cooled);
    const sweepItems = activeItems.filter((i) => i.pocket === "sweep");
    const commitItems = activeItems.filter((i) => i.pocket === "commit");
    const sparkItems = activeItems.filter((i) => i.pocket === "spark");
    const today = snap.time?.today ?? dateKey();
    const ledgerItems: StageInboxFlowLedgerEntry[] = snap.flowLedger ?? [];
    const pockets = snap.inboxPockets;
    const sweepWindowTime = pockets?.sweepWindowTime ?? DEFAULT_SWEEP_WINDOW_TIME;

    if (!userPickedInboxTab) {
      if (sweepItems.length > 0) activeInboxTab = "sweep";
      else if (commitItems.length > 0) activeInboxTab = "commit";
      else if (sparkItems.length > 0) activeInboxTab = "spark";
      else if (ledgerItems.length > 0) activeInboxTab = "ledger";
      else activeInboxTab = "sweep";
    }

    inboxCountEl.textContent = String(activeItems.length);
    const refineBtn = root.querySelector<HTMLButtonElement>("[data-refine-inbox-ai]");
    if (refineBtn) {
      refineBtn.disabled = refiningAi || activeItems.length === 0;
      refineBtn.textContent = refiningAi ? "梳理中..." : "AI 轻梳理";
    }

    inboxTabsEl.innerHTML = `
      <button type="button" class="tcs-pocket-tab ${activeInboxTab === "sweep" ? "is-active" : ""} ${isSweepWindowActive(sweepWindowTime) && sweepItems.length > 0 ? "is-alert" : ""}" data-inbox-tab="sweep">小尾巴 ${sweepItems.length}</button>
      <button type="button" class="tcs-pocket-tab ${activeInboxTab === "commit" ? "is-active" : ""} ${(pockets?.commitOverload ?? false) ? "is-alert" : ""}" data-inbox-tab="commit">别忘 ${commitItems.length}</button>
      <button type="button" class="tcs-pocket-tab ${activeInboxTab === "spark" ? "is-active" : ""}" data-inbox-tab="spark">想法 ${sparkItems.length}</button>
      <button type="button" class="tcs-pocket-tab ${activeInboxTab === "ledger" ? "is-active" : ""}" data-inbox-tab="ledger">去向 ${ledgerItems.filter((e) => !e.undone).length}</button>
    `;

    const focusedArea = findArea(snap.viewport.areaId);
    const focusedProjKey = snap.viewport.projectWorkKey;
    inboxSubEl.textContent = activeInboxTab === "ledger" ? "最近 7 天" : "";
    inboxSubEl.hidden = !inboxSubEl.textContent;

    const diagNotices: string[] = [];
    const icloudDiag = snap.inboxDiagnostics?.icloud;
    if (icloudDiag && icloudDiag.status === "permission-denied") {
      diagNotices.push(`
        <div class="tcs-diag-notice">
          <div style="font-weight:600">iCloud 语音目录暂未授权</div>
          <div style="color:var(--tcs-muted);margin-top:3px;">${esc(icloudDiag.guidance ?? icloudDiag.message ?? "请在系统设置开启文件与文件夹权限。")}</div>
        </div>
      `);
    } else if (icloudDiag && (icloudDiag.evictedCount ?? 0) > 0) {
      diagNotices.push(`
        <div class="tcs-diag-notice">
          <div style="font-weight:600">发现 ${icloudDiag.evictedCount} 条 iCloud 云端占位语音</div>
          <div style="color:var(--tcs-muted);margin-top:3px;">${esc(icloudDiag.guidance ?? icloudDiag.message ?? "已自动触发下载，建议在 Finder 右键 TaskCopilotInbox 选择「保持下载」。")}</div>
        </div>
      `);
    }
    if ((pockets?.pendingJournalCount ?? 0) > 0) {
      diagNotices.push(`
        <div class="tcs-diag-notice">
          <div style="font-weight:600">${pockets!.pendingJournalCount} 条还没写进日记</div>
          <div style="color:var(--tcs-muted);margin-top:2px;">打开 Logseq 后将补写到原记录日。</div>
        </div>
      `);
    }
    inboxDiagEl.innerHTML = diagNotices.join("");

    if (activeInboxTab === "ledger") {
      if (ledgerItems.length === 0) {
        inboxListEl.innerHTML = `<div style="padding:18px;text-align:center;font-size:12px;color:var(--tcs-muted)">近 7 天没有移出的收件</div>`;
        return;
      }
      const renderEntry = (entry: StageInboxFlowLedgerEntry) => `
          <div class="tcs-ledger-row ${entry.undone ? "is-undone" : ""}">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;">
              <span class="tcs-badge tcs-badge-teal">${esc(entry.destinationLabel)}</span>
              <span style="font-size:10.5px;color:var(--tcs-muted);">${esc(formatShortTime(entry.at))}</span>
            </div>
            <div style="font-size:12px;line-height:1.4;">${sculpt(captureText(entry.text))}</div>
            <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;font-size:10.5px;color:var(--tcs-muted);">
              <span>${esc(entry.sourceLabel.replace(/^Logseq 日记/u, "日记"))} · ${esc(pocketLabel(entry.fromPocket))}</span>
              ${
                ledgerConflict?.entryId === entry.id && !entry.undone ? "" : !entry.undone
                  ? `<button type="button" class="tcs-inbox-chip-btn" data-undo-ledger="${esc(entry.id)}">撤回</button>`
                  : `<span>${entry.keptDestination ? "已放回收件，未改原处" : "已撤回"}</span>`
              }
            </div>
            ${ledgerConflict?.entryId === entry.id && !entry.undone ? `<div class="tcs-diag-notice" role="alert">
              <div>${esc(ledgerConflict.message)}</div>
              <div class="tcs-inbox-actions">
                <button type="button" class="tcs-inbox-chip-btn" data-ledger-cancel>取消</button>
                <button type="button" class="tcs-inbox-chip-btn is-primary" data-ledger-keep="${esc(entry.id)}">仅放回收件</button>
              </div></div>` : ""}
          </div>`;
      const active = ledgerItems.filter((entry) => !entry.undone);
      const withdrawn = ledgerItems.filter((entry) => entry.undone);
      const open = Boolean(inboxListEl.querySelector("details[data-withdrawn][open]"));
      inboxListEl.innerHTML = active.map(renderEntry).join("") + (withdrawn.length
        ? `<details class="tcs-cooled-box" data-withdrawn${open ? " open" : ""}>
          <summary>已撤回（${withdrawn.length}）</summary>
          ${withdrawn.map(renderEntry).join("")}
        </details>` : "");
      return;
    }

    const renderAiHint = (item: StageInboxViewItem): string => {
      const hint = item.aiHint;
      if (!hint) return "";
      const suggestDiff = hint.suggestedPocket && hint.suggestedPocket !== item.pocket;
      return `
        <div class="tcs-ai-hint">
          <div style="color:var(--tcs-primary);font-weight:600;">AI 轻梳理${hint.summary ? ` · ${esc(hint.summary)}` : ""}</div>
          ${hint.reason ? `<div style="color:var(--tcs-muted);">${esc(hint.reason)}</div>` : ""}
          ${
            hint.splitCandidates && hint.splitCandidates.length >= 2
              ? `<div style="color:var(--tcs-muted);">建议拆分：${hint.splitCandidates.map((s) => esc(s)).join(" / ")}</div>`
              : ""
          }
          ${
            suggestDiff
              ? `<div><button type="button" class="tcs-inbox-chip-btn is-primary" data-move-pocket="${esc(item.id)}|${hint.suggestedPocket}">移到${esc(pocketLabel(hint.suggestedPocket!))}</button></div>`
              : ""
          }
        </div>
      `;
    };

    const renderCard = (item: StageInboxViewItem, bubbled: boolean, dimmed: boolean) => {
      const selected = snap.viewport.selectedInboxId === item.id;
      const areaTags = item.matchAreaIds
        .map((id) => snap.areas.find((a) => a.id === id)?.name)
        .filter((n): n is string => Boolean(n));

      const statusBadges: string[] = [];
      const due = item.pocket === "commit" ? statedDate(item) : undefined;
      const recorded = recordedDate(item);
      if (due) statusBadges.push(`<span class="tcs-restart-line-meta">提到 ${esc(datedDestination(due, today))}</span>`);
      if ((item.carryoverDays ?? 0) >= 2) {
        statusBadges.push(`<span class="tcs-badge tcs-badge-mismatch">已顺延 ${item.carryoverDays} 天</span>`);
      } else if (item.carryoverDays === 1) {
        statusBadges.push(`<span class="tcs-badge tcs-badge-mist">已顺延 1 天</span>`);
      }
      if (item.sprouting && item.threadLabel && !item.threadLabel.endsWith("连续思考簇")) {
        statusBadges.push(`<span class="tcs-badge tcs-badge-teal">${esc(item.threadLabel.replace(/^正在发芽 · /u, ""))}${item.threadCount ? ` (${item.threadCount})` : ""}</span>`);
      }
      if (item.isFeed && !item.sprouting) {
        statusBadges.push(`<span class="tcs-badge tcs-badge-mist">关联项目</span>`);
      }
      if (item.pendingJournalFlush) {
        statusBadges.push(`<span class="tcs-badge tcs-badge-ghost">尚未写入日记</span>`);
      }

      let actionRow = item.cooled ? `<button type="button" class="tcs-inbox-chip-btn" data-archive-one="${esc(item.id)}">归档</button>` : "";
      if (!item.cooled) {
        if (item.pocket === "sweep") {
          actionRow = `
            <button type="button" class="tcs-inbox-chip-btn is-primary" data-sweep-done="${esc(item.id)}">从清单划掉</button>
            <button type="button" class="tcs-inbox-chip-btn" data-sweep-tomorrow="${esc(item.id)}">留到 ${destinationLabel(snap.time?.tomorrowDate ?? offsetDate(dateKey(), 1))}</button>
            <button type="button" class="tcs-inbox-chip-btn" data-move-pocket="${esc(item.id)}|commit">转到别忘</button>
            <button type="button" class="tcs-inbox-chip-btn" data-move-pocket="${esc(item.id)}|spark">转到想法</button>
          `;
        } else if (item.pocket === "commit") {
          actionRow = `
            <button type="button" class="tcs-inbox-chip-btn is-primary" data-inbox-to-week="${esc(item.id)}">放入本周</button>
            <button type="button" class="tcs-inbox-chip-btn" data-sweep-done="${esc(item.id)}">从清单划掉</button>
            <button type="button" class="tcs-inbox-chip-btn" data-move-pocket="${esc(item.id)}|sweep">转到小尾巴</button>
            <button type="button" class="tcs-inbox-chip-btn" data-move-pocket="${esc(item.id)}|spark">转到想法</button>
          `;
        } else {
          actionRow = `
            <button type="button" class="tcs-inbox-chip-btn is-primary" data-archive-review="${esc(item.id)}">写入周复盘</button>
            <button type="button" class="tcs-inbox-chip-btn" data-move-pocket="${esc(item.id)}|sweep">转到小尾巴</button>
            <button type="button" class="tcs-inbox-chip-btn" data-move-pocket="${esc(item.id)}|commit">转到别忘</button>
            <button type="button" class="tcs-inbox-chip-btn" data-archive-one="${esc(item.id)}">归档</button>
          `;
        }
      }

      return `
        <div class="tcs-inbox-card ${selected ? "tcs-tone-amber tcs-amber-resonate" : bubbled ? "tcs-tone-amber" : ""} ${dimmed && !selected ? "is-dimmed" : ""}"
          draggable="true"
          data-inbox-id="${esc(item.id)}">
          ${statusBadges.length > 0 ? `<div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:5px;">${statusBadges.join("")}</div>` : ""}
          <div style="font-size:12px;line-height:1.45;margin-bottom:5px;">${sculpt(captureText(item.text))}</div>
          <div style="display:flex;justify-content:space-between;gap:6px;font-size:10.5px;color:var(--tcs-muted);">
            <span>${esc(item.sourceLabel.replace(/^Logseq 日记/u, "日记"))}${recorded && !item.sourceLabel.includes(recorded) ? ` · ${esc(shortDate(recorded, today))}记录` : ""}</span>
            ${selected ? `<span style="color:var(--tcs-warning);font-weight:600;">已选中</span>` : ""}
          </div>
          ${
            areaTags.length > 0
              ? `<div style="margin-top:5px;display:flex;flex-wrap:wrap;gap:4px;">${areaTags.map((n) => `<span class="tcs-badge tcs-badge-amber">${esc(n)}</span>`).join("")}</div>`
              : ""
          }
          ${renderAiHint(item)}
          ${actionRow ? `<div class="tcs-inbox-actions">${actionRow}</div>` : ""}
        </div>
      `;
    };

    const currentList =
      activeInboxTab === "sweep" ? sweepItems : activeInboxTab === "commit" ? commitItems : sparkItems;

    const matched: StageInboxViewItem[] = [];
    const others: StageInboxViewItem[] = [];
    for (const item of currentList) {
      const hit = focusedProjKey
        ? item.matchProjectWorkKeys.includes(focusedProjKey) || (focusedArea ? item.matchAreaIds.includes(focusedArea.id) : false)
        : focusedArea
          ? item.matchAreaIds.includes(focusedArea.id)
          : false;
      if (hit) matched.push(item);
      else others.push(item);
    }

    const emptyCopy =
      activeInboxTab === "sweep"
        ? "没有待处理的小事"
        : activeInboxTab === "commit"
          ? "没有待办的承诺"
          : "还没有想法";

    const listHtml =
      currentList.length === 0
        ? `<div style="padding:16px 10px;text-align:center;font-size:12px;color:var(--tcs-muted)">${emptyCopy}</div>`
        : focusedArea && matched.length > 0
          ? `<div style="font-size:11px;font-weight:600;color:var(--tcs-warning);padding:2px 4px;">与本领域相关（${matched.length}）</div>` +
            matched.map((i) => renderCard(i, true, false)).join("") +
            (others.length > 0 ? `<div style="font-size:11px;color:var(--tcs-muted);padding:6px 4px 2px;">其他条目（${others.length}）</div>` : "") +
            others.map((i) => renderCard(i, false, true)).join("")
          : currentList.map((i) => renderCard(i, false, false)).join("");

    const cooledHtml =
      activeInboxTab === "spark" && cooledItems.length > 0
        ? `
        <details class="tcs-cooled-box">
          <summary>
            <span>已收起（${cooledItems.length}）</span>
          </summary>
          <div class="tcs-cooled-list">
            ${cooledItems.map((i) => renderCard(i, false, true)).join("")}
          </div>
        </details>`
        : "";

    inboxListEl.innerHTML = listHtml + cooledHtml;
    collapseRowTools(inboxListEl);
  };

  const renderL3 = (snap: StageSnapshot) => {
    if (snap.viewport.zoomLevel !== 3 || !snap.viewport.taskId) {
      l3El.style.display = "none";
      return;
    }
    const area = findArea(snap.viewport.areaId);
    const proj = findProject(snap.viewport.areaId, snap.viewport.projectWorkKey);
    const adv = proj?.advancements.find((a) => a.id === snap.viewport.taskId);
    if (!proj || !adv) {
      l3El.style.display = "none";
      return;
    }
    const showSeparateDshBtn = Boolean(port.onOpenInDsh && port.source !== "dsh");
    const dshLabel = port.openDshLabel ?? "在 DSH 打开";
    l3El.style.display = "flex";
    l3El.innerHTML = `
      <div class="tcs-l3-card tcs-anim-in">
        <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;">
          <div>
            <div style="font-size:11.5px;color:var(--tcs-muted)">${esc(area?.name ?? "")} / ${esc(proj.title)}</div>
            <div style="font-size:15.5px;font-weight:600;margin-top:3px;">${esc(adv.title)}</div>
          </div>
          <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-l3-back>返回项目</button>
        </div>
        <div style="border-radius:10px;background:var(--tcs-bg);border:1px solid var(--tcs-card-border);padding:11px 13px;">
          <div style="font-size:11px;color:var(--tcs-muted);margin-bottom:4px;">说明</div>
          <div style="font-size:12.5px;">${esc(adv.reason || "仅在工作台记录")}</div>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding-top:8px;border-top:1px solid var(--tcs-card-border);">
          <button type="button" class="tcs-btn tcs-btn-sm" data-toggle-adv="${esc(adv.id)}">${adv.state === "done" ? "重新打开" : "✓ 标记完成"}</button>
          <div style="display:flex;gap:7px;flex-wrap:wrap;">
            ${port.onPromoteTodo && proj.workRef.kind === "logseq" && !adv.promotedToLogseqAt && !promoting.has(adv.id) ? `<button type="button" class="tcs-btn tcs-btn-sm" data-promote-adv="${esc(adv.id)}">写入 Logseq TODO</button>` : ""}
            ${port.onOpenInLogseq ? `<button type="button" class="tcs-btn tcs-btn-sm" data-l3-open-logseq>Logseq 原文</button>` : ""}
            ${showSeparateDshBtn ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-primary" data-l3-open-dsh>${esc(dshLabel)}</button>` : ""}
            ${port.onOpenWork ? `<button type="button" class="tcs-btn tcs-btn-sm ${showSeparateDshBtn ? "" : "tcs-btn-primary"}" data-l3-open-work>${esc(port.openWorkLabel ?? "进入执行")}</button>` : ""}
          </div>
        </div>
      </div>
    `;
  };

  const renderTodayView = (snap: StageSnapshot, animCls: string) => {
    renderDayPlan(stageEl, snap, animCls, {
      dayViewMode, finishingFocusInline, pendingFriction, recentlyPlacedIds,
      canOpenOriginal: Boolean(port.onOpenTargetInLogseq),
      sweepReadyNow: isSweepWindowActive(snap.inboxPockets?.sweepWindowTime),
    });
    collapseRowTools(stageEl);
    drafts.restore();
  };

  const reviewableProposals = (snap: StageSnapshot) => snap.ghostProposals
    .filter((g) => g.kind !== "propose-areas" && g.kind !== "propose-area-role");

  const renderOverlays = (snap: StageSnapshot) => {
    const activeTab: StageViewTab = snap.viewport.activeTab ?? "season";
    // Edge Radar
    if (activeTab === "season" && snap.edgeRadar && snap.viewport.zoomLevel > 0) {
      radarEl.style.display = "block";
      radarEl.innerHTML = `
        <button type="button" class="tcs-btn tcs-btn-pill tcs-anim-sprout" style="background:var(--tcs-card);border-color:var(--tcs-warning);box-shadow:var(--tcs-shadow-md);" data-radar-go="${esc(snap.edgeRadar.targetAreaId)}|${esc(snap.edgeRadar.targetProjectWorkKey ?? "")}">
          <span style="color:var(--tcs-warning)">关联</span>
          <span>${esc(snap.edgeRadar.label)}</span>
          <span style="color:var(--tcs-muted)">查看</span>
        </button>
      `;
    } else {
      radarEl.style.display = "none";
    }

    // Bottom Round-Change Pill
    const nonColdGhosts = reviewableProposals(snap);
    const timeGhosts = snap.time?.ghostProposals ?? [];
    if (activeTab === "season" && snap.viewport.zoomLevel === 0 && nonColdGhosts.length > 0 && !snap.ghostProposals.some((p) => p.kind === "propose-areas")) {
      pillEl.style.display = "flex";
      pillEl.innerHTML = `
        <span class="tcs-dot" style="background:var(--tcs-primary)"></span>
        <span style="font-weight:600">${nonColdGhosts.length} 条建议</span>
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-pill tcs-btn-primary" data-pill-accept-all>查看去向</button>
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-pill tcs-btn-ghost" data-pill-dismiss-all>忽略这些建议</button>
      `;
    } else if (activeTab !== "season" && activeTab !== "reflect" && timeGhosts.length > 0) {
      pillEl.style.display = "flex";
      pillEl.innerHTML = `
        <span class="tcs-dot" style="background:var(--tcs-primary)"></span>
        <span style="font-weight:600">${timeGhosts.length} 条安排建议</span>
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-pill tcs-btn-primary" data-time-accept-all>查看去向</button>
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-pill tcs-btn-ghost" data-time-dismiss-all>忽略这些建议</button>
      `;
    } else {
      pillEl.style.display = "none";
      pillEl.replaceChildren();
    }
  };

  const ensureReflectionView = (): MountedReflectionView => {
    if (!reflectionView) {
      const targetDoc = ownerDoc ?? document;
      reflectionView = createReflectionView(targetDoc, {
        get drafts() { return port.drafts ?? sessionDrafts; },
        onDateChange: (date) => { reflectDate.textContent = dateLabel(date); },
        ...(port.readProjectFreeNotes ? { readProjectFreeNotes: port.readProjectFreeNotes } : {}),
        dispatch: async (action) => {
          userDispatchDepth += 1;
          try {
            const res = await port.dispatch(action);
            if (action.type === "save-evening-note") {
              const result = res?.reflection;
              if (!result) throw new Error("未能确认日记写入");
              if (!action.graphId || result.graphId !== action.graphId) throw new Error("图谱已切换");
              const confirmed = result.acknowledgedNoteIds?.includes(action.requestId) ||
                (result.date === action.date && result.traces.some((trace) =>
                  trace.id === "journal:" + action.requestId && trace.original === action.text));
              if (!confirmed && !result.pendingNoteIds?.includes(action.requestId)) {
                throw new Error("未能确认日记写入");
              }
            }
            if (res && !disposed) {
              pendingSnapshot = null;
              update(res);
            }
            if (action.type === "save-evening-note" && res) {
              return { pending: Boolean(res.reflection?.pendingNoteIds.includes(action.requestId)) };
            }
            if (action.type === "append-idea-note") {
              return Boolean(res?.reflection?.ideas.some(idea => idea.entries.some(entry => entry.id === action.entryId)));
            }
            return Boolean(res);
          } catch (err) {
            if (action.type === "save-evening-note") throw err;
            showToast(err instanceof Error ? err.message : "操作失败，请稍后重试");
            return false;
          } finally {
            userDispatchDepth = Math.max(0, userDispatchDepth - 1);
          }
        },
        ...(port.onOpenTargetInLogseq
          ? {
              onOpen: async (target) => {
                await port.onOpenTargetInLogseq!(target);
              },
            }
          : {}),
      });
    }
    return reflectionView;
  };

  const redraw = () => {
    if (!snapshot || drafts.composing || disposed) return;
    lastRenderSignature = "";
    userDispatchDepth++;
    try { update(pendingSnapshot ?? snapshot); }
    finally { userDispatchDepth--; }
  };
  const papers = createAttentionPapers({
    port, drafts, action: runAction, start: startTimer, redraw, explain: showToast,
  });

  const trail = createDeskHistory();
  const trackInventory = inventoryPosition(stageEl);
  const closeLocalLayer = bindLocalLayers(stageEl);
  const backBtn = root.querySelector<HTMLButtonElement>("[data-stage-back]")!;
  const keepDrafts = root.querySelector<HTMLElement>("[data-exit-warning]")!;
  let pendingNavigation = false;
  let queuedBack = false;
  let drawerOrigin: HTMLElement | null = null;
  let beforeDrawer: DeskFrame | undefined;

  const address = (): DeskAddress => {
    const { activeTab = "season", zoomLevel, areaId, projectWorkKey, taskId } = snapshot!.viewport;
    return { mode: cadence, plan: { activeTab, zoomLevel, areaId, projectWorkKey, taskId }, day: dayViewMode };
  };
  const captureFrame = (): DeskFrame => ({
    address: address(),
    date: snapshot?.time?.today,
    item: stageEl.querySelector<HTMLElement>('[data-closure-id][aria-pressed="true"]')?.dataset.closureId,
    inbox: inboxCollapsed ? null : activeInboxTab,
    bookmark: bookmark(root),
  });
  const labelBack = () => {
    const previous = trail.previous;
    const label = previous ? deskLabel(previous.address) : "";
    const reflecting = lastActiveTab === "reflect";
    backBtn.hidden = !previous || reflecting || (lastActiveTab === "season" && Boolean(snapshot?.viewport.zoomLevel));
    backBtn.textContent = label ? "回到" + label : "返回";
    closeReflect.title = label ? "合上手记，回到" + label : port.onRequestClose ? "合上手记，退出工作台" : "合上手记";
    closeReflect.setAttribute("aria-label", closeReflect.title);
    zoomOutBtn.title = label ? "回到" + label : "回到上一层";
  };

  function showInbox(open: boolean, origin?: HTMLElement) {
    if (!snapshot || drafts.composing) return;
    if (open && inboxCollapsed) {
      drawerOrigin = origin ?? inboxToggleBtn;
      beforeDrawer = captureFrame();
    }
    inboxCollapsed = !open;
    inboxPaneEl.classList.toggle("is-collapsed", !open);
    bodyEl.classList.toggle("has-pocket", open);
    inboxToggleBtn.setAttribute("aria-expanded", String(open));
    if (open) {
      renderInbox(snapshot);
      inboxPaneEl.querySelector<HTMLElement>("[data-close-inbox]")?.focus({ preventScroll: true });
    } else {
      // Restoring the desk width alone is not enough: a reflow can clamp the
      // inventory's scrollTop by several rows while the drawer is open.
      const here = captureFrame();
      if (beforeDrawer && sameAddress(here.address, beforeDrawer.address) &&
        here.date === beforeDrawer.date && here.item === beforeDrawer.item) {
        restoreBookmark(root, beforeDrawer.bookmark, false);
      }
      beforeDrawer = undefined;
      (drawerOrigin?.isConnected ? drawerOrigin : inboxToggleBtn).focus({ preventScroll: true });
      drawerOrigin = null;
    }
    drawTethers();
  }

  /** Local papers never change the shared viewport. A full-plan navigation is
   * committed to the trail only after the host acknowledges it. */
  async function visit(next: DeskAddress, restoring?: DeskFrame, parentOnly = false) {
    if (!snapshot || drafts.composing || disposed || pendingNavigation) return;
    const from = captureFrame();
    if (sameAddress(next, from.address) && !restoring) return;
    clearFeedback();
    cadence = next.mode;
    dayViewMode = next.day;
    // The quiet writing surface temporarily hides an open pocket; switching
    // directly to another plan must restore that pocket, not silently close it.
    const pocket = restoring ? restoring.inbox
      : next.mode === "reflect" || (!next.mode && next.plan.activeTab === "reflect") ? null
        : lastActiveTab === "reflect" ? trail.previous?.inbox : from.inbox;
    inboxCollapsed = !pocket;
    if (pocket) activeInboxTab = pocket;
    pendingFriction = null;
    finishingFocusInline = false;
    if (restoring && cadence && cadence !== "reflect" && restoring.date === snapshot.time?.today) {
      papers.select(cadence, snapshot, restoring.item);
    }
    const here = from.address;
    const sameViewport = sameAddress({ ...here, mode: null, day: next.day }, next);
    if (next.mode || sameViewport) {
      redraw();
    } else {
      pendingNavigation = true;
      lastRenderSignature = "";
      const ok = await runAction({ type: "set-viewport", source: port.source, viewport: next.plan });
      pendingNavigation = false;
      if (disposed) return;
      if (!ok) {
        if (restoring) trail.rollback(restoring);
        cadence = here.mode;
        dayViewMode = here.day;
        inboxCollapsed = !from.inbox;
        if (from.inbox) activeInboxTab = from.inbox;
        queuedBack = false;
        redraw();
        restoreBookmark(root, from.bookmark, true);
        return;
      }
    }
    if (!restoring && !parentOnly) trail.enter(from, next);
    labelBack();
    if (restoring) restoreBookmark(root, restoring.bookmark, true);
    else if (next.mode !== "reflect") stageEl.scrollTop = 0;
    if (queuedBack) { queuedBack = false; zoomOut(); }
  }
  const chooseCadence = (mode: Cadence) => {
    if (mode === "quarter" && cadence === "quarter") {
      const draft = stageEl.querySelector<HTMLDetailsElement>("[data-quarter-draft]");
      const area = draft?.querySelector<HTMLElement>("[data-quarter-form]")?.dataset.quarterForm;
      if (draft && area && ["goal", "no", "minimum", "role"].some(k => drafts.get("quarter:" + area + ":" + k) !== undefined)) {
        draft.open = true;
        if (singleColumn(stageEl)) showPane(stageEl, "focus", true);
      }
      return;
    }
    if (snapshot) void visit({ ...address(), mode });
  };
  const openPlan = (activeTab: StageViewTab, day: DeskAddress["day"] = "today") => {
    void visit({ mode: null, plan: planRoot(activeTab), day });
  };
  function setZoom(zoomLevel: StageZoomLevel, areaId: string | null = null,
    projectWorkKey: string | null = null, taskId: string | null = null, parentOnly = false) {
    void visit({ mode: null, day: dayViewMode, plan: { activeTab: "season", zoomLevel, areaId, projectWorkKey, taskId } },
      undefined, parentOnly);
  }

  let draftOrigin: HTMLElement | null = null;
  function keepWriting() {
    keepDrafts.hidden = true;
    if (draftOrigin?.isConnected) draftOrigin.focus({ preventScroll: true });
    draftOrigin = null;
  }

  function exitDesk() {
    if (drafts.composing || pendingNavigation || returnSheet.active) return;
    if (!port.onRequestClose) {
      if (lastActiveTab === "reflect") openPlan("today");
      else if (cadence) chooseCadence("morning");
      return;
    }
    // Logseq owns a graph-scoped, re-openable draft map. Hosts without one
    // have no recovery after disposal, so they must explicitly allow discarding.
    if (!port.drafts && (sessionDrafts.size || reflectionView?.hasDraft())) {
      draftOrigin = ownerDoc.activeElement as HTMLElement | null;
      keepDrafts.hidden = false;
      keepDrafts.querySelector<HTMLElement>("[data-keep-writing]")?.focus();
      return;
    }
    port.onRequestClose();
  }

  function upOnePaper() {
    if (drafts.composing || disposed || !snapshot) return;
    if (pendingNavigation) { queuedBack = true; return; }
    const previous = trail.leave();
    if (previous) {
      void visit(previous.address, previous);
      return;
    }
    const { zoomLevel, areaId, projectWorkKey } = snapshot.viewport;
    if (!cadence && lastActiveTab === "season" && zoomLevel > 0) {
      if (zoomLevel === 3) setZoom(2, areaId, projectWorkKey, null, true);
      else if (zoomLevel === 2) setZoom(1, areaId, null, null, true);
      else setZoom(0, null, null, null, true);
      return;
    }
    exitDesk();
  }

  function zoomOut() {
    if (drafts.composing || disposed) return;
    if (!keepDrafts.hidden) { keepWriting(); return; }
    if (returnSheet.active) { returnSheet.close(); return; }
    if (lastActiveTab === "reflect") {
      if (!reflectionView?.back()) upOnePaper();
      return;
    }
    if (!inboxCollapsed) {
      const menu = inboxPaneEl.querySelector<HTMLElement>(".tcs-row-tools.is-revealed [data-more-tools]");
      if (menu) {
        menu.click();
        menu.focus({ preventScroll: true });
      } else if (ledgerConflict && activeInboxTab === "ledger") {
        ledgerConflict = undefined;
        if (snapshot) renderInbox(snapshot);
      } else showInbox(false);
      return;
    }
    if (pendingFriction && snapshot) {
      pendingFriction = null;
      redraw();
      return;
    }
    if (finishingFocusInline) {
      finishingFocusInline = false;
      redraw();
      return;
    }
    if (closeLocalLayer()) return;
    if (!trail.previous && (cadence || lastActiveTab !== "season" || !snapshot?.viewport.zoomLevel)) {
      // The workbench itself is not an extra disclosure. At the root, Escape
      // points to the explicit exit rather than silently closing the desk.
      closeBtn?.focus({ preventScroll: true });
      return;
    }
    upOnePaper();
  }

  function selectItem(id: string) {
    if (!snapshot || !cadence || cadence === "reflect" || drafts.composing || disposed || pendingNavigation) return;
    const current = stageEl.querySelector<HTMLElement>('[data-closure-id][aria-pressed="true"]');
    if (current?.dataset.closureId === id) return current;
    clearFeedback();
    papers.select(cadence, snapshot, id);
    const row = replaceDecision(stageEl, papers.render(cadence, snapshot), id);
    drafts.restore();
    if (cadence === "shutdown") syncShutdownForm(stageEl, drafts.composing);
    return row;
  }

  bindClosureKeys(stageEl, selectItem, () => drafts.composing);
  // In Logseq the capture-phase host calls focusZoomOut and stops propagation.
  // Standalone mounts need the same semantics without bubbling to the DSH listener.
  root.addEventListener("keydown", event => {
    if (!keepDrafts.hidden && event.key === "Tab") {
      event.preventDefault();
      const selector = ownerDoc.activeElement?.hasAttribute("data-keep-writing") ? "[data-discard-exit]" : "[data-keep-writing]";
      keepDrafts.querySelector<HTMLElement>(selector)?.focus();
      return;
    }
    if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229 || drafts.composing) return;
    event.stopPropagation();
    event.preventDefault();
    if (!event.repeat) zoomOut();
  });

  const backdrop = port.source === "logseq" ? container.parentElement?.closest<HTMLElement>(".tcs-lsq-backdrop") : null;
  // GlobalStageOverlay forwards Escape from window capture without passing
  // the event. Register before its handler, and leave a normal keydown to it.
  const guardHostEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !(event.repeat || event.keyCode === 229 || event.isComposing || drafts.composing)) return;
    event.stopImmediatePropagation();
  };
  if (backdrop) ownerDoc.defaultView?.addEventListener("keydown", guardHostEscape, true);
  const outside = (event: MouseEvent) => {
    if (event.target !== backdrop) return;
    event.stopImmediatePropagation();
    zoomOut();
  };
  backdrop?.addEventListener("click", outside, true);
  const update = (next: StageSnapshot) => {
    if (disposed) return;
    const off = next.connection?.status === "offline";
    if (!off && !connectionEl.hidden) clearFeedback();
    if (ledgerConflict && !next.flowLedger?.some((entry) => entry.id === ledgerConflict?.entryId && !entry.undone)) {
      ledgerConflict = undefined;
    }
    const lastSync = next.connection?.lastSyncedAt;
    const unknown = off && !lastSync;
    connectionEl.hidden = !off;
    connectionMessage.textContent = off ? (lastSync
      ? `伴随服务未连接 · 只读，最后同步于 ${formatShortTime(lastSync)}`
      : "伴随服务未连接，暂时读不到安排。") : "";
    // A restarted Companion defaults to the season map. Keep the writer's current
    // planning surface in view until they leave it; background refresh is not navigation.
    if (port.source === "logseq" && snapshot && !userDispatchDepth && snapshot.viewport.updatedAt === next.viewport.updatedAt
      && snapshot.reflection?.graphId === next.reflection?.graphId &&
      (drafts.composing || root.querySelector<HTMLInputElement>("[data-plan-draft]:focus") ||
        Array.from(root.querySelectorAll<HTMLInputElement>("[data-plan-draft]")).some((field) => field.value))) {
      next = { ...next, viewport: snapshot.viewport };
    }
    if (!snapshot && port.source === "logseq" && next.viewport.zoomLevel === 0 &&
      (next.viewport.activeTab ?? "season") === "season" && (next.time || off) &&
      !next.ghostProposals.some((p) => p.kind === "propose-areas")) {
      cadence = openingCadence(next.generatedAt, Boolean(next.time?.activeFocus));
    }
    // Explicit external navigation to a project wins over any local reading posture.
    if (!pendingNavigation && snapshot && next.viewport.zoomLevel > 0 && !isEditingInsideStage() &&
      (next.viewport.areaId !== snapshot.viewport.areaId || next.viewport.projectWorkKey !== snapshot.viewport.projectWorkKey)) {
      if (cadence) {
        const from = captureFrame();
        trail.enter(from, { ...from.address, mode: null });
      }
      cadence = null;
    }
    if (snapshot?.reflection?.graphId && next.reflection?.graphId &&
      snapshot.reflection.graphId !== next.reflection.graphId) {
      trail.clear();
      beforeDrawer = undefined;
      drawerOrigin = null;
      papers.clear();
      sessionDrafts.clear();
    }
    const sig = `${cadence ?? "planning"}|${stageRenderSignature(next)}`;
    if (sig === lastRenderSignature) {
      snapshot = next;
      return;
    }
    const nextTab: StageViewTab = cadence === "reflect" ? "reflect"
      : cadence ? "today" : next.viewport.activeTab ?? "season";
    const stayingInReflect = nextTab === "reflect" && lastActiveTab === "reflect" && Boolean(reflectionView && stageEl.contains(reflectionView.element));
    if (drafts.composing || ((off || userDispatchDepth === 0) && isEditingInsideStage() && !stayingInReflect)) {
      pendingSnapshot = next;
      return;
    }
    pendingSnapshot = null;
    if (!off && drafts.reconcile(next.time)) showToast("已从安排中核实，上次的输入已存好");
    lastRenderSignature = sig;

    if (snapshot?.time && next.time) {
      const prevMap = new Map<string, string>();
      for (const s of [...snapshot.time.todaySlots, ...(snapshot.time.tomorrowSlots ?? [])]) {
        for (const it of s.items) prevMap.set(it.id, `${it.date}|${it.slotId}`);
      }
      const newlyPlaced: string[] = [];
      for (const s of [...next.time.todaySlots, ...(next.time.tomorrowSlots ?? [])]) {
        for (const it of s.items) {
          if (prevMap.get(it.id) !== `${it.date}|${it.slotId}`) newlyPlaced.push(it.id);
        }
      }
      if (newlyPlaced.length > 0) {
        recentlyPlacedIds = new Set(newlyPlaced);
        if (beaconTimer) clearTimeout(beaconTimer);
        beaconTimer = setTimeout(() => {
          recentlyPlacedIds.clear();
        }, 1550);
      }
    }

    const prevAdvIds = new Set(
      (snapshot?.areas ?? []).flatMap((a) => [
        ...a.areaAdvancements.map((x) => x.id),
        ...a.projects.flatMap((p) => p.advancements.map((x) => x.id)),
      ]),
    );
    const nextAdvIds = next.areas.flatMap((a) => [
      ...a.areaAdvancements.map((x) => x.id),
      ...a.projects.flatMap((p) => p.advancements.map((x) => x.id)),
    ]);
    if (snapshot) {
      const newlySolid = nextAdvIds.filter((id) => !prevAdvIds.has(id));
      if (newlySolid.length > 0) {
        recentlySolidifiedIds = new Set(newlySolid);
        setTimeout(() => {
          recentlySolidifiedIds.clear();
        }, 650);
      }
    }

    const activeTab: StageViewTab = nextTab;
    markCadence(cadence);
    if (cadence && cadence !== "reflect") root.dataset.cadenceView = cadence;
    else delete root.dataset.cadenceView;
    timeCaption.hidden = planningBtn.hidden = !cadence || cadence === "reflect";
    timeCaption.textContent = destinationLabel(next.time?.today ?? dateKey());
    if (lastActiveTab !== activeTab) stageEl.scrollTop = 0;
    changesBtn.hidden = !next.restartDeck || activeTab === "reflect";
    const isSeason = activeTab === "season";
    const isReflect = activeTab === "reflect";
    reflectDate.hidden = closeReflect.hidden = !isReflect;
    lastActiveTab = activeTab;

    root.dataset.activeTab = activeTab;
    const coldProposal = next.ghostProposals.find((g) => g.kind === "propose-areas");
    const nextViewKey = `${cadence ?? "planning"}|${activeTab}|${next.viewport.zoomLevel}|${next.viewport.areaId ?? ""}|${next.viewport.projectWorkKey ?? ""}|${coldProposal?.id ?? ""}`;
    const viewChanged = nextViewKey !== prevViewKey;
    const prevScrollTop = stageEl.scrollTop;
    const position = !viewChanged && !isReflect ? bookmark(root) : undefined;
    const animCls = viewChanged ? (next.viewport.zoomLevel >= prevZoomLevel ? "tcs-anim-in" : "tcs-anim-out") : "";
    prevViewKey = nextViewKey;
    prevZoomLevel = next.viewport.zoomLevel;
    snapshot = next;
    labelBack();

    root.querySelectorAll<HTMLButtonElement>("[data-tcs-tab]").forEach((btn) => {
      const isCurrent = btn.dataset.tcsTab === activeTab;
      btn.classList.toggle("is-active", isCurrent);
      btn.setAttribute("aria-selected", String(isCurrent));
    });

    const pockets = next.inboxPockets;
    const sweepCnt = pockets?.sweepCount ?? next.inbox.filter((i) => !i.cooled && i.pocket === "sweep").length;
    const commitCnt = pockets?.commitCount ?? next.inbox.filter((i) => !i.cooled && i.pocket === "commit").length;
    const sparkCnt = pockets?.sparkCount ?? next.inbox.filter((i) => !i.cooled && i.pocket === "spark").length;
    inboxToggleBtn.textContent = "收件";
    inboxToggleBtn.title = unknown ? "收件未读取" : `小尾巴 ${sweepCnt} · 别忘 ${commitCnt} · 想法 ${sparkCnt}`;
    inboxToggleBtn.classList.toggle(
      "is-sweep-ready",
      isSweepWindowActive(pockets?.sweepWindowTime ?? DEFAULT_SWEEP_WINDOW_TIME) && sweepCnt > 0,
    );
    inboxToggleBtn.setAttribute("aria-expanded", String(!isReflect && !inboxCollapsed));
    inboxPaneEl.classList.toggle("is-collapsed", isReflect || inboxCollapsed);
    bodyEl.classList.toggle("has-pocket", !isReflect && !inboxCollapsed);

    // Header contextual controls
    const hasAreas = next.areas.length + next.dormantAreas.length > 0;
    zoomOutBtn.style.display = isSeason && next.viewport.zoomLevel > 0 ? "inline-flex" : "none";
    zoomOutBtn.disabled = next.viewport.zoomLevel === 0 && !coldProposal && !port.onRequestClose;
    coldStartBtn.style.display = isSeason && hasAreas && !coldProposal ? "inline-flex" : "none";
    discussBtn.style.display = isReflect ? "none" : "inline-flex";
    inboxToggleBtn.style.display = isReflect ? "none" : "inline-flex";
    legendEl.style.display = isSeason && next.viewport.zoomLevel === 0 && hasAreas && !coldProposal ? "flex" : "none";
    const undoScope = isSeason ? next : next.time;
    undoBtn.style.display = !isReflect && undoScope?.canUndo && undoScope.undoToken ? "inline-flex" : "none";
    undoBtn.dataset.undoToken = undoScope?.undoToken ?? "";
    undoBtn.dataset.undoScope = isSeason ? "area" : "time";
    if (popoutBtn) popoutBtn.style.display = next.appUrl ? "inline-flex" : "none";

    if (isSeason) {
      const bcParts: string[] = [
        `<button type="button" class="tcs-bc-btn ${next.viewport.zoomLevel === 0 && !coldProposal ? "is-current" : ""}" data-bc-l0>全部领域</button>`,
      ];
      if (coldProposal) {
        bcParts.push(`<span style="color:var(--tcs-muted)">/</span><span class="tcs-badge tcs-badge-ghost">分组草稿</span>`);
      } else {
        const area = findArea(next.viewport.areaId);
        if (next.viewport.zoomLevel >= 1 && area) {
          bcParts.push(`<span style="color:var(--tcs-muted)">/</span><button type="button" class="tcs-bc-btn ${next.viewport.zoomLevel === 1 ? "is-current" : ""}" data-area-open="${esc(area.id)}">${esc(area.name)}</button>`);
        }
        const proj = findProject(next.viewport.areaId, next.viewport.projectWorkKey);
        if (next.viewport.zoomLevel >= 2 && area && proj) {
          bcParts.push(`<span style="color:var(--tcs-muted)">/</span><button type="button" class="tcs-bc-btn ${next.viewport.zoomLevel === 2 ? "is-current" : ""}" data-project-open="${esc(area.id)}|${esc(proj.workKey)}">${esc(proj.title)}</button>`);
        }
      }
      bcEl.innerHTML = coldProposal || next.viewport.zoomLevel > 0 ? bcParts.join("") : "";
    } else {
      bcEl.innerHTML = "";
    }

    if (activeTab === "reflect") {
      const rf = ensureReflectionView();
      if (stageEl.firstElementChild !== rf.element || stageEl.childElementCount !== 1) {
        stageEl.replaceChildren(rf.element);
      }
      const rfSnap =
        next.reflection
        ?? reflectToday({
          date: next.time?.today ?? dateKey(),
          ...(next.time ? { focus: next.time.recentFocusRecords } : {}),
          ledger: next.flowLedger ?? [],
        });
      rf.update(rfSnap, !stayingInReflect);
    } else if (unknown && !next.time) {
      stageEl.innerHTML = `<div class="tcs-empty">连上伴随服务后再看安排。
        ${port.onOpenJournal ? '<button type="button" class="tcs-link" data-journal>只写日记</button>' : ""}</div>`;
    } else if (cadence && cadence !== "reflect") {
      stageEl.innerHTML = papers.render(cadence, next);
      rovingSelection(stageEl);
    } else if (activeTab === "week") {
      renderWeekPlan(stageEl, next, animCls);
      collapseRowTools(stageEl);
    } else if (activeTab === "today") {
      renderTodayView(next, animCls);
    } else if (coldProposal) {
      renderColdStart(coldProposal);
    } else if (next.viewport.zoomLevel === 0) {
      renderL0(next, animCls);
    } else if (next.viewport.zoomLevel === 1) {
      renderL1(next, animCls);
    } else {
      renderL2(next, animCls);
    }
    stageEl.scrollTop = viewChanged ? 0 : prevScrollTop;

    drafts.restore();
    if (cadence === "shutdown") syncShutdownForm(stageEl, drafts.composing);
    if (!inboxCollapsed && !isReflect) renderInbox(next);
    else {
      inboxListEl.replaceChildren();
      inboxTabsEl.replaceChildren();
      inboxCountEl.textContent = "";
    }
    if (!cadence) renderOverlays(next);
    else { radarEl.style.display = "none"; pillEl.style.display = "none"; pillEl.replaceChildren(); }
    if (isSeason) renderL3(next);
    else l3El.style.display = "none";
    if (position) restoreBookmark(root, position, false);
    trackInventory();

    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => {
        if (disposed) return;
        drawL2Lines();
        applyResonanceClasses();
        drawTethers();
      });
    }
  };

  // ==================== EVENT DELEGATION ====================
  const buildDiscussPrompt = (snap: StageSnapshot): string => {
    const tab: StageViewTab = snap.viewport.activeTab ?? "season";
    if (tab === "week" && snap.time) {
      return `当前在「本周容器」（${snap.time.weekCapacity.summary}，已装入 ${snap.time.weekCapacity.openMoveCount} 块）。请结合 stage_get_pulse 与 time_get_overview 帮我检视本周容量与推进块优先级。`;
    }
    if (tab === "today" && snap.time) {
      const carry = snap.time.carryoverItems.length;
      return `当前在「今日容器」（${snap.time.today}，昨日遗留 ${carry} 项）。请结合 time_get_overview 帮我确认今天「上午·深潜」的主线切口并做减法。`;
    }
    const area = findArea(snap.viewport.areaId);
    const proj = findProject(snap.viewport.areaId, snap.viewport.projectWorkKey);
    if (proj) {
      return `当前在活画布关注「${area?.name ?? "领域"} / ${proj.title}」，请帮我评估下一步 15 分钟最小切口或衍生推进项。`;
    }
    if (area) {
      return `当前在活画布关注领域「${area.name}」（${focusRoleLabel(area.focusRole)}），请结合近期脉搏与 Inbox 帮我做取舍。`;
    }
    return `当前在「季节星区」，请先调用 stage_get_pulse 与 time_get_overview 帮我做一次简短事实核对。`;
  };

  const requestPlaceIntoSlot = (input: {
    slotId: TimeSlotId;
    date?: string;
    title: string;
    weekMoveId?: string | null;
    areaId?: string | null;
    projectWorkKey?: string | null;
    inboxId?: string;
    draft?: DraftRevision;
  }) => {
    if (!snapshot) return;
    const isTomorrowTarget = Boolean(input.date && snapshot.time?.tomorrowDate && input.date === snapshot.time.tomorrowDate);
    const targetSlots = isTomorrowTarget ? snapshot.time?.tomorrowSlots : snapshot.time?.todaySlots;
    const planned = input.weekMoveId && targetSlots?.find((slot) =>
      slot.items.some((item) => item.weekMoveId === input.weekMoveId && item.state !== "dropped"));
    if (planned) {
      showToast(`已排在 ${destinationLabel(input.date ?? snapshot.time?.today ?? dateKey(), planned.spec.id)}，未重复安排`);
      return;
    }
    const slotSnap = targetSlots?.find((s) => s.spec.id === input.slotId);
    const replaceItemId = slotSnap?.items.find((item) => item.state === "open")?.id;
    const openTitles = (slotSnap?.items ?? []).filter((i) => i.state === "open").map((i) => i.title);
    const baseDate = input.date ?? snapshot.time?.today ?? dateKey();
    const friction = buildSlotFrictionPrompt(input.slotId, openTitles, baseDate);
    if (friction) {
      pendingFriction = {
        slotId: input.slotId,
        ...(input.date ? { date: input.date } : {}),
        title: input.title,
        message: friction.message,
        ...(replaceItemId ? { replaceItemId } : {}),
        ...(input.draft ? { draft: input.draft } : {}),
        ...(input.weekMoveId !== undefined ? { weekMoveId: input.weekMoveId } : {}),
        ...(input.areaId !== undefined ? { areaId: input.areaId } : {}),
        ...(input.projectWorkKey !== undefined ? { projectWorkKey: input.projectWorkKey } : {}),
        ...(input.inboxId ? { inboxId: input.inboxId } : {}),
      };
      if (isTomorrowTarget) dayViewMode = "tomorrow";
      if ((snapshot.viewport.activeTab ?? "season") !== "today") {
        void runAction({ type: "set-viewport", source: port.source, viewport: { activeTab: "today" } });
      } else {
        redraw();
      }
      return;
    }
    const destination = destinationLabel(baseDate, input.slotId);
    void runAction(
      {
        type: "time",
        action: {
          type: "place-day-item",
          title: input.title,
          ...(input.date ? { date: input.date } : {}),
          slotId: input.slotId,
          ...(input.inboxId ? { sourceInboxId: input.inboxId } : {}),
          ...(input.weekMoveId !== undefined ? { weekMoveId: input.weekMoveId } : {}),
          ...(input.areaId !== undefined ? { areaId: input.areaId } : {}),
          ...(input.projectWorkKey !== undefined ? { projectWorkKey: input.projectWorkKey } : {}),
        },
      },
      `已放入 ${destination}`, input.draft,
    );
  };

  zoomOutBtn.addEventListener("click", zoomOut);
  coldStartBtn.addEventListener("click", () => void runAction({ type: "trigger-cold-start" }));
  undoBtn.addEventListener("click", () => {
    const expectedUndoToken = undoBtn.dataset.undoToken;
    if (!expectedUndoToken || returnSheet.active) return;
    void runAction(undoBtn.dataset.undoScope === "area" ? { type: "undo", expectedUndoToken } :
      { type: "time", action: { type: "undo-time", expectedUndoToken } }, "已撤销上一次改动");
  });
  discussBtn.addEventListener("click", () => {
    if (!snapshot) return;
    const text = buildDiscussPrompt(snapshot);
    if (port.onQuoteToChat) {
      port.onQuoteToChat(text);
      showToast("已将当前画面摘要填入对话输入框");
      return;
    }
    if (port.onDiscussInDsh) {
      void Promise.resolve(port.onDiscussInDsh(text, snapshot))
        .then(() => showToast("已在 DSH 打开当前视图"))
        .catch((err) => showToast(err instanceof Error ? err.message : "跳转 DSH 失败"));
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text).then(
        () => showToast("已复制当前视图摘要"),
        () => showToast(text),
      );
      return;
    }
    showToast(text);
  });
  changesBtn.addEventListener("click", () => {
    if (!snapshot?.restartDeck || drafts.composing) return;
    // Older Companions may still offer a three-slide deck with a guessed first project.
    const verified = buildWorkbenchRestartDeck({ snapshot });
    if (verified) returnSheet.show(verified);
    else showToast("没有新的变化");
  });
  inboxToggleBtn.addEventListener("click", () => showInbox(inboxCollapsed));
  inboxPaneEl.querySelector("[data-close-inbox]")?.addEventListener("click", () => showInbox(false));
  root.querySelector<HTMLButtonElement>("[data-tcs-surface-toggle]")?.addEventListener("click", () => {
    const currentTheme = root.dataset.theme === "dark" ? "dark" : "light";
    const next = currentTheme === "dark" ? "light" : "dark";
    surfaceOverride = next === (detectDarkTheme(ownerDoc) ? "dark" : "light") ? "auto" : next;
    applySurfaceTheme();
  });
  popoutBtn?.addEventListener("click", () => {
    if (snapshot?.appUrl) port.onOpenStandalone?.(snapshot.appUrl);
  });
  backBtn.addEventListener("click", upOnePaper);
  closeReflect.addEventListener("click", upOnePaper);
  closeBtn?.addEventListener("click", exitDesk);
  keepDrafts.querySelector("[data-keep-writing]")?.addEventListener("click", keepWriting);
  keepDrafts.querySelector("[data-discard-exit]")?.addEventListener("click", () => {
    if (!drafts.composing && !keepDrafts.hidden) port.onRequestClose?.();
  });

  root.addEventListener("submit", (event) => {
    const form = event.target as HTMLFormElement | null;
    if (!form || !snapshot) return;
    if (drafts.composing) { event.preventDefault(); return; }
    if (papers.submit(form, snapshot)) { event.preventDefault(); return; }
    if (form.hasAttribute("data-week-add-form")) {
      event.preventDefault();
      const input = form.querySelector<HTMLInputElement>('input[name="title"]');
      const title = input?.value.trim() ?? "";
      if (!title) return;
      const weekKey = snapshot.time?.weekKey;
      if (!input || !weekKey) return;
      void runAction({ type: "time", action: { type: "add-week-move", weekKey, title } },
        `已放入 ${destinationLabel(weekKey)}这一周`, drafts.remember(input));
      return;
    }
    const slotId = form.dataset.slotAddForm as TimeSlotId | undefined;
    if (slotId) {
      event.preventDefault();
      const input = form.querySelector<HTMLInputElement>('input[name="title"]');
      const title = input?.value.trim() ?? "";
      if (!title) return;
      if (!input) return;
      const draft = drafts.remember(input);
      const targetDate = dayViewMode === "tomorrow" ? snapshot.time?.tomorrowDate : snapshot.time?.today;
      requestPlaceIntoSlot({ slotId, ...(targetDate ? { date: targetDate } : {}), title, ...(draft ? { draft } : {}) });
      return;
    }
    if (form.hasAttribute("data-focus-finish-form")) {
      event.preventDefault();
      const input = form.querySelector<HTMLInputElement>('input[name="stopNote"]');
      const stopNote = input?.value.trim() ?? "";
      const active = snapshot.time?.activeFocus;
      if (!input || !active) return;
      void runAction(
        { type: "time", action: { type: "finish-focus", sessionId: active.id, ...(stopNote ? { stopNote } : {}) } },
        stopNote ? "本次计时已结束，已记下停点。清单未改动。" : "本次计时已结束，清单未改动。",
        drafts.remember(input),
      ).then((saved) => { if (saved) finishingFocusInline = false; });
    }
  });

  root.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement | null;
    if (!target || !snapshot) return;
    if (target.hasAttribute("data-toggle-footprint")) {
      void runAction(
        { type: "time", action: { type: "set-footprint-calendar", enabled: target.checked } },
        target.checked ? "已开启专注结束写入 Apple 日历足迹" : "已关闭 Apple 日历足迹写入",
      );
    }
  });

  root.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    if (!target || !snapshot || drafts.composing || returnSheet.click(target)) return;
    const mode = target.closest<HTMLElement>("[data-cadence]")?.dataset.cadence as Cadence | undefined;
    if (mode) {
      const enteringNote = mode === "reflect" && lastActiveTab !== "reflect";
      chooseCadence(mode);
      // Only a deliberate switch may move the caret. Polling, reconnection and
      // drafts restoring after midnight must not steal it from the writing surface.
      if (enteringNote && !drafts.composing) {
        const editor = stageEl.querySelector<HTMLTextAreaElement>("#tcs-reflection-editor");
        if (editor && !editor.readOnly) {
          editor.focus({ preventScroll: true });
          editor.setSelectionRange(editor.value.length, editor.value.length);
        }
      }
      return;
    }
    const side = target.closest<HTMLElement>("[data-show-pane]")?.dataset.showPane;
    if (side === "focus" || side === "overview") {
      showPane(stageEl, side, true);
      return;
    }
    const nextId = target.closest<HTMLElement>("[data-choice-next]")?.dataset.choiceNext;
    const id = nextId ?? target.closest<HTMLElement>("[data-closure-id]")?.dataset.closureId;
    if (id) {
      const row = selectItem(id);
      if (nextId) {
        row?.scrollIntoView?.({ block: "nearest" });
        stageEl.querySelector<HTMLElement>("[data-choice-next]")?.focus({ preventScroll: true });
      } else if (singleColumn(stageEl)) showPane(stageEl, "focus", true);
      return;
    }
    if (target.closest("[data-open-planning],[data-choose-plan]")) {
      openPlan("today");
      return;
    }
    if (target.closest("[data-close-paper]")) {
      const draft = target.closest<HTMLDetailsElement>("[data-quarter-draft]");
      if (draft) {
        draft.open = false;
        draft.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
      } else upOnePaper();
      return;
    }
    // A poll can be held back while the custom week field has the caret. A
    // click in this frame must not offer a work item the newer poll retired.
    const weekChoice = target.closest("[data-week-pick],[data-week-remove-next]");
    if (papers.click(target, weekChoice && pendingSnapshot ? pendingSnapshot : snapshot)) return;

    const l2RestartKey = target.closest<HTMLElement>("[data-l2-restart]")?.dataset.l2Restart;
    if (l2RestartKey) {
      const area = findArea(snapshot.viewport.areaId);
      const proj = findProject(snapshot.viewport.areaId, l2RestartKey);
      if (area && proj) {
        const deck = buildWorkRestartDeck({ project: proj, area, snapshot, force: true });
        if (deck) returnSheet.show(deck);
      }
      return;
    }

    const tabBtn = target.closest<HTMLElement>("[data-tcs-tab]");
    if (tabBtn?.dataset.tcsTab) {
      const nextTab = tabBtn.dataset.tcsTab as StageViewTab;
      openPlan(nextTab);
      return;
    }
    const dayModeBtn = target.closest<HTMLElement>("[data-day-mode]");
    if (dayModeBtn?.dataset.dayMode === "today" || dayModeBtn?.dataset.dayMode === "tomorrow") {
      openPlan("today", dayModeBtn.dataset.dayMode);
      return;
    }
    if (target.closest("[data-open-commit-pocket],[data-open-sweep]")) {
      const pocket = target.closest<HTMLElement>("[data-open-sweep]")?.dataset.openSweep;
      activeInboxTab = pocket === undefined || pocket === "commit" ? "commit" : pocket === "spark" ? "spark" : "sweep";
      userPickedInboxTab = true;
      showInbox(true, target.closest<HTMLElement>("button") ?? target);
      return;
    }
    if (target.closest("[data-bc-l0]")) {
      setZoom(0);
      return;
    }
    const frictionChoice = target.closest<HTMLElement>("[data-friction-resolve]")?.dataset.frictionResolve;
    if (frictionChoice && pendingFriction) {
      const req = pendingFriction;
      pendingFriction = null;
      if (frictionChoice === "cancel") {
        redraw();
        return;
      }
      const mode = frictionChoice as "replace" | "defer-tomorrow" | "stack";
      const base = req.date ?? snapshot.time?.today ?? dateKey();
      const when = destinationLabel(mode === "defer-tomorrow" ? offsetDate(base, 1) : base, req.slotId);
      const label = mode === "replace" ? `已替换 ${when}的安排`
        : mode === "defer-tomorrow" ? `已顺延到 ${when}` : `已放入 ${when}`;
      void runAction(
        {
          type: "time",
          action: {
            type: "place-day-item",
            title: req.title,
            ...(req.date ? { date: req.date } : {}),
            slotId: req.slotId,
            overflowMode: mode,
            ...(mode === "replace" && req.replaceItemId ? { replaceItemId: req.replaceItemId } : {}),
            ...(req.inboxId ? { sourceInboxId: req.inboxId } : {}),
            ...(req.weekMoveId !== undefined ? { weekMoveId: req.weekMoveId } : {}),
            ...(req.areaId !== undefined ? { areaId: req.areaId } : {}),
            ...(req.projectWorkKey !== undefined ? { projectWorkKey: req.projectWorkKey } : {}),
          },
        },
        label, req.draft,
      ).then((saved) => {
        if (!saved && snapshot && !disposed) {
          pendingFriction = req;
          redraw();
        }
      });
      return;
    }
    const candIdx = target.closest<HTMLElement>("[data-candidate-to-week]")?.dataset.candidateToWeek;
    if (candIdx !== undefined) {
      try {
        const list = JSON.parse(stageEl.dataset.weekCandidates ?? "[]") as Array<{
          areaId: string;
          title: string;
          projectWorkKey?: string;
        }>;
        const item = list[Number(candIdx)];
        if (item) {
          void runAction(
            {
              type: "time",
              action: {
                type: "add-week-move",
                title: item.title,
                areaId: item.areaId,
                ...(item.projectWorkKey ? { projectWorkKey: item.projectWorkKey } : {}),
              },
            },
            `已装入本周：${item.title}`,
          );
        }
      } catch {
        // ignore malformed dataset
      }
      return;
    }
    const weekToDay = target.closest<HTMLElement>("[data-week-to-day]")?.dataset.weekToDay;
    if (weekToDay && snapshot.time) {
      const [moveId, slotId] = weekToDay.split("|");
      const move = snapshot.time.weekMoves.find((m) => m.id === moveId);
      if (move && (slotId === "morning" || slotId === "afternoon" || slotId === "evening")) {
        dayViewMode = "today";
        requestPlaceIntoSlot({
          slotId,
          date: snapshot.time.today,
          title: move.title,
          weekMoveId: move.id,
          areaId: move.areaId ?? null,
          projectWorkKey: move.projectWorkKey ?? null,
        });
      }
      return;
    }
    const weekToTomorrow = target.closest<HTMLElement>("[data-week-to-tomorrow]")?.dataset.weekToTomorrow;
    if (weekToTomorrow && snapshot.time) {
      const [moveId, slotId] = weekToTomorrow.split("|");
      const move = snapshot.time.weekMoves.find((m) => m.id === moveId);
      if (move && (slotId === "morning" || slotId === "afternoon" || slotId === "evening")) {
        dayViewMode = "tomorrow";
        requestPlaceIntoSlot({
          slotId,
          date: snapshot.time.tomorrowDate,
          title: move.title,
          weekMoveId: move.id,
          areaId: move.areaId ?? null,
          projectWorkKey: move.projectWorkKey ?? null,
        });
      }
      return;
    }
    const moveToday = target.closest<HTMLElement>("[data-day-move-today]")?.dataset.dayMoveToday;
    if (moveToday && snapshot.time) {
      const [itemId, slotId] = moveToday.split("|");
      if (itemId && (slotId === "morning" || slotId === "afternoon" || slotId === "evening")) {
        void runAction(
          { type: "time", action: { type: "move-day-item", itemId, date: snapshot.time.today, slotId } },
          `已移到 ${destinationLabel(snapshot.time.today, slotId)}`,
        );
      }
      return;
    }
    const weekToggle = target.closest<HTMLElement>("[data-week-toggle]")?.dataset.weekToggle;
    if (weekToggle) {
      void runAction({ type: "time", action: { type: "toggle-week-move-state", moveId: weekToggle } });
      return;
    }
    const weekRemove = target.closest<HTMLElement>("[data-week-remove]")?.dataset.weekRemove;
    if (weekRemove) {
      void runAction({ type: "time", action: { type: "remove-week-move", moveId: weekRemove } }, "已移出本周");
      return;
    }
    const carryover = target.closest<HTMLElement>("[data-carryover]")?.dataset.carryover;
    if (carryover) {
      const [itemId, decision] = carryover.split("|");
      if (itemId && (decision === "to-today" || decision === "to-week" || decision === "drop")) {
        const slot = snapshot.time?.carryoverItems.find((item) => item.id === itemId)?.slotId;
        const msg = decision === "to-today" ? `已放入 ${destinationLabel(snapshot.time?.today ?? dateKey(), slot)}`
          : decision === "to-week" ? `已退回 ${destinationLabel(snapshot.time?.weekKey ?? dateKey())}这一周` : "已从先前安排移除";
        void runAction({ type: "time", action: { type: "triage-carryover", itemId, decision } }, msg);
      }
      return;
    }
    const dayResume = target.closest<HTMLElement>("[data-day-resume]")?.dataset.dayResume;
    if (dayResume) {
      const item = snapshot.time?.todaySlots.flatMap((s) => s.items).find((it) => it.id === dayResume);
      const original = item && resolveWork(snapshot, item);
      if (original && port.onOpenTargetInLogseq) {
        void Promise.resolve(port.onOpenTargetInLogseq(original)).catch(() => showToast("没有找到原文，仍在原页。"));
      } else showToast("未找到原文，未开始计时。");
      return;
    }
    const dayFocus = target.closest<HTMLElement>("[data-day-focus]")?.dataset.dayFocus;
    if (dayFocus && snapshot.time) {
      const found = snapshot.time.todaySlots.flatMap((s) => s.items).find((i) => i.id === dayFocus);
      if (found) {
        const area = found.areaId ? snapshot.areas.find((a) => a.id === found.areaId) : undefined;
        const ref = resolveWork(snapshot, found);
        void startTimer({ type: "start-focus", dayItemId: found.id,
          ...(ref ? { workRef: ref.workRef } : {}),
          ...(area ? { focusRole: area.focusRole } : {}) });
      }
      return;
    }
    const dayShield = target.closest<HTMLElement>("[data-day-shield]")?.dataset.dayShield;
    if (dayShield) {
      void runAction(
        { type: "time", action: { type: "create-calendar-shield", itemId: dayShield } },
        "已在 Apple 日历留出时间",
      );
      return;
    }
    const dayToggle = target.closest<HTMLElement>("[data-day-toggle]")?.dataset.dayToggle;
    if (dayToggle) {
      void runAction({ type: "time", action: { type: "toggle-day-item-done", itemId: dayToggle } });
      return;
    }
    const dayRemove = target.closest<HTMLElement>("[data-day-remove]")?.dataset.dayRemove;
    if (dayRemove) {
      void runAction({ type: "time", action: { type: "remove-day-item", itemId: dayRemove } }, "已移出今日槽位");
      return;
    }
    if (target.closest("[data-focus-toggle-pause]") && snapshot.time?.activeFocus) {
      const paused = snapshot.time.activeFocus.status === "paused";
      void runAction({ type: "time", action: { type: paused ? "resume-focus" : "pause-focus" } });
      return;
    }
    if (target.closest("[data-focus-finish-open]")) {
      finishingFocusInline = true;
      redraw();
      return;
    }
    if (target.closest("[data-focus-finish-cancel]")) {
      finishingFocusInline = false;
      redraw();
      return;
    }
    const timeAccept = target.closest<HTMLElement>("[data-time-accept]")?.dataset.timeAccept;
    if (timeAccept) {
      const proposal = snapshot.time?.ghostProposals.find((p) => p.id === timeAccept);
      if (!proposal) { showToast("这条安排已变，请刷新后再看。"); return; }
      if (proposal.kind === "day-rescue" || proposal.replaceItemId) { review("week", [timeAccept]); return; }
      void runAction(
        { type: "time", action: { type: "resolve-time-proposals", decisions: [{ proposalId: timeAccept, action: "accept" }] } },
        "已采用这条建议",
      );
      return;
    }
    const timeDismiss = target.closest<HTMLElement>("[data-time-dismiss]")?.dataset.timeDismiss;
    if (timeDismiss) {
      void runAction({ type: "time", action: { type: "resolve-time-proposals", decisions: [{ proposalId: timeDismiss, action: "dismiss" }] } });
      return;
    }
    if (target.closest("[data-time-accept-all]") && snapshot.time) {
      review("week", snapshot.time.ghostProposals.map((p) => p.id));
      return;
    }
    if (target.closest("[data-time-dismiss-all]") && snapshot.time) {
      const decisions = snapshot.time.ghostProposals.map((p) => ({ proposalId: p.id, action: "dismiss" as const }));
      void runAction({ type: "time", action: { type: "resolve-time-proposals", decisions } }, "已收起安排建议");
      return;
    }
    if (target.closest("[data-tcs-empty-coldstart]")) {
      void runAction({ type: "trigger-cold-start" });
      return;
    }
    const csCommit = target.closest<HTMLElement>("[data-cs-commit]")?.dataset.csCommit;
    if (csCommit) {
      review("area", [csCommit]);
      return;
    }
    const csDismiss = target.closest<HTMLElement>("[data-cs-dismiss]")?.dataset.csDismiss;
    if (csDismiss) {
      void runAction({ type: "resolve-proposals", decisions: [{ proposalId: csDismiss, action: "dismiss" }] });
      return;
    }
    const csMerge = target.closest<HTMLElement>("[data-cs-merge]")?.dataset.csMerge;
    if (csMerge) {
      const [proposalId, sourceAreaId, targetAreaId] = csMerge.split("|");
      if (proposalId && sourceAreaId && targetAreaId) {
        void runAction({ type: "merge-cold-start-area", proposalId, sourceAreaId, targetAreaId }, "已合并这两组，尚未确认");
      }
      return;
    }
    const csDrop = target.closest<HTMLElement>("[data-cs-drop]")?.dataset.csDrop;
    if (csDrop) {
      const [proposalId, areaId] = csDrop.split("|");
      if (proposalId && areaId) void runAction({ type: "drop-cold-start-area", proposalId, areaId });
      return;
    }
    const acceptGhost = target.closest<HTMLElement>("[data-accept-ghost]")?.dataset.acceptGhost;
    if (acceptGhost) {
      event.stopPropagation();
      const item = snapshot.ghostProposals.find((p) => p.id === acceptGhost);
      if (!item) { showToast("这条建议已变，请刷新后再看。"); return; }
      if (item.kind === "propose-area-role" || item.kind === "propose-move") review("area", [acceptGhost]);
      else void runAction({ type: "resolve-proposals", decisions: [{ proposalId: acceptGhost, action: "accept" }],
        expectedVersion: snapshot.version }, "已采纳");
      return;
    }
    const dismissGhost = target.closest<HTMLElement>("[data-dismiss-ghost]")?.dataset.dismissGhost;
    if (dismissGhost) {
      event.stopPropagation();
      void runAction({ type: "resolve-proposals", decisions: [{ proposalId: dismissGhost, action: "dismiss" }] });
      return;
    }
    if (target.closest("[data-pill-accept-all]") && snapshot.viewport.zoomLevel === 0) {
      review("area", reviewableProposals(snapshot).map((p) => p.id));
      return;
    }
    if (target.closest("[data-pill-dismiss-all]") && snapshot.viewport.zoomLevel === 0) {
      const decisions = reviewableProposals(snapshot).map((p) => ({ proposalId: p.id, action: "dismiss" as const }));
      void runAction({ type: "resolve-proposals", decisions, expectedVersion: snapshot.version }, "已收起建议");
      return;
    }
    const radarGo = target.closest<HTMLElement>("[data-radar-go]")?.dataset.radarGo;
    if (radarGo) {
      const [areaId, projKey] = areaAndProject(radarGo);
      if (areaId) setZoom(projKey ? 2 : 1, areaId, projKey || null, null);
      return;
    }
    const setRole = target.closest<HTMLElement>("[data-set-role]")?.dataset.setRole;
    if (setRole) {
      event.stopPropagation();
      const [areaId, role] = setRole.split("|");
      if (areaId && (role === "main" || role === "side" || role === "maintenance" || role === "parked")) {
        const preview = areaScope(snapshot, areaId, role);
        if (preview) returnSheet.show(preview);
      }
      return;
    }
    const setDomain = target.closest<HTMLElement>("[data-set-domain]")?.dataset.setDomain;
    if (setDomain) {
      event.stopPropagation();
      const [areaId, dom] = setDomain.split("|");
      if (areaId && (dom === "work" || dom === "life")) {
        void runAction(
          { type: "update-area-meta", areaId, domain: dom as StageAreaDomain },
          `已切换为「${areaDomainLabel(dom as StageAreaDomain)}」领域`,
        );
      }
      return;
    }
    const inboxTabTarget = target.closest<HTMLElement>("[data-inbox-tab]")?.dataset.inboxTab;
    if (inboxTabTarget && (inboxTabTarget === "sweep" || inboxTabTarget === "commit" || inboxTabTarget === "spark" || inboxTabTarget === "ledger")) {
      event.stopPropagation();
      activeInboxTab = inboxTabTarget;
      userPickedInboxTab = true;
      renderInbox(snapshot);
      drawTethers();
      return;
    }
    if (target.closest("[data-refine-inbox-ai]")) {
      event.stopPropagation();
      if (refiningAi) return;
      refiningAi = true;
      renderInbox(snapshot);
      void Promise.resolve(port.dispatch({ type: "refine-inbox-ai" }))
        .then((res) => {
          refiningAi = false;
          if (!res || res.connection?.status === "offline") throw new Error("未收到建议，请稍后再试");
          if (!disposed) update(res);
          showToast("已列出建议，原文未改");
        })
        .catch((err) => {
          refiningAi = false;
          if (snapshot && !disposed) renderInbox(snapshot);
          showToast(err instanceof Error ? err.message : "暂时没有收到建议");
        });
      return;
    }
    const sweepDoneId = target.closest<HTMLElement>("[data-sweep-done]")?.dataset.sweepDone;
    if (sweepDoneId) {
      event.stopPropagation();
      void runAction({ type: "sweep-complete", inboxId: sweepDoneId, disposition: "done" }, "已处理，日记原文保留");
      return;
    }
    const sweepTomorrowId = target.closest<HTMLElement>("[data-sweep-tomorrow]")?.dataset.sweepTomorrow;
    if (sweepTomorrowId) {
      event.stopPropagation();
      void runAction({ type: "sweep-complete", inboxId: sweepTomorrowId, disposition: "tomorrow" }, `已留到 ${destinationLabel(snapshot.time?.tomorrowDate ?? offsetDate(dateKey(), 1))}再看`);
      return;
    }
    const movePocketRaw = target.closest<HTMLElement>("[data-move-pocket]")?.dataset.movePocket;
    if (movePocketRaw) {
      event.stopPropagation();
      const cut = movePocketRaw.lastIndexOf("|");
      if (cut < 0) return;
      const inboxId = movePocketRaw.slice(0, cut);
      const pocket = movePocketRaw.slice(cut + 1);
      if (inboxId && (pocket === "sweep" || pocket === "commit" || pocket === "spark")) {
        void runAction(
          { type: "set-inbox-pocket", inboxId, pocket: pocket as StageInboxPocket },
          `已移入「${pocketLabel(pocket as StageInboxPocket)}」`,
        );
      }
      return;
    }
    // Matching flags help with visual grouping; they are not user-confirmed work addresses.
    const inboxToWeekId = target.closest<HTMLElement>("[data-inbox-to-week]")?.dataset.inboxToWeek;
    if (inboxToWeekId) {
      event.stopPropagation();
      const inboxItem = snapshot.inbox.find((i) => i.id === inboxToWeekId);
      if (inboxItem) {
        void runAction(
          {
            type: "time",
            action: {
              type: "add-week-move",
              title: inboxItem.text.slice(0, 120),
              sourceInboxId: inboxItem.id,
            },
          },
          "已放入本周安排",
        );
      }
      return;
    }
    const archiveReviewId = target.closest<HTMLElement>("[data-archive-review]")?.dataset.archiveReview;
    if (archiveReviewId) {
      event.stopPropagation();
      void runAction(
        { type: "archive-to-review", inboxId: archiveReviewId },
        "已写入本周复盘",
      );
      return;
    }
    const archiveOneId = target.closest<HTMLElement>("[data-archive-one]")?.dataset.archiveOne;
    if (archiveOneId) {
      event.stopPropagation();
      void runAction({ type: "archive-inbox-items", inboxIds: [archiveOneId] }, "已归档，原文保留，可在「去向」撤回");
      return;
    }
    if (target.closest("[data-ledger-cancel]")) {
      ledgerConflict = undefined;
      renderInbox(snapshot);
      return;
    }
    const keepId = target.closest<HTMLElement>("[data-ledger-keep]")?.dataset.ledgerKeep;
    if (keepId && ledgerConflict?.entryId === keepId) {
      void runAction({ type: "undo-ledger-entry", entryId: keepId, keepDestination: true }, "已放回收件，未改原处");
      return;
    }
    const undoLedgerId = target.closest<HTMLElement>("[data-undo-ledger]")?.dataset.undoLedger;
    if (undoLedgerId) {
      event.stopPropagation();
      void runAction({ type: "undo-ledger-entry", entryId: undoLedgerId }, "已撤回，原卡已放回收件");
      return;
    }
    if (target.closest("[data-tidy-l0]")) {
      const areas = snapshot.areas;
      const hasSingleMain = areas.filter((a) => a.focusRole === "main").length === 1;
      let nonMainIdx = 0;
      let mainIdx = 0;
      const moves = areas.map((area) => {
        const pos =
          area.focusRole === "main" && hasSingleMain
            ? defaultAreaPositionForRole(0, "main", true)
            : area.focusRole === "main"
              ? defaultAreaPositionForRole(mainIdx++, "side", false)
              : defaultAreaPositionForRole(nonMainIdx++, area.focusRole, hasSingleMain);
        return { areaId: area.id, pos };
      });
      void (async () => {
        let latest: StageSnapshot | void = undefined;
        for (const m of moves) {
          latest = await port.dispatch({ type: "move-area", areaId: m.areaId, pos: m.pos });
        }
        if (latest && !disposed) update(latest);
        showToast("已排齐领域");
      })().catch((err) => showToast(err instanceof Error ? err.message : "整理排布失败"));
      return;
    }
    const unparkArea = target.closest<HTMLElement>("[data-unpark-area]")?.dataset.unparkArea;
    if (unparkArea) {
      const preview = areaScope(snapshot, unparkArea);
      if (preview) returnSheet.show(preview);
      return;
    }
    const toggleAdv = target.closest<HTMLElement>("[data-toggle-adv]")?.dataset.toggleAdv;
    if (toggleAdv) {
      event.stopPropagation();
      void runAction({ type: "toggle-advancement-done", advancementId: toggleAdv });
      return;
    }
    const promoteAdv = target.closest<HTMLElement>("[data-promote-adv]")?.dataset.promoteAdv;
    if (promoteAdv) {
      event.stopPropagation();
      const proj = findProject(snapshot.viewport.areaId, snapshot.viewport.projectWorkKey) ?? null;
      const area = findArea(snapshot.viewport.areaId);
      const projectItem = proj?.advancements.find((a) => a.id === promoteAdv);
      const item = projectItem ?? area?.areaAdvancements.find((a) => a.id === promoteAdv);
      const source = projectItem ? proj?.workRef : area?.areaWorkRef;
      if (!item || !port.onPromoteTodo || item.promotedToLogseqAt || promoting.has(promoteAdv)) return;
      if (source?.kind !== "logseq" || (snapshot.reflection?.graphId && source.graphId !== snapshot.reflection.graphId)) {
        showToast("没有找到当前图谱的原文，未写入。");
        return;
      }
      promoting.add(promoteAdv);
      const promote = port.onPromoteTodo;
      void (async () => {
        try {
          await promote(item, projectItem ? proj : null);
          if (await runAction({ type: "mark-promoted-logseq", advancementId: item.id })) {
            promoting.delete(promoteAdv);
            showToast("已写入 Logseq TODO");
          } else {
            redraw();
            showToast("TODO 已写入 Logseq，工作台还未同步。请先看原文。");
          }
        } catch (error) {
          promoting.delete(promoteAdv);
          showToast(error instanceof Error ? error.message : "未能核实写入，请先查看原文。");
        }
      })();
      return;
    }
    if (target.closest("[data-l3-back]")) {
      zoomOut();
      return;
    }
    const openDshTarget = (targetObj: StageWorkTarget) => {
      if (!port.onOpenInDsh) return;
      void Promise.resolve(port.onOpenInDsh(targetObj))
        .then(() => showToast(`已在 DSH 打开「${targetObj.title.slice(0, 28)}」工作区`))
        .catch((err) => showToast(err instanceof Error ? err.message : "打开 DSH 工作区失败"));
    };
    const openLogseqTarget = (targetObj: StageWorkTarget) => {
      if (!port.onOpenTargetInLogseq) return;
      void Promise.resolve(port.onOpenTargetInLogseq(targetObj)).catch((err) =>
        showToast(err instanceof Error ? err.message : "打开 Logseq 原文失败"),
      );
    };
    const secAreaOpen = target.closest<HTMLElement>("[data-sec-area-open]")?.dataset.secAreaOpen;
    if (secAreaOpen) {
      event.stopPropagation();
      setZoom(1, secAreaOpen, null, null);
      return;
    }
    const openDshArea = target.closest<HTMLElement>("[data-open-dsh-area]")?.dataset.openDshArea;
    if (openDshArea) {
      event.stopPropagation();
      const area = findArea(openDshArea);
      if (area?.areaWorkRef) {
        openDshTarget({
          workRef: area.areaWorkRef,
          title: area.areaPageTitle ?? area.name,
          ...(area.areaDirectory ? { directory: area.areaDirectory } : {}),
        });
      }
      return;
    }
    const openLogseqArea = target.closest<HTMLElement>("[data-open-logseq-area]")?.dataset.openLogseqArea;
    if (openLogseqArea) {
      event.stopPropagation();
      const area = findArea(openLogseqArea);
      if (area?.areaWorkRef) {
        openLogseqTarget({
          workRef: area.areaWorkRef,
          title: area.areaPageTitle ?? area.name,
          ...(area.areaDirectory ? { directory: area.areaDirectory } : {}),
        });
      }
      return;
    }
    const openDshProj =
      target.closest<HTMLElement>("[data-open-dsh-proj]")?.dataset.openDshProj ??
      target.closest<HTMLElement>("[data-open-dsh-cross]")?.dataset.openDshCross;
    if (openDshProj) {
      event.stopPropagation();
      const [areaId, projKey] = areaAndProject(openDshProj);
      const proj = findProject(areaId ?? null, projKey ?? null);
      if (proj) {
        openDshTarget({
          workRef: proj.workRef,
          workKey: proj.workKey,
          title: proj.title,
          ...(proj.directory ? { directory: proj.directory } : {}),
        });
      }
      return;
    }
    const openDshChild = target.closest<HTMLElement>("[data-open-dsh-child]")?.dataset.openDshChild;
    if (openDshChild) {
      event.stopPropagation();
      const [projKey, childKey] = parseChildKeys(openDshChild);
      const proj = findProject(snapshot.viewport.areaId, projKey ?? null);
      const child = proj?.childWorks.find((c) => c.workKey === childKey);
      if (child) {
        openDshTarget({
          workRef: child.workRef,
          workKey: child.workKey,
          title: child.title,
          ...(child.directory ? { directory: child.directory } : {}),
        });
      }
      return;
    }
    const openLogseqChild = target.closest<HTMLElement>("[data-open-logseq-child]")?.dataset.openLogseqChild;
    if (openLogseqChild) {
      event.stopPropagation();
      const [projKey, childKey] = parseChildKeys(openLogseqChild);
      const proj = findProject(snapshot.viewport.areaId, projKey ?? null);
      const child = proj?.childWorks.find((c) => c.workKey === childKey);
      if (child) {
        openLogseqTarget({
          workRef: child.workRef,
          workKey: child.workKey,
          title: child.title,
          ...(child.directory ? { directory: child.directory } : {}),
        });
      }
      return;
    }
    if (target.closest("[data-l2-open-dsh]") || target.closest("[data-l3-open-dsh]")) {
      const proj = findProject(snapshot.viewport.areaId, snapshot.viewport.projectWorkKey);
      if (proj) {
        openDshTarget({
          workRef: proj.workRef,
          workKey: proj.workKey,
          title: proj.title,
          ...(proj.directory ? { directory: proj.directory } : {}),
        });
      }
      return;
    }
    if (target.closest("[data-l2-open-work]") || target.closest("[data-l3-open-work]")) {
      const proj = findProject(snapshot.viewport.areaId, snapshot.viewport.projectWorkKey);
      if (proj) void port.onOpenWork?.(proj);
      return;
    }
    if (target.closest("[data-l2-open-logseq]") || target.closest("[data-l3-open-logseq]")) {
      const proj = findProject(snapshot.viewport.areaId, snapshot.viewport.projectWorkKey);
      if (proj) void port.onOpenInLogseq?.(proj);
      return;
    }
    if (target.closest("[data-l2-quote]")) {
      const area = findArea(snapshot.viewport.areaId);
      const proj = findProject(snapshot.viewport.areaId, snapshot.viewport.projectWorkKey);
      if (proj) {
        port.onQuoteToChat?.(`当前在活画布关注【${area?.name ?? "领域"} / ${proj.title}】，帮我看看接下来可以衍生出哪些具体推进任务？`);
        showToast("已将当前焦点引用到对话输入框");
      }
      return;
    }
    const l3Open = target.closest<HTMLElement>("[data-l3-open]")?.dataset.l3Open;
    if (l3Open) {
      setZoom(3, snapshot.viewport.areaId, snapshot.viewport.projectWorkKey, l3Open);
      return;
    }
    const projOpen = target.closest<HTMLElement>("[data-project-open]")?.dataset.projectOpen;
    if (projOpen) {
      event.stopPropagation();
      const [areaId, projKey] = areaAndProject(projOpen);
      if (areaId && projKey) setZoom(2, areaId, projKey, null);
      return;
    }
    const areaOpen = target.closest<HTMLElement>("[data-area-open]")?.dataset.areaOpen;
    if (areaOpen && !target.closest("[data-area-drag]")) {
      setZoom(1, areaOpen, null, null);
      return;
    }
    const inboxCard = target.closest<HTMLElement>("[data-inbox-id]");
    if (inboxCard?.dataset.inboxId) {
      const clicked = inboxCard.dataset.inboxId;
      const nextSelected = snapshot.viewport.selectedInboxId === clicked ? null : clicked;
      void runAction({
        type: "set-viewport",
        source: port.source,
        viewport: { selectedInboxId: nextSelected },
      });
    }
  });

  // Hover resonance on Inbox band (0ms local)
  inboxListEl.addEventListener("mouseover", (event) => {
    const card = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-inbox-id]");
    const nextHover = card?.dataset.inboxId ?? null;
    if (nextHover !== hoveredInboxId) {
      hoveredInboxId = nextHover;
      applyResonanceClasses();
      drawTethers();
    }
  });
  inboxListEl.addEventListener("mouseleave", () => {
    if (hoveredInboxId !== null) {
      hoveredInboxId = null;
      applyResonanceClasses();
      drawTethers();
    }
  });

  // Hover Bottom Pill highlights all Ghost nodes
  pillEl.addEventListener("mouseenter", () => {
    stageEl.querySelectorAll<HTMLElement>("[data-ghost-id]").forEach((el) => el.classList.add("tcs-highlight-ring"));
  });
  pillEl.addEventListener("mouseleave", () => {
    stageEl.querySelectorAll<HTMLElement>("[data-ghost-id]").forEach((el) => el.classList.remove("tcs-highlight-ring"));
  });

  // Drag-and-drop Inbox -> Area / Project
  inboxListEl.addEventListener("dragstart", (event) => {
    const card = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-inbox-id]");
    if (!card?.dataset.inboxId) return;
    draggingInboxId = card.dataset.inboxId;
    hoveredInboxId = draggingInboxId;
    event.dataTransfer?.setData("text/plain", draggingInboxId);
    applyResonanceClasses();
    drawTethers();
  });
  inboxListEl.addEventListener("dragend", () => {
    draggingInboxId = null;
    hoveredInboxId = null;
    stageEl.querySelectorAll<HTMLElement>(".tcs-drop-active").forEach((el) => el.classList.remove("tcs-drop-active"));
    applyResonanceClasses();
    drawTethers();
  });
  stageEl.addEventListener("dragover", (event) => {
    if (!draggingInboxId) return;
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-area],[data-drop-project],[data-drop-slot],[data-drop-week]");
    if (!target) return;
    event.preventDefault();
    target.classList.add("tcs-drop-active");
  });
  stageEl.addEventListener("dragleave", (event) => {
    const target = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-area],[data-drop-project],[data-drop-slot],[data-drop-week]");
    target?.classList.remove("tcs-drop-active");
  });
  stageEl.addEventListener("drop", (event) => {
    const id = draggingInboxId ?? event.dataTransfer?.getData("text/plain") ?? "";
    if (!id) return;
    const slotTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-slot]");
    const weekTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-week]");
    const projTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-project]");
    const areaTarget = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-drop-area]");
    if (!slotTarget && !weekTarget && !projTarget && !areaTarget) return;
    event.preventDefault();
    slotTarget?.classList.remove("tcs-drop-active");
    weekTarget?.classList.remove("tcs-drop-active");
    projTarget?.classList.remove("tcs-drop-active");
    areaTarget?.classList.remove("tcs-drop-active");
    draggingInboxId = null;
    hoveredInboxId = null;

    if (slotTarget?.dataset.dropSlot && snapshot) {
      const inboxItem = snapshot.inbox.find((i) => i.id === id);
      if (inboxItem) {
        const targetDate = dayViewMode === "tomorrow" ? snapshot.time?.tomorrowDate : snapshot.time?.today;
        requestPlaceIntoSlot({
          slotId: slotTarget.dataset.dropSlot as TimeSlotId,
          ...(targetDate ? { date: targetDate } : {}),
          title: inboxItem.text.slice(0, 120),
          inboxId: inboxItem.id,
        });
      }
      return;
    }
    if (weekTarget && snapshot) {
      const inboxItem = snapshot.inbox.find((i) => i.id === id);
      if (inboxItem) {
        void runAction(
          {
            type: "time",
            action: {
              type: "add-week-move",
              title: inboxItem.text.slice(0, 120),
              sourceInboxId: inboxItem.id,
            },
          },
          "已放入本周安排",
        );
      }
      return;
    }
    if (projTarget?.dataset.dropProject) {
      const [areaId, projectWorkKey] = areaAndProject(projTarget.dataset.dropProject);
      if (areaId && projectWorkKey) {
        void runAction({ type: "drop-inbox", inboxId: id, areaId, projectWorkKey }, "已放入项目");
      }
      return;
    }
    if (areaTarget?.dataset.dropArea) {
      void runAction({ type: "drop-inbox", inboxId: id, areaId: areaTarget.dataset.dropArea, projectWorkKey: null }, "已放入领域");
    }
  });

  // L0 Area spatial anchor drag
  const onMouseMove = (event: MouseEvent) => {
    if (!areaDrag) return;
    const nx = Math.max(8, areaDrag.origX + (event.clientX - areaDrag.startX));
    const ny = Math.max(8, areaDrag.origY + (event.clientY - areaDrag.startY));
    const card = stageEl.querySelector<HTMLElement>(`[data-node-id="${CSS.escape(areaDrag.areaId)}"]`);
    if (card) {
      card.style.left = `${nx}px`;
      card.style.top = `${ny}px`;
    }
    drawTethers();
  };
  const onMouseUp = (event: MouseEvent) => {
    if (!areaDrag) return;
    const { areaId, startX, startY, origX, origY } = areaDrag;
    areaDrag = null;
    const nx = Math.max(8, origX + (event.clientX - startX));
    const ny = Math.max(8, origY + (event.clientY - startY));
    void runAction({ type: "move-area", areaId, pos: { x: nx, y: ny } }, "已调整领域位置");
  };
  stageEl.addEventListener("mousedown", (event) => {
    const handle = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-area-drag]");
    if (!handle?.dataset.areaDrag || !snapshot) return;
    event.preventDefault();
    event.stopPropagation();
    const area = findArea(handle.dataset.areaDrag);
    if (!area) return;
    areaDrag = { areaId: area.id, startX: event.clientX, startY: event.clientY, origX: area.pos.x, origY: area.pos.y };
  });

  const onResize = () => {
    drawL2Lines();
    drawTethers();
  };
  const onRestartKeyDown = returnSheet.key;
  // Hover resonance for right-column quick-place buttons -> target semantic slot
  const syncSlotTargetHint = (slotId: string | null) => {
    stageEl.querySelectorAll<HTMLElement>("[data-drop-slot]").forEach((el) => {
      el.classList.toggle("is-slot-target-hint", Boolean(slotId && el.dataset.dropSlot === slotId));
    });
  };
  stageEl.addEventListener("mouseover", (event) => {
    const placeBtn = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-place-slot]");
    syncSlotTargetHint(placeBtn?.dataset.placeSlot ?? null);
  });
  stageEl.addEventListener("mouseout", (event) => {
    const related = event.relatedTarget as HTMLElement | null;
    if (!related || !related.closest("[data-place-slot]")) {
      syncSlotTargetHint(null);
    }
  });

  root.addEventListener("focusout", () => {
    setTimeout(() => {
      if (disposed || !pendingSnapshot || drafts.composing || isEditingInsideStage()) return;
      const queued = pendingSnapshot;
      pendingSnapshot = null;
      update(queued);
    }, 0);
  });

  stageEl.addEventListener("scroll", drawTethers);
  inboxListEl.addEventListener("scroll", drawTethers);
  if (typeof window !== "undefined") {
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    window.addEventListener("resize", onResize);
    window.addEventListener("keydown", onRestartKeyDown);
  }

  return {
    update,
    focusZoomOut: zoomOut,
    dispose() {
      disposed = true;
      backdrop?.removeEventListener("click", outside, true);
      if (backdrop) ownerDoc.defaultView?.removeEventListener("keydown", guardHostEscape, true);
      trackInventory(true);
      themeObserver?.disconnect();
      themeObserver = null;
      if (toastTimer) clearTimeout(toastTimer);
      if (beaconTimer) clearTimeout(beaconTimer);
      if (typeof window !== "undefined") {
        window.removeEventListener("mousemove", onMouseMove);
        window.removeEventListener("mouseup", onMouseUp);
        window.removeEventListener("resize", onResize);
        window.removeEventListener("keydown", onRestartKeyDown);
      }
      root.remove();
      void styleEl;
    },
  };
}
