import { hostDocument, type FeaturePanel } from "./panel-host.ts";

/**
 * Desktop route acknowledgements, visible outlines and editing leases arrive
 * separately. Watch the live host (not its throttled plugin frame) only while
 * needed. Once editing is visible, unrelated mutations must not cause IPC.
 */
export function waitForHostSignal(doc: Document, ms: number, settled?: Element): Promise<void> {
  const view = doc.defaultView;
  if (ms <= 0) return Promise.resolve();
  if (!view) return new Promise(resolve => setTimeout(resolve, ms));
  const events = ["focusin", "focusout", "pointerdown", "keydown", "beforeinput", "compositionstart"] as const;
  return new Promise<void>(resolve => {
    const wake = () => {
      view.clearTimeout(timer);
      observer?.disconnect();
      view.removeEventListener("hashchange", wake);
      for (const name of events) doc.removeEventListener(name, wake, true);
      resolve();
    };
    const timer = view.setTimeout(wake, ms);
    const observer = view.MutationObserver && new view.MutationObserver(() => {
      if (!settled || !settled.isConnected || doc.activeElement !== settled) wake();
    });
    observer?.observe(doc.getElementById("main-content-container") ?? doc.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["blockid", "hidden", "aria-hidden"],
    });
    view.addEventListener("hashchange", wake);
    for (const name of events) doc.addEventListener(name, wake, true);
  });
}

