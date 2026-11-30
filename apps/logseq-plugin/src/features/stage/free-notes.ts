import type { BlockEntity, PageEntity } from "@logseq/libs/dist/LSPlugin";
import { graphIdentity } from "../../graph-adapter.ts";
import { hostDocument } from "../../host/panel-host.ts";
import { findJournalPageByDay, journalDayFromMs } from "../agent-workspace/journal-inbox.ts";
import type { FocusAnchor, FocusAnchorController } from "./focus-anchor.ts";

const FREE_NOTES_HEADING = "自由随记";
const AGENT_MARK_PROPERTY = "agent-ready";
const FREE_NOTES_DEBOUNCE_MS = 250;
const IGNORED_MUTATION_SELECTOR =
  ".tc-free-tools, [data-work-reading], [data-work-dsh], [data-tc-formal-marker], [data-tc-free-ignore], .tcs-lsq-focus-bar, .tcs-lsq-focus-slip, .tc-free-pad, .tc-free-blind";

export interface FreeNotesScope {
  graphId: string;
  kind: "block" | "page" | "journals";
  uuid: string;
  routeName: string;
  title: string;
  journalPage?: string;
}

export interface NoteBlock {
  uuid: string;
  content: string;
  marked?: boolean;
}

export interface FreeNotesPort {
  roots(scope: FreeNotesScope): Promise<NoteBlock[]>;
  children(parentUuid: string): Promise<NoteBlock[]>;
  createParent(scope: FreeNotesScope): Promise<NoteBlock>;
  append(parentUuid: string, content: string): Promise<NoteBlock>;
  update(uuid: string, content: string): Promise<void>;
  isEditing(uuid: string): Promise<boolean>;
  checkGraph(scope: FreeNotesScope): Promise<void>;
}

export interface FloatingRow {
  uuid?: string;
  base: string;
  saved: string;
  value: string;
}

function makeDraftRow(block?: NoteBlock): FloatingRow {
  return {
    ...(block ? { uuid: block.uuid } : {}),
    base: block?.content ?? "",
    saved: block?.content ?? "",
    value: block?.content ?? "",
  };
}

export function matchesFreeNotesShortcut(event: KeyboardEvent, setting: unknown): boolean {
  const raw = typeof setting === "string" && setting.trim() ? setting.trim() : "ctrl+.";
  const parts = raw
    .toLowerCase()
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);
  const key = parts.pop();
  if (!key) return false;
  const keyMatches =
    event.key.toLowerCase() === key
    || (key === "." && (event.code === "Period" || event.key === "。"));
  if (!keyMatches) return false;
  const wantAlt = parts.includes("alt");
  const wantShift = parts.includes("shift");
  const wantMod = parts.includes("mod");
  const wantCmd = parts.includes("cmd") || parts.includes("meta");
  const wantCtrl = parts.includes("ctrl") || parts.includes("control");
  const modsMatch =
    event.altKey === wantAlt
    && event.shiftKey === wantShift
    && (wantMod
      ? event.ctrlKey !== event.metaKey
      : event.metaKey === wantCmd && event.ctrlKey === wantCtrl);
  return modsMatch;
}

/**
 * Serialized write queue + anti-concurrent-overwrite store for native 「自由随记」 blocks.
 * - Concurrent blind captures create at most 1 parent block and preserve submission order.
 * - Floating pad edits never clobber externally edited or actively edited native blocks;
 *   they safely append a new child block instead.
 */
export class FreeNotesStore {
  private pending: Promise<unknown> = Promise.resolve();

  constructor(private readonly port: FreeNotesPort) {}

  enqueue<T>(write: () => Promise<T>): Promise<T> {
    const next = this.pending.then(write);
    this.pending = next.catch(() => undefined);
    return next;
  }

  async findParent(scope: FreeNotesScope): Promise<NoteBlock | undefined> {
    const roots = await this.port.roots(scope);
    return roots.find((block) => block.content.split("\n", 1)[0]?.trim() === FREE_NOTES_HEADING);
  }

  append(scope: FreeNotesScope, text: string): Promise<NoteBlock> {
    return this.enqueue(async () => {
      await this.port.checkGraph(scope);
      let parent = await this.findParent(scope);
      await this.port.checkGraph(scope);
      parent ??= await this.port.createParent(scope);
      await this.port.checkGraph(scope);
      return this.port.append(parent.uuid, text);
    });
  }

  async read(scope: FreeNotesScope, parentUuid: string): Promise<FloatingRow[]> {
    await this.port.checkGraph(scope);
    return (await this.port.children(parentUuid)).map(makeDraftRow);
  }

