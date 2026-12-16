import { escapeText as esc } from "./keyword-sculpt.ts";
import { focusRoleLabel } from "./pulse.ts";
import type { RestartDeck } from "./restart-deck.ts";
import { dateKeyFromMs } from "./time-model.ts";
import type { StageFocusRole, StageSnapshot, StageUserAction, StageWorkTarget } from "./types.ts";
import { resolveWork, workDestination, workDestinationLabel } from "./work-target.ts";

type AreaAction = Extract<StageUserAction, { type: "update-area-meta" }>;
type Scope = {
  kind: "scope"; areaId: string; role: StageFocusRole; waking: boolean;
  expected: NonNullable<AreaAction["expectedArea"]>; otherMain?: string;
};
type Receipt = {
  kind: "receipt"; message: string; domain: "week" | "area"; fingerprint: string;
};
type Sheet = Scope | Receipt | RestartDeck;

export const RETURN_SHEET_CSS = `
.tcs-restart-overlay { z-index: 60; padding: min(4vw, 30px); }
.tcs-root .tcs-restart-card {
  max-height: 100%; min-height: 0; width: min(34rem,100%); gap: 17px;
  justify-content: flex-start; overflow: hidden; padding: 8px; overflow-wrap: anywhere;
}
.tcs-restart-card .tcs-restart-main { overflow-y: auto; overscroll-behavior: contain; padding-right: 5px; gap: 14px; }
.tcs-restart-card .tcs-restart-main > * { flex: none; }
.tcs-restart-card .tcs-restart-heading { font-size: 19px; }
.tcs-restart-card .tcs-restart-line-meta { color: var(--tcs-muted); font-size: 12px; }
.tcs-restart-card .tcs-restart-foot { flex: none; }
.tcs-restart-card :is(button,summary) { min-height: 34px; }
.tcs-restart-card :is(button,summary):focus-visible { outline: 2px solid var(--tcs-primary); outline-offset: -2px; }
.tcs-restart-card summary { cursor: pointer; padding: 6px 0; color: var(--tcs-muted); }
.tcs-restart-card .tcs-return-link {
  display: flex; width: 100%; align-items: baseline; gap: 12px; justify-content: space-between;
  padding: 8px 2px; color: var(--tcs-fg); cursor: pointer; text-align: left; white-space: normal;
  border: none; border-bottom: 1px solid var(--tcs-hair); background: transparent; line-height: 1.55;
}
.tcs-restart-card .tcs-return-link:hover { color: var(--tcs-primary); }
.tcs-return-link small { flex: none; color: var(--tcs-muted); }
.tcs-restart-card .tcs-return-promise { line-height: 1.6; font-size: 15px; white-space: pre-wrap; user-select: text; }
.tcs-restart-card .tcs-return-promise b { font-weight: 550; margin-right: 8px; color: var(--tcs-primary); }
.tcs-return-placement { border-top: 1px solid var(--tcs-hair); padding-top: 8px; }
.tcs-return-placement p { margin: 4px 0 9px; }
.tcs-restart-card [role=alert] { color: var(--tcs-warning); }
.tcs-restart-card [role=alert]:empty { display: none; }
.tcs-restart-card [aria-busy=true] { opacity: .75; }
`;

function original(snap: StageSnapshot, deck: RestartDeck): StageWorkTarget | undefined {
  if (!deck.workRef || !deck.projectWorkKey) return;
  return resolveWork(snap, {
    title: deck.suggestedActionTitle,
    projectWorkKey: deck.projectWorkKey,
    workRef: deck.workRef,
    ...(deck.lastBlockUuid ? { lastBlockUuid: deck.lastBlockUuid } : {}),
  });
}

