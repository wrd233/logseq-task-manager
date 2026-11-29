import type { BlockEntity, PageEntity } from "@logseq/libs/dist/LSPlugin";
import type { ActiveFocusSession, StageWorkTarget } from "@task-copilot/stage-runtime";
import { graphIdentity } from "../../graph-adapter.ts";
import { hostDocument } from "../../host/panel-host.ts";
import { currentGraphIsDb, ensurePersistentSourceIdentity } from "../../source-identity.ts";
import { journalDayFromMs } from "../agent-workspace/journal-inbox.ts";

export interface FocusAnchor {
  uuid: string;
  start?: number;
}

export interface FocusStopRecord {
  uuid: string;
  text: string;
  anchor?: string;
}

export const STOP_ANCHOR_PROPERTY = "tc-stop-anchor";

const BEACON_STYLE_ID = "tcs-lsq-beacon-style";
const BEACON_CSS = `
.ls-block.tc-beacon > .block-main-container,
.ls-block.tc-beacon {
  animation: tc-beacon-glow 1.5s ease-out;
}
@keyframes tc-beacon-glow {
  0% { background: color-mix(in srgb, var(--ls-link-text-color, #316292) 22%, transparent); border-radius: 6px; }
  35% { background: color-mix(in srgb, var(--ls-link-text-color, #316292) 14%, transparent); border-radius: 6px; }
  100% { background: transparent; }
}
@media (prefers-reduced-motion: reduce) {
  .ls-block.tc-beacon > .block-main-container,
  .ls-block.tc-beacon { animation: none; }
}
`;

export function parseControlledStopBlock(block: { uuid?: string; content?: string } | null | undefined): FocusStopRecord | null {
  if (!block?.uuid || typeof block.content !== "string") return null;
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
    ?? doc.querySelector<HTMLTextAreaElement>(".editor-wrapper textarea");
  const blockEl = (editor ?? active)?.closest?.(".ls-block[blockid]") as HTMLElement | null;
  const uuid = blockEl?.getAttribute("blockid")?.trim();
  if (!uuid) return null;
  const start = editor && typeof editor.selectionStart === "number" ? editor.selectionStart : undefined;
  return { uuid, ...(start !== undefined ? { start } : {}) };
}

function hostWindow(doc: Document): Window {
  return doc.defaultView ?? window;
}

function ensureBeaconStyle(doc: Document): void {
  const existing = doc.getElementById(BEACON_STYLE_ID);
  if (existing) {
    if (existing.textContent !== BEACON_CSS) existing.textContent = BEACON_CSS;
    return;
  }
  const style = doc.createElement("style");
  style.id = BEACON_STYLE_ID;
  style.textContent = BEACON_CSS;
  doc.head.appendChild(style);
}

function triggerBlockBeacon(doc: Document, blockEl: HTMLElement): void {
  ensureBeaconStyle(doc);
  blockEl.classList.remove("tc-beacon");
  void blockEl.offsetWidth;
  blockEl.classList.add("tc-beacon");
  const win = hostWindow(doc);
  win.setTimeout(() => {
    blockEl.classList.remove("tc-beacon");
  }, 1550);
}

/**
 * Waits up to maxWaitMs (default 600ms) for the target Logseq block DOM node to mount,
 * focuses it cleanly without interrupting IME composition, and triggers a 1.5s soft glow.
 */
export async function jumpToBlockWithBeacon(
  doc: Document | null,
  anchor: FocusAnchor,
  editBlock: (anchor: FocusAnchor) => Promise<void>,
  options: {
    isComposing?: () => boolean;
    routeStillMatches?: () => boolean;
    beacon?: boolean;
    maxWaitMs?: number;
    stepMs?: number;
  } = {},
): Promise<boolean> {
  if (!doc || !anchor.uuid || options.isComposing?.()) return false;
  const maxWaitMs = options.maxWaitMs ?? 600;
  const stepMs = options.stepMs ?? 50;
  const win = hostWindow(doc);
  const selector = `.ls-block[blockid="${typeof CSS !== "undefined" && CSS.escape ? CSS.escape(anchor.uuid) : anchor.uuid.replace(/["\\]/g, "\\$&")}"]`;

  let blockEl = doc.querySelector<HTMLElement>(selector);
  const deadline = Date.now() + maxWaitMs;
  while (!blockEl && Date.now() < deadline) {
    if (options.isComposing?.()) return false;
    if (options.routeStillMatches && !options.routeStillMatches()) return false;
    await new Promise<void>((resolve) => win.setTimeout(resolve, stepMs));
    blockEl = doc.querySelector<HTMLElement>(selector);
  }

  if (options.isComposing?.()) return false;
  if (options.routeStillMatches && !options.routeStillMatches()) return false;
  if (!blockEl) return false;

  try {
    blockEl.scrollIntoView?.({ block: "center", behavior: "smooth" });
  } catch {
    // happy-dom or restricted scroll container
  }
  try {
    await editBlock(anchor);
  } catch {
    // Fail open: still show beacon so the user immediately sees the target block
  }
  if (options.beacon !== false) {
    triggerBlockBeacon(doc, blockEl);
  }
  return true;
}

