import type { BlockEntity, PageEntity } from "@logseq/libs/dist/LSPlugin";
import { workKey } from "@task-copilot/contracts";
import type { SourceScope } from "../../workspace/source-protocol.ts";
import type { ActiveFocusSession, StageWorkTarget } from "@task-copilot/stage-runtime";
import { graphIdentity } from "../../graph-adapter.ts";
import { hostDocument } from "../../host/panel-host.ts";
import { waitForHostSignal } from "../../host/native-editor.ts";
import { currentGraphIsDb, ensurePersistentSourceIdentity } from "../../source-identity.ts";
import { journalDayFromMs } from "../agent-workspace/journal-inbox.ts";
import {
  ensureAnchorStyle,
  isPageProperty,
  navigateBlockInView,
  restoreMountedCaret,
  writingBlocks,
  type FocusAnchor,
  type FocusNavigationResult,
} from "./focus-navigation.ts";

export { jumpToBlockWithBeacon, type FocusAnchor, type FocusNavigationResult } from "./focus-navigation.ts";

export interface FocusStopRecord {
  uuid: string;
  text: string;
  anchor?: string;
}

export const STOP_ANCHOR_PROPERTY = "tc-stop-anchor";

export function parseControlledStopBlock(block: { uuid?: string; content?: string } | null | undefined): FocusStopRecord | null {
  if (!block?.uuid || typeof block.content !== "string" || !block.content.startsWith("上次停点 · ")) return null;
  const match = new RegExp(`^${STOP_ANCHOR_PROPERTY}::\\s*(\\S+)`, "mu").exec(block.content);
  if (!match?.[1]) return null;
  const text = block.content.split("\n", 1)[0]?.replace(/^上次停点 · /u, "").trim() ?? "";
  return {
    uuid: block.uuid,
    text,
    ...(match[1] !== "true" ? { anchor: match[1] } : {}),
  };
}

export function captureEditingAnchorFromDoc(doc: Document | null): FocusAnchor | null {
  if (!doc) return null;
  const active = doc.activeElement as HTMLElement | null;
  const editor =
    active?.closest?.(".editor-wrapper textarea") as HTMLTextAreaElement | null
    ?? (active?.tagName === "TEXTAREA" ? (active as HTMLTextAreaElement) : null)
    ?? (active && active !== doc.body ? null : doc.querySelector<HTMLTextAreaElement>(".editor-wrapper textarea"));
  const blockEl = (editor ?? active)?.closest?.(".ls-block[blockid]") as HTMLElement | null;
  const uuid = blockEl?.getAttribute("blockid")?.trim();
  if (!uuid) return null;
  const start = editor && typeof editor.selectionStart === "number" ? editor.selectionStart : undefined;
  return { uuid, ...(start !== undefined ? { start } : {}) };
}

interface ResolvedContainer {
  graphId: string;
  kind: "page" | "block";
  uuid: string;
  routeName: string;
  root?: BlockEntity;
  page?: PageEntity;
}

type NavigationTarget = Pick<StageWorkTarget, "workRef" | "title" | "pageTitle" | "lastBlockUuid">;
const ABORTED = { status: "aborted" } as const;
const NO_SOURCE = { status: "missing", message: "没有找到原文，留在此页" } as const;

async function graphIdNow(): Promise<string | null> {
  const graph = await logseq.App.getCurrentGraph();
  return graph ? graphIdentity(graph) : null;
}

function pageContainer(graphId: string, page: PageEntity): ResolvedContainer {
  return { graphId, kind: "page", uuid: page.uuid, routeName: page.originalName ?? page.name, page };
}

function controlledStops(rows: BlockEntity[]): FocusStopRecord[] {
  return rows.map(parseControlledStopBlock).filter((stop): stop is FocusStopRecord => !!stop);
}

export class FocusAnchorController {
  private readonly doc: Document | null;
  private readonly anchors = new Map<string, string>();
  private composing = false;
  private navigationSeq = 0;
  private lookup: { started: boolean } | null = null;
  private graphEpoch = 0;
  private readonly captures = new WeakMap<FocusAnchor, {
    epoch: number;
    route: string;
    graph: Promise<string | null>;
    editor: Element | null;
  }>();
  private stopQueue = Promise.resolve(false);
  private unsubscribeGraph?: () => void;
  private disposed = false;

