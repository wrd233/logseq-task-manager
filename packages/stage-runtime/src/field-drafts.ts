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
}

export function createFieldDrafts(root: HTMLElement, values: () => Map<string, string>) {
  const selector = "input[data-plan-draft], textarea[data-plan-draft]";
  const inFlight = new Set<string>();
  let composing = false;
  const remember = (field: Field): DraftRevision | undefined => {
    const key = field.dataset.planDraft;
    if (!key) return;
    const saved = values();
    if (field.value) saved.set(key, field.value);
    else saved.delete(key);
    return { key, text: field.value, saved };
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
      draft.saved.delete(draft.key);
      if (values() !== draft.saved) return;
      for (const field of Array.from(root.querySelectorAll<Field>(selector))) {
        if (field.dataset.planDraft === draft.key && field.value === draft.text) field.value = "";
      }
    },
  };
}