interface ResolvedContainer {
  graphId: string;
  kind: "page" | "block";
  uuid: string;
  routeName: string;
}

export class FocusAnchorController {
  private readonly doc: Document | null;
  private readonly anchors = new Map<string, string>();
  private composing = false;
  private navigationSeq = 0;
  private disposed = false;

  constructor(doc?: Document | null) {
    this.doc = doc !== undefined ? doc : hostDocument();
    if (this.doc) {
      this.doc.addEventListener("compositionstart", this.onCompositionStart, true);
      this.doc.addEventListener("compositionend", this.onCompositionEnd, true);
      this.doc.addEventListener("click", this.onNativeStopBlockClick, true);
    }
  }

  get isComposing(): boolean {
    return this.composing;
  }

  get document(): Document | null {
    return this.doc;
  }

  private onCompositionStart = (): void => {
    this.composing = true;
  };

  private onCompositionEnd = (): void => {
    this.composing = false;
  };

  private onNativeStopBlockClick = (event: MouseEvent): void => {
    if (this.composing || this.disposed) return;
    const target = event.target as Element | null;
    const blockEl = target?.closest?.(".block-content")?.closest?.(".ls-block[blockid]") as HTMLElement | null;
    const uuid = blockEl?.getAttribute("blockid");
    if (!uuid) return;
    const text = blockEl?.textContent ?? "";
    if (!text.includes("上次停点 ·") && !text.includes(STOP_ANCHOR_PROPERTY)) return;
    void logseq.Editor.getBlock(uuid)
      .then((blk) => {
        const stop = parseControlledStopBlock(blk);
        if (!stop?.anchor) return;
        event.preventDefault();
        event.stopPropagation();
        return this.returnToAnchor({ uuid: stop.anchor }, true);
      })
      .catch(() => undefined);
  };

