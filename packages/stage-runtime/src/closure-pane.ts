import { escapeText as esc } from "./keyword-sculpt.ts";

export function closureRow(id: string, title: string, selected: boolean, meta = "", detail = "") {
  return `<button type="button" class="tcs-closure-row" data-closure-id="${esc(id)}"
      aria-pressed="${selected}" tabindex="${selected ? 0 : -1}">
    <span class="tcs-closure-title">${esc(title)}</span>
    ${meta ? `<span class="tcs-closure-meta">${esc(meta)}</span>` : ""}
    ${detail ? `<span class="tcs-closure-detail">${esc(detail)}</span>` : ""}
  </button>`;
}

/** Titles, hints and row fields are user text. Only the rows and the panes are view markup. */
export function closureGroup(title: string, rows: string[], hint?: string) {
  return `<section class="tcs-closure-group">
    <h3><span>${esc(title)}</span><span>${esc(hint ?? String(rows.length))}</span></h3>
    ${rows.join("")}
  </section>`;
}

export function closurePane(overview: string, focus: string, focusLabel = "当前一件") {
  return `<div class="tcs-closure" data-closure-pane="overview">
    <div class="tcs-closure-switch" role="group" aria-label="阅读位置">
      <button type="button" data-show-pane="overview" aria-pressed="true">全貌</button>
      <button type="button" data-show-pane="focus" aria-pressed="false">${esc(focusLabel)}</button>
    </div>
    <section data-closure-overview class="tcs-closure-overview" aria-label="全貌">${overview}</section>
    <section data-closure-focus class="tcs-closure-focus" aria-label="${esc(focusLabel)}" tabindex="-1"><!--decision-start-->${focus}<!--decision-end--></section>
  </div>`;
}

export type PaneSide = "overview" | "focus";

export function showPane(stage: HTMLElement, side: PaneSide, moveFocus = false) {
  const pane = stage.querySelector<HTMLElement>("[data-closure-pane]");
  if (!pane) return;
  pane.dataset.closurePane = side;
  for (const button of Array.from(pane.querySelectorAll<HTMLElement>("[data-show-pane]"))) {
    button.setAttribute("aria-pressed", String(button.dataset.showPane === side));
  }
  if (!moveFocus) return;
  const dest = side === "overview"
    ? pane.querySelector<HTMLElement>('[data-closure-id][tabindex="0"]') ?? pane.querySelector<HTMLElement>("[data-show-pane=overview]")
    : pane.querySelector<HTMLElement>("[data-closure-focus]");
  dest?.focus({ preventScroll: true });
  if (side === "overview") dest?.scrollIntoView?.({ block: "nearest" });
}

export function singleColumn(stage: HTMLElement) {
  const selector = stage.querySelector<HTMLElement>(".tcs-closure-switch");
  return selector && stage.ownerDocument.defaultView?.getComputedStyle(selector).display === "flex";
}

const rowSelector = "button[data-closure-id]";
export function rovingSelection(stage: HTMLElement, id?: string) {
  const rows = Array.from(stage.querySelectorAll<HTMLButtonElement>(rowSelector));
  const current = rows.find(row => id === undefined ? row.getAttribute("aria-pressed") === "true" : row.dataset.closureId === id);
  for (const row of rows) {
    if (id !== undefined && row.getAttribute("aria-pressed") !== String(row === current)) {
      row.setAttribute("aria-pressed", String(row === current));
    }
    const tabIndex = (current ?? rows[0]) === row ? 0 : -1;
    if (row.tabIndex !== tabIndex) row.tabIndex = tabIndex;
  }
  return current;
}

/** Selection does not remount the scrolling list, the dock, or the host. */
export function replaceDecision(stage: HTMLElement, html: string, id: string) {
  const focus = stage.querySelector<HTMLElement>(".tcs-closure-focus");
  if (!focus) return;
  // Parse only the focus fragment, not hundreds of unchanged inventory rows.
  const start = "<!--decision-start-->";
  const at = html.indexOf(start);
  const end = html.lastIndexOf("<!--decision-end-->");
  if (at === -1 || end < at) return;
  const draft = stage.ownerDocument.createElement("template");
  draft.innerHTML = html.slice(at + start.length, end);
  const selected = rovingSelection(stage, id);
  if (!selected) return;
  // The selected evidence may change, but tomorrow's choice is still the same
  // form. Preserve its open disclosures, text selection and preview together.
  for (const attr of ["data-shutdown-form", "data-weekend-form"]) {
    const previous = focus.querySelector<HTMLFormElement>("[" + attr + "]");
    const next = draft.content.querySelector<HTMLFormElement>("[" + attr + "]");
    if (previous && next && next.getAttribute(attr) === previous.getAttribute(attr) &&
      previous.dataset.morningPreview === next.dataset.morningPreview) next.replaceWith(previous);
  }
  focus.classList.add("is-switching");
  focus.replaceChildren(draft.content);
  focus.scrollTop = 0;
  return selected;
}