  sync(scope: FreeNotesScope, parentUuid: string, rows: FloatingRow[]): Promise<boolean> {
    return this.enqueue(async () => {
      if (!rows.some((row) => row.value !== row.saved)) return false;
      await this.port.checkGraph(scope);
      if ((await this.findParent(scope))?.uuid !== parentUuid) {
        throw new Error("原随记块已移动，草稿仍在悬浮窗");
      }
      let forked = false;
      for (const row of rows) {
        const value = row.value;
        if (value === row.saved || (!row.uuid && !value.trim())) continue;
        const editing = row.uuid ? await this.port.isEditing(row.uuid) : false;
        const current = row.uuid
          ? (await this.port.children(parentUuid)).find((block) => block.uuid === row.uuid)
          : undefined;
        await this.port.checkGraph(scope);
        if (row.uuid && current?.content === row.base && !editing) {
          await this.port.update(row.uuid, value);
          row.base =
            (await this.port.children(parentUuid)).find((block) => block.uuid === row.uuid)?.content ?? value;
        } else {
          const added = await this.port.append(parentUuid, value);
          forked ||= Boolean(row.uuid);
          row.uuid = added.uuid;
          row.base = added.content;
        }
        row.saved = value;
      }
      return forked;
    });
  }
}

export class FloatingNotesBuffer {
  private timer: number | undefined;

  constructor(
    private readonly commit: () => Promise<boolean>,
    private readonly onResult: (forked: boolean) => void,
    private readonly onError: (error: unknown) => void,
    private readonly delayMs = 500,
    private readonly timerHost: Pick<Window, "setTimeout" | "clearTimeout"> = globalThis,
  ) {}

  changed(): void {
    this.cancel();
    this.timer = this.timerHost.setTimeout(() => {
      this.timer = undefined;
      void this.flush().catch(this.onError);
    }, this.delayMs);
  }

  async flush(): Promise<void> {
    this.cancel();
    const forked = await this.commit();
    this.onResult(forked);
  }

  cancel(): void {
    if (this.timer !== undefined) {
      this.timerHost.clearTimeout(this.timer);
      this.timer = undefined;
    }
  }
}

const FREE_NOTES_CSS = `
.ls-block.tc-free-parent {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--ls-border-color, #dad6cb) 58%, transparent);
}
.tc-free-tools {
  display: inline-flex;
  align-self: start;
  flex: none;
  margin-inline-start: 10px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 150ms ease;
}
.tc-free-tools[data-marked="true"] {
  opacity: 0.84;
  pointer-events: auto;
}
.tc-free-tools[data-marked="true"] button[data-free-action="mark"] {
  color: var(--ls-link-text-color, #316292);
  font-weight: 500;
}
.block-main-container:hover > .tc-free-tools,
.tc-free-tools:focus-within {
  opacity: 1;
  pointer-events: auto;
}
.tc-free-tools button,
.tc-free-pad button {
  padding: 3px 7px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--ls-secondary-text-color, #626872);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}
.tc-free-tools button:hover,
.tc-free-pad button:hover,
.tc-free-tools button:focus-visible {
  color: var(--ls-primary-text-color, #1e2124);
  background: color-mix(in srgb, var(--ls-primary-text-color, #1e2124) 6%, transparent);
  outline: none;
}
.tc-free-pad button[data-marked="true"] {
  color: var(--ls-link-text-color, #316292);
  font-weight: 500;
}
.tc-free-pad,
.tc-free-blind {
  position: fixed;
  z-index: 10005;
  border: 1px solid var(--ls-border-color, #dad6cb);
  border-radius: 10px;
  box-shadow: 0 18px 42px -16px rgba(15, 20, 28, 0.28);
  background: var(--ls-primary-background-color, #faf9f5);
  color: var(--ls-primary-text-color, #1e2124);
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "Hiragino Sans GB", sans-serif;
  -webkit-app-region: no-drag !important;
  animation: tc-free-fade 150ms ease-out;
}
@keyframes tc-free-fade {
  from { opacity: 0; transform: translateY(6px); }
  to { opacity: 1; transform: none; }
}
.tc-free-blind {
  top: 24vh;
  left: 0;
  right: 0;
  margin-inline: auto;
  width: min(520px, calc(100vw - 32px));
  padding: 13px 18px;
  display: flex;
  align-items: center;
  gap: 12px;
}
.tc-free-blind-hint {
  flex: none;
  font-size: 11px;
  color: var(--ls-secondary-text-color, #626872);
  opacity: 0.65;
  white-space: nowrap;
}
.tc-free-pad {
  right: 28px;
  bottom: 68px;
  width: min(376px, calc(100vw - 32px));
  padding: 14px 16px 12px;
}
.tc-free-pad header {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  align-items: center;
  cursor: move;
  touch-action: none;
  font-size: 12.5px;
  padding-bottom: 9px;
  border-bottom: 1px solid color-mix(in srgb, var(--ls-border-color, #dad6cb) 65%, transparent);
  margin-bottom: 10px;
}
.tc-free-pad-title {
  font-weight: 500;
  color: var(--ls-primary-text-color, #1e2124);
}
.tc-free-pad-sub {
  font-size: 11.5px;
  color: var(--ls-secondary-text-color, #626872);
  opacity: 0.72;
  margin-left: 6px;
  font-weight: 400;
}
.tc-free-pad-lines {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-height: 55vh;
  overflow-y: auto;
}
.tc-free-pad textarea,
.tc-free-blind input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  border: 0 !important;
  border-radius: 0 !important;
  background: transparent !important;
  color: inherit;
  font: inherit;
  font-size: 14px;
  line-height: 1.75;
  outline: none !important;
  box-shadow: none !important;
  padding: 3px 0 !important;
  user-select: text;
}
.tc-free-blind input {
  flex: 1;
  font-size: 15px;
  padding: 2px 0 !important;
}
.tc-free-pad textarea {
  min-height: 28px;
  resize: none !important;
  overflow-y: hidden;
}
.tc-free-pad textarea::placeholder,
.tc-free-blind input::placeholder {
  color: var(--ls-secondary-text-color, #626872);
  opacity: 0.6;
}
.tc-free-pad textarea:focus,
.tc-free-blind input:focus {
  border: 0 !important;
  box-shadow: none !important;
  outline: none !important;
}
.tc-free-pad-status {
  margin-top: 6px;
  color: var(--ls-secondary-text-color, #626872);
  font-size: 11.5px;
  min-height: 0;
}
@media (hover: none) {
  .tc-free-tools { opacity: 1; pointer-events: auto; }
}
@media (prefers-reduced-motion: reduce) {
  .tc-free-tools, .tc-free-pad, .tc-free-blind { transition: none; animation: none; }
}
`;

