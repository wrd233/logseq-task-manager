import { shortDate } from "../attention-facts.ts";
import { escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { dateKeyFromMs } from "../time-model.ts";
import type { StageAreaDomain, StageAreaNode, StageFocusRole, StageSnapshot } from "../types.ts";

export function quarterArea(snap: StageSnapshot, selected?: string) {
  return snap.areas.find(a => a.id === selected) ?? snap.areas.find(a => a.focusRole === "main") ?? snap.areas[0];
}

const labels: Record<StageFocusRole, string> = { main: "主线", side: "支线", parked: "暂放", maintenance: "维持" };
const roleNames = Object.keys(labels) as StageFocusRole[];
const domainText = (domain: StageAreaDomain) => domain === "life" ? "生活" : "工作";
export type QuarterEdits = { focusRole: StageFocusRole; domain: StageAreaDomain };

/** Prefer an actual recorded act to a timestamp. A modified project is not a completion. */
function lastFact(snap: StageSnapshot, area: StageAreaNode) {
  const today = snap.time?.today ?? dateKeyFromMs(snap.generatedAt);
  const date = (at: number) => shortDate(dateKeyFromMs(at), today);
  const focus = snap.time?.recentFocusRecords.find(r => r.areaId === area.id);
  const done = [...area.areaAdvancements, ...area.projects.flatMap(p => p.advancements)]
    .filter(a => a.state === "done" && a.updatedAt > 0 && a.updatedAt <= snap.generatedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (done && (!focus || done.updatedAt >= focus.endedAt)) return `${date(done.updatedAt)} 完成 · ${done.title}`;
  if (focus) return `${shortDate(focus.date, today)} 计时 ${focus.durationMinutes} 分钟 · ${stopText(focus.stopNote) || focus.title}`;
  const latest = area.projects.filter(p => p.updatedAt > 0 && p.updatedAt <= snap.generatedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return latest ? `${date(latest.updatedAt)} 有更新 · ${latest.title}` : "";
}

export function quarterView(snap: StageSnapshot, selected?: string, edits?: QuarterEdits, hasTextDraft = false) {
  const area = quarterArea(snap, selected);
  const main = [...snap.areas, ...snap.dormantAreas].find(a => a.focusRole === "main");
  const otherMain = main && main.id !== area?.id ? main : null;
  if (!area) return `<div class="tcs-intro"><h1>本季还没定主线</h1></div>
    <button type="button" class="tcs-paper-lead" data-tcs-tab="season">${snap.dormantAreas.length ? "查看暂放的领域" : "查看项目"}</button>`;
  const draft = edits ?? area;
  const name = esc(area.name);
  const id = esc(area.id);
  const rest = snap.areas.filter(a => a.id !== area.id && a.weeklyMinimum);
  const fact = lastFact(snap, area);
  const impact = draft.focusRole === "main" && otherMain
    ? `「${esc(otherMain.name)}」将改为支线，已排的事不动。`
    : draft.focusRole === "parked"
      ? `暂放「${name}」及其 ${area.scopeSize ?? area.projects.length} 个项目${area.focusRole === "main" ? "，本季将没有主线" : ""}。已排的事不动。`
      : draft.focusRole !== "main" && area.focusRole === "main" ? "本季将没有主线，已排的事不动。" : "";
  const chooseRole = roleNames.map(role => `<button type="button" class="tcs-plain" data-quarter-role="${role}"
    aria-pressed="${role === draft.focusRole}">${labels[role]}</button>`).join("");
  const open = Boolean(edits || hasTextDraft || !(area.quarterGoal || area.antiGoal || area.weeklyMinimum));
  return `<div class="tcs-pick-area">
      <select aria-label="本季领域" data-quarter-select>${snap.areas.map(a =>
        `<option value="${esc(a.id)}"${a.id === area.id ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select>
      <button type="button" class="tcs-plain" data-tcs-tab="season">看全部领域</button>
    </div>
    <section data-quarter-current class="tcs-effective">
      <p class="tcs-eyebrow"><span class="tcs-ink">当前生效</span>${domainText(area.domain)} · ${labels[area.focusRole]}
        ${otherMain ? `<span>本季主线 · ${esc(otherMain.name)}</span>` : !main ? "<span>本季还没定主线</span>" : ""}</p>
      ${area.quarterGoal ? `<h2>${sculpt(area.quarterGoal)}</h2>` : ""}
      ${area.antiGoal ? `<p><span>明确不做</span>${sculpt(area.antiGoal)}</p>` : ""}
      ${area.weeklyMinimum ? `<p><span>${area.weeklyMinimum.startsWith("每周") ? "至少" : "每周至少"}</span>${sculpt(area.weeklyMinimum)}</p>` : ""}
      ${fact ? `<p class="tcs-prior-fact">${sculpt(fact)}</p>` : ""}
    </section>
    <details class="tcs-fold tcs-draft" data-quarter-draft${open ? " open" : ""}>
      <summary>修改草稿</summary>
      <form data-quarter-form="${id}" class="tcs-sheet">
        <div class="tcs-pick-area">
          <div role="group" aria-label="${name}的本季角色">${chooseRole}</div>
          <button type="button" class="tcs-link" data-quarter-domain>${domainText(draft.domain)} · 改为${draft.domain === "life" ? "工作" : "生活"}</button>
        </div>
        <div class="tcs-quarter-columns">
          <label><span>怎样算做成了</span>
            <textarea class="tcs-ruled" rows="2" name="quarterGoal" maxlength="200" data-plan-draft="quarter:${id}:goal" data-keep-empty>${esc(area.quarterGoal ?? "")}</textarea></label>
          <label><span>明确不做</span>
            <textarea class="tcs-ruled" rows="2" name="antiGoal" maxlength="200" data-plan-draft="quarter:${id}:no" data-keep-empty>${esc(area.antiGoal ?? "")}</textarea></label>
        </div>
        <div class="tcs-maintain"><label>每周保留
          <input type="text" class="tcs-line-input" name="weeklyMinimum" data-plan-draft="quarter:${id}:minimum" data-keep-empty
            maxlength="160" value="${esc(area.weeklyMinimum ?? "")}"></label></div>
        <p class="tcs-quarter-impact" aria-live="polite">${impact}</p>
        <div class="tcs-next">
          <button type="submit" class="tcs-btn tcs-btn-primary">${draft.focusRole === "main" && otherMain
            ? "确认换主线" : draft.focusRole === "parked" ? "确认暂放整个领域" : "确认生效"}</button>
          <button type="button" class="tcs-plain" data-close-paper>收起草稿</button>
          <button type="button" class="tcs-plain" data-quarter-discard>放弃修改</button>
        </div>
      </form>
    </details>
    ${rest.length ? `<details class="tcs-fold tcs-floor"><summary>其他领域的每周安排 · ${rest.length}</summary>
      ${rest.map(a => `<p><span>${esc(a.name)}</span>${sculpt(a.weeklyMinimum ?? "")}</p>`).join("")}</details>` : ""}`;
}