  private storageKey(container: ResolvedContainer): string {
    const id = container.kind === "page" ? container.routeName.toLowerCase() : container.uuid;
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

  captureAnchor(): FocusAnchor | null {
    return captureEditingAnchorFromDoc(this.doc);
  }

  async captureAnchorWithFallback(): Promise<FocusAnchor | null> {
    const fromDom = this.captureAnchor();
    if (fromDom) return fromDom;
    try {
      const current = await logseq.Editor.getCurrentBlock();
      if (current?.uuid) return { uuid: current.uuid };
    } catch {
      // fail open
    }
    return null;
  }

  private async resolveCurrentContainer(): Promise<ResolvedContainer | null> {
    try {
      const graph = await logseq.App.getCurrentGraph();
      if (!graph) return null;
      const graphId = graphIdentity(graph);
      const current = await logseq.Editor.getCurrentPage();
      if (current && "name" in current && typeof current.name === "string" && current.uuid) {
        const page = current as PageEntity;
        const routeName = page.originalName ?? page.name;
        return { graphId, kind: "page", uuid: page.uuid, routeName };
      }
      if (current && "uuid" in current && typeof current.uuid === "string") {
        return { graphId, kind: "block", uuid: current.uuid, routeName: current.uuid };
      }
      const today = journalDayFromMs(Date.now());
      const pages = (await logseq.Editor.getAllPages().catch(() => [])) ?? [];
      const journal = pages.find((p) => p["journal?"] && p.journalDay === today);
      if (journal?.uuid) {
        const routeName = journal.originalName ?? journal.name;
        return { graphId, kind: "page", uuid: journal.uuid, routeName };
      }
    } catch {
      // fail open
    }
    return null;
  }

  private async resolveTargetContainer(target: {
    workRef?: { kind: string; graphId?: string; rootUuid?: string; sourceKind?: string } | null;
    title: string;
    pageTitle?: string;
  }): Promise<ResolvedContainer | null> {
    if (target.workRef?.kind !== "logseq" || !target.workRef.rootUuid) return null;
    const graph = await logseq.App.getCurrentGraph();
    if (!graph) return null;
    const graphId = graphIdentity(graph);
    if (target.workRef.graphId && graphId !== target.workRef.graphId) return null;

    if (target.workRef.sourceKind === "block") {
      const block = await logseq.Editor.getBlock(target.workRef.rootUuid).catch(() => null);
      if (!block) return null;
      return { graphId, kind: "block", uuid: block.uuid, routeName: block.uuid };
    }

    let page = await logseq.Editor.getPage(target.workRef.rootUuid).catch(() => null);
    if (!page) {
      const blk = await logseq.Editor.getBlock(target.workRef.rootUuid).catch(() => null);
      if (blk?.page?.id) page = await logseq.Editor.getPage(blk.page.id).catch(() => null);
    }
    if (!page && (target.pageTitle || target.title)) {
      page = await logseq.Editor.getPage(target.pageTitle ?? target.title).catch(() => null);
    }
    if (!page) {
      return { graphId, kind: "page", uuid: target.workRef.rootUuid, routeName: target.pageTitle ?? target.title };
    }
    const routeName = (page as PageEntity).originalName ?? (page as PageEntity).name;
    return { graphId, kind: "page", uuid: page.uuid, routeName };
  }

  private routeMatches(container: ResolvedContainer): boolean {
    const hash = this.doc?.defaultView?.location.hash;
    if (!hash) return true;
    const path = hash.split("?")[0]?.toLowerCase();
    return path === `#/page/${encodeURIComponent(container.routeName)}`.toLowerCase();
  }

  private async containerChildren(container: ResolvedContainer): Promise<BlockEntity[]> {
    if (container.kind === "page") {
      return (await logseq.Editor.getPageBlocksTree(container.routeName).catch(() => [])) ?? [];
    }
    const blk = await logseq.Editor.getBlock(container.uuid, { includeChildren: true }).catch(() => null);
    return (blk?.children ?? []).filter((child): child is BlockEntity => !Array.isArray(child));
  }

  private async readStopBlock(container: ResolvedContainer): Promise<FocusStopRecord | null> {
    for (const block of await this.containerChildren(container)) {
      const parsed = parseControlledStopBlock(block);
      if (parsed) return parsed;
    }
    return null;
  }

  private async stabilizeBlockUuid(anchorUuid: string, container: ResolvedContainer): Promise<void> {
    const isDbGraph = await currentGraphIsDb(logseq.App);
    if (isDbGraph) return;
    const uuids = new Set([anchorUuid, ...(container.kind === "block" ? [container.uuid] : [])]);
    for (const uuid of uuids) {
      const blk = await logseq.Editor.getBlock(uuid).catch(() => null);
      if (typeof blk?.content !== "string" || blk.properties?.id === uuid) continue;
      await ensurePersistentSourceIdentity(
        {
          getBlock: (id) => logseq.Editor.getBlock(id),
          upsertBlockProperty: async (id, property, value) => {
            const current = await logseq.App.getCurrentGraph();
            if (!current || graphIdentity(current) !== container.graphId || this.composing) {
              throw new Error("停笔行所在图谱已切换");
            }
            await logseq.Editor.upsertBlockProperty(id, property, value);
          },
        },
        { uuid, content: blk.content, isDbGraph },
      );
    }
  }

  /**
   * Dual-granularity navigation for Page vs native Block Zoom-in,
   * followed by finite <= 600ms poll and 1.5s soft beacon on the last edited block.
   */
  async openTarget(target: Pick<StageWorkTarget, "workRef" | "title" | "pageTitle" | "lastBlockUuid">): Promise<boolean> {
    if (this.composing || this.disposed) return false;
    const seq = ++this.navigationSeq;
    const container = await this.resolveTargetContainer(target);
    if (!container || this.disposed || seq !== this.navigationSeq) return false;

    const stop = await this.readStopBlock(container);
    if (this.disposed || seq !== this.navigationSeq || this.composing) return false;

    if (!this.routeMatches(container)) {
      logseq.App.pushState("page", { name: container.routeName });
    }

    const anchorUuid =
      target.lastBlockUuid
      ?? this.readRememberedAnchor(container)
      ?? stop?.anchor
      ?? (container.kind === "block" ? container.uuid : null);

    if (anchorUuid) {
      this.rememberAnchor(container, anchorUuid);
      await this.returnToAnchor({ uuid: anchorUuid }, true, () => this.routeMatches(container));
    }
    return true;
  }

  async openFocusWork(session: ActiveFocusSession): Promise<boolean> {
    if (!session.workRef || session.workRef.kind !== "logseq") return false;
    return this.openTarget({
      workRef: session.workRef,
      title: session.title,
      ...(session.lastBlockUuid ? { lastBlockUuid: session.lastBlockUuid } : {}),
    });
  }

  async returnToAnchor(anchor: FocusAnchor | null, beacon = true, routeStillMatches?: () => boolean): Promise<boolean> {
    if (!anchor?.uuid || this.composing || this.disposed) return false;
    return jumpToBlockWithBeacon(
      this.doc,
      anchor,
      async (target) => {
        await logseq.Editor.editBlock(target.uuid, target.start === undefined ? undefined : { pos: target.start });
      },
      {
        isComposing: () => this.composing || this.disposed,
        ...(routeStillMatches ? { routeStillMatches } : {}),
        beacon,
      },
    );
  }

  async readAnchorDraft(uuid: string, session: ActiveFocusSession | null): Promise<string | undefined> {
    if (!uuid || this.composing) return undefined;
    const container = (session ? await this.resolveTargetContainer(session) : null) ?? (await this.resolveCurrentContainer());
    if (container && !this.composing) {
      this.rememberAnchor(container, uuid);
      await this.stabilizeBlockUuid(uuid, container).catch(() => undefined);
    }
    const blk = await logseq.Editor.getBlock(uuid).catch(() => null);
    const firstLine = blk?.content?.split("\n", 1)[0]?.trim();
    return firstLine ? firstLine.slice(0, 160) : undefined;
  }

  async saveControlledStopBlock(session: ActiveFocusSession | null, stopNote: string, anchor: FocusAnchor | null): Promise<boolean> {
    const clean = stopNote.trim();
    if (!clean || this.composing || this.disposed) return false;
    const container =
      (await this.resolveCurrentContainer())
      ?? (session ? await this.resolveTargetContainer(session) : null);
    if (!container) return false;

    if (anchor?.uuid) {
      this.rememberAnchor(container, anchor.uuid);
      await this.stabilizeBlockUuid(anchor.uuid, container).catch(() => undefined);
    }

    const existing = await this.readStopBlock(container);
    const currentGraph = await logseq.App.getCurrentGraph();
    if (!currentGraph || graphIdentity(currentGraph) !== container.graphId || this.composing) return false;

    const anchorVal = anchor?.uuid ?? existing?.anchor ?? "true";
    const content = `上次停点 · ${clean}\n${STOP_ANCHOR_PROPERTY}:: ${anchorVal}`;

    if (existing?.uuid) {
      await logseq.Editor.updateBlock(existing.uuid, content);
      return true;
    }
    if (container.kind === "page") {
      const created = await logseq.Editor.prependBlockInPage(container.routeName, content);
      return Boolean(created?.uuid);
    }
    const children = await this.containerChildren(container);
    const first = children[0];
    if (this.composing) return false;
    const created = await logseq.Editor.insertBlock(first?.uuid ?? container.uuid, content, {
      sibling: Boolean(first),
      before: Boolean(first),
    });
    return Boolean(created?.uuid);
  }

  dispose(): void {
    this.disposed = true;
    this.navigationSeq += 1;
    if (this.doc) {
      this.doc.removeEventListener("compositionstart", this.onCompositionStart, true);
      this.doc.removeEventListener("compositionend", this.onCompositionEnd, true);
      this.doc.removeEventListener("click", this.onNativeStopBlockClick, true);
    }
  }
}