export function areaScope(snap: StageSnapshot, id: string, desired?: StageFocusRole): Scope | null {
  const active = snap.areas.find((a) => a.id === id);
  const dormant = snap.dormantAreas.find((a) => a.id === id);
  const area = active ?? dormant;
  if (!area || (!dormant && (!desired || desired === area.focusRole))) return null;
  const main = snap.areas.find((a) => a.focusRole === "main");
  const role = desired ?? dormant?.roleBeforeParking ??
    (area.focusRole !== "parked" ? area.focusRole : area.domain === "life" ? "maintenance" : "side");
  return {
    kind: "scope", areaId: area.id, waking: Boolean(dormant), role,
    expected: {
      name: area.name, role: area.focusRole, mainId: main?.id ?? null,
      count: active?.scopeSize ?? active?.projects.length ?? dormant?.projectCount ?? 0,
    },
    ...(role === "main" && main && main.id !== id ? { otherMain: main.name } : {}),
  };
}

function frame(kind: string, heading: string, body: string, actions: string, cancel: string): string {
  return `<section class="tcs-restart-card tcs-anim-in" role="dialog" aria-modal="true" tabindex="-1"
      aria-label="${esc(heading)}" data-restart-kind="${kind}">
    <header class="tcs-restart-heading">${esc(heading)}</header>
    ${body ? `<div class="tcs-restart-main">${body}</div>` : ""}
    <div role="alert" data-return-alert></div>
    <footer class="tcs-restart-foot">
      <button type="button" class="tcs-btn tcs-btn-ghost" data-restart-skip>${cancel}</button>
      <div class="tcs-restart-actions">${actions}</div>
    </footer>
  </section>`;
}

function renderScope(s: Scope) {
  const { name, count, role } = s.expected;
  const verb = s.waking ? "唤醒" : s.role === "parked" ? "搁置" : s.role === "maintenance" ? "转入维护" : "调整";
  const label = focusRoleLabel(s.role);
  const conflict = s.otherMain ? `「${esc(s.otherMain)}」将改为支线。` : "";
  const scope = `${count} 个项目${role === "main" ? "，含当前主线" : ""}。`;
  const consequence = s.role === "parked" ? "整个领域将从主画面收起，原文不变。" :
    `${s.waking ? "唤醒" : "调整"}后为${esc(label)}。${conflict}`;
  const actions = `${s.waking && conflict
    ? `<button type="button" class="tcs-btn" data-scope-confirm="side">仅恢复为支线</button>` : ""}
    <button type="button" class="tcs-btn tcs-btn-primary" data-scope-confirm="${s.role}">${
      s.waking ? `恢复为${esc(label)}` : s.role === "parked" ? "确认搁置" : `改为${esc(label)}`
    }</button>`;
  return frame("area", `${verb}「${name}」`, `<div>${scope}${consequence}</div>`, actions, "取消");
}

function changed(snap: StageSnapshot, deck: RestartDeck, canJump: boolean) {
  const rows = deck.changes ?? [];
  if (!rows.length) return "";
  return `<details data-restart-details><summary>${rows.length} 条${deck.kind === "work-resume" ? "相关随记" : "其他更新"}</summary>
    ${rows.map((row) => {
      const date = dateKeyFromMs(row.updatedAt);
      if (row.kind === "note") {
        return `<p class="tcs-return-promise"><small class="tcs-restart-line-meta">${date} · 随记</small>${esc(row.title)}</p>`;
      }
      const target = resolveWork(snap, { title: row.title, projectWorkKey: row.id });
      const label = workDestinationLabel(target);
      if (!canJump || workDestination(target) === "missing") return `<p>${esc(row.title)} · ${date}</p>`;
      return `<button class="tcs-return-link" type="button" data-restart-change="${esc(row.id)}">
        <span>${esc(row.title)}</span><small>${date.slice(5)} · ${label}</small></button>`;
    }).join("")}
  </details>`;
}

