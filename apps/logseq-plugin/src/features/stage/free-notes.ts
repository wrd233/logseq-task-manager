import type { BlockEntity, PageEntity } from "@logseq/libs/dist/LSPlugin";
import { graphIdentity } from "../../graph-adapter.ts";
import { hostDocument } from "../../host/panel-host.ts";
import { waitForHostSignal } from "../../host/native-editor.ts";
import { findJournalPageByDay, journalDayFromMs } from "../agent-workspace/journal-inbox.ts";
import type { FocusAnchor, FocusAnchorController } from "./focus-anchor.ts";
import { restoreMountedCaret } from "./focus-navigation.ts";
import { rememberProjectNote } from "./project-note-bookmarks.ts";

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
  journalUuid?: string;
}

function nativePage(scope: FreeNotesScope): string | undefined {
  // Desktop 0.10.15 can create a page implicitly if passed a stale name.
  // Native UUIDs resolve by identity or fail. Never retry a write by name.
  const uuid = scope.kind === "journals" ? scope.journalUuid : scope.uuid;
  if (uuid && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(uuid)) return uuid;
  return scope.kind === "journals" ? scope.journalPage : scope.routeName;
}

export interface NoteBlock {
  uuid: string;
  content: string;
  marked?: boolean;
  pageId?: number;
  parentId?: number;
}