export function bindClosureKeys(stage: HTMLElement, choose: (id: string) => void, composing: () => boolean) {
  // The wide desk needs no mode switch. Remember which side is actually in use
  // so a narrower window (or an opened pocket) never hides the current editor.
  stage.addEventListener("focusin", event => {
    const node = event.target as HTMLElement | null;
    const pane = node?.closest<HTMLElement>("[data-closure-pane]");
    if (!pane || !node) return;
    const side = node.closest("[data-closure-focus]") ? "focus" : node.closest("[data-closure-overview]") ? "overview" : null;
    if (side && pane.dataset.closurePane !== side) showPane(stage, side);
  });
  stage.addEventListener("keydown", event => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey ||
      event.isComposing || event.keyCode === 229 || composing()) return;
    const origin = (event.target as HTMLElement | null)?.closest<HTMLButtonElement>(rowSelector);
    if (!origin) return;
    const rows = Array.from(stage.querySelectorAll<HTMLButtonElement>(rowSelector));
    const current = rows.indexOf(origin);
    const index = event.key === "ArrowDown" ? current + 1 : event.key === "ArrowUp" ? current - 1
      : event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : null;
    if (index === null) return;
    event.preventDefault();
    const next = rows[Math.max(0, Math.min(index, rows.length - 1))];
    if (!next || !next.dataset.closureId || next === origin) return;
    choose(next.dataset.closureId);
    next.focus({ preventScroll: true });
    next.scrollIntoView?.({ block: "nearest" });
  });
}

/** macOS hides overlay scrollbars while idle. Keep a fine position mark in
 * the gutter, not over the copy. A native scrollbar with a gutter wins. */
export function inventoryPosition(stage: HTMLElement) {
  let source: HTMLElement | null = null;
  const measure = () => {
    if (!source) return;
    const { scrollHeight, scrollTop, clientHeight } = source;
    const range = scrollHeight - clientHeight;
    if (range <= 1 || !clientHeight || source.offsetWidth - source.clientWidth > 2) {
      source.style.removeProperty("--tcs-list-mark");
      source.style.removeProperty("--tcs-list-y");
      return;
    }
    const height = Math.min(clientHeight, Math.max(24, Math.round(clientHeight ** 2 / scrollHeight)));
    const y = Math.max(0, Math.min(1, scrollTop / range)) * (clientHeight - height);
    source.style.setProperty("--tcs-list-mark", height + "px");
    source.style.setProperty("--tcs-list-y", Math.round(y) + "px");
  };
  const Resize = stage.ownerDocument.defaultView?.ResizeObserver;
  const resize = Resize && new Resize(() => {
    measure();
    // A growing form can push the active line under the fold at the narrow
    // breakpoint. Move its nearest scroll container only; never blur or refocus.
    const field = stage.ownerDocument.activeElement;
    const paper = field?.closest("[data-closure-focus]");
    if (!field?.matches("textarea, input") || !paper || !stage.contains(paper)) return;
    const bounds = paper.getBoundingClientRect(), rect = field.getBoundingClientRect();
    if (rect.height && (rect.top < bounds.top || rect.bottom > bounds.bottom)) {
      field.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
  });
  return (dispose = false) => {
    const next = dispose ? null : stage.querySelector<HTMLElement>(".tcs-closure-overview");
    if (source === next) return;
    source?.removeEventListener("scroll", measure);
    resize?.disconnect();
    source = next;
    if (!source) return;
    source.addEventListener("scroll", measure, { passive: true });
    resize?.observe(source);
    const paper = stage.querySelector<HTMLElement>(".tcs-closure-focus");
    if (paper) resize?.observe(paper);
    measure();
  };
}