function toNoteBlock(block: BlockEntity): NoteBlock {
  const props = block.properties as Record<string, unknown> | undefined;
  return {
    uuid: block.uuid,
    content: block.content ?? "",
    marked:
      props?.[AGENT_MARK_PROPERTY] === true
      || props?.agentReady === true
      || /^agent-ready::\s*true\s*$/mu.test(block.content ?? ""),
  };
}

async function readDirectChildren(uuid: string): Promise<NoteBlock[]> {
  const blk = await logseq.Editor.getBlock(uuid, { includeChildren: true });
  return (blk?.children ?? [])
    .filter((child): child is BlockEntity => !Array.isArray(child))
    .map(toNoteBlock);
}

async function verifyGraph(scope: FreeNotesScope): Promise<void> {
  const graph = await logseq.App.getCurrentGraph();
  if (!graph || graphIdentity(graph) !== scope.graphId) {
    throw new Error("自由随记所在图谱已切换");
  }
}

let cachedTodayJournal: { graphId: string; day: number; name: string } | null = null;

export function clearTodayJournalCache(): void {
  cachedTodayJournal = null;
}

async function todayJournalName(graphId: string): Promise<string | null> {
  const today = journalDayFromMs(Date.now());
  if (cachedTodayJournal && cachedTodayJournal.graphId === graphId && cachedTodayJournal.day === today) {
    return cachedTodayJournal.name;
  }
  const page = await findJournalPageByDay(today);
  const name = page ? (page.originalName ?? page.name) : null;
  if (name) {
    cachedTodayJournal = { graphId, day: today, name };
  }
  return name;
}

function extractVisibleFirstLine(container: Element): string {
  let text = "";
  for (const child of Array.from(container.childNodes)) {
    if (child.nodeType === 3) {
      text += child.textContent ?? "";
    } else if (child.nodeType === 1) {
      const el = child as Element;
      if (el.matches(`.block-properties, .editor-wrapper, ${IGNORED_MUTATION_SELECTOR}`)) {
        continue;
      }
      const part = extractVisibleFirstLine(el);
      if (part) {
        text += (text && !text.endsWith("\n") && el.tagName === "DIV" ? "\n" : "") + part;
      }
    }
    if (text.includes("\n")) break;
  }
  return text.split(/\r?\n/u, 1)[0]?.trim() ?? "";
}