export interface FreeNotesPort {
  roots(scope: FreeNotesScope): Promise<NoteBlock[]>;
  children(parentUuid: string): Promise<NoteBlock[]>;
  createParent(scope: FreeNotesScope): Promise<NoteBlock>;
  append(parentUuid: string, content: string, customUUID?: string): Promise<NoteBlock>;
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

/**
 * Keep the host's exact source as the concurrency token, never as textarea text.
 * Logseq may materialise properties after the first line, before the body (Org),
 * or at the very end. Preserve their spelling, order and original line endings.
 */
function projectNote(source: string) {
  const body: string[] = [];
  const hidden: Array<{ after: number; raw: string }> = [];
  const eol = source.match(/\r\n?|\n/u)?.[0] ?? "\n";
  let drawer = false;
  for (const line of source.split(/\r\n?|\n/u)) {
    if (/^\s*:PROPERTIES:\s*$/iu.test(line)) drawer = true;
    if (drawer || /^\s*(?:[^\s:][^:\n]*::|#\+\w+:)/u.test(line)) {
      hidden.push({ after: body.length, raw: line });
    } else {
      body.push(line);
    }
    if (/^\s*:END:\s*$/iu.test(line)) drawer = false;
  }
  return {
    text: body.join("\n"),
    hasProperties: hidden.length > 0,
    withBody(value: string) {
      const revised = value.split("\n");
      const size = revised.length;
      for (const { after, raw } of [...hidden].reverse()) {
        revised.splice(after === body.length ? size : Math.min(after, size), 0, raw);
      }
      return revised.join(eol);
    },
  };
}

function makeDraftRow(block?: NoteBlock): FloatingRow {
  const base = block?.content ?? "";
  const body = projectNote(base).text;
  return { ...(block ? { uuid: block.uuid } : {}), base, saved: body, value: body };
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

  append(scope: FreeNotesScope, text: string, attempt?: {
    uuid: string;
    retry: boolean;
    createdParent?: (uuid: string) => void;
    verifyPage?: (parent?: NoteBlock) => Promise<void>;
    isCurrent?: () => boolean;
  }): Promise<NoteBlock> {
    return this.enqueue(async () => {
      const verify = async (beforeWrite: boolean, parent?: NoteBlock) => {
        // Re-read the immutable page identity after each asynchronous read
        // or heading creation; never authorise the body from an earlier tree.
        await Promise.all([this.port.checkGraph(scope), beforeWrite && attempt?.verifyPage?.(parent)]);
        if (attempt?.isCurrent && !attempt.isCurrent()) throw new Error("已离开原页，随记仍在草稿中");
      };
      await verify(false);
      let parent = await this.findParent(scope);
      await verify(true, parent);
      if (!parent) {
        parent = await this.port.createParent(scope);
        attempt?.createdParent?.(parent.uuid);
        await verify(true, parent);
      }
      if (attempt?.retry) {
        // The previous IPC reply may have been lost after Logseq inserted the block.
        const prior = (await this.port.children(parent.uuid)).find((row) => row.uuid === attempt.uuid);
        await verify(true, parent);
        if (prior) {
          const withoutIdentity = prior.content.split("\n").filter(line => line.trim() !== "id:: " + prior.uuid).join("\n");
          if (prior.content !== text && withoutIdentity !== text) throw new Error("原随记已改动，请先核对原文");
          return prior;
        }
      }
      const added = await this.port.append(parent.uuid, text, attempt?.uuid);
      rememberProjectNote(scope, parent.uuid, added.uuid);
      return added;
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
        if (projectNote(value).hasProperties) throw new Error("这里只能改正文，请在原文里编辑属性");
        const next = projectNote(row.base).withBody(value);
        const current = row.uuid
          ? (await this.port.children(parentUuid)).find((block) => block.uuid === row.uuid)
          : undefined;
        const editing = row.uuid ? await this.port.isEditing(row.uuid) : false;
        await this.port.checkGraph(scope);
        if (row.uuid && !editing && (current?.content === row.base || current?.content === next)) {
          // An earlier IPC response may have been lost after a successful write.
          if (current.content !== next) await this.port.update(row.uuid, next);
          const confirmed = (await this.port.children(parentUuid)).find((block) => block.uuid === row.uuid);
          await this.port.checkGraph(scope);
          if (confirmed?.content !== next) throw new Error("没能确认原文，草稿仍在悬浮窗");
          row.base = next;
          rememberProjectNote(scope, parentUuid, confirmed.uuid);
        } else {
          const added = await this.port.append(parentUuid, value);
          rememberProjectNote(scope, parentUuid, added.uuid);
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
.tc-free-return button,
.tc-free-blind-hint button,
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
.tc-free-return,
.tc-free-pad,
.tc-free-blind {
  position: fixed;
  z-index: 10005;
  box-sizing: border-box;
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
  width: min(568px, calc(100vw - 32px));
  border-color: color-mix(in srgb, var(--ls-secondary-text-color, #786f64) 23%, transparent);
  background: color-mix(in srgb, var(--ls-primary-background-color, #faf9f5) 92%, #b98b58);
  box-shadow: 0 12px 34px -12px rgb(22 16 11 / 42%);
  padding: 13px 18px;
  display: flex;
  align-items: center;
  gap: 12px;
}
.tc-free-return {
  display: flex;
  align-items: center;
  gap: 8px;
  width: fit-content;
  max-width: calc(100vw - 24px);
  padding: 8px 12px;
  inset: 60px 0 auto;
  margin-inline: auto;
  font-size: 13px;
}
.tc-free-return button[data-free-return] {
  color: var(--ls-link-text-color, #316292);
  font-weight: 500;
}
body.tc-sidebar-docked :is(.tc-free-return, .tc-free-blind) {
  right: var(--tc-sidebar-width);
  max-width: calc(100vw - var(--tc-sidebar-width) - 24px);
}
body.tc-sidebar-docked .tc-free-pad { right: calc(var(--tc-sidebar-width) + 20px); }
.tc-free-blind-hint {
  flex: none;
  font-size: 11px;
  color: var(--ls-secondary-text-color, #626872);
  max-width: 42%;
  line-height: 1.4;
}
.tc-free-blind input { caret-color: var(--ls-primary-text-color, #58412a); }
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
    pageId: block.page?.id,
    parentId: block.parent?.id,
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

let cachedTodayJournal: { graphId: string; day: number; name: string; uuid: string } | null = null;

export function clearTodayJournalCache(): void {
  cachedTodayJournal = null;
}

async function todayJournal(graphId: string) {
  const today = journalDayFromMs(Date.now());
  if (cachedTodayJournal && cachedTodayJournal.graphId === graphId && cachedTodayJournal.day === today) {
    return cachedTodayJournal;
  }
  const page = await findJournalPageByDay(today);
  const name = page ? (page.originalName ?? page.name) : null;
  if (!name || !page) return null;
  cachedTodayJournal = { graphId, day: today, name, uuid: page.uuid };
  return cachedTodayJournal;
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

function isFreeNotesRow(main: Element): boolean {
  if (!(main.textContent ?? "").includes(FREE_NOTES_HEADING)) {
    const editor = main.querySelector<HTMLTextAreaElement>(".editor-wrapper textarea");
    return Boolean(editor && editor.value.split(/\r?\n/u, 1)[0]?.trim() === FREE_NOTES_HEADING);
  }
  const content = main.querySelector(".block-content") ?? main.querySelector(".block-content-wrapper") ?? main;
  return extractVisibleFirstLine(content) === FREE_NOTES_HEADING;
}

function isRelevantToolsMutation(record: MutationRecord, mounted: HTMLElement | null): boolean {
  const target = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
  if (!target || typeof target.closest !== "function") return false;
  if (!target.closest("#main-content-container")) return false;
  if (target.closest(IGNORED_MUTATION_SELECTOR) || target.closest(".editor-wrapper")) return false;
  // Ordinary paragraph edits and edits below an existing heading are not a
  // reason to walk a long journal. Include split text spans and row replacement.
  const row = target.closest(".block-main-container");
  if (row && (row.parentElement === mounted || row.textContent?.includes(FREE_NOTES_HEADING))) {
    if (record.type === "characterData") return true;
    for (const node of [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)]) {
      if (node.nodeType !== 1 || !(node as Element).matches(IGNORED_MUTATION_SELECTOR)) return true;
    }
    return false;
  }
  if (record.addedNodes.length > 16) return true;
  for (const added of Array.from(record.addedNodes)) {
    if (added.nodeType === 1 && (added as Element).matches(IGNORED_MUTATION_SELECTOR)) continue;
    if (added.textContent?.includes(FREE_NOTES_HEADING)) return true;
  }
  return false;
}

function requireBlock(block: BlockEntity | null): NoteBlock {
  if (!block?.uuid) throw new Error("自由随记写入失败");
  return toNoteBlock(block);
}

interface BlindDraft {
  uuid: string;
  text: string;
  attempted: boolean;
}

// No drafts in Journal, Companion or shared stage snapshots. The native host may
// disable local storage; the controller can still keep an unsent line in memory.
class BlindDrafts {
  private readonly fallback = new Map<string, BlindDraft[]>();

  constructor(private readonly doc: Document | null) {}

  read(key: string): BlindDraft[] {
    const local = this.fallback.get(key);
    if (local) return local;
    try {
      const rows: unknown = JSON.parse(this.doc?.defaultView?.localStorage.getItem(key) ?? "[]");
      if (Array.isArray(rows)) {
        return rows.filter((row): row is BlindDraft => row && typeof row.uuid === "string"
          && typeof row.text === "string" && typeof row.attempted === "boolean");
      }
    } catch { /* Restricted storage or an unreadable old draft. */ }
    return [];
  }

  put(key: string, draft: BlindDraft): boolean {
    const rows = this.read(key).filter((row) => row.uuid !== draft.uuid);
    if (draft.text.trim()) rows.unshift({ ...draft });
    try {
      const storage = this.doc?.defaultView?.localStorage;
      if (!storage) throw new Error("本地暂存不可用");
      if (rows.length) storage.setItem(key, JSON.stringify(rows));
      else storage.removeItem(key);
      this.fallback.delete(key);
      return true;
    } catch {
      this.fallback.set(key, rows);
      return false;
    }
  }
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
  private retryNotice: HTMLElement | null = null;
  private blindCleanup: (() => void) | undefined;
  private tucked: { scope: FreeNotesScope; route: string | undefined; day: number; anchor: FocusAnchor; editor: Element } | undefined;
  private readonly forgetTucked = (event?: Event) => {
    // Desktop tears down the textarea and focuses the paper itself on a
    // gutter click. That focus transition is part of the same dismissal.
    if (event?.type === "focusin" && event.target === this.doc?.getElementById("main-content-container")) return;
    this.tucked = undefined;
    this.doc?.removeEventListener("pointerdown", this.forgetTucked, true);
    this.doc?.removeEventListener("focusin", this.forgetTucked, true);
  };
  private readonly drafts: BlindDrafts;
  private pad: OpenPad | null = null;
  private active = true;

  constructor(
    private readonly focusAnchor: FocusAnchorController,
    private readonly notify: (error: unknown) => void,
    private readonly onBeforeOpenUi?: () => void,
  ) {
    this.doc = focusAnchor.document ?? hostDocument();
    this.drafts = new BlindDrafts(this.doc);
    this.store = new FreeNotesStore({
      checkGraph: verifyGraph,
      roots: async (scope) => {
        if (scope.kind === "block") return readDirectChildren(scope.uuid);
        const page = nativePage(scope);
        if (!page) throw new Error("未找到原页");
        const tree = await logseq.Editor.getPageBlocksTree(page);
        if (!tree) throw new Error("暂时读不到原页");
        return tree.map(toNoteBlock);
      },
      children: readDirectChildren,
      createParent: async (scope) => {
        // On file graphs appendBlockInPage forwards focus to insertBlock. Its
        // default opens an editor on the *heading* before the child is added.
        const quiet: { focus: false; properties?: Record<string, unknown> } = { focus: false };
        if (scope.kind === "block") {
          return requireBlock(await logseq.Editor.insertBlock(scope.uuid, FREE_NOTES_HEADING, { ...quiet, sibling: false }));
        }
        const page = nativePage(scope);
        if (!page) throw new Error("请先打开今日日记");
        return requireBlock(await logseq.Editor.appendBlockInPage(page, FREE_NOTES_HEADING, quiet));
      },
      append: async (parentUuid, content, customUUID) => {
        // Desktop accepts focus:false; SDK 0.3 does not list it on insertBlock.
        const options = { sibling: false, focus: false, ...(customUUID ? { customUUID } : {}) };
        return requireBlock(await logseq.Editor.insertBlock(parentUuid, content, options));
      },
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
    this.observer.observe(nextRoot, { childList: true, characterData: true, subtree: true });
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
    const unsub = logseq.App.onRouteChanged?.(() => {
      this.forgetTucked();
      this.blindCleanup?.();
      this.clearReturn();
      this.queueToolsRefresh();
    });
    if (typeof unsub === "function") this.unsubscribeRoute = unsub;
    const unsubGraph = logseq.App.onCurrentGraphChanged?.(() => {
      this.forgetTucked();
      this.blindCleanup?.();
      this.clearReturn();
      clearTodayJournalCache();
      this.unmountTools();
      this.queueToolsRefresh();
    });
    if (typeof unsubGraph === "function") this.unsubscribeGraph = unsubGraph;
    const HostObserver = doc.defaultView?.MutationObserver;
    if (HostObserver) {
      this.observer = new HostObserver((entries) => {
        if ((this.tools && !this.tools.isConnected) || entries.some((record) => isRelevantToolsMutation(record, this.toolsBlockEl))) {
          this.queueToolsRefresh();
        }
      });
      this.bindObserver();
    }
    this.queueToolsRefresh();
  }

  private onShortcut = (event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229 || this.focusAnchor.isComposing || event.repeat || event.defaultPrevented) return;
    const setting: unknown = logseq.settings?.freeNotesShortcut ?? "ctrl+.";
    if (!matchesFreeNotesShortcut(event, setting)) return;
    if ((event.target as Element | null)?.closest?.(".tc-free-pad, .tc-free-blind, .tcs-lsq-focus-slip")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    this.openBlind();
  };

  private async currentScope(anchor?: FocusAnchor | null): Promise<FreeNotesScope | null> {
    const captured = anchor && this.focusAnchor.capturedGraph(anchor);
    const [graphId, current] = await Promise.all([
      captured ?? logseq.App.getCurrentGraph().then(graph => graph ? graphIdentity(graph) : null),
      logseq.Editor.getCurrentPage(),
    ]);
    if (!graphId) return null;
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
      const page = await todayJournal(graphId);
      if (!page) return null;
      return { graphId, kind: "journals", uuid: "today", routeName: "", title: "今日日记",
        journalPage: page.name, journalUuid: page.uuid };
    }
    return null;
  }

  openBlind(): void {
    const doc = this.doc;
    if (!doc || !this.active || this.blind || this.focusAnchor.isComposing) return;
    const route = doc.defaultView?.location.hash;
    if (route && route !== "#/" && route !== "#/journals" && !route.startsWith("#/page/")) return;
    this.clearReturn();
    let originalEditor = doc.activeElement;
    // A bare page is not authority to read the first visible editor's draft.
    const main = doc.getElementById("main-content-container");
    const onMain = !!main && originalEditor === main;
    const emptyFocus = !originalEditor || originalEditor === doc.body || onMain;
    let anchor = emptyFocus ? null : this.focusAnchor.captureAnchor();
    const tucked = emptyFocus ? this.tucked : undefined;
    this.forgetTucked();
    this.onBeforeOpenUi?.();
    const scopePromise = this.currentScope(anchor).catch(() => null);

    const strip = doc.createElement("div");
    strip.className = "tc-free-blind";
    strip.setAttribute("role", "dialog");
    strip.setAttribute("aria-label", FREE_NOTES_HEADING);

    const input = doc.createElement("input");
    input.type = "text";
    input.setAttribute("aria-label", FREE_NOTES_HEADING);
    input.placeholder = "记一句";

    const hint = doc.createElement("span");
    hint.className = "tc-free-blind-hint";
    hint.setAttribute("role", "status");
    hint.textContent = "回车写入 · Esc 收起";

    strip.append(input, hint);
    this.blind = strip;
    doc.body.appendChild(strip);
    input.focus();

    let key = "";
    let draft: BlindDraft = { uuid: crypto.randomUUID(), text: "", attempted: false };
    let touched = false;
    let busy = false;
    let moved = false;
    let retired = false;
    const checkpoint = () => {
      if (!key || busy) return;
      if (draft.attempted && draft.text !== input.value) {
        this.drafts.put(key, { ...draft, text: "" });
        draft = { uuid: crypto.randomUUID(), text: "", attempted: false };
      }
      draft.text = input.value;
      const durable = this.drafts.put(key, draft);
      hint.textContent = !draft.text.trim() ? "回车写入 · Esc 收起"
        : durable ? "未提交 · 回车写入" : "未提交 · 仅本次保留";
    };
    const ready = scopePromise.then((scope) => {
      if (!scope) {
        hint.textContent = "未找到原页，请先复制";
        return null;
      }
      const sameContext = tucked && tucked.route === route && tucked.day === journalDayFromMs(Date.now())
        && tucked.scope.graphId === scope.graphId && tucked.scope.kind === scope.kind
        && tucked.scope.uuid === scope.uuid && tucked.scope.journalPage === scope.journalPage;
      if (sameContext) {
        const source = tucked.editor.isConnected ? tucked.editor
          : onMain && /^[\w-]+$/u.test(tucked.anchor.uuid)
            ? main.querySelector('.ls-block[blockid="' + tucked.anchor.uuid + '"]') : null;
        if (source?.ownerDocument === doc
          && source.closest(".ls-block[blockid]")?.getAttribute("blockid") === tucked.anchor.uuid
          && !source.closest('[hidden],[aria-hidden="true"],#right-sidebar,.references-blocks,.block-ref')
          && (!doc.documentElement.clientWidth || source.getClientRects().length)) {
          originalEditor = tucked.editor;
          anchor = tucked.anchor;
        }
      }
      const keyFor = (uuid?: string) => "tc/free-note/v1/" + JSON.stringify([
        scope.graphId, scope.kind, scope.uuid, scope.journalPage, uuid ?? scope.uuid,
      ]);
      key = keyFor(anchor?.uuid);
      // An IPC lookup must never replace a phrase already being composed.
      if (!touched && !input.value && !retired && !this.focusAnchor.isComposing) {
        const saved = this.drafts.read(key)[0];
        if (saved) {
          draft = saved;
          input.value = saved.text;
          hint.textContent = "未提交 · 回车写入";
        } else if (sameContext && !anchor) {
          const priorKey = keyFor(tucked.anchor.uuid);
          const previous = this.drafts.read(priorKey)[0];
          if (previous) {
            const recover = this.makeButton("取回原段草稿", "recover");
            recover.addEventListener("click", () => {
              if (retired || busy || touched || input.value || this.focusAnchor.isComposing
                || route !== doc.defaultView?.location.hash || tucked.day !== journalDayFromMs(Date.now())) return;
              key = priorKey;
              draft = previous;
              anchor = tucked.anchor;
              originalEditor = tucked.editor;
              input.value = draft.text;
              hint.textContent = "未提交 · 回车写入";
              input.focus();
            });
            hint.replaceChildren(recover);
          }
        }
      } else if (input.value) checkpoint();
      return scope;
    });
    const retire = () => {
      if (retired) return;
      if (!busy && (input.value || touched)) checkpoint();
      retired = true;
      doc.removeEventListener("pointerdown", onOutsidePointer, true);
      strip.remove();
      if (this.blind === strip) {
        this.blind = null;
        this.blindCleanup = undefined;
      }
    };
    const dismiss = async (save: boolean, restore: boolean, onPaper = false) => {
      if (busy || retired) return;
      const scope = await ready;
      if (busy || retired || this.focusAnchor.isComposing) return;
      const text = input.value;
      if (text.trim() && !scope) {
        hint.textContent = "未提交 · 请先复制，清空后可收起";
        return;
      }
      // A host-initiated focus on a block we just inserted is *not* a user
      // decision. A click, a new keystroke, a route change or IME always is.
      const stillHere = this.focusAnchor.beginNavigationIntent();
      const generated = new Set<string>();
      const ownsEditor = () => {
        const active = doc.activeElement;
        if (!active || active === doc.body || active === main || active === input) return true;
        if (active.tagName !== "TEXTAREA") return false;
        const uuid = active.closest(".ls-block[blockid]")?.getAttribute("blockid");
        return !!uuid && (uuid === anchor?.uuid || generated.has(uuid));
      };
      const canReturn = () => !moved && stillHere() && this.active && (!this.blind || this.blind === strip)
        && doc.defaultView?.location.hash === route && ownsEditor();
      if (save && text.trim() && scope) {
        checkpoint();
        const attempt = {
          uuid: draft.uuid, retry: draft.attempted,
          createdParent: (uuid: string) => { generated.add(uuid); },
          isCurrent: () => this.active && !retired && doc.defaultView?.location.hash === route,
          verifyPage: async (parent?: NoteBlock) => {
            // The same route may now refer to a different page. A heading
            // returned for another container is never a valid destination.
            if (scope.kind !== "page") return;
            const live = await logseq.Editor.getCurrentPage();
            if (live?.uuid !== scope.uuid || (live.originalName ?? live.name) !== scope.routeName) {
              throw new Error("原页已更换，请先核对随记去向");
            }
            if (parent && live.id !== undefined) {
              const row = parent.pageId === undefined || parent.parentId === undefined
                ? requireBlock(await logseq.Editor.getBlock(parent.uuid)) : parent;
              if (row.uuid !== parent.uuid || row.pageId !== live.id || row.parentId !== live.id
                || row.content.split("\n", 1)[0]?.trim() !== FREE_NOTES_HEADING) {
                throw new Error("随记标题已变化，请先核对原页");
              }
            }
          },
        };
        draft.attempted = true;
        this.drafts.put(key, draft);
        busy = true;
        input.readOnly = true;
        hint.textContent = "正在写入";
        try {
          // Yield the live textarea immediately, before the async Logseq
          // round trips. The next input also revokes any later repositioning.
          if (anchor && canReturn()) restoreMountedCaret(doc, originalEditor, anchor);
          const added = await this.store.append(scope, text, attempt);
          generated.add(added.uuid);
          this.drafts.put(key, { ...draft, text: "" });
          if (this.active) this.queueToolsRefresh();
        } catch (error) {
          busy = false;
          input.readOnly = false;
          hint.textContent = "未提交 · 回车重试";
          if (!retired && canReturn()) input.focus();
          this.notify(error);
          return;
        }
      }
      if (retired) return;
      const ownedFocus = ownsEditor();
      retire();
      if (onPaper && (ownedFocus || doc.activeElement === main) && scope && text.trim() && anchor && originalEditor?.tagName === "TEXTAREA") {
        this.tucked = { scope, route, anchor, editor: originalEditor, day: journalDayFromMs(Date.now()) };
        doc.addEventListener("pointerdown", this.forgetTucked, true);
        doc.addEventListener("focusin", this.forgetTucked, true);
      }
      if (!restore || !ownedFocus || !anchor || !scope || !canReturn()) return;
      const point = anchor;
      const atSource = () => {
        const field = doc.activeElement as HTMLTextAreaElement | null;
        return field?.tagName === "TEXTAREA"
          && field.closest(".ls-block[blockid]")?.getAttribute("blockid") === point.uuid
          && field.selectionStart === field.selectionEnd
          && (point.start === undefined || field.selectionStart === point.start);
      };
      const recover = async (valid: () => boolean) => {
        if (!valid()) return false;
        // No focus action is needed on the fast path. Always verify the
        // graph again before touching a displaced or remounted editor.
        if (atSource()) return true;
        await verifyGraph(scope);
        if (!valid()) return false;
        if (atSource() || restoreMountedCaret(doc, originalEditor, point)) return true;
        return await this.focusAnchor.returnToAnchor(point, false, valid) && atSource();
      };
      let restored = await recover(canReturn).catch(() => false);
      if (restored && generated.size > 1) {
        // The heading and child can each take focus on different paints.
        // Wake on displacement but retain the whole observation window.
        const until = performance.now() + 70;
        while (canReturn() && restored && performance.now() < until) {
          await waitForHostSignal(doc, until - performance.now(), doc.activeElement ?? undefined);
          if (canReturn() && !atSource()) restored = await recover(canReturn).catch(() => false);
        }
      }
      if (!restored && canReturn()) this.offerReturn(recover);
    };
    const onOutsidePointer = (event: PointerEvent) => {
      if (this.focusAnchor.isComposing || strip.contains(event.target as Node | null)) return;
      moved = true;
      const control = (event.target as Element | null)?.closest?.(".ls-block, input, textarea, button, a, [contenteditable=true]");
      void dismiss(false, false, !control).catch(this.notify);
    };
    doc.addEventListener("pointerdown", onOutsidePointer, true);
    this.blindCleanup = retire;
    input.addEventListener("input", () => {
      touched = true;
      if (!this.focusAnchor.isComposing) checkpoint();
    });
    input.addEventListener("compositionend", checkpoint);
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229 || this.focusAnchor.isComposing) return;
      if (event.key !== "Enter" && event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) void dismiss(event.key === "Enter", true).catch(this.notify);
    });
  }

  private clearReturn(): void {
    this.retryNotice?.remove();
    this.retryNotice = null;
  }

  private offerReturn(recover: (valid: () => boolean) => Promise<boolean>): void {
    const doc = this.doc;
    if (!doc || !this.active || this.blind) return;
    this.clearReturn();
    const notice = doc.createElement("div");
    this.retryNotice = notice;
    notice.className = "tc-free-return";
    notice.setAttribute("role", "status");
    const message = doc.createElement("span");
    message.textContent = "没能回到刚才那行";
    const retry = this.makeButton("回原段", "return");
    retry.dataset.freeReturn = "";
    const close = this.makeButton("关闭", "close");
    close.addEventListener("click", () => this.clearReturn());
    retry.addEventListener("click", () => {
      if (this.focusAnchor.isComposing) return;
      const current = this.focusAnchor.beginNavigationIntent();
      const valid = () => current() && notice === this.retryNotice && this.active && !this.blind;
      retry.disabled = true;
      void recover(valid).catch(() => false).then(ok => {
        retry.disabled = false;
        if (!valid()) return;
        if (ok) this.clearReturn();
        else message.textContent = "原段还没找到";
      });
    });
    notice.append(message, retry, close);
    doc.body.appendChild(notice);
    if (!this.focusAnchor.isComposing) retry.focus({ preventScroll: true });
  }

  private queueToolsRefresh(): void {
    if (!this.active) return;
    this.refreshSeq++;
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
    const main = this.doc?.getElementById("main-content-container");
    if (!main) return null;
    const editors = new Set(Array.from(main.querySelectorAll(".editor-wrapper textarea"),
      editor => editor.closest(".block-main-container")));
    for (const row of Array.from(main.getElementsByClassName("block-main-container"))) {
      if (!editors.has(row) && !row.textContent?.includes(FREE_NOTES_HEADING)) continue;
      if (!isFreeNotesRow(row)) continue;
      const block = row.parentElement;
      if (!block?.matches(".ls-block[blockid]")) continue;
      const uuid = block.getAttribute("blockid");
      if (uuid) return { block, row, uuid };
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
    if (!rawBlock || rawBlock.uuid !== target.uuid || (rawBlock.content ?? "").split("\n", 1)[0]?.trim() !== FREE_NOTES_HEADING
      || !isFreeNotesRow(target.row) || target.block.getAttribute("blockid") !== target.uuid) {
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
      this.pad.root.querySelector<HTMLTextAreaElement>(".tc-free-pad-lines textarea:last-child")?.focus();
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
    sub.textContent = "自动写回原页";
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
      if (isNew) ta.placeholder = "补一条随记";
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
      ta.addEventListener("compositionend", () => {
        row.value = ta.value;
        buffer.changed();
      });
      if (isNew) {
        ta.addEventListener("keydown", (event) => {
          if (
            event.key !== "Enter"
            || event.shiftKey
            || event.keyCode === 229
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
    const fresh = appendLine(extra, true);

    const pad: OpenPad = { root, scope, parentUuid, anchor, buffer, closing: false };
    this.pad = pad;
    for (const btn of [dockBtn, closeBtn]) {
      btn.addEventListener("click", () => {
        void this.closePad(pad).catch(this.notify);
      });
    }
    root.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || event.isComposing || event.keyCode === 229 || this.focusAnchor.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      void this.closePad(pad).catch(this.notify);
    });

    this.enableDrag(header, root);
    root.append(header, lines, status);
    doc.body.appendChild(root);
    fresh.focus();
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
    this.forgetTucked();
    this.unmountTools();
    this.clearReturn();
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
