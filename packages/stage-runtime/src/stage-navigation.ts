import { CADENCES, type Cadence } from "./cadence-dock.ts";
import { showPane, singleColumn, type PaneSide } from "./closure-pane.ts";
import type { StageViewport } from "./types.ts";
import type { StageViewTab } from "./time-types.ts";

export type PlanAddress = Pick<StageViewport, "zoomLevel" | "areaId" | "projectWorkKey" | "taskId"> & {
  activeTab: StageViewTab;
};
export type DeskAddress = {
  mode: Cadence | null;
  plan: PlanAddress;
  day: "today" | "tomorrow";
};
export type InboxTab = "sweep" | "commit" | "spark" | "ledger";

export function planRoot(activeTab: StageViewTab): PlanAddress {
  return { activeTab, zoomLevel: 0, areaId: null, projectWorkKey: null, taskId: null };
}

export function deskLabel(route: DeskAddress) {
  const { mode, plan, day } = route;
  if (mode) return CADENCES.find(c => c.id === mode)!.title;
  if (plan.activeTab === "today") return day === "tomorrow" ? "明日安排" : "今日安排";
  if (plan.activeTab === "week") return "本周安排";
  if (plan.activeTab === "reflect") return "晚间手记";
  return ["全部领域", "领域", "项目", "详情"][plan.zoomLevel]!;
}

export function sameAddress(a: DeskAddress, b: DeskAddress) {
  if (a.mode || b.mode) return a.mode === b.mode;
  const left = a.plan, right = b.plan;
  if (left.activeTab !== right.activeTab) return false;
  if (left.activeTab === "today") return a.day === b.day;
  return left.activeTab !== "season" || (left.zoomLevel === right.zoomLevel && left.areaId === right.areaId &&
    left.projectWorkKey === right.projectWorkKey && left.taskId === right.taskId);
}

/** This is a history of places, not snapshots. Back never replays an old plan or
 * undoes an edit. A visited row is an identity, not its title or array position. */
export interface DeskFrame {
  address: DeskAddress;
  date: string | undefined;
  item: string | undefined;
  inbox: InboxTab | null;
  bookmark: ReturnType<typeof bookmark>;
}

export function createDeskHistory() {
  const stack: DeskFrame[] = [];
  return {
    get previous() { return stack.at(-1); },
    clear() { stack.length = 0; },
    enter(frame: DeskFrame, destination: DeskAddress) {
      if (sameAddress(frame.address, destination)) return false;
      // Breadcrumbs point up the existing path; they must never lead back into a child.
      if (!destination.mode && !frame.address.mode && destination.plan.activeTab === "season" &&
        frame.address.plan.activeTab === "season" && destination.plan.zoomLevel < frame.address.plan.zoomLevel) {
        while (stack.length && !stack.at(-1)!.address.mode && stack.at(-1)!.address.plan.activeTab === "season" &&
          stack.at(-1)!.address.plan.zoomLevel >= destination.plan.zoomLevel) stack.pop();
        return true;
      }
      stack.push(frame);
      if (stack.length > 64) stack.shift();
      return true;
    },
    leave() { return stack.pop(); },
    rollback(frame: DeskFrame) { stack.push(frame); },
  };
}

const scrollZones = ["[data-tcs-stage]", "[data-closure-overview]", "[data-closure-focus]", "[data-tcs-inbox-list]",
  "[data-tcs-l2-wrap]", ".tcs-paper-wrap", ".tcs-reflection-editor"] as const;

function locator(active: Element | null) {
  if (!active) return;
  const attr = Array.from(active.attributes).find(a => a.name.startsWith("data-"));
  if (!attr) return;
  return { name: attr.name, value: attr.value };
}

function locate(root: HTMLElement, key: ReturnType<typeof locator>) {
  if (!key) return;
  return Array.from(root.querySelectorAll<HTMLElement>(`[${key.name}]`)).find(el => el.getAttribute(key.name) === key.value);
}

export function bookmark(root: HTMLElement) {
  const pane = root.querySelector<HTMLElement>("[data-closure-pane]");
  const side: PaneSide = pane?.dataset.closurePane === "focus" ? "focus" : "overview";
  const active = root.ownerDocument.activeElement;
  const open = Array.from(root.querySelectorAll<HTMLDetailsElement>("[data-tcs-stage] details[open]"))
    .map(locator).filter(Boolean);
  return {
    side, open,
    scroll: scrollZones.map(selector => root.querySelector(selector)?.scrollTop ?? 0),
    focus: active && root.contains(active) ? locator(active) : undefined,
  };
}

export function restoreBookmark(root: HTMLElement, mark: ReturnType<typeof bookmark>, navigating: boolean) {
  showPane(root, mark.side);
  if (navigating) {
    for (const key of mark.open) locate(root, key)?.setAttribute("open", "");
  }
  scrollZones.forEach((selector, i) => {
    const zone = root.querySelector<HTMLElement>(selector);
    if (zone) zone.scrollTop = mark.scroll[i] ?? 0;
  });
  const from = locate(root, mark.focus);
  const target = from && !from.hidden && !from.closest("[hidden]") ? from
    : navigating ? root.querySelector<HTMLElement>('[data-closure-id][aria-pressed=true]') : null;
  // Don't focus an element if a background refresh has moved the user elsewhere.
  if (navigating || (root.ownerDocument.activeElement === root.ownerDocument.body && mark.focus)) {
    target?.focus({ preventScroll: true });
  }
}

/** Disclosure steps are user-opened only. An always-open morning summary is not a layer. */
export function bindLocalLayers(stage: HTMLElement) {
  let opened: HTMLDetailsElement[] = [];
  stage.addEventListener("click", event => {
    const node = (event.target as HTMLElement | null)?.closest("summary")?.parentElement;
    if (!node || node.tagName !== "DETAILS" || node.closest(".tcs-reflection")) return;
    const detail = node as HTMLDetailsElement;
    opened = opened.filter(d => stage.contains(d));
    const previous = opened.indexOf(detail);
    if (previous >= 0) opened.splice(previous, 1);
    if (!detail.open) opened.push(detail);
  });
  return () => {
    const tools = stage.querySelector<HTMLElement>(".tcs-row-tools.is-revealed [data-more-tools]");
    if (tools) {
      tools.click();
      tools.focus({ preventScroll: true });
      return true;
    }
    while (opened.length) {
      const item = opened.pop()!;
      if (!item.open || !stage.contains(item)) continue;
      if (singleColumn(stage) && item.closest("[data-closure-pane=overview] [data-closure-focus]")) continue;
      item.open = false;
      item.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
      return true;
    }
    // The returned paper and an updated role both recreate their form. The
    // disclosure remains a layer even though its old DOM node no longer exists.
    const draft = stage.querySelector<HTMLDetailsElement>(
      "[data-quarter-draft][open], [data-change-first][open], .tcs-recent[open]",
    );
    const narrow = singleColumn(stage);
    const focus = stage.querySelector("[data-closure-pane=focus]");
    if (draft && (!narrow || focus)) {
      draft.open = false;
      draft.querySelector<HTMLElement>("summary")?.focus({ preventScroll: true });
      return true;
    }
    if (narrow && focus) {
      showPane(stage, "overview", true);
      return true;
    }
    return false;
  };
}