  constructor(doc?: Document | null) {
    this.doc = doc !== undefined ? doc : hostDocument();
    if (this.doc) ensureAnchorStyle(this.doc);
    this.doc?.addEventListener("compositionstart", this.onCompositionStart, true);
    this.doc?.addEventListener("compositionend", this.onCompositionEnd, true);
    this.doc?.addEventListener("click", this.onNativeStopBlockClick, true);
    this.doc?.addEventListener("pointerdown", this.cancelNavigation, true);
    this.doc?.addEventListener("keydown", this.cancelNavigation, true);
    this.doc?.addEventListener("beforeinput", this.cancelNavigation, true);
    if (typeof logseq !== "undefined") {
      const remove = logseq.App?.onCurrentGraphChanged?.(() => {
        this.graphEpoch++;
        this.cancelNavigation();
      });
      if (typeof remove === "function") this.unsubscribeGraph = remove;
    }
  }

  get isComposing(): boolean {
    return this.composing;
  }

  get document(): Document | null {
    return this.doc;
  }

  /** Guard work-key/catalog resolution before a concrete destination is available. */
  beginNavigationIntent(): () => boolean {
    this.cancelNavigation();
    const route = this.route();
    const token = { started: false };
    this.lookup = token;
    return () => !this.composing && !this.disposed && this.lookup === token
      && (token.started || this.route() === route);
  }

  /** A later keystroke, route change or command always belongs to the writer. */
  cancelNavigation = (): void => {
    this.lookup = null;
    this.navigationSeq++;
  };

  private onCompositionStart = (): void => {
    this.cancelNavigation();
    this.composing = true;
  };

  private onCompositionEnd = (): void => {
    this.composing = false;
  };

  private onNativeStopBlockClick = (event: MouseEvent): void => {
    if (this.composing || this.disposed) return;
    const target = event.target as Element | null;
    const block = target?.closest?.(".block-content")?.closest?.(".ls-block[blockid]");
    const uuid = block?.getAttribute("blockid");
    if (!uuid || !block?.textContent?.includes("上次停点 ·")) return;
    const ticket = this.navigationSeq;
    const route = this.route();
    void logseq.Editor.getBlock(uuid).then(async row => {
      const stop = parseControlledStopBlock(row);
      if (!stop?.anchor || ticket !== this.navigationSeq || route !== this.route() || !block.isConnected) return;
      const result = await this.navigateToAnchor({ uuid: stop.anchor });
      if (result.message) void logseq.UI.showMsg(result.message, result.status === "located" ? "success" : "warning");
    }).catch(() => undefined);
  };

  private storageKey(container: ResolvedContainer): string {
    const id = container.uuid;
    return `${container.graphId}/${container.kind}/${id}`;
  }

  rememberAnchor(container: ResolvedContainer, uuid: string): void {
    const key = this.storageKey(container);
    this.anchors.set(key, uuid);
    try {
      this.doc?.defaultView?.localStorage.setItem(`tc-focus-anchor/${key}`, uuid);
    } catch {
      // ignore host storage failures
    }
  }

  private readRememberedAnchor(container: ResolvedContainer): string | null {
    const key = this.storageKey(container);
    try {
      return this.anchors.get(key) ?? this.doc?.defaultView?.localStorage.getItem(`tc-focus-anchor/${key}`) ?? null;
    } catch {
      return this.anchors.get(key) ?? null;
    }
  }

  private bindCapture(anchor: FocusAnchor): FocusAnchor {
    this.captures.set(anchor, {
      epoch: this.graphEpoch, route: this.route(),
      graph: graphIdNow().catch(() => null), editor: this.doc?.activeElement ?? null,
    });
    return anchor;
  }

  captureAnchor(): FocusAnchor | null {
    if (this.composing || this.disposed) return null;
    const anchor = captureEditingAnchorFromDoc(this.doc);
    return anchor ? this.bindCapture(anchor) : null;
  }

  /** Shared only by the two reads at the same key press, never by a later write. */
  capturedGraph(anchor: FocusAnchor): Promise<string | null> | undefined {
    return this.captures.get(anchor)?.graph;
  }