/** Generic host UI only; source membership and versions belong to the consumer. */
export class NativeEditorHost {
  private readonly document = hostDocument();
  private composing = false;
  private compositionEpoch = 0;
  private disposed = false;
  private control: HTMLButtonElement | null = null;
  private readonly drops = new Set<() => void>();
  private readonly start = () => { this.compositionEpoch++; this.composing = true; };
  private readonly end = () => { this.composing = false; this.onCompositionEnd(); };
  constructor(private readonly onReturn: () => void, private readonly onCompositionEnd: () => void = () => undefined) {
    this.document?.addEventListener("compositionstart",this.start,true);
    this.document?.addEventListener("compositionend",this.end,true);
  }
  get isComposing(): boolean { return this.composing; }
  get hasEditorField(): boolean {
    return !!this.document?.querySelector(".block-editor textarea, .block-editor [contenteditable=true], [id^=edit-block-]:is(textarea,input,[contenteditable=true])");
  }
  async editing(): Promise<string | boolean> { return this.disposed ? true : logseq.Editor.checkEditing(); }
  async available(): Promise<boolean> { const editing=await this.editing(); return !this.disposed && !this.composing && !editing; }
  /** Desktop's SDK can retain an edit id while no editor exists. Only an
   * explicit writing request, and a draft equal to its native saved block,
   * can pass that stale acknowledgement. Never clear the SDK state here. */
  async editingForWriting(valid: () => boolean, writing: boolean): Promise<string | boolean> {
    const lease = await this.editing(), doc = this.document, view = doc?.defaultView;
    if (!writing || typeof lease !== "string" || !lease || !doc || !view || !valid()) return lease;
    const active = doc.activeElement, route = view.location.hash;
    const untouched = () => !this.disposed && valid() && !this.composing && view.location.hash === route &&
      doc.activeElement === active && (active === doc.body || active?.tagName === "IFRAME") &&
      !this.hasEditorField;
    if (!untouched()) return lease;
    try {
      const [draft, saved] = await Promise.all([logseq.Editor.getEditingBlockContent(), logseq.Editor.getBlock(lease)]);
      const stillEditing = await this.editing();
      if (!untouched()) return stillEditing || true;
      if (stillEditing !== lease) return stillEditing;
      return typeof draft === "string" && saved?.uuid === lease && saved.content === draft ? false : lease;
    } catch { return lease; }
  }
  async expose(panel: FeaturePanel): Promise<"beside" | "switch"> {
    const mode=await panel.exposeNative(() => this.showReturn());
    if (mode === "switch") this.showReturn(); else this.hideReturn();
    return mode;
  }
  showReturn(): void {
    if (this.disposed || this.control || !this.document) return;
    const control = this.document.createElement("button"); control.type = "button";
    control.dataset.nativeReportReturn = "true"; control.textContent = "返回文章"; control.title = "返回文章 · Cmd/Ctrl+Alt+R";
    control.setAttribute("aria-label","返回文章");
    control.style.cssText = "font:inherit;font-size:13px;padding:4px 9px;border:1px solid var(--ls-border-color,#aaa);border-radius:4px;color:var(--ls-primary-text-color,#222);background:var(--ls-primary-background-color,#fff);cursor:pointer;margin:4px;flex:none";
    // Keep the native editor focused until the consumer has checked for a draft.
    control.onpointerdown = event => event.preventDefault();
    control.addEventListener("mousedown", event => event.preventDefault());
    control.onclick = () => { this.onReturn(); };
    const header = this.document.querySelector(".cp__header");
    if (header) header.append(control);
    else { control.style.position="fixed"; control.style.top="8px"; control.style.right="16px"; control.style.zIndex="1000"; this.document.body.append(control); }
    this.control = control;
  }
  hideReturn(): void { this.control?.remove(); this.control = null; }
  /** Reuse the exact live editor without reloading its value or changing its selection. */
  focusExisting(uuid: string, valid: () => boolean): boolean {
    if (this.disposed || !valid() || this.composing) return false;
    const input=this.input(uuid);
    if (!input || !input.isConnected) return false;
    if (!this.visible(input)) return false;
    input.focus({preventScroll:true}); return true;
  }
  private visible(input: HTMLElement): boolean {
    const view=this.document?.defaultView;
    const css = view?.getComputedStyle(input);
    return !!css && css.visibility !== "hidden" && css.display !== "none";
  }
  private input(uuid: string): HTMLTextAreaElement | undefined {
    const active = this.document?.activeElement;
    if (active?.matches("#main-content-container .block-editor textarea") &&
      active.closest(".ls-block")?.getAttribute("blockid") === uuid) return active as HTMLTextAreaElement;
    return Array.from(this.document?.querySelectorAll<HTMLTextAreaElement>("#main-content-container .block-editor textarea") ?? [])
      .find(node=>node.closest(".ls-block")?.getAttribute("blockid") === uuid);
  }
  private block(uuid: string): HTMLElement | undefined {
    if (!/^[\w-]+$/u.test(uuid)) return undefined;
    return this.document?.getElementById("main-content-container")
      ?.querySelector<HTMLElement>('.ls-block[blockid="' + uuid + '"]') ?? undefined;
  }
  private async frames(): Promise<void> {
    const view=this.document?.defaultView;
    if (view) await new Promise<void>(resolve=>{
      const timer=setTimeout(resolve,80);
      view.requestAnimationFrame(()=>view.requestAnimationFrame(()=>{clearTimeout(timer);resolve();}));
    });
  }
  private async inputReady(uuid: string, valid: () => boolean): Promise<boolean> {
    const doc = this.document;
    if (!doc) return false;
    const until = performance.now() + 480;
    do {
      if (this.disposed || !valid()) throw new Error("NATIVE_SCOPE_EXPIRED");
      const input=this.input(uuid);
      if (input?.isConnected && this.visible(input)) {
        await this.frames();
        if (!valid()) throw new Error("NATIVE_SCOPE_EXPIRED");
        if (this.input(uuid) === input && await this.editing() === uuid && valid() && !this.composing && (this.document?.activeElement === input || this.focusExisting(uuid,valid))) return true;
      }
      await waitForHostSignal(doc, Math.min(60, until - performance.now()));
    } while (performance.now() < until);
    return false;
  }
  /** Opt-in consumer port. Observe real native bodies only; ownership/preventDefault remains with materials. */
  observeDrops(consume: (event: DragEvent, uuid: string) => void): () => void {
    const main=this.document?.querySelector("#main-content-container");
    if (this.disposed || !main) return () => undefined;
    const handler=(event: Event) => {
      const drop=event as DragEvent, target=drop.target as Element | null;
      if (this.disposed || !drop.isTrusted || drop.defaultPrevented || this.composing || typeof target?.closest !== "function") return;
      const body=target.closest(".block-content,.block-editor"), block=body?.closest(".ls-block[blockid]"), uuid=block?.getAttribute("blockid");
      if (body && main.contains(body) && uuid) consume(drop,uuid);
    };
    main.addEventListener("drop",handler,true);
    const stop=()=>{main.removeEventListener("drop",handler,true);this.drops.delete(stop);};
    this.drops.add(stop);return stop;
  }
  private async canRestoreRouted(uuid: string): Promise<boolean> {
    if (this.disposed || this.composing) return false;
    const editing = await this.editing();
    if (!editing) return true;
    // A stale acknowledgment for the same block is safe to retry only after
    // its textarea was actually removed and focus returned to the native body.
    return editing === uuid && !!this.document && this.document.activeElement === this.document.body &&
      !this.input(uuid) && !!this.block(uuid);
  }

