/**
 * Keep legacy action targets and event delegation intact. A single contextual action
 * and a named overflow button replace the row of tiny permanent competing buttons.
 */
export function collapseRowTools(container: HTMLElement): void {
  container.querySelectorAll<HTMLElement>(".tcs-hover-acts, .tcs-inbox-actions").forEach((group) => {
    if (group.childElementCount < 2 || group.querySelector("[data-more-tools]")) return;
    group.classList.add("tcs-row-tools");
    const more = container.ownerDocument.createElement("button");
    more.type = "button";
    more.className = "tcs-btn tcs-btn-ghost";
    more.dataset.moreTools = "";
    more.textContent = "···";
    more.setAttribute("aria-expanded", "false");
    more.setAttribute("aria-label", "更多操作");
    more.title = "更多操作";
    group.insertBefore(more, group.children.item(1));
  });
}

export function bindRowTools(root: HTMLElement): void {
  root.addEventListener("click", (event) => {
    const target = event.target as Element | null;
    const button = target?.closest("button[data-more-tools]");
    const group = button?.closest(".tcs-row-tools");
    for (const open of Array.from(root.querySelectorAll(".tcs-row-tools.is-revealed"))) {
      if (open !== group) {
        open.classList.remove("is-revealed");
        open.querySelector("[data-more-tools]")?.setAttribute("aria-expanded", "false");
      }
    }
    if (!button || !group) return;
    event.stopImmediatePropagation();
    const open = group.classList.toggle("is-revealed");
    button.setAttribute("aria-expanded", String(open));
    button.setAttribute("aria-label", open ? "收起操作" : "更多操作");
  });
}