  async captureAnchorWithFallback(): Promise<FocusAnchor | null> {
    const fromDom = this.captureAnchor();
    if (fromDom || this.composing || this.disposed) return fromDom;
    const ticket = this.navigationSeq;
    const route = this.route();
    try {
      const current = await logseq.Editor.getCurrentBlock();
      if (current?.uuid && ticket === this.navigationSeq && route === this.route()) {
        return this.bindCapture({ uuid: current.uuid });
      }
    } catch { /* No native editing context to restore. */ }
    return null;
  }

  private async resolveCurrentContainer(): Promise<ResolvedContainer | null> {
    const [graphId, current] = await Promise.all([graphIdNow(), logseq.Editor.getCurrentPage()]);
    if (!graphId) return null;
    if (current?.uuid && typeof current.name === "string") return pageContainer(graphId, current as PageEntity);
    if (current?.uuid) {
      return { graphId, kind: "block", uuid: current.uuid, routeName: current.uuid, root: current as BlockEntity };
    }
    if (!["", "#/", "#/journals"].includes(this.route())) return null;
    const today = journalDayFromMs(Date.now());
    const pages = await logseq.Editor.getAllPages();
    const journal = pages?.find(p => p["journal?"] && p.journalDay === today);
    return journal?.uuid ? pageContainer(graphId, journal) : null;
  }

  private async resolveTargetContainer(target: { workRef?: StageWorkTarget["workRef"] | null }): Promise<ResolvedContainer | null> {
    const ref = target.workRef;
    if (ref?.kind !== "logseq" || !ref.rootUuid || !ref.graphId) return null;
    const graphId = await graphIdNow();
    if (graphId !== ref.graphId) return null;
    const uuid = ref.rootUuid;
    if (ref.sourceKind === "block") {
      const root = await logseq.Editor.getBlock(uuid);
      return root?.uuid === uuid ? { graphId, kind: "block", uuid, routeName: uuid, root } : null;
    }
    // A selected file-graph page may be identified by a durable block witness.
    // A remembered display name alone is never authority to write to a same-named page.
    const page = await logseq.Editor.getPage(uuid);
    if (page?.uuid === uuid) return pageContainer(graphId, page);
    const witness = await logseq.Editor.getBlock(uuid);
    if (witness?.uuid !== uuid || !witness.page?.id) return null;
    const owner = await logseq.Editor.getPage(witness.page.id);
    return owner?.uuid && owner.id === witness.page.id ? pageContainer(graphId, owner) : null;
  }

  /** DSH and writes need the current live UUID, not a page-name bookmark. */
  async resolveStageSource(target: StageWorkTarget): Promise<SourceScope | null> {
    if (this.disposed || this.composing || (target.workKey && target.workKey !== workKey(target.workRef))) return null;
    const epoch = this.graphEpoch;
    const source = await this.resolveTargetContainer(target);
    if (!source || await graphIdNow() !== source.graphId || epoch !== this.graphEpoch || this.disposed || this.composing) return null;
    return {
      graphId: source.graphId, rootUuid: source.uuid,
      ...(source.kind === "page" ? { kind: "page", pageName: source.routeName } : {}),
    };
  }

  private route(): string {
    const hash = this.doc?.defaultView?.location.hash.split("?")[0] ?? "";
    try { return decodeURIComponent(hash).toLowerCase(); }
    catch { return hash.toLowerCase(); }
  }

  private routeMatches(container: ResolvedContainer): boolean {
    const route = this.route();
    return !route || route === "#/page/" + container.routeName.toLowerCase();
  }

  private async onTarget(container: ResolvedContainer, journalDay?: number): Promise<boolean> {
    if (!this.routeMatches(container)) return false;
    const current = await logseq.Editor.getCurrentPage();
    if (!this.routeMatches(container)) return false;
    if (journalDay !== undefined) {
      return current?.uuid === container.uuid && current["journal?"] === true && current.journalDay === journalDay;
    }
    if (current?.uuid === container.uuid) return true;
    // Some file-graph releases return the owning page while the route is a block zoom.
    return container.kind === "block" && !!this.route() && !!current?.id && current.id === container.root?.page?.id;
  }

  private async containerChildren(container: ResolvedContainer): Promise<BlockEntity[]> {
    if (container.kind === "page") {
      const rows = await logseq.Editor.getPageBlocksTree(container.routeName);
      if (!rows) throw Error("无法读取原页");
      return rows;
    }
    const root = await logseq.Editor.getBlock(container.uuid, { includeChildren: true });
    if (!root || root.uuid !== container.uuid || root.children?.some(Array.isArray)) throw Error("无法读取原段");
    return (root.children ?? []).filter((child): child is BlockEntity => !Array.isArray(child));
  }

