import { buildMorningChoices, type Choice } from "../attention-facts.ts";
import type { PaperCadence } from "../cadence-dock.ts";
import type { createFieldDrafts, DraftRevision } from "../field-drafts.ts";
import type { StageViewPort } from "../renderer.ts";
import { destinationLabel, offsetDate } from "../time-model.ts";
import type { TimeUserAction } from "../time-types.ts";
import type { StageFocusRole, StageSnapshot, StageUserAction } from "../types.ts";
import { morningView } from "./morning-view.ts";
import { quarterArea, quarterView, type QuarterEdits } from "./quarter-view.ts";
import { shutdownView } from "./shutdown-view.ts";
import { weekendCandidates, weekendView } from "./weekend-view.ts";

type Field = HTMLInputElement | HTMLTextAreaElement;

interface PaperHost {
  port: StageViewPort;
  drafts: ReturnType<typeof createFieldDrafts>;
  action(request: StageUserAction, message: string, draft?: DraftRevision): Promise<boolean>;
  start(input: Extract<TimeUserAction, { type: "start-focus" }>): Promise<void>;
  redraw(): void;
  explain(text: string): void;
}

function links(choice: Choice) {
  return {
    ...(choice.target ? { workRef: choice.target.workRef, projectWorkKey: choice.target.workKey ?? null } : {}),
    ...(choice.areaId ? { areaId: choice.areaId } : {}),
  };
}

/** A cadence is a reading posture, never a new projection written into the shared
 * viewport. Only an explicit action can touch the host or schedule a plan. */