function isFreeNotesDomBlock(block: Element): boolean {
  const main = block.querySelector(":scope > .block-main-container");
  if (!main) return false;
  if (!(main.textContent ?? "").includes(FREE_NOTES_HEADING)) {
    const editor = main.querySelector<HTMLTextAreaElement>(".editor-wrapper textarea");
    return Boolean(editor && editor.value.split(/\r?\n/u, 1)[0]?.trim() === FREE_NOTES_HEADING);
  }
  const content = main.querySelector(".block-content") ?? main.querySelector(".block-content-wrapper") ?? main;
  return extractVisibleFirstLine(content) === FREE_NOTES_HEADING;
}

function isRelevantToolsMutation(record: MutationRecord, doc: Document): boolean {
  const target = record.target as Element | null;
  if (!target || typeof target.closest !== "function") return false;
  if (!target.closest("#main-content-container")) return false;
  if (target.closest(IGNORED_MUTATION_SELECTOR) || target.closest(".editor-wrapper")) return false;
  const changedNodes = [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)];
  if (changedNodes.length > 0) {
    const ElementCtor = doc.defaultView?.Element;
    const allIgnored = changedNodes.every((node) => {
      if (node.nodeType === 1) {
        const el = node as Element;
        return el.matches(IGNORED_MUTATION_SELECTOR) || Boolean(el.closest(".editor-wrapper"));
      }
      if (ElementCtor && node instanceof ElementCtor) {
        return node.matches(IGNORED_MUTATION_SELECTOR);
      }
      return false;
    });
    if (allIgnored) return false;
  }
  return true;
}

function requireBlock(block: BlockEntity | null): NoteBlock {
  if (!block) throw new Error("自由随记写入失败");
  return toNoteBlock(block);
}

interface OpenPad {
  root: HTMLElement;
  scope: FreeNotesScope;
  parentUuid: string;
  anchor: FocusAnchor | null;
  buffer: FloatingNotesBuffer;
  closing: boolean;
}

export class FreeNotesController {
  private readonly doc: Document | null;
  private readonly style: HTMLStyleElement | undefined;
  private readonly store: FreeNotesStore;
  private observer: MutationObserver | null = null;
  private observedRoot: Element | null = null;
  private refreshTimer: number | undefined;
  private refreshSeq = 0;
  private unsubscribeRoute?: () => void;
  private unsubscribeGraph?: () => void;
  private removePalette?: () => void;
  private tools: HTMLElement | null = null;
  private toolsBlockEl: HTMLElement | null = null;
  private toolsBlockUuid: string | null = null;
  private blind: HTMLElement | null = null;
  private blindCleanup: (() => void) | undefined;
  private failedText = "";
  private pad: OpenPad | null = null;
  private active = true;

  constructor(
    private readonly focusAnchor: FocusAnchorController,
    private readonly notify: (error: unknown) => void,
    private readonly onBeforeOpenUi?: () => void,
  ) {
    this.doc = focusAnchor.document ?? hostDocument();
    this.store = new FreeNotesStore({
      checkGraph: verifyGraph,
      roots: async (scope) => {
        if (scope.kind === "block") return readDirectChildren(scope.uuid);
        const pageName = scope.kind === "journals" ? scope.journalPage : scope.routeName;
        return pageName
          ? ((await logseq.Editor.getPageBlocksTree(pageName).catch(() => [])) ?? []).map(toNoteBlock)
          : [];
      },
      children: readDirectChildren,
      createParent: async (scope) => {
        if (scope.kind === "block") {
          return requireBlock(
            await logseq.Editor.insertBlock(scope.uuid, FREE_NOTES_HEADING, {
              sibling: false,
            }),
          );
        }
        const pageName = scope.kind === "journals" ? scope.journalPage : scope.routeName;
        if (!pageName) throw new Error("请先打开今日日记");
        return requireBlock(await logseq.Editor.appendBlockInPage(pageName, FREE_NOTES_HEADING));
      },
      append: async (parentUuid, content) =>
        requireBlock(
          await logseq.Editor.insertBlock(parentUuid, content, {
            sibling: false,
          }),
        ),
      update: (uuid, content) => logseq.Editor.updateBlock(uuid, content),
      isEditing: async (uuid) => {
        const editing = await logseq.Editor.checkEditing();
        return editing === true || editing === uuid;
      },
    });
    if (this.doc) {
      const existing = this.doc.getElementById("tc-free-notes-style") as HTMLStyleElement | null;
      if (existing) {
        existing.textContent = FREE_NOTES_CSS;
        this.style = existing;
      } else {
        const style = this.doc.createElement("style");
        style.id = "tc-free-notes-style";
        style.textContent = FREE_NOTES_CSS;
        this.doc.head.appendChild(style);
        this.style = style;
      }
    }
  }