  private async stabilizeBlockUuid(anchorUuid: string, container: ResolvedContainer): Promise<void> {
    const epoch = this.graphEpoch;
    const isDbGraph = await currentGraphIsDb(logseq.App);
    const uuids = new Set([anchorUuid, ...(container.kind === "block" ? [container.uuid] : [])]);
    for (const uuid of uuids) {
      const blk = await logseq.Editor.getBlock(uuid);
      if (blk?.uuid !== uuid) throw Error("原段已不存在");
      if (isDbGraph || blk.properties?.id === uuid) continue;
      if (typeof blk.content !== "string") throw Error("无法核对原段");
      await ensurePersistentSourceIdentity(
        {
          getBlock: (id) => logseq.Editor.getBlock(id),
          upsertBlockProperty: async (id, property, value) => {
            const current = await logseq.App.getCurrentGraph();
            if (!current || graphIdentity(current) !== container.graphId || this.composing || this.disposed || epoch !== this.graphEpoch) {
              throw new Error("停笔行所在图谱已切换");
            }
            await logseq.Editor.upsertBlockProperty(id, property, value);
          },
        },
        { uuid, content: blk.content, isDbGraph },
      );
    }
  }

  /** Today's Journal is an explicit place, not a project suggested by a similar title. */
  async navigateJournal(graphId: string, day: number, pageUuid: string): Promise<FocusNavigationResult> {
    if (!pageUuid || !graphId || day !== journalDayFromMs(Date.now())) return NO_SOURCE;
    return this.navigateTarget({
      title: "今日日记",
      workRef: { kind: "logseq", graphId, rootUuid: pageUuid, sourceKind: "page" },
    }, null, { journalDay: day });
  }

  // Desktop creates a block even when its content is "". Hand focus to its
  // real + affordance instead: Enter means "start a line", not "edit yesterday's
  // import", and a visit alone remains read-only.
  private async offerJournalLine(verify: () => Promise<boolean>, routed: boolean): Promise<FocusNavigationResult> {
    const doc = this.doc!;
    const find = () => {
      const main = doc.getElementById("main-content-container");
      const candidates = main?.querySelectorAll<HTMLElement>(
        '.add-button-link-wrap[tabindex="0"], .ls-block:not([blockid]) > .flex-row > .flex-1[tabindex="0"]',
      );
      const visible = Array.from(candidates ?? []).filter(el =>
        !el.closest('[hidden],[aria-hidden="true"],#right-sidebar,.references-blocks,.block-ref')
        && (!doc.documentElement.clientWidth || el.getClientRects().length));
      return visible.length === 1 ? visible[0] : null;
    };
    // On a cross-page route the old + may still be mounted, then Desktop
    // paints again ~200 ms later. Only a neutral focus permits a hand-off.
    const until = performance.now() + (routed ? 560 : 0);
    const main = doc.getElementById("main-content-container");
    const owner = doc.getElementById("task-copilot-vnext_iframe");
    const fromStage = () => {
      if (!owner || owner !== doc.activeElement) return false;
      // The dismissed overlay's iframe may stay active even after the route mounted.
      const active = (owner as HTMLIFrameElement).contentDocument?.activeElement;
      return !active?.closest('input, textarea, [contenteditable="true"]');
    };
    if (routed) await new Promise<void>(resolve => (doc.defaultView ?? globalThis).setTimeout(resolve, 240));
    do {
      const add = find();
      if (add && doc.activeElement !== add && (fromStage() || doc.activeElement === main || doc.activeElement === doc.body)) {
        if (!await verify()) return ABORTED;
        if (add.isConnected && (fromStage() || doc.activeElement === main || doc.activeElement === doc.body)) add.focus();
      }
      if (performance.now() >= until) break;
      await waitForHostSignal(doc, Math.min(until - performance.now(), doc.activeElement === add ? 560 : 80),
        doc.activeElement === add && add ? add : undefined);
    } while (performance.now() < until);
    if (!await verify()) return ABORTED;
    const current = find();
    if (current && doc.activeElement === current) {
      return { status: "page-only", message: "按 Enter 在今日日记另起一行" };
    }
    return { status: "page-only", message: "今日日记已打开，请点一下要写的位置" };
  }

