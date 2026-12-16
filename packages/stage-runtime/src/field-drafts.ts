import { offsetDate } from "./time-model.ts";
import type { TimeSnapshot, TimeUserAction } from "./time-types.ts";

type Write = Extract<TimeUserAction, { type: "add-week-move" | "place-day-item" }>;
type Identity = { requestId: string; action?: Write };
const sessions = new WeakMap<Map<string, string>, Map<string, Identity>>();

export function newUuid(): string {
  // Random UUID v4 also on non-secure localhost aliases that lack randomUUID().
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  return Array.from(bytes, (b, i) =>
    ([4, 6, 8, 10].includes(i) ? "-" : "") + b.toString(16).padStart(2, "0")).join("");
}

/**
 * Volatile form text is deliberately separate from the TimeEngine. It never leaves the
 * host, is not a write queue, and only the exact submitted revision may be discarded.
 * The host supplies a new map when switching graphs. A date/session is part of each key.
 */
type Field = HTMLInputElement | HTMLTextAreaElement;
export interface DraftRevision {
  key: string;
  text: string;
  saved: Map<string, string>;
  identity: Identity;
}

export function createFieldDrafts(root: HTMLElement, values: () => Map<string, string>) {
  const selector = "input[data-plan-draft], textarea[data-plan-draft]";
  const inFlight = new Set<string>();
  let composing = false;
  const remember = (field: Field): DraftRevision | undefined => {
    const key = field.dataset.planDraft;
    if (!key) return;
    const saved = values();
    const revisions = sessions.get(saved) ?? new Map<string, Identity>();
    sessions.set(saved, revisions);
    const prior = revisions.get(key);
    const identity = prior && saved.get(key) === field.value ? prior : { requestId: newUuid() };
    if (field.value || field.hasAttribute("data-keep-empty")) {
      saved.set(key, field.value);
      revisions.set(key, identity);
    } else {
      saved.delete(key);
      revisions.delete(key);
    }
    return { key, text: field.value, saved, identity };
  };
  const capture = (event: Event) => {
    const field = event.target as Field | null;
    if (field?.matches(selector)) remember(field);
  };
  root.addEventListener("input", capture);
  root.addEventListener("compositionstart", () => { composing = true; });
  root.addEventListener("compositionend", (event) => { composing = false; capture(event); });

  return {
    get composing() { return composing; },
    remember,
    // A cleared field can itself be a deliberate quarter edit. Keep it distinct
    // from a missing draft; the map is already scoped to the current graph.
    get(key: string) { return values().get(key); },
    set(key: string, value: string) { values().set(key, value); },
    forget(key: string) {
      const saved = values();
      sessions.get(saved)?.delete(key);
      saved.delete(key);
    },
    attach(draft: DraftRevision, action: Write): Write {
      draft.identity.action = action;
      return { ...action, requestId: draft.identity.requestId };
    },
    reconcile(time: TimeSnapshot | undefined) {
      // The response may have been lost *after* a successful save. The same title
      // (or the same count) is never proof. Older servers cannot confirm this way.
      if (!time) return false;
      const saved = values();
      const revisions = sessions.get(saved);
      if (!revisions) return false;
      let restored = false;
      for (const [key, identity] of revisions) {
        const action = identity.action;
        if (!action || inFlight.has(key)) continue;
        const text = saved.get(key);
        if (!text || text.trim() !== action.title) continue;
        const expectedDate = action.type === "place-day-item" && action.date
          ? action.overflowMode === "defer-tomorrow" ? offsetDate(action.date, 1) : action.date : undefined;
        const match = action.type === "add-week-move"
          ? [...time.weekMoves, ...(time.nextWeekMoves ?? [])].some((m) =>
            m.id === `wmove-${identity.requestId}` && m.weekKey === action.weekKey && m.title === action.title)
          : [...time.todaySlots, ...time.tomorrowSlots].some((s) => s.items.some((item) =>
            item.id === `ditem-${identity.requestId}` && item.date === expectedDate &&
            item.slotId === action.slotId && item.title === action.title));
        if (match) {
          this.finish({ key, identity, saved, text }, true);
          restored = true;
        }
      }
      return restored;
    },
    restore() {
      for (const field of Array.from(root.querySelectorAll<Field>(selector))) {
        const existing = values().get(field.dataset.planDraft!);
        if (existing !== undefined && field.value !== existing) field.value = existing;
      }
    },
    begin(draft?: DraftRevision): boolean {
      if (!draft) return true;
      if (inFlight.has(draft.key)) return false;
      inFlight.add(draft.key);
      return true;
    },
    finish(draft: DraftRevision | undefined, confirmed: boolean) {
      if (!draft) return;
      inFlight.delete(draft.key);
      if (!confirmed || draft.saved.get(draft.key) !== draft.text) return;
      const identities = sessions.get(draft.saved);
      if (identities?.get(draft.key) !== draft.identity) return;
      identities.delete(draft.key);
      draft.saved.delete(draft.key);
      if (values() !== draft.saved) return;
      for (const field of Array.from(root.querySelectorAll<Field>(selector))) {
        if (field.dataset.planDraft === draft.key && field.value === draft.text) field.value = "";
      }
    },
  };
}
