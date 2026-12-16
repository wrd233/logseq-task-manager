import { shortDate } from "../attention-facts.ts";
import { closureGroup, closurePane, closureRow } from "../closure-pane.ts";
import { escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { formatRecencyLabel } from "../pulse.ts";
import { dateKeyFromMs, durationLabel } from "../time-model.ts";
import type { StageAreaDomain, StageAreaNode, StageDormantArea, StageFocusRole, StageSnapshot } from "../types.ts";
import { weekDays } from "./horizon-week.ts";

const labels: Record<StageFocusRole, string> = { main: "主线", side: "支线", maintenance: "维护", parked: "搁置" };
const roleNames = Object.keys(labels) as StageFocusRole[];
const domainText = (domain: StageAreaDomain) => domain === "life" ? "生活" : "工作";
export type QuarterEdits = { focusRole: StageFocusRole; domain: StageAreaDomain };
type Area = StageAreaNode | StageDormantArea;
const parked = (a: Area) => a.parked || a.focusRole === "parked";
const unknownGoals = (a: Area) => "projectCount" in a && !a.hasQuarterDetails;
const rank = (a: Area) => parked(a) ? 4 : a.focusRole === "main" ? 0 : a.focusRole === "side" ? 1 : a.domain === "work" ? 2 : 3;
const role = (a: Area) => parked(a) ? "已搁置"
  : a.focusRole === "maintenance" ? domainText(a.domain) + "维护" : labels[a.focusRole];

function allAreas(snap: StageSnapshot) {
  return [...snap.areas, ...snap.dormantAreas].sort((a, b) => rank(a) - rank(b));
}

/** A dormant area is still a real choice. Its project count must not be
 * replaced with the length of a list that a compact snapshot omits. */
export function quarterArea(snap: StageSnapshot, selected?: string) {
  const areas = allAreas(snap);
  const current = areas.find(a => a.id === selected) ?? areas[0];
  if (!current || "projects" in current) return current;
  return { ...current, scopeSize: current.projectCount, projects: [], areaAdvancements: [] };
}

function overviewLine(snap: StageSnapshot, area: Area) {
  const minutes = snap.time?.weeklyAreaFocusMinutes[area.id];
  const activity = minutes ? "本周计时 " + durationLabel(minutes) : formatRecencyLabel(area.recencyDays);
  if (unknownGoals(area)) return activity + " · 底线未读取";
  return area.weeklyMinimum ? activity + " · 底线：" + area.weeklyMinimum : activity;
}

/** A completed action or a real timer says more than the date of a file change. */
function lastFact(snap: StageSnapshot, area: Area) {
  const today = snap.time?.today ?? dateKeyFromMs(snap.generatedAt);
  const date = (at: number) => shortDate(dateKeyFromMs(at), today);
  const focus = snap.time?.recentFocusRecords.find(r => r.areaId === area.id && r.endedAt <= snap.generatedAt);
  const steps = "projects" in area ? [...area.areaAdvancements, ...area.projects.flatMap(p => p.advancements)] : [];
  const plans = snap.time ? [...snap.time.weekMoves, ...weekDays(snap.time)] : [];
  const done = [...steps, ...plans].filter(a => a.areaId === area.id && a.state === "done" &&
    a.updatedAt > 0 && a.updatedAt <= snap.generatedAt).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  if (done && (!focus || done.updatedAt >= focus.endedAt)) return `${date(done.updatedAt)} 完成 · ${done.title}`;
  if (focus) return `${shortDate(focus.date, today)} 计时 ${durationLabel(focus.durationMinutes)} · ${stopText(focus.stopNote) || focus.title}`;
  if ("projectCount" in area) {
    const latest = area.lastProjectUpdate;
    return latest ? `${date(latest.at)} 有更新 · ${latest.title}` : "";
  }
  const latest = area.projects.filter(p => p.updatedAt > 0 && p.updatedAt <= snap.generatedAt)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return latest ? `${date(latest.updatedAt)} 有更新 · ${latest.title}` : "";
}

export function quarterView(snap: StageSnapshot, selected?: string, edits?: QuarterEdits, hasTextDraft = false) {
  if (snap.connection?.status === "offline" && !snap.connection.lastSyncedAt) {
    return "<p>伴随服务未连接，尚未读取本季安排。</p>";
  }
  const areas = allAreas(snap);
  const area = quarterArea(snap, selected);
  const main = areas.find(a => a.focusRole === "main");
  const otherMain = main && main.id !== area?.id ? main : null;
  if (!area) return closurePane('<p class="tcs-eyebrow">还没有领域</p>',
    '<button type="button" class="tcs-paper-lead" data-tcs-tab="season">查看项目</button>', "本季目标");

  const count = areas.filter(a => parked(a)).length;
  const overview = closureGroup(`本季 · ${areas.length} 个领域`,
    areas.map(a => closureRow(a.id, a.name, a.id === area.id, role(a), overviewLine(snap, a))),
    count ? `${count} 个已搁置` : main ? "已定主线" : "未定主线");
  const draft = edits ?? area;
  const name = esc(area.name);
  const id = esc(area.id);
  const fact = lastFact(snap, area);
  const impact = draft.focusRole === "main" && otherMain
    ? `「${esc(otherMain.name)}」将改为支线，已排的事不动。`
    : draft.focusRole === "parked" && !parked(area)
      ? `暂放「${name}」及其 ${area.scopeSize ?? area.projects.length} 个项目${area.focusRole === "main" ? "，本季将没有主线" : ""}。已排的事不动。`
      : draft.focusRole !== "main" && area.focusRole === "main" ? "本季将没有主线，已排的事不动。"
        : parked(area) && draft.focusRole !== "parked" ? `「${name}」将重新列入本季，已排的事不动。` : "";
  const chooseRole = roleNames.map(r => `<button type="button" class="tcs-plain" data-quarter-role="${r}"
    aria-pressed="${r === draft.focusRole}">${labels[r]}</button>`).join("");
  const open = Boolean(edits || hasTextDraft || !(area.quarterGoal || area.antiGoal || area.weeklyMinimum));
  const current = `<div class="tcs-intro">
      <h1>${name}</h1>
      <button type="button" class="tcs-plain" data-tcs-tab="season">看领域关系</button>
    </div>
    <section data-quarter-current class="tcs-effective">
      <p class="tcs-eyebrow"><span class="tcs-ink">当前生效</span>${domainText(area.domain)} · ${labels[area.focusRole]}
        ${otherMain ? `<span>本季主线 · ${esc(otherMain.name)}</span>` : !main ? "<span>本季还没定主线</span>" : ""}</p>
      ${area.quarterGoal ? `<h2>${sculpt(area.quarterGoal)}</h2>` : ""}
      ${area.antiGoal ? `<p><span>明确不做</span>${sculpt(area.antiGoal)}</p>` : ""}
      ${area.weeklyMinimum ? `<p><span>维护底线</span>${sculpt(area.weeklyMinimum)}</p>` : ""}
      ${area.parkedReason ? `<p><span>搁置缘由</span>${sculpt(area.parkedReason)}</p>` : ""}
      ${fact ? `<p class="tcs-prior-fact">${sculpt(fact)}</p>` : ""}
    </section>`;
  if (unknownGoals(area)) return closurePane(overview, current + '<p class="tcs-prior-fact">未读到这个领域的目标与底线，暂不修改。</p>', "本季目标");
  const editor = `<details class="tcs-fold tcs-draft" data-quarter-draft${open ? " open" : ""}>
      <summary>修改草稿${edits || hasTextDraft ? " · 未生效" : ""}</summary>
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
        <div class="tcs-maintain"><label>至少保留
          <input type="text" class="tcs-line-input" name="weeklyMinimum" data-plan-draft="quarter:${id}:minimum" data-keep-empty
            maxlength="160" value="${esc(area.weeklyMinimum ?? "")}"></label></div>
        <p class="tcs-quarter-impact" aria-live="polite">${impact}</p>
        <div class="tcs-next">
          <button type="submit" class="tcs-btn tcs-btn-primary">${draft.focusRole === "main" && otherMain
            ? "确认换主线" : draft.focusRole === "parked" && !parked(area) ? "确认暂放整个领域" : "确认生效"}</button>
          <button type="button" class="tcs-plain" data-close-paper>收起草稿</button>
          <button type="button" class="tcs-plain" data-quarter-discard>放弃修改</button>
        </div>
      </form>
    </details>`;
  return closurePane(overview, current + editor, "本季目标");
}