  private hostWindow(): Pick<Window, "setTimeout" | "clearTimeout"> {
    return this.doc?.defaultView ?? globalThis;
  }

  private bindObserver(): void {
    const doc = this.doc;
    if (!doc || !this.observer) return;
    const container = doc.querySelector("#main-content-container");
    const nextRoot = container ?? doc.body;
    if (!nextRoot || this.observedRoot === nextRoot) return;
    this.observer.disconnect();
    this.observer.observe(nextRoot, { childList: true, subtree: true });
    this.observedRoot = nextRoot;
  }

  start(): void {
    if (!this.doc) return;
    const doc = this.doc;
    const removePalette = logseq.App.registerCommandPalette(
      { key: "paper-free-notes", label: "工作台：自由随记" },
      () => this.openBlind(),
    );
    if (typeof removePalette === "function") this.removePalette = removePalette;
    doc.addEventListener("keydown", this.onShortcut, true);
    const unsub = logseq.App.onRouteChanged?.(() => this.queueToolsRefresh());
    if (typeof unsub === "function") this.unsubscribeRoute = unsub;
    const unsubGraph = logseq.App.onCurrentGraphChanged?.(() => {
      clearTodayJournalCache();
      this.unmountTools();
      this.queueToolsRefresh();
    });
    if (typeof unsubGraph === "function") this.unsubscribeGraph = unsubGraph;
    const HostObserver = doc.defaultView?.MutationObserver;
    if (HostObserver) {
      this.observer = new HostObserver((entries) => {
        if (entries.some((record) => isRelevantToolsMutation(record, doc))) {
          this.queueToolsRefresh();
        }
      });
      this.bindObserver();
    }
    this.queueToolsRefresh();
  }