  /**
   * An explicit paragraph is a promise; never substitute an unrelated paragraph.
   * A writing request with no such promise may choose the best native body.
   */
  async navigateTarget(
    target: NavigationTarget,
    anchor?: FocusAnchor | null,
    { journalDay, manualStop }: { journalDay?: number; manualStop?: string } = {},
  ): Promise<FocusNavigationResult> {
    if (this.composing || this.disposed) return ABORTED;
    if (!this.doc) return NO_SOURCE;
    if (this.lookup) this.lookup.started = true;
    const seq = ++this.navigationSeq;
    const valid = () => !this.disposed && !this.composing && seq === this.navigationSeq;
    const origin = this.route();
    try {
      const container = await this.resolveTargetContainer(target);
      if (!valid() || origin !== this.route()) return ABORTED;
      if (!container) return NO_SOURCE;
      if (journalDay !== undefined) {
        const page = container.page;
        if (!page || target.workRef.kind !== "logseq" || page.uuid !== target.workRef.rootUuid
          || !page["journal?"] || page.journalDay !== journalDay) return NO_SOURCE;
      }
      const rows = await this.containerChildren(container);
      const bodies = writingBlocks(container.root ? [...rows, { ...container.root, children: [] }] : rows);
      const journalLine = journalDay === undefined ? undefined : [...rows].reverse().find(row =>
        !!row.uuid && typeof row.content === "string" && !row.content.trim() && !row.children?.length);
      const requested = anchor?.uuid ?? target.lastBlockUuid ?? (container.kind === "block" ? container.uuid : undefined);
      const stops = controlledStops(rows);
      const stop = stops.length === 1 ? stops[0]?.anchor : undefined;
      if (manualStop !== undefined && (!requested || stop !== requested || stops[0]?.text !== manualStop
        || this.readRememberedAnchor(container) !== requested || !bodies.has(requested))) return NO_SOURCE;
      const uuid = journalDay !== undefined ? journalLine?.uuid : requested
        ? (bodies.has(requested) ? requested : null)
        : [stop, this.readRememberedAnchor(container)].find(id => id && bodies.has(id))
          ?? bodies.keys().next().value;
      const exact = uuid && anchor?.uuid === uuid ? anchor : null;
      const graphMatches = async () => valid() && await graphIdNow() === container.graphId && valid()
        && (journalDay === undefined || journalDayFromMs(Date.now()) === journalDay);

      const [sameGraph, atTarget] = await Promise.all([graphMatches(), this.onTarget(container)]);
      if (!sameGraph || !valid() || origin !== this.route()) return ABORTED;
      const routed = !atTarget;
      if (routed) {
        await logseq.App.pushState("page", { name: container.routeName }, uuid ? { anchor: "block-content-" + uuid } : undefined);
        // The host hash and SDK page update on different frames. Don't cross
        // the bridge while the hash still names the old page.
        const until = performance.now() + 650;
        while (!await this.onTarget(container)) {
          if (!valid() || (this.route() !== origin && !this.routeMatches(container))) return ABORTED;
          if (performance.now() >= until) return { status: "missing", message: "没有确认原页已打开" };
          await waitForHostSignal(this.doc, Math.min(60, until - performance.now()));
        }
      }
      if (!valid() || !this.routeMatches(container)) return ABORTED;
      const verify = async () => {
        if (!valid() || !this.routeMatches(container)) return false;
        const [graph, live] = await Promise.all([graphMatches(), this.onTarget(container, journalDay)]);
        return graph && live && valid() && this.routeMatches(container);
      };
      if (!uuid) {
        if (journalDay !== undefined) return await this.offerJournalLine(verify, routed);
        if (!await verify()) return ABORTED;
        return {
          status: "page-only",
          message: requested || stop ? "原段没找到，已打开原页" : "已打开原页，还没有正文，可在属性下方另起一段",
        };
      }
      const result = await navigateBlockInView(
        this.doc, exact ?? { uuid }, this.editBlock,
        { routeStillMatches: () => valid() && this.routeMatches(container), verify, routed, beacon: journalDay === undefined },
      );
      if (result.status === "missing") {
        return { status: "page-only", message: "已打开原页，原段还没有显示" };
      }
      if (result.status === "edited") this.rememberAnchor(container, uuid);
      return result;
    } catch {
      return valid() ? { status: "missing", message: "无法确认原文位置，请稍后再试" } : ABORTED;
    }
  }

