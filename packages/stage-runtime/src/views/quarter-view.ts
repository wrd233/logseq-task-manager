import { escapeText as esc, sculpt } from "../keyword-sculpt.ts";
import type { StageAreaDomain, StageFocusRole, StageSnapshot } from "../types.ts";

export function quarterArea(snap: StageSnapshot, selected?: string) {
  return snap.areas.find((a) => a.id === selected) ?? snap.areas.find((a) => a.focusRole === "main") ?? snap.areas[0];
}

const labels: Record<StageFocusRole, string> = { main: "主线", side: "支线", parked: "暂放", maintenance: "维持" };
const roleNames = Object.keys(labels) as StageFocusRole[];
const domainText = (domain: StageAreaDomain) => domain === "life" ? "生活" : "工作";
export type QuarterEdits = { focusRole: StageFocusRole; domain: StageAreaDomain };

export function quarterView(snap: StageSnapshot, selected?: string, edits?: QuarterEdits) {
  const area = quarterArea(snap, selected);
  const main = [...snap.areas, ...snap.dormantAreas].find((a) => a.focusRole === "main");
  const otherMain = main && main.id !== area?.id ? main : null;
  const head = `<div class="tcs-intro"><h1>这一季，守住什么？</h1></div>`;
  if (!area) return head + `<p>${snap.dormantAreas.length ? "暂放的领域可以随时拿回来。" : "先把一组常做的事放在同一个领域。"}</p>
    <div class="tcs-next"><button type="button" class="tcs-btn tcs-btn-primary" data-tcs-tab="season">整理领域</button></div>`;
  const current = edits ?? area;
  const id = esc(area.id);
  const rest = snap.areas.filter((a) => a.id !== area.id && a.weeklyMinimum);
  const impact = current.focusRole === "main" && otherMain
    ? `确认后，「${esc(otherMain.name)}」从主线改为支线，原来的安排不动。`
    : current.focusRole !== "main" && area.focusRole === "main"
      ? "确认后，本季暂时没有主线。原来的安排不动。"
      : current.focusRole === "parked" ? "确认后，从日常安排的候选里收起，仍可在领域里找回。"
        : otherMain ? `本季主线仍是「${esc(otherMain.name)}」。` : "";
  const chooseRole = roleNames.map((role) => `<button type="button" class="tcs-plain" data-quarter-role="${role}"
    aria-pressed="${role === current.focusRole}">${labels[role]}</button>`).join("");
  return head + `<form data-quarter-form="${id}" class="tcs-sheet">
    <div class="tcs-pick-area">
      <select aria-label="本季领域" data-quarter-select>${snap.areas.map((a) =>
        `<option value="${esc(a.id)}"${a.id === area.id ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select>
      <div role="group" aria-label="这季怎么放">${chooseRole}</div>
    </div>
    <div class="tcs-quarter-columns">
      <label><span>${current.focusRole === "main" ? "主线 · " : ""}怎样算做成了</span>
        <textarea class="tcs-ruled" rows="3" name="quarterGoal" maxlength="200" data-plan-draft="quarter:${id}:goal"
          placeholder="留下一个能亲眼看见的结果">${esc(area.quarterGoal ?? "")}</textarea></label>
      <label><span>明确不做</span>
        <textarea class="tcs-ruled" rows="3" name="antiGoal" maxlength="200" data-plan-draft="quarter:${id}:no"
          placeholder="哪件事先不接？">${esc(area.antiGoal ?? "")}</textarea></label>
    </div>
    <div class="tcs-maintain">
      <button type="button" class="tcs-link" data-quarter-domain title="当前归在${domainText(current.domain)}，点击改为${current.domain === "life" ? "工作" : "生活"}">${domainText(current.domain)} · 改为${current.domain === "life" ? "工作" : "生活"}</button>
      <label>每周至少<input type="text" class="tcs-line-input" name="weeklyMinimum" data-plan-draft="quarter:${id}:minimum"
        placeholder="保留一件小事" maxlength="160" value="${esc(area.weeklyMinimum ?? "")}"></label>
    </div>
    <p class="tcs-quarter-impact" aria-live="polite">${impact}</p>
    <div class="tcs-next">
      <button type="submit" class="tcs-btn tcs-btn-primary">${current.focusRole === "main" && otherMain
        ? "确认换主线" : current.focusRole === "parked" ? "确认暂放" : "定下这一季"}</button>
      <button type="button" class="tcs-plain" data-close-paper>先不改</button>
    </div>
  </form>
  ${rest.length ? `<div class="tcs-floor">${rest.map((a) => `<p><span>${domainText(a.domain)} · ${esc(a.name)}</span>${sculpt(a.weeklyMinimum ?? "")}</p>`).join("")}</div>` : ""}
  <div class="tcs-aside"><span>归在${domainText(area.domain)} · ${esc(area.name)}的原有分类</span>
    <button type="button" class="tcs-plain" data-tcs-tab="season">看全部领域</button></div>`;
}