  private onShortcut = (event: KeyboardEvent): void => {
    if (event.isComposing || this.focusAnchor.isComposing || event.repeat || event.defaultPrevented) return;
    const setting: unknown = logseq.settings?.freeNotesShortcut ?? "ctrl+.";
    if (!matchesFreeNotesShortcut(event, setting)) return;
    if ((event.target as Element | null)?.closest?.(".tc-free-pad, .tc-free-blind, .tcs-lsq-focus-slip")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.openBlind();
  };

  private async currentScope(): Promise<FreeNotesScope | null> {
    const graph = await logseq.App.getCurrentGraph();
    if (!graph) return null;
    const graphId = graphIdentity(graph);
    const current = await logseq.Editor.getCurrentPage();
    if (current && "name" in current && typeof current.name === "string" && current.uuid) {
      const page = current as PageEntity;
      const routeName = page.originalName ?? page.name;
      return { graphId, kind: "page", uuid: page.uuid, routeName, title: routeName };
    }
    if (current && "uuid" in current && typeof current.uuid === "string") {
      const blk = current as BlockEntity;
      return {
        graphId,
        kind: "block",
        uuid: blk.uuid,
        routeName: blk.uuid,
        title: blk.content?.split("\n", 1)[0] ?? "当前块",
      };
    }
    const route = this.doc?.defaultView?.location.hash;
    if (!route || route === "#/" || route === "#/journals") {
      const journalPage = await todayJournalName(graphId);
      if (!journalPage) return null;
      return { graphId, kind: "journals", uuid: "today", routeName: "", title: "今日日记", journalPage };
    }
    return null;
  }

  openBlind(): void {
    const doc = this.doc;
    if (!doc || !this.active || this.blind || this.focusAnchor.isComposing) return;
    const route = doc.defaultView?.location.hash;
    if (route && route !== "#/" && route !== "#/journals" && !route.startsWith("#/page/")) return;
    this.onBeforeOpenUi?.();
    const anchor = this.focusAnchor.captureAnchor();
    const scopePromise = this.currentScope().catch(() => null);

    const strip = doc.createElement("div");
    strip.className = "tc-free-blind";
    strip.setAttribute("role", "dialog");
    strip.setAttribute("aria-label", FREE_NOTES_HEADING);

    const input = doc.createElement("input");
    input.type = "text";
    input.setAttribute("aria-label", FREE_NOTES_HEADING);
    input.placeholder = "记一句刚冒出的想法，回车写入「自由随记」...";
    input.value = this.failedText;

    const hint = doc.createElement("span");
    hint.className = "tc-free-blind-hint";
    hint.textContent = "Enter · Esc";

    strip.append(input, hint);
    this.blind = strip;
    doc.body.appendChild(strip);
    input.focus();

    const dismissBlind = (save: boolean) => {
      this.blindCleanup?.();
      this.blindCleanup = undefined;
      const text = input.value;
      strip.remove();
      if (this.blind === strip) this.blind = null;
      this.failedText = "";
      void scopePromise
        .then(async (scope) => {
          if (save && text.trim()) {
            if (!scope || !this.active) throw new Error("当前未打开可记笔记的页面");
            await this.store.append(scope, text.trim());
            this.queueToolsRefresh();
            await new Promise<void>((resolve) => this.hostWindow().setTimeout(resolve, 60));
          }
          if (save || !doc.activeElement || doc.activeElement === doc.body) {
            if (!this.blind && !this.pad?.root.contains(doc.activeElement)) {
              await this.focusAnchor.returnToAnchor(anchor, false);
            }
          }
        })
        .catch((error) => {
          this.failedText = text;
          this.notify(error);
        });
    };

    const onOutsidePointer = (event: PointerEvent) => {
      if (this.focusAnchor.isComposing || strip.contains(event.target as Node | null)) return;
      dismissBlind(false);
    };
    doc.addEventListener("pointerdown", onOutsidePointer, true);
    this.blindCleanup = () => doc.removeEventListener("pointerdown", onOutsidePointer, true);

    input.addEventListener("keydown", (event) => {
      if (event.isComposing || this.focusAnchor.isComposing) return;
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismissBlind(event.key === "Enter");
    });
  }

  private queueToolsRefresh(): void {
    if (!this.active) return;
    if (this.refreshTimer !== undefined) {
      this.hostWindow().clearTimeout(this.refreshTimer);
    }
    this.refreshTimer = this.hostWindow().setTimeout(() => {
      this.refreshTimer = undefined;
      void this.refreshTools().catch(() => undefined);
    }, FREE_NOTES_DEBOUNCE_MS);
  }

  private unmountTools(): void {
    this.tools?.remove();
    this.tools = null;
    this.toolsBlockEl?.classList.remove("tc-free-parent");
    this.toolsBlockEl = null;
    this.toolsBlockUuid = null;
  }

  private async resolveScopeForParent(parentUuid: string): Promise<FreeNotesScope | null> {
    const scope = await this.currentScope();
    if (!scope) return null;
    if (scope.kind === "journals") {
      const currentParent = await this.store.findParent(scope).catch(() => undefined);
      if (currentParent?.uuid === parentUuid) return scope;
      const blk = await logseq.Editor.getBlock(parentUuid).catch(() => null);
      const pageId = blk?.page?.id;
      if (typeof pageId === "number") {
        const page = await logseq.Editor.getPage(pageId).catch(() => null);
        if (page?.uuid && typeof page.name === "string") {
          const routeName = page.originalName ?? page.name;
          return {
            graphId: scope.graphId,
            kind: "page",
            uuid: page.uuid,
            routeName,
            title: routeName,
          };
        }
      }
    }
    return scope;
  }

  private async toggleAgentMark(scope: FreeNotesScope, parentUuid: string): Promise<boolean | null> {
    return this.store.enqueue(async () => {
      await verifyGraph(scope);
      const live = await this.store.findParent(scope);
      if (!live || live.uuid !== parentUuid) return null;
      const nextMarked = !live.marked;
      if (live.marked) await logseq.Editor.removeBlockProperty(parentUuid, AGENT_MARK_PROPERTY);
      else await logseq.Editor.upsertBlockProperty(parentUuid, AGENT_MARK_PROPERTY, true);
      this.syncMarkLabel(nextMarked);
      return nextMarked;
    });
  }

  private syncMarkLabel(marked: boolean): void {
    const label = marked ? "已标给 Agent" : "标给 Agent";
    if (this.tools) {
      this.tools.dataset.marked = String(marked);
      const btn = this.tools.querySelector<HTMLButtonElement>('[data-free-action="mark"]');
      if (btn) btn.textContent = label;
    }
    const padBtn = this.pad?.root.querySelector<HTMLButtonElement>('[data-free-action="mark"]');
    if (padBtn) {
      padBtn.textContent = label;
      padBtn.dataset.marked = String(marked);
    }
  }

  private findFreeNotesDomTarget(): { block: HTMLElement; row: Element; uuid: string } | null {
    const blocks = this.doc?.querySelectorAll<HTMLElement>("#main-content-container .ls-block[blockid]");
    if (!blocks) return null;
    for (const block of Array.from(blocks)) {
      if (!isFreeNotesDomBlock(block)) continue;
      const uuid = block.getAttribute("blockid");
      const row = block.querySelector(":scope > .block-main-container");
      if (uuid && row) return { block, row, uuid };
    }
    return null;
  }

  private async refreshTools(): Promise<void> {
    const doc = this.doc;
    if (!doc || !this.active) return;
    if (this.observedRoot === doc.body) this.bindObserver();

    const target = this.findFreeNotesDomTarget();
    if (!target) {
      this.unmountTools();
      return;
    }
    if (this.tools && this.tools.parentElement === target.row && this.toolsBlockUuid === target.uuid) {
      target.block.classList.add("tc-free-parent");
      this.toolsBlockEl = target.block;
      return;
    }

    const seq = ++this.refreshSeq;
    const route = doc.defaultView?.location.hash;
    const rawBlock = await logseq.Editor.getBlock(target.uuid).catch(() => null);
    if (!this.active || seq !== this.refreshSeq || route !== doc.defaultView?.location.hash || !target.row.isConnected) {
      return;
    }
    if (rawBlock && (rawBlock.content ?? "").split("\n", 1)[0]?.trim() !== FREE_NOTES_HEADING) {
      this.unmountTools();
      return;
    }
    const marked = rawBlock ? Boolean(toNoteBlock(rawBlock).marked) : false;

    this.unmountTools();
    const tools = doc.createElement("span");
    tools.className = "tc-free-tools";
    tools.dataset.marked = String(marked);
    tools.addEventListener("pointerdown", (event) => event.preventDefault());

    const parentUuid = target.uuid;
    const markBtn = this.makeButton(marked ? "已标给 Agent" : "标给 Agent", "mark");
    const floatBtn = this.makeButton("悬浮", "float");
    markBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (this.focusAnchor.isComposing) return;
      void this.resolveScopeForParent(parentUuid)
        .then((scope) => (scope ? this.toggleAgentMark(scope, parentUuid) : null))
        .catch(this.notify);
    });
    floatBtn.addEventListener("click", (event) => {
      event.stopPropagation();
      if (!this.focusAnchor.isComposing) {
        const currentlyMarked = tools.dataset.marked === "true";
        void this.resolveScopeForParent(parentUuid)
          .then((scope) => (scope ? this.openPad(scope, parentUuid, currentlyMarked) : undefined))
          .catch(this.notify);
      }
    });