  /** Desktop can release its editing lease before unmounting the first textarea.
   * Start the input guard before editBlock, then observe on the visible host clock:
   * the hidden plugin frame can be throttled beyond the whole transition. */
  private async openRoutedCaret(uuid: string, valid: () => boolean, verify: () => Promise<boolean>): Promise<boolean> {
    const doc = this.document, view = doc?.defaultView;
    if (!doc || !view) return false;
    const route = view.location.hash, initial = doc.activeElement;
    const current = () => !this.disposed && valid() && view.location.hash === route;
    const now = () => view.performance.now();
    let interacted = false, observed = false, retried = false;
    const userInput = () => { interacted = true; };
    const events = ["pointerdown", "keydown", "beforeinput", "compositionstart"] as const;
    const documents = new Set([doc, document]);
    for (const target of documents) for (const type of events) target.addEventListener(type, userInput, true);
    try {
      await logseq.Editor.editBlock(uuid);
      let end = now() + 560;
      while (current()) {
        const lease = this.input(uuid) ? await this.editing() : await this.editingForWriting(current, !interacted);
        if (!current() || (lease && lease !== uuid)) return false;
        const active = doc.activeElement, field = this.input(uuid);
        const focused = !!field && active === field && lease === uuid && this.visible(field);
        if (interacted || this.composing) return focused;
        if (focused) observed = true;
        else if (active !== field && active !== doc.body && (observed || active !== initial)) return false;
        else if (!observed && field && lease === uuid && (active === doc.body || active === initial)) {
          this.focusExisting(uuid, current);
        } else if (!retried && !field && active === doc.body && this.block(uuid) && (observed || now() >= end)) {
          // A missing SDK lease alone is not teardown. Wait until the actual field
          // is gone, and recheck scope, source and intent before a single re-edit.
          await this.frames();
          if (!current() || interacted || this.composing || doc.activeElement !== doc.body ||
              this.input(uuid) || !this.block(uuid) || !await this.canRestoreRouted(uuid) || !await verify() ||
              !current() || interacted || this.composing || doc.activeElement !== doc.body ||
              this.input(uuid) || !this.block(uuid)) return false;
          retried = true;
          await logseq.Editor.editBlock(uuid);
          end = Math.max(end, now() + 200);
        }
        if (now() >= end) return focused && current();
        // A steady field needs no polling. Re-check the lease at the safety
        // boundary or on actual teardown, not on every frame of the route.
        await waitForHostSignal(doc, Math.min(end - now(), focused ? 560 : 50), focused ? field : undefined);
      }
      return false;
    } finally {
      for (const target of documents) for (const type of events) target.removeEventListener(type, userInput, true);
    }
  }

  async open(uuid: string, page: string, isCurrent: () => boolean, verify: () => Promise<boolean>, holdAfterRoute = false): Promise<void> {
    // A composition may start *and end* while an SDK read is outstanding.
    const epoch = this.compositionEpoch;
    const valid = () => !this.disposed && epoch === this.compositionEpoch && isCurrent();
    if (!valid()) throw new Error("NATIVE_SCOPE_EXPIRED");
    const initial = async () => !this.composing && !await this.editingForWriting(valid, holdAfterRoute) && !this.composing;
    if (!await initial() || !valid()) throw new Error("NATIVE_EDITING_OR_SCOPE_CHANGED");
    // Avoid resetting an already rendered page. SDK routing acknowledgements precede its native DOM.
    const routed = !this.block(uuid);
    if (routed) {
      // SDK routing acknowledgements precede its native DOM.
      await logseq.App.pushState("page",{name:page},{anchor:`block-content-${uuid}`});
      if (!await this.waitForBlock(uuid,valid,initial)) {
        // A native collapsed ancestor may keep a source off the page entirely.
        // Zoom into that exact block without changing any native fold properties.
        if (!valid() || !await initial() || !await verify() || !valid()) throw new Error("NATIVE_SOURCE_EXPIRED");
        await logseq.App.pushState("page",{name:uuid});
        if (!await this.waitForBlock(uuid,valid,initial)) throw new Error("NATIVE_INPUT_UNAVAILABLE");
      }
    }
    this.block(uuid)?.scrollIntoView?.({block:"nearest",inline:"nearest"});
    const available = async () => await initial() || routed && holdAfterRoute && await this.canRestoreRouted(uuid);
    if (!valid() || !await available()) throw new Error("NATIVE_EDITING_OR_SCOPE_CHANGED");
    if (!valid() || !await verify() || !valid() || this.composing) throw new Error("NATIVE_SOURCE_EXPIRED");
    if (holdAfterRoute) {
      if (!await this.openRoutedCaret(uuid,valid,verify)) throw new Error("NATIVE_INPUT_UNAVAILABLE");
      return;
    }
    await logseq.Editor.editBlock(uuid);
    if (!await this.inputReady(uuid,valid)) {
      // A delayed route can cancel the first edit. Retry once only if no native input is active.
      if (!valid() || !await available() || !await verify() || !valid() || this.composing) throw new Error("NATIVE_INPUT_UNAVAILABLE");
      await logseq.Editor.editBlock(uuid);
      if (!await this.inputReady(uuid,valid)) throw new Error("NATIVE_INPUT_UNAVAILABLE");
    }
  }
  private async waitForBlock(uuid: string, valid: () => boolean, available: () => Promise<boolean>): Promise<boolean> {
    const doc = this.document;
    if (!doc) return false;
    const until = performance.now() + 1500;
    while (!this.block(uuid) && performance.now() < until) {
      if (!valid()) throw new Error("NATIVE_SCOPE_EXPIRED");
      await waitForHostSignal(doc, Math.min(120, until - performance.now()));
      if (this.composing || (this.hasEditorField && !await available())) throw new Error("NATIVE_EDITING_OR_SCOPE_CHANGED");
    }
    return !!this.block(uuid);
  }
  dispose(): void {
    this.disposed=true;
    for (const stop of [...this.drops]) stop();
    this.hideReturn(); this.document?.removeEventListener("compositionstart",this.start,true); this.document?.removeEventListener("compositionend",this.end,true);
  }
}