  async navigateFocusWork(session: ActiveFocusSession, anchor?: FocusAnchor | null): Promise<FocusNavigationResult> {
    // A typed timer title isn't an address. The saved UUID can be a page
    // witness only when the unique live stop AND this graph's remembered
    // source agree with this session. Never search for a page by title.
    if (!session.workRef && !session.projectWorkKey && session.stopNote && session.lastBlockUuid) {
      if (anchor && anchor.uuid !== session.lastBlockUuid) return NO_SOURCE;
      const valid = this.beginNavigationIntent();
      const graphId = await graphIdNow().catch(() => null);
      if (!valid()) return ABORTED;
      if (!graphId) return NO_SOURCE;
      return this.navigateTarget({
        title: session.title,
        workRef: { kind: "logseq", graphId, sourceKind: "page", rootUuid: session.lastBlockUuid },
        lastBlockUuid: session.lastBlockUuid,
      }, anchor, { manualStop: session.stopNote });
    }
    if (session.workRef?.kind !== "logseq") return NO_SOURCE;
    return this.navigateTarget({
      workRef: session.workRef,
      title: session.title,
      ...(session.lastBlockUuid ? { lastBlockUuid: session.lastBlockUuid } : {}),
    }, anchor);
  }

  private editBlock = async (anchor: FocusAnchor): Promise<void> => {
    await logseq.Editor.editBlock(anchor.uuid, anchor.start === undefined ? undefined : { pos: anchor.start });
  };

  /** No WorkRef: only restore a mounted local editor, never infer a page from a UUID. */
  async navigateToAnchor(anchor: FocusAnchor | null, beacon = true, routeStillMatches?: () => boolean): Promise<FocusNavigationResult> {
    if (!anchor?.uuid) return NO_SOURCE;
    if (this.composing || this.disposed) return ABORTED;
    const seq = ++this.navigationSeq;
    const route = this.route();
    const captured = this.captures.get(anchor);
    if (captured && (captured.epoch !== this.graphEpoch || captured.route !== route)) return ABORTED;
    const valid = () => !this.composing && !this.disposed && seq === this.navigationSeq
      && route === this.route() && (routeStillMatches?.() ?? true);
    try {
      const graphId = await graphIdNow();
      if (!graphId || (captured && await captured.graph !== graphId) || !valid()) return ABORTED;
      const doc = this.doc;
      const edit = async (point: FocusAnchor) => {
        if (captured && doc && (doc.activeElement === doc.body || doc.activeElement === captured.editor)
          && restoreMountedCaret(doc, captured.editor, point)) return;
        await this.editBlock(point);
      };
      return await navigateBlockInView(doc, anchor, edit, {
        routeStillMatches: valid,
        verify: async () => await graphIdNow() === graphId,
        beacon,
      });
    } catch {
      return valid() ? NO_SOURCE : ABORTED;
    }
  }

  /** Boolean compatibility is deliberately strict: only verified editing counts. */
  async openTarget(target: NavigationTarget): Promise<boolean> {
    return (await this.navigateTarget(target)).status === "edited";
  }

  async openFocusWork(session: ActiveFocusSession): Promise<boolean> {
    return (await this.navigateFocusWork(session)).status === "edited";
  }

  async returnToAnchor(anchor: FocusAnchor | null, beacon = true, routeStillMatches?: () => boolean): Promise<boolean> {
    return (await this.navigateToAnchor(anchor, beacon, routeStillMatches)).status === "edited";
  }

  private async sourceContainer(session: ActiveFocusSession | null): Promise<ResolvedContainer | null> {
    if (!session?.workRef && session?.projectWorkKey) return null;
    return session?.workRef ? this.resolveTargetContainer(session) : this.resolveCurrentContainer();
  }

  async readAnchorDraft(uuid: string, session: ActiveFocusSession | null): Promise<string | undefined> {
    if (!uuid || this.composing || this.disposed) return undefined;
    const epoch = this.graphEpoch;
    const container = await this.sourceContainer(session);
    if (!container) return undefined;
    const rows = await this.containerChildren(container);
    const block = writingBlocks(container.root ? [...rows, container.root] : rows).get(uuid);
    if (!block || await graphIdNow() !== container.graphId || this.composing || this.disposed || epoch !== this.graphEpoch) return undefined;
    this.rememberAnchor(container, uuid);
    const line = (block.content ?? block.title)?.split("\n", 1)[0]?.trim();
    return line ? line.slice(0, 160) : undefined;
  }