    tools.append(markBtn, floatBtn);
    target.row.appendChild(tools);
    target.block.classList.add("tc-free-parent");
    this.tools = tools;
    this.toolsBlockEl = target.block;
    this.toolsBlockUuid = parentUuid;
  }

  private makeButton(label: string, action: string): HTMLButtonElement {
    const btn = this.doc!.createElement("button");
    btn.type = "button";
    btn.dataset.freeAction = action;
    btn.textContent = label;
    return btn;
  }

  private async openPad(scope: FreeNotesScope, parentUuid: string, marked = false): Promise<void> {
    if (this.pad?.parentUuid === parentUuid) {
      this.pad.root.querySelector("textarea")?.focus();
      return;
    }
    if (this.pad) await this.closePad(this.pad);
    this.onBeforeOpenUi?.();
    const anchor = this.focusAnchor.captureAnchor();
    const rows = await this.store.read(scope, parentUuid);
    if (!this.active || this.pad || this.focusAnchor.isComposing) return;

    const doc = this.doc!;
    const root = doc.createElement("section");
    root.className = "tc-free-pad";
    root.setAttribute("aria-label", FREE_NOTES_HEADING);

    const header = doc.createElement("header");
    const titleWrap = doc.createElement("span");
    const title = doc.createElement("span");
    title.className = "tc-free-pad-title";
    title.textContent = FREE_NOTES_HEADING;
    const sub = doc.createElement("span");
    sub.className = "tc-free-pad-sub";
    sub.textContent = "悬浮同步";
    titleWrap.append(title, sub);

    const actions = doc.createElement("div");
    const markBtn = this.makeButton(marked ? "已标给 Agent" : "标给 Agent", "mark");
    markBtn.dataset.marked = String(marked);
    markBtn.addEventListener("click", () => {
      if (!this.focusAnchor.isComposing) void this.toggleAgentMark(scope, parentUuid).catch(this.notify);
    });
    const dockBtn = this.makeButton("贴回页内", "dock");
    const closeBtn = this.makeButton("关闭", "close");
    actions.append(markBtn, dockBtn, closeBtn);
    header.append(titleWrap, actions);

    const lines = doc.createElement("div");
    lines.className = "tc-free-pad-lines";
    const status = doc.createElement("div");
    status.className = "tc-free-pad-status";
    status.setAttribute("role", "status");

    const buffer = new FloatingNotesBuffer(
      () => this.store.sync(scope, parentUuid, rows),
      (forked) => {
        status.textContent = forked ? "原块已更新，已把这段另存为随记" : "";
      },
      (error) => {
        status.textContent = error instanceof Error ? error.message : "随记尚未写回";
      },
      500,
      this.hostWindow(),
    );

    const appendLine = (row: FloatingRow, isNew = false): HTMLTextAreaElement => {
      const ta = doc.createElement("textarea");
      ta.setAttribute("aria-label", isNew ? "补一条随记" : "编辑随记");
      ta.rows = Math.max(1, Math.min(4, row.value.split("\n").length));
      ta.value = row.value;
      if (isNew) ta.placeholder = "继续记一条，回车换行...";
      const grow = () => {
        ta.style.height = "auto";
        ta.style.height = `${Math.max(30, ta.scrollHeight)}px`;
      };
      ta.addEventListener("input", (event) => {
        row.value = ta.value;
        grow();
        if (!(event as InputEvent).isComposing && !this.focusAnchor.isComposing) buffer.changed();
      });
      ta.addEventListener("compositionstart", () => buffer.cancel());
      ta.addEventListener("compositionend", () => buffer.changed());
      if (isNew) {
        ta.addEventListener("keydown", (event) => {
          if (
            event.key !== "Enter"
            || event.shiftKey
            || event.isComposing
            || this.focusAnchor.isComposing
            || !ta.value.trim()
          ) {
            return;
          }
          event.preventDefault();
          event.stopPropagation();
          ta.placeholder = "";
          ta.setAttribute("aria-label", "编辑随记");
          if (ta === lines.lastElementChild) {
            const next = makeDraftRow();
            rows.push(next);
            appendLine(next, true).focus();
          }
        });
      }
      lines.appendChild(ta);
      return ta;
    };

    rows.forEach((row) => appendLine(row));
    const extra = makeDraftRow();
    rows.push(extra);
    appendLine(extra, true);

    const pad: OpenPad = { root, scope, parentUuid, anchor, buffer, closing: false };
    this.pad = pad;
    for (const btn of [dockBtn, closeBtn]) {
      btn.addEventListener("click", () => {
        void this.closePad(pad).catch(this.notify);
      });
    }
    root.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing || this.focusAnchor.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      void this.closePad(pad).catch(this.notify);
    });

    this.enableDrag(header, root);
    root.append(header, lines, status);
    doc.body.appendChild(root);
    lines.querySelector("textarea")?.focus();
  }

  private enableDrag(header: HTMLElement, root: HTMLElement): void {
    let drag: { x: number; y: number; left: number; top: number } | null = null;
    header.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || (event.target as Element).closest("button")) return;
      const box = root.getBoundingClientRect();
      drag = { x: event.clientX, y: event.clientY, left: box.left, top: box.top };
      header.setPointerCapture(event.pointerId);
    });
    header.addEventListener("pointermove", (event) => {
      const win = this.doc?.defaultView;
      if (!drag || !win) return;
      root.style.left = `${Math.max(0, Math.min(win.innerWidth - root.offsetWidth, drag.left + event.clientX - drag.x))}px`;
      root.style.top = `${Math.max(0, Math.min(win.innerHeight - header.offsetHeight, drag.top + event.clientY - drag.y))}px`;
      root.style.right = "auto";
      root.style.bottom = "auto";
    });
    header.addEventListener("lostpointercapture", () => {
      drag = null;
    });
  }

  private async closePad(pad: OpenPad): Promise<void> {
    if (pad.closing || this.focusAnchor.isComposing) return;
    pad.closing = true;
    const fields = Array.from(pad.root.querySelectorAll<HTMLTextAreaElement>("textarea"));
    fields.forEach((field) => {
      field.disabled = true;
    });
    try {
      await pad.buffer.flush();
      pad.root.remove();
      if (this.pad === pad) this.pad = null;
      if (this.active) await this.focusAnchor.returnToAnchor(pad.anchor, false);
    } finally {
      fields.forEach((field) => {
        field.disabled = false;
      });
      pad.closing = false;
    }
  }

  async dispose(): Promise<void> {
    this.active = false;
    this.unsubscribeRoute?.();
    this.unsubscribeGraph?.();
    this.removePalette?.();
    this.observer?.disconnect();
    this.observedRoot = null;
    if (this.refreshTimer !== undefined) {
      this.hostWindow().clearTimeout(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.doc?.removeEventListener("keydown", this.onShortcut, true);
    this.unmountTools();
    this.blindCleanup?.();
    this.blindCleanup = undefined;
    this.blind?.remove();
    this.blind = null;
    const pad = this.pad;
    if (pad) {
      await this.closePad(pad).catch(this.notify);
      pad.buffer.cancel();
      pad.root.remove();
      this.pad = null;
    }
    this.style?.remove();
  }
}
