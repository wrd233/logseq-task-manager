import { hostDocument } from "../../host/panel-host.ts";

const EDITOR_SELECTOR = "#main-content-container .editor-wrapper textarea";

const FLOW_CSS = `
body.tc-flow-active :is(.cp__header, .tcs-lsq-focus-bar) {
  transition: opacity 180ms ease;
}
body.tc-flow-active.tc-in-flow :is(.cp__header, .tcs-lsq-focus-bar) {
  opacity: 0;
  pointer-events: none;
  transition-duration: 600ms;
}
body.tc-flow-active.tc-in-flow :is(.cp__header, .tcs-lsq-focus-bar):focus-within:not(:has(.editor-wrapper textarea:focus)) {
  opacity: 1;
  pointer-events: auto;
  transition-duration: 180ms;
}
@supports selector(.ls-block:has(.editor-wrapper)) {
  body.tc-flow-active.tc-in-flow.tc-para-focus #main-content-container :has(> .ls-block .editor-wrapper textarea)
    > .ls-block:not(:has(.editor-wrapper textarea)) > :is(.block-main-container, .block-children-container) {
    opacity: 0.32;
    transition: opacity 600ms ease;
  }
  body.tc-flow-active.tc-in-flow.tc-para-focus #main-content-container :has(> .ls-block .editor-wrapper textarea)
    > .ls-block:not(:has(.editor-wrapper textarea)):hover > :is(.block-main-container, .block-children-container) {
    opacity: 0.78;
  }
}
@media (prefers-reduced-motion: reduce) {
  body.tc-flow-active :is(.cp__header, .tcs-lsq-focus-bar, .block-main-container, .block-children-container) {
    transition: none !important;
  }
}
`;

function isNativeEditorTextarea(el: Element | null): el is HTMLTextAreaElement {
  return el?.matches?.(EDITOR_SELECTOR) === true;
}

/**
 * Opt-in typing flow-fade & paragraph spotlight for active Logseq focus sessions:
 * - Only activates while a focus session is running (never fades ordinary non-focus notes).
 * - All timers bind strictly to the visible host window (doc.defaultView) to avoid Chromium
 *   background throttling of hidden plugin iframes.
 * - Paragraph spotlight strictly excludes ancestor .ls-block nodes containing the active child block.
 */
export class FlowMode {
  private readonly doc: Document | null;
  private readonly style: HTMLStyleElement | undefined;
  private readonly compositionDocs: Document[];
  private active = false;
  private paragraphFocus = true;
  private composing = false;
  private timer: number | undefined;
  private disposed = false;

  constructor(
    doc?: Document | null,
    private readonly typingDelayMs = 1000,
  ) {
    this.doc = doc !== undefined ? doc : hostDocument();
    this.compositionDocs = [
      ...new Set(
        [this.doc, typeof document !== "undefined" ? document : null].filter(
          (d): d is Document => Boolean(d),
        ),
      ),
    ];
    if (this.doc) {
      const existing = this.doc.getElementById("tc-paper-flow-style") as HTMLStyleElement | null;
      if (existing) {
        existing.textContent = FLOW_CSS;
        this.style = existing;
      } else {
        const style = this.doc.createElement("style");
        style.id = "tc-paper-flow-style";
        style.textContent = FLOW_CSS;
        this.doc.head.appendChild(style);
        this.style = style;
      }
      this.doc.addEventListener("input", this.onInput, true);
      this.doc.addEventListener("keydown", this.onKeyDown, true);
      this.doc.addEventListener("mousemove", this.onMouseMove, true);
    }
    for (const d of this.compositionDocs) {
      d.addEventListener("compositionstart", this.onCompositionStart, true);
      d.addEventListener("compositionend", this.onCompositionEnd, true);
    }
  }

  get document(): Document | null {
    return this.doc;
  }

  get isActive(): boolean {
    return this.active;
  }

  get isComposing(): boolean {
    return this.composing;
  }

  get isParagraphFocusEnabled(): boolean {
    return this.paragraphFocus;
  }

  get isInFlow(): boolean {
    return this.doc?.body?.classList.contains("tc-in-flow") ?? false;
  }

  private hostWindow(): Pick<Window, "setTimeout" | "clearTimeout"> {
    return this.doc?.defaultView ?? globalThis;
  }

  setActive(enabled: boolean): void {
    if (this.disposed) return;
    if (this.active === enabled) return;
    this.active = enabled;
    this.showChrome();
    this.doc?.body?.classList.toggle("tc-flow-active", enabled);
    if (!enabled) {
      this.doc?.body?.classList.remove("tc-para-focus");
    }
  }

  toggleParagraphFocus(): boolean {
    this.paragraphFocus = !this.paragraphFocus;
    if (this.active && this.isInFlow) {
      this.doc?.body?.classList.toggle("tc-para-focus", this.paragraphFocus);
    } else if (!this.paragraphFocus) {
      this.doc?.body?.classList.remove("tc-para-focus");
    }
    return this.paragraphFocus;
  }

  showChrome(): void {
    if (this.timer !== undefined) {
      this.hostWindow().clearTimeout(this.timer);
      this.timer = undefined;
    }
    this.doc?.body?.classList.remove("tc-in-flow");
  }

  private onCompositionStart = (): void => {
    this.composing = true;
  };

  private onCompositionEnd = (): void => {
    this.composing = false;
  };

  private onInput = (event: Event): void => {
    if (this.disposed || !this.active) return;
    const target = event.target as Element | null;
    if (!isNativeEditorTextarea(target)) return;
    if (this.timer !== undefined || this.isInFlow) return;
    const win = this.hostWindow();
    this.timer = win.setTimeout(() => {
      this.timer = undefined;
      if (this.disposed || !this.active) return;
      if (!isNativeEditorTextarea(this.doc?.activeElement ?? null)) return;
      this.doc?.body?.classList.toggle("tc-para-focus", this.paragraphFocus);
      this.doc?.body?.classList.add("tc-in-flow");
    }, this.typingDelayMs);
  };

  private onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape" && !event.isComposing && !this.composing) {
      this.showChrome();
    }
  };

  private onMouseMove = (event: MouseEvent): void => {
    if (this.active && event.clientY <= 44) {
      this.showChrome();
    }
  };

  dispose(): void {
    this.disposed = true;
    this.setActive(false);
    this.doc?.body?.classList.remove("tc-flow-active", "tc-in-flow", "tc-para-focus");
    this.style?.remove();
    this.doc?.removeEventListener("input", this.onInput, true);
    this.doc?.removeEventListener("keydown", this.onKeyDown, true);
    this.doc?.removeEventListener("mousemove", this.onMouseMove, true);
    for (const d of this.compositionDocs) {
      d.removeEventListener("compositionstart", this.onCompositionStart, true);
      d.removeEventListener("compositionend", this.onCompositionEnd, true);
    }
  }
}