function renderDeck(snap: StageSnapshot, deck: RestartDeck, canJump: boolean) {
  const target = original(snap, deck);
  const work = deck.kind === "work-resume";
  const promises = (deck.promises ?? []).map((p) => {
    const words = [p.date ? `约定 ${esc(p.date)}` : "日期待核对", p.recorded ? `${esc(p.recorded)} 记录` : ""].filter(Boolean);
    return `<div class="tcs-return-promise" data-restart-promise="${esc(p.id)}"><span class="tcs-restart-line-meta">${words.join(" · ")}</span>${esc(p.text)}</div>`;
  }).join("");
  const lines = (deck.slides[0]?.emphasis ?? []).map((line) =>
    `<div class="tcs-restart-line${line.source === "user" ? " is-user" : ""}" data-restart-source="${line.source}">
      ${line.meta ? `<span class="tcs-restart-line-meta">${esc(line.meta)}</span>` : ""}
      ${line.fragments.map((f) => f.tone ? `<strong class="tcs-kw-${f.tone}">${esc(f.text)}</strong>` : esc(f.text)).join("")}
    </div>`).join("");
  const carry = deck.carryover;
  const moving = carry ? `<div class="tcs-return-placement">
    <details><summary>${esc(carry.label)}</summary>
      ${(snap.time?.carryoverItems ?? []).filter((i) => carry.expectedCarryoverIds.includes(i.id))
        .map((i) => `<p>${esc(i.date)} · ${esc(i.title)}</p>`).join("")}
    </details>
    <button type="button" class="tcs-btn tcs-btn-sm" data-restart-settle-carryover>放回本周</button></div>` : "";
  const hasPlace = workDestination(target) !== "missing";
  const action = hasPlace && canJump
    ? `<button type="button" class="tcs-btn tcs-btn-primary" data-restart-open-source>${workDestinationLabel(target)}</button>`
    : deck.suggestedActionTitle ? `<span>${hasPlace ? "请在 Logseq 打开" : "没留位置"}</span>
        <button type="button" class="tcs-btn" data-restart-find>看项目</button>` : "";
  const title = work ? deck.title : promises ? "别错过这几件" : "这几天的变化";
  return frame(deck.kind, title, promises + lines + moving + changed(snap, deck, canJump), action,
    work ? "这次先不做" : "稍后看");
}

/** Preserve the visible facts across polling. Any unrelated change invalidates the one-step undo. */
function fingerprint(snapshot: StageSnapshot, domain: Receipt["domain"]) {
  return domain === "week"
    ? JSON.stringify([snapshot.time?.weekKey, snapshot.time?.weekMoves, snapshot.time?.carryoverItems,
        snapshot.time?.todaySlots.map((s) => s.items), snapshot.time?.tomorrowSlots.map((s) => s.items),
        snapshot.time?.activeFocus?.id, snapshot.time?.canUndo])
    : JSON.stringify([snapshot.areas, snapshot.dormantAreas, snapshot.canUndo]);
}

type Context = {
  element: HTMLElement;
  current(): StageSnapshot | null;
  composing(): boolean;
  save(action: StageUserAction): Promise<boolean>;
  open?: (target: StageWorkTarget) => void | Promise<void>;
  find(): void;
  notice(text: string): void;
};

