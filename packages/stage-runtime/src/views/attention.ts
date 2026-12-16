import { datedDestination, type Choice } from "../attention-facts.ts";
import type { PaperCadence } from "../cadence-dock.ts";
import type { createFieldDrafts, DraftRevision } from "../field-drafts.ts";
import type { StageViewPort } from "../renderer.ts";
import { offsetDate } from "../time-model.ts";
import type { TimeUserAction } from "../time-types.ts";
import type { StageFocusRole, StageSnapshot, StageUserAction } from "../types.ts";
import { morningSelection, morningView } from "./morning-view.ts";
import { quarterArea, quarterView, type QuarterEdits } from "./quarter-view.ts";
import { displacedTo, morningPreview, morningRows, shutdownView } from "./shutdown-view.ts";
import { canTakeBack, weekendCandidates, weekendView } from "./weekend-view.ts";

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
  const picks = new Map<PaperCadence, { id: string; scope: string }>();
  const scope = (mode: PaperCadence, snap: StageSnapshot) => JSON.stringify([snap.reflection?.graphId,
    mode === "quarter" ? "quarter" : mode === "weekend" ? snap.time?.weekKey : snap.time?.today]);
  const selectedId = (mode: PaperCadence, snap: StageSnapshot) => {
    const pick = picks.get(mode);
    return pick?.scope === scope(mode, snap) ? pick.id : undefined;
  };
  const quarterKey = (id: string) => "quarter:" + id + ":role";
  const quarterEdits = (id: string): QuarterEdits | undefined => {
    const saved = drafts.get(quarterKey(id));
    if (!saved) return;
    const [focusRole, domain] = saved.split(":");
    if ((focusRole === "main" || focusRole === "side" || focusRole === "maintenance" || focusRole === "parked") &&
        (domain === "life" || domain === "work")) return { focusRole, domain };
  };
  const redrawAt = (origin: HTMLElement, selector: string) => {
    const stage = origin.closest("[data-tcs-stage]");
    const restore = origin.ownerDocument.activeElement === origin;
    host.redraw();
    if (restore && !drafts.composing) stage?.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true });
  };
  const adding = new Set<string>();
  let savingQuarter = false;
  let opening = false;
  const open = async (snap: StageSnapshot, journal: boolean, id?: string) => {
    if (opening) return;
    opening = true;
    try {
      if (journal) {
        if (!await port.onOpenJournal?.()) host.explain("未能打开今天的日记。");
        return;
      }
      const target = id ? morningSelection(snap, id)?.target : undefined;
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
    if (adding.has(id)) return;
    if (!candidate || !snap.time || snap.connection?.status === "offline") {
      host.redraw();
      host.explain(snap.connection?.status === "offline" ? "未连接，暂时不能放入下周。" : "这件事已不在候选中，未放入下周。");
      return;
    }
    adding.add(id);
    try {
      const weekKey = offsetDate(snap.time.weekKey, 7);
      await host.action({ type: "time", action: {
        type: "add-week-move", title: candidate.title, weekKey, ...links(candidate),
        ...(candidate.sourceAdvancementId ? { sourceAdvancementId: candidate.sourceAdvancementId } : {}),
      } }, `已放入 ${datedDestination(weekKey, snap.time.today)} 这一周`);
    } finally {
      adding.delete(id);
    }
  };
  const saveQuarter = async (snap: StageSnapshot, form: HTMLFormElement) => {
    const area = quarterArea(snap, selectedId("quarter", snap));
    if (!area || area.id !== form.dataset.quarterForm || savingQuarter) return;
    const roleState = drafts.get(quarterKey(area.id));
    const patch = quarterEdits(area.id) ?? { domain: area.domain, focusRole: area.focusRole };
    const field = (name: string) => form.querySelector<Field>(`[name="${name}"]`)!;
    const fields = ["quarterGoal", "antiGoal", "weeklyMinimum"].map(field);
    const revisions = fields.map(drafts.remember);
    const [quarterGoal, antiGoal, weeklyMinimum] = fields.map((f) => f.value.trim() || null);
    savingQuarter = true;
    try {
      const saved = await host.action({
        type: "update-area-meta", areaId: area.id, ...patch,
        expectedArea: {
          name: area.name, role: area.focusRole, count: area.scopeSize ?? area.projects.length,
          mainId: [...snap.areas, ...snap.dormantAreas].find(a => a.focusRole === "main")?.id ?? null,
        },
        quarterGoal: quarterGoal ?? null, antiGoal: antiGoal ?? null, weeklyMinimum: weeklyMinimum ?? null,
        ...(patch.focusRole === "main" ? { demoteCurrentMainTo: "side" as const } : {}),
      }, `已记下「${area.name}」这一季的安排`);
      if (saved) {
        for (const revision of revisions) drafts.finish(revision, true);
        if (drafts.get(quarterKey(area.id)) === roleState) drafts.forget(quarterKey(area.id));
        host.redraw();
      }
    } finally {
      savingQuarter = false;
    }
  };

  return {
    select(mode: PaperCadence, snap: StageSnapshot, id: string | undefined) {
      if (id === undefined) picks.delete(mode);
      else picks.set(mode, { id, scope: scope(mode, snap) });
    },
    clear() { picks.clear(); },
    render(mode: PaperCadence, snap: StageSnapshot) {
      const id = selectedId(mode, snap);
      const body = () => {
        switch (mode) {
          case "morning": {
            return morningView(snap, undefined, {
              alternatives: true,
              journal: Boolean(port.onOpenJournal), opensOriginal: Boolean(port.onOpenTargetInLogseq),
              timerOpensSource: Boolean(port.onFocusStarted),
            }, id);
          }
          case "shutdown": return shutdownView(snap, id);
          case "weekend": return weekendView(snap, id);
          case "quarter": {
            const area = quarterArea(snap, selectedId("quarter", snap));
            const changed = area && ["goal", "no", "minimum"].some(k => drafts.get("quarter:" + area.id + ":" + k) !== undefined);
            return quarterView(snap, id, area && quarterEdits(area.id), changed);
          }
        }
      };
      return `<section class="tcs-moment" data-attention-view="${mode}">${body()}</section>`;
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
        host.explain("还没填写内容。");
        field.focus();
        return true;
      }
      const date = form.dataset.shutdownForm;
      const weekKey = form.dataset.weekendForm;
      const time = snap.time;
      if (!time) return true;
      if (date) {
        const placed = morningRows(time);
        const expectedMorning = morningPreview(placed);
        const first = placed[0];
        if (date !== time.tomorrowDate || form.dataset.morningPreview !== JSON.stringify(expectedMorning) ||
            (first && !displacedTo(time, first))) {
          host.explain("原定安排有变化，请核对后再排。");
          return true;
        }
        if (placed.some(item => item.title === title)) {
          host.explain("明早已有同名安排，未重复添加。");
          return true;
        }
        const when = datedDestination(date, time.today, "morning");
        void host.action({ type: "time", action: { type: "place-day-item", date, title, slotId: "morning",
          expectedMorning, ...(first ? { overflowMode: "replace", replaceItemId: first.id } : {}) } },
          `${when}，先做「${title}」`, drafts.remember(field));
      } else if (weekKey) {
        if (weekKey !== offsetDate(time.weekKey, 7)) {
          host.explain("周次已变，请核对日期。");
          return true;
        }
        if (time.nextWeekMoves?.some(m => m.state !== "dropped" && m.title === title)) {
          host.explain("下周已有同名安排，未重复添加。");
          return true;
        }
        void host.action({ type: "time", action: { type: "add-week-move", title, weekKey } },
          `已放入 ${datedDestination(weekKey, time.today)} 这一周`, drafts.remember(field));
      }
      return true;
    },
    click(target: HTMLElement, snap: StageSnapshot): boolean {
      const button = target.closest<HTMLButtonElement>("button");
      if (!button) return false;
      const current = button.closest<HTMLElement>("[data-morning-choice]")?.dataset.morningChoice;
      if (button.matches("[data-journal],[data-continue-work]")) {
        void open(snap, button.hasAttribute("data-journal"), current);
      } else if (button.matches("[data-start-attention]")) {
        const choice = current && morningSelection(snap, current);
        if (choice) void host.start({ type: "start-focus", title: choice.title, ...links(choice),
          ...(choice.dayItemId ? { dayItemId: choice.dayItemId } : {}),
          ...(choice.weekMoveId ? { weekMoveId: choice.weekMoveId } : {}),
          ...(choice.role ? { focusRole: choice.role } : {}),
          ...(choice.target?.lastBlockUuid ? { lastBlockUuid: choice.target.lastBlockUuid } : {}),
        });
      } else if (button.dataset.shutdownWeek) {
        const field = button.closest("form")?.querySelector<Field>('[name="title"]');
        const title = field?.value.trim();
        const weekKey = button.dataset.shutdownWeek;
        if (!title || !field || drafts.composing) return true;
        if (weekKey !== snap.time?.weekKey) {
          host.explain("已到新的一周，请核对日期。");
          return true;
        }
        if (snap.time.weekMoves.some(m => m.state !== "dropped" && m.title === title)) {
          host.explain("本周已有同名安排，未重复添加。");
          return true;
        }
        void host.action({ type: "time", action: { type: "add-week-move", title, weekKey } },
          `「${title}」留在本周，明早不变`, drafts.remember(field));
      } else if (button.dataset.weekRemoveNext) {
        const time = snap.time;
        const move = time?.nextWeekMoves?.find(m => m.id === button.dataset.weekRemoveNext);
        if (time && move && canTakeBack(time, move)) {
          void host.action({ type: "time", action: { type: "remove-week-move", moveId: move.id,
            expectedUnscheduled: { weekKey: move.weekKey, updatedAt: move.updatedAt, title: move.title } } },
            `「${move.title}」已移出下周`);
        }
      } else if (button.dataset.weekPick) {
        if (!snap.time?.nextWeekMoves || button.dataset.weekStart !== offsetDate(snap.time.weekKey, 7)) {
          host.explain("下周安排有变化，请重新核对。");
        } else void addNext(snap, button.dataset.weekPick);
      } else if (button.matches("[data-quarter-discard]")) {
        const id = button.closest<HTMLElement>("[data-quarter-form]")?.dataset.quarterForm;
        if (id && !savingQuarter) {
          for (const part of ["goal", "no", "minimum", "role"]) drafts.forget("quarter:" + id + ":" + part);
          redrawAt(button, "[data-quarter-draft] > summary");
        }
      } else if (button.matches("[data-quarter-domain],[data-quarter-role]")) {
        const area = quarterArea(snap, selectedId("quarter", snap));
        if (!area) return true;
        const prior = quarterEdits(area.id) ?? area;
        const focusRole = button.dataset.quarterRole as StageFocusRole | undefined;
        const domain = focusRole ? prior.domain : prior.domain === "life" ? "work" : "life";
        drafts.set(quarterKey(area.id), (focusRole ?? prior.focusRole) + ":" + domain);
        redrawAt(button, focusRole ? `[data-quarter-role="${focusRole}"]` : "[data-quarter-domain]");
      } else return false;
      return true;
    },
  };
}