  /** Serialise check/create/read-back, so rapid clicks can't each observe an empty page. */
  saveControlledStopBlock(session: ActiveFocusSession | null, stopNote: string, anchor: FocusAnchor | null): Promise<boolean> {
    const clean = stopNote.trim();
    if (!clean || /[\r\n]/u.test(clean) || this.composing || this.disposed) return Promise.resolve(false);
    const epoch = this.graphEpoch;
    const opening = this.sourceContainer(session).catch(() => null);
    this.stopQueue = this.stopQueue.then(async () => {
      const container = await opening;
      if (!container) return false;
      const valid = async () => await graphIdNow() === container.graphId
        && !this.composing && !this.disposed && epoch === this.graphEpoch;
      const bound = anchor && this.captures.get(anchor);
      if (bound && (bound.epoch !== epoch || await bound.graph !== container.graphId)) return false;
      if (!await valid()) return false;

      const rows = await this.containerChildren(container);
      const stops = controlledStops(rows);
      if (stops.length > 1) return false;
      const existing = stops[0];
      if (anchor?.uuid) {
        if (!writingBlocks(container.root ? [...rows, container.root] : rows).has(anchor.uuid)) return false;
        if (!await valid()) return false;
        await this.stabilizeBlockUuid(anchor.uuid, container);
      }
      const anchorVal = anchor?.uuid ?? existing?.anchor ?? "true";
      const title = `上次停点 · ${clean}`;
      const property = `${STOP_ANCHOR_PROPERTY}:: ${anchorVal}`;
      const content = `${title}\n${property}`;
      if (!await valid()) return false;
      let writtenId = existing?.uuid;
      if (writtenId) {
        // Replace just our title and anchor. Keep native id:: and any notes the writer added.
        const source = rows.find(row => row.uuid === writtenId)?.content;
        const current = await logseq.Editor.getBlock(writtenId);
        if (!source || current?.content !== source || !await valid()) return false;
        const next = source.replace(/^[^\r\n]*/u, () => title).replace(/^tc-stop-anchor::[^\r\n]*/mu, () => property);
        await logseq.Editor.updateBlock(writtenId, next);
      } else if (container.kind === "page") {
        let lastAttribute: BlockEntity | null = null;
        for (const row of rows) {
          if (!isPageProperty(row)) break;
          lastAttribute = row;
        }
        // Logseq Desktop accepts focus:false even where the older SDK omits the flag.
        const quiet: { focus: false; properties?: Record<string, unknown> } = { focus: false };
        if (lastAttribute) {
          const after = { ...quiet, sibling: true, before: false };
          writtenId = (await logseq.Editor.insertBlock(lastAttribute.uuid, content, after))?.uuid;
        } else {
          writtenId = (await logseq.Editor.prependBlockInPage(container.routeName, content, quiet))?.uuid;
        }
      } else {
        const first = rows[0];
        const place = { sibling: !!first, before: !!first, focus: false };
        writtenId = (await logseq.Editor.insertBlock(first?.uuid ?? container.uuid, content, place))?.uuid;
      }
      if (!writtenId || !await valid()) return false;
      const persisted = controlledStops(await this.containerChildren(container));
      const saved = persisted[0];
      if (persisted.length !== 1 || saved?.uuid !== writtenId || saved.text !== clean
        || (saved.anchor ?? "true") !== anchorVal || !await valid()) return false;
      if (anchor?.uuid) this.rememberAnchor(container, anchor.uuid);
      return true;
    }).catch(() => false);
    return this.stopQueue;
  }

  dispose(): void {
    this.disposed = true;
    this.cancelNavigation();
    this.unsubscribeGraph?.();
    this.doc?.removeEventListener("compositionstart", this.onCompositionStart, true);
    this.doc?.removeEventListener("compositionend", this.onCompositionEnd, true);
    this.doc?.removeEventListener("click", this.onNativeStopBlockClick, true);
    this.doc?.removeEventListener("pointerdown", this.cancelNavigation, true);
    this.doc?.removeEventListener("keydown", this.cancelNavigation, true);
    this.doc?.removeEventListener("beforeinput", this.cancelNavigation, true);
  }
}