export function createAttentionPapers(host: PaperHost) {
  const { port, drafts } = host;
  let pick: string | undefined;
  let areaId: string | undefined;
  const edits = new Map<string, QuarterEdits>();
  const adding = new Set<string>();
  let savingQuarter = false;
  let opening = false;
  const selected = (snap: StageSnapshot) => {
    const choices = buildMorningChoices(snap);
    const choice = choices.find((c) => c.id === pick) ?? choices[0];
    return { choices, choice };
  };
  const open = async (snap: StageSnapshot, journal: boolean) => {
    if (opening) return;
    opening = true;
    try {
      if (journal) {
        if (!await port.onOpenJournal?.()) host.explain("未能打开今天的日记。");
        return;
      }
      const target = selected(snap).choice?.target;
      if (!target || !port.onOpenTargetInLogseq) { host.explain("没找到这件事的原文。"); return; }
      await port.onOpenTargetInLogseq(target);
    } catch (err) {
      host.explain(err instanceof Error ? err.message : "未能打开，请核对原文。");
    } finally {
      opening = false;
    }
  };
  const addNext = async (snap: StageSnapshot, id: string) => {
    const candidate = weekendCandidates(snap).find((choice) => choice.id === id);
    if (!candidate || !snap.time || adding.has(id)) return;
    adding.add(id);
    try {
      const weekKey = offsetDate(snap.time.weekKey, 7);
      await host.action({ type: "time", action: {
        type: "add-week-move", title: candidate.title, weekKey, ...links(candidate),
      } }, `已放入 ${destinationLabel(weekKey)} 这一周`);
    } finally {
      adding.delete(id);
    }
  };
  const saveQuarter = async (snap: StageSnapshot, form: HTMLFormElement) => {
    const area = quarterArea(snap, areaId);
    if (!area || area.id !== form.dataset.quarterForm || savingQuarter) return;
    const patch = edits.get(area.id) ?? { domain: area.domain, focusRole: area.focusRole };
    const field = (name: string) => form.querySelector<Field>(`[name="${name}"]`)!;
    const fields = ["quarterGoal", "antiGoal", "weeklyMinimum"].map(field);
    const revisions = fields.map(drafts.remember);
    const [quarterGoal, antiGoal, weeklyMinimum] = fields.map((f) => f.value.trim() || null);
    savingQuarter = true;
    try {
      const saved = await host.action({
        type: "update-area-meta", areaId: area.id, ...patch,
        quarterGoal: quarterGoal ?? null, antiGoal: antiGoal ?? null, weeklyMinimum: weeklyMinimum ?? null,
        ...(patch.focusRole === "main" ? { demoteCurrentMainTo: "side" as const } : {}),
      }, `已记下「${area.name}」这一季的安排`);
      if (saved) {
        for (const revision of revisions) drafts.finish(revision, true);
        if (edits.get(area.id) === patch) edits.delete(area.id);
        host.redraw();
      }
    } finally {
      savingQuarter = false;
    }
  };

  return {
    render(mode: PaperCadence, snap: StageSnapshot) {
      const body = () => {
        switch (mode) {
          case "morning": {
            const { choices, choice } = selected(snap);
            return morningView(snap, choice, {
              alternatives: choices.length > 1,
              journal: Boolean(port.onOpenJournal), opensOriginal: Boolean(port.onOpenTargetInLogseq),
              timerOpensSource: Boolean(port.onFocusStarted),
            });
          }
          case "shutdown": return shutdownView(snap);
          case "weekend": return weekendView(snap);
          case "quarter": {
            const area = quarterArea(snap, areaId);
            return quarterView(snap, areaId, area && edits.get(area.id));
          }
        }
      };
      return `<section class="tcs-moment" data-attention-view="${mode}">${body()}</section>`;
    },
    change(target: HTMLElement) {
      if (!target.matches("[data-quarter-select]")) return;
      areaId = (target as HTMLSelectElement).value;
      host.redraw();
    },
    submit(form: HTMLFormElement, snap: StageSnapshot): boolean {
      if (form.hasAttribute("data-quarter-form")) {
        void saveQuarter(snap, form);
        return true;
      }
      if (!form.matches("[data-shutdown-form],[data-weekend-form]")) return false;
      const field = form.querySelector<Field>('[name="title"]')!;
      const title = field.value.trim();
      if (!title) {
        host.explain("先写下一句，或者就停在这里。");
        field.focus();
        return true;
      }
      const draft = drafts.remember(field);
      const date = form.dataset.shutdownForm;
      const weekKey = form.dataset.weekendForm;
      if (date) {
        void host.action({ type: "time", action: { type: "place-day-item", date, title, slotId: "morning" } },
          `已留到 ${destinationLabel(date, "morning")}`, draft);
      } else if (weekKey) {
        void host.action({ type: "time", action: { type: "add-week-move", title, weekKey } },
          `已放入 ${destinationLabel(weekKey)} 这一周`, draft);
      }
      return true;
    },
    click(target: HTMLElement, snap: StageSnapshot): boolean {
      const button = target.closest<HTMLButtonElement>("button");
      if (!button) return false;
      if (button.matches("[data-journal],[data-continue-work]")) {
        void open(snap, button.hasAttribute("data-journal"));
      } else if (button.matches("[data-choice-next]")) {
        const { choices, choice } = selected(snap);
        if (choice) pick = choices[(choices.indexOf(choice) + 1) % choices.length]?.id;
        host.redraw();
      } else if (button.matches("[data-start-attention]")) {
        const { choice } = selected(snap);
        if (choice) void host.start({ type: "start-focus", title: choice.title, ...links(choice),
          ...(choice.dayItemId ? { dayItemId: choice.dayItemId } : {}),
          ...(choice.weekMoveId ? { weekMoveId: choice.weekMoveId } : {}),
          ...(choice.role ? { focusRole: choice.role } : {}),
          ...(choice.target?.lastBlockUuid ? { lastBlockUuid: choice.target.lastBlockUuid } : {}),
        });
      } else if (button.dataset.weekPick) {
        void addNext(snap, button.dataset.weekPick);
      } else if (button.matches("[data-quarter-domain],[data-quarter-role]")) {
        const area = quarterArea(snap, areaId);
        if (!area) return true;
        const prior = edits.get(area.id) ?? area;
        const focusRole = button.dataset.quarterRole as StageFocusRole | undefined;
        edits.set(area.id, { focusRole: focusRole ?? prior.focusRole,
          domain: focusRole ? prior.domain : prior.domain === "life" ? "work" : "life",
        });
        host.redraw();
      } else return false;
      return true;
    },
  };
}