/** Deliberate user actions only. No keyboard shortcut that turns a page or silently starts work. */
export function createReturnSheet(ctx: Context) {
  const el = ctx.element;
  let active: Sheet | undefined;
  let origin: HTMLElement | null = null;
  let busy = false;
  const show = (next: Sheet) => {
    const snap = ctx.current();
    if (!snap || ctx.composing()) return;
    if (!active) origin = el.ownerDocument.activeElement as HTMLElement | null;
    active = next;
    el.style.display = "flex";
    el.innerHTML = next.kind === "scope" ? renderScope(next) :
      next.kind === "receipt" ? frame("receipt", next.message, "",
        `<button class="tcs-btn" type="button" data-scope-undo>撤销这次调整</button>`, "完成")
        : renderDeck(snap, next, Boolean(ctx.open));
    el.querySelector<HTMLElement>("[role=dialog]")?.focus({ preventScroll: true });
  };
  const close = (restore = true) => {
    if (!active || busy) return;
    active = undefined;
    el.style.display = "none";
    el.replaceChildren();
    if (restore && !ctx.composing() && origin?.isConnected) origin.focus({ preventScroll: true });
    origin = null;
  };
  const alert = (text: string) => {
    const line = el.querySelector<HTMLElement>("[data-return-alert]");
    if (line) line.textContent = text;
    return Boolean(line);
  };
  const commit = async (action: StageUserAction, domain: Receipt["domain"], message: string) => {
    if (busy) return;
    busy = true;
    el.setAttribute("aria-busy", "true");
    try {
      const accepted = await ctx.save(action);
      const snap = ctx.current();
      if (!accepted || !snap) return;
      const undo = domain === "area" ? snap.canUndo : snap.time?.canUndo;
      if (!undo || action.type === "undo" || (action.type === "time" && action.action.type === "undo-time")) {
        busy = false;
        close();
        ctx.notice(message);
      } else show({ kind: "receipt", domain, message, fingerprint: fingerprint(snap, domain) });
    } finally {
      busy = false;
      el.removeAttribute("aria-busy");
    }
  };
  const click = (node: HTMLElement) => {
    const snap = ctx.current();
    const sheet = active;
    if (!snap || !sheet) return false;
    if (busy || ctx.composing()) return true;
    if (node === el || node.closest("[data-restart-skip]")) { close(); return true; }
    if (sheet.kind === "receipt") {
      if (node.closest("[data-scope-undo]")) {
        if (sheet.fingerprint !== fingerprint(snap, sheet.domain)) alert("安排已有变化，不能撤销其他改动。");
        else void commit(sheet.domain === "area" ? { type: "undo" } :
          { type: "time", action: { type: "undo-time" } }, sheet.domain, "已撤销这次调整");
      }
      return true;
    }
    if (sheet.kind === "scope") {
      const role = node.closest<HTMLElement>("[data-scope-confirm]")?.dataset.scopeConfirm;
      if (!role || (role !== sheet.role && !(sheet.waking && sheet.otherMain && role === "side"))) return true;
      void commit({ type: "update-area-meta", areaId: sheet.areaId, focusRole: role,
        expectedArea: sheet.expected }, "area", `「${sheet.expected.name}」已${role === "parked" ? "搁置" : "设为" + focusRoleLabel(role)}`);
      return true;
    }
    if (node.closest("[data-restart-find]")) { close(false); ctx.find(); return true; }
    const key = node.closest<HTMLElement>("[data-restart-change]")?.dataset.restartChange;
    if (key || node.closest("[data-restart-open-source]")) {
      const change = key ? sheet.changes?.find((c) => c.id === key && c.kind === "project") : undefined;
      const target = key ? (change ? resolveWork(snap, { title: change.title, projectWorkKey: key }) : undefined) : original(snap, sheet);
      if (!target || workDestination(target) === "missing" || !ctx.open) { alert("没找到原处，未打开其他项目。"); return true; }
      close(false);
      void Promise.resolve(ctx.open(target)).catch(() => ctx.notice("没找到原处，未打开其他项目。"));
    } else if (node.closest("[data-restart-settle-carryover]") && sheet.kind === "workbench-gap" && sheet.carryover) {
      const { expectedCarryoverIds, expectedWeekOpenCount, expectedToday, expectedWeekKey } = sheet.carryover;
      void commit({ type: "time", action: { type: "ack-workbench-restart", settleCarryoverToWeek: true,
        expectedCarryoverIds, expectedWeekOpenCount, expectedToday, expectedWeekKey } },
        "week", `已将 ${expectedCarryoverIds.length} 件放回本周`);
    }
    return true;
  };
  const key = (event: KeyboardEvent) => {
    if (!active || event.isComposing || ctx.composing()) return;
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key !== "Tab") return;
    const stops = Array.from(el.querySelectorAll<HTMLElement>("button:not(:disabled),summary"))
      .filter((node) => node.tagName === "SUMMARY" || !node.closest("details:not([open])"));
    const index = stops.indexOf(el.ownerDocument.activeElement as HTMLElement);
    if (index < 0 || (event.shiftKey ? index === 0 : index === stops.length - 1)) {
      event.preventDefault();
      (event.shiftKey ? stops.at(-1) : stops[0])?.focus();
    }
  };
  return { show, close, click, key, alert, get active() { return Boolean(active); } };
}
