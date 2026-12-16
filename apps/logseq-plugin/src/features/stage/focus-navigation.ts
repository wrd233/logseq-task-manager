import type { BlockEntity } from "@logseq/libs/dist/LSPlugin";
import { waitForHostSignal } from "../../host/native-editor.ts";

export interface FocusAnchor {
  uuid: string;
  start?: number;
}

export type FocusNavigationResult = {
  status: "edited" | "located" | "page-only" | "missing" | "aborted";
  message?: string;
  reason?: "rejected" | "unconfirmed" | "unmounted";
};

export type FocusTargetBody = Pick<BlockEntity, "uuid" | "content" | "title" | "children">;

export function isPageProperty(block: FocusTargetBody): boolean {
  const firstLine = (block.content ?? block.title ?? "").trimStart().split("\n", 1)[0]!;
  return /^(?:[^\s:][^:\n]*::|:PROPERTIES:|#\+\w+:)/iu.test(firstLine);
}

/** Never turn project metadata or a controlled marker into the writing cursor. */
export function isWritingBlock(block: FocusTargetBody): boolean {
  const text = (block.content ?? block.title ?? "").trim();
  return !!text && !/^tc-stop-anchor::/mu.test(text) && !isPageProperty(block);
}

/** Traverse once, preserving native outline order. No UUID from another container is eligible. */
export function writingBlocks(roots: FocusTargetBody[]): Map<string, FocusTargetBody> {
  const result = new Map<string, FocusTargetBody>();
  const stack = [...roots].reverse();
  while (stack.length) {
    const block = stack.pop()!;
    if (block.uuid && isWritingBlock(block)) result.set(block.uuid, block);
    if (block.children) {
      for (let i = block.children.length - 1; i >= 0; i--) {
        const child = block.children[i];
        if (child && !Array.isArray(child)) stack.push(child);
      }
    }
  }
  return result;
}

const BEACON_STYLE_ID = "tcs-lsq-beacon-style";
const BEACON_CSS = `
/* Hidden only in the rendered properties list; the native source and editor stay intact. */
.block-properties [data-property-key="tc-stop-anchor"],
.block-properties > :is(div,li):has(> .page-property-key:is([data-ref="tc-stop-anchor"], [href$="/tc-stop-anchor"])),
.block-properties > div:has(> div > a.page-property-key[data-ref="tc-stop-anchor"]) {
  display: none;
}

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

function hostWindow(doc: Document): Window {
  return doc.defaultView ?? window;
}

export function ensureAnchorStyle(doc: Document): void {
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

const beaconTimers = new WeakMap<HTMLElement, number>();
function triggerBlockBeacon(doc: Document, blockEl: HTMLElement): void {
  ensureAnchorStyle(doc);
  const win = hostWindow(doc);
  const old = beaconTimers.get(blockEl);
  if (old !== undefined) {
    win.clearTimeout(old);
    // Restart an existing glow without forcing synchronous layout.
    for (const animation of blockEl.getAnimations?.() ?? []) {
      if ("animationName" in animation && animation.animationName === "tc-beacon-glow") animation.currentTime = 0;
    }
  }
  blockEl.classList.add("tc-beacon");
  beaconTimers.set(blockEl, win.setTimeout(() => {
    blockEl.classList.remove("tc-beacon");
    beaconTimers.delete(blockEl);
  }, 1550));
}

type JumpPolicy = {
  isComposing?: () => boolean;
  routeStillMatches?: () => boolean;
  verify?: () => Promise<boolean>;
  beacon?: boolean;
  routed?: boolean;
  maxWaitMs?: number;
  stepMs?: number;
};

function mounted(doc: Document, uuid: string): HTMLElement | null {
  if (!/^[\w-]+$/u.test(uuid)) return null;
  const main = doc.getElementById("main-content-container") ?? doc;
  const matches = main.querySelectorAll<HTMLElement>('.ls-block[blockid="' + uuid + '"]');
  for (const el of Array.from(matches)) {
    if (!el.isConnected || el.closest('[hidden],[aria-hidden="true"],#right-sidebar,.references-blocks,.block-ref')) continue;
    const view = doc.defaultView;
    const css = view?.getComputedStyle(el);
    if (css?.display === "none" || css?.visibility === "hidden") continue;
    // In a real layout, a folded or display:none ancestor leaves no client rectangles.
    if (doc.documentElement.clientWidth > 0 && !el.getClientRects().length) continue;
    return el;
  }
  return null;
}

/**
 * Desktop can leave the native editor mounted while the paper has focus.
 * In this state editBlock on that same block can be a no-op. Only touch the
 * actual captured textarea; a replacement must go through verified navigation.
 */
export function restoreMountedCaret(doc: Document, editor: Element | null, anchor: FocusAnchor): boolean {
  if (editor?.tagName !== "TEXTAREA" || !editor.isConnected || editor.ownerDocument !== doc
    || editor.closest(".ls-block[blockid]")?.getAttribute("blockid") !== anchor.uuid
    || editor.closest('[hidden],[aria-hidden="true"]') || anchor.start === undefined || !Number.isSafeInteger(anchor.start) || anchor.start < 0) return false;
  const field = editor as HTMLTextAreaElement;
  if (field.disabled || field.readOnly || field.value.length < anchor.start
    || (doc.documentElement.clientWidth > 0 && !field.getClientRects().length)) return false;
  try {
    field.focus({ preventScroll: true });
    if (doc.activeElement !== field) return false;
    field.setSelectionRange(anchor.start, anchor.start);
    return field.selectionStart === anchor.start && field.selectionEnd === anchor.start;
  } catch { return false; }
}

function selectionMatches(doc: Document, block: HTMLElement, anchor: FocusAnchor): boolean {
  const input = doc.activeElement as HTMLTextAreaElement | null;
  if (input?.tagName !== "TEXTAREA" || input.closest(".ls-block[blockid]") !== block) return false;
  return anchor.start === undefined
    ? input.selectionStart === input.selectionEnd
    : input.selectionStart === anchor.start && input.selectionEnd === anchor.start;
}

/**
 * Scrolling, accepting editBlock and the caret actually appearing are three distinct facts.
 * Re-query the element after the host replaces a rendered paragraph with an editor.
 */
export async function navigateBlockInView(
  doc: Document | null,
  anchor: FocusAnchor,
  editBlock: (anchor: FocusAnchor) => Promise<void>,
  options: JumpPolicy = {},
): Promise<FocusNavigationResult> {
  const valid = () => !options.isComposing?.() && (options.routeStillMatches?.() ?? true);
  const verify = async () => valid() && (!options.verify || await options.verify()) && valid();
  const aborted = { status: "aborted" } as const;
  const missing = { status: "missing", reason: "unmounted", message: "没有找到原段" } as const;
  if (!valid()) return aborted;
  if (!doc || !anchor.uuid) return missing;
  const wait = options.maxWaitMs ?? 600;
  const step = options.stepMs ?? 25;
  const deadline = performance.now() + wait;
  while (!mounted(doc, anchor.uuid) && performance.now() < deadline) {
    if (!valid()) return aborted;
    await waitForHostSignal(doc, Math.min(step * 3, deadline - performance.now()));
  }
  if (!await verify()) return aborted;
  const block = mounted(doc, anchor.uuid);
  if (!block) return missing;

  try { block.scrollIntoView?.({ block: "center", behavior: "instant" }); }
  catch { /* Optional in embedded renderers. */ }
  if (!valid()) return aborted;
  let rejected = false;
  try { await editBlock(anchor); }
  catch { rejected = true; }

  // On 0.10.15 an anchor route can tear down a correctly focused editor about
  // 200 ms later. Observe the completed transition, not an intermediate frame.
  let until = performance.now() + (options.routed ? 560 : Math.min(250, wait));
  let observed = false;
  let retried = false;
  while (!rejected && performance.now() < until) {
    if (!valid()) return aborted;
    const current = mounted(doc, anchor.uuid);
    const settled = current && selectionMatches(doc, current, anchor) ? doc.activeElement : null;
    if (settled) {
      observed = true;
      if (!options.routed) break;
    } else if (options.routed && observed && !retried && current && doc.activeElement === doc.body) {
      // Re-issue only after actual teardown, never after the writer moved elsewhere.
      if (!await verify() || doc.activeElement !== doc.body || !mounted(doc, anchor.uuid)) return aborted;
      retried = true;
      try { await editBlock(anchor); }
      catch { rejected = true; }
      until = Math.max(until, performance.now() + 200);
    }
    // Preserve the full Desktop teardown window, but don't query the whole
    // outline or force style on every 25 ms tick of an already focused field.
    const remaining = until - performance.now();
    await waitForHostSignal(doc, settled ? remaining : Math.min(step, remaining), settled ?? undefined);
  }
  if (!await verify()) return aborted;
  const current = mounted(doc, anchor.uuid);
  if (!current) return missing;
  if (options.beacon !== false) triggerBlockBeacon(doc, current);
  if (!rejected && selectionMatches(doc, current, anchor)) return { status: "edited" };
  return { status: "located", reason: rejected ? "rejected" : "unconfirmed", message: "已定位这一段" };
}

/** Legacy beacon helper: true means a mounted target and accepted IPC, not confirmed editing. */
export async function jumpToBlockWithBeacon(
  doc: Document | null,
  anchor: FocusAnchor,
  editBlock: (anchor: FocusAnchor) => Promise<void>,
  options: JumpPolicy = {},
): Promise<boolean> {
  const result = await navigateBlockInView(doc, anchor, editBlock, options);
  return result.status === "edited" || (result.status === "located" && result.reason === "unconfirmed");
}
