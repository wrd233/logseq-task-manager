import { calendarIssue, compactHours, compactMinutes, dateLabel, destinationLabel } from "../time-model.ts";
import { focusRoleLabel } from "../pulse.ts";
import type { StageFocusRole, StageSnapshot } from "../types.ts";
import { escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { renderCapDots } from "./plan-marks.ts";

export function renderWeekPlan(stageEl: HTMLElement, snap: StageSnapshot, animCls: string) {
  const time = snap.time;
  if (!time) {
    stageEl.innerHTML = `<div class="tcs-empty ${animCls}"><strong>本周容器尚未就绪</strong><div style="font-size:12px;color:var(--tcs-muted)">当前运行在离线降级视图，未连接到 Companion 时间服务。</div></div>`;
    return;
  }
  const cap = time.weekCapacity;
  const areaNameById = new Map(snap.areas.map((a) => [a.id, a.name]));
  const weekGhosts = time.ghostProposals.filter((g) => g.kind === "week-add-move");
  const existingKeys = new Set(time.weekMoves.map((m) => m.projectWorkKey).filter(Boolean));
  const existingTitles = new Set(time.weekMoves.map((m) => m.title));

  // Pull candidate items from season main & side Areas
  const candidates: Array<{
    areaId: string;
    areaName: string;
    roleLabel: string;
    title: string;
    projectWorkKey?: string;
  }> = [];
  const orderedAreas = [...snap.areas].sort((a, b) => {
    const rank = (r: StageFocusRole) => (r === "main" ? 0 : r === "side" ? 1 : 2);
    return rank(a.focusRole) - rank(b.focusRole);
  });
  for (const area of orderedAreas) {
    if (area.focusRole !== "main" && area.focusRole !== "side") continue;
    for (const proj of area.projects) {
      if (existingKeys.has(proj.workKey) || existingTitles.has(proj.title)) continue;
      candidates.push({
        areaId: area.id,
        areaName: area.name,
        roleLabel: focusRoleLabel(area.focusRole),
        title: proj.title,
        projectWorkKey: proj.workKey,
      });
    }
    for (const adv of area.areaAdvancements) {
      if (adv.state === "done" || existingTitles.has(adv.title)) continue;
      candidates.push({
        areaId: area.id,
        areaName: area.name,
        roleLabel: focusRoleLabel(area.focusRole),
        title: adv.title,
      });
    }
  }

  const issue = calendarIssue(time.calendarDiagnostics);
  const calNotice = issue
    ? `<div class="tcs-cal-issue">${esc(issue)}${time.calendarDiagnostics?.guidance ? ` · ${esc(time.calendarDiagnostics.guidance)}` : ""}</div>`
    : "";

  stageEl.innerHTML = `
    <div class="tcs-paper-wrap ${animCls}" data-drop-week="true">
      <div class="tcs-paper-top">
        <div class="tcs-paper-date-group">
          <span class="tcs-paper-date">本周 · ${esc(dateLabel(cap.weekKey))} 起</span>
        </div>
        <span class="tcs-paper-submeta">${issue ? "" : esc(cap.summary)}</span>
      </div>

      <div class="tcs-week-strip">
        ${cap.dailyOverview
          .map((d) => {
            const isTomorrow = d.date === time.tomorrowDate;
            const pct = d.busyMinutes > 0 ? Math.min(100, Math.max(12, Math.round((d.busyMinutes / 240) * 100))) : 0;
            const dayNum = Number(d.date.slice(8, 10));
            const dayHead = `${d.weekdayLabel} ${dayNum}${d.isToday ? " · 今" : isTomorrow ? " · 明" : ""}`;
            const daySub = issue ? "未读取" : d.busyMinutes > 0 ? `${compactHours(d.busyMinutes)} 日程` : "无日程";
            return `
              <div class="tcs-week-day ${d.isToday ? "is-today" : ""} ${isTomorrow ? "is-tomorrow" : ""}" title="${esc(issue ?? d.summary)}">
                <span>${esc(dayHead)}</span>
                <span class="tcs-week-day-sub">${esc(daySub)}</span>
                ${issue ? "" : `<div class="tcs-week-bar"><div class="tcs-week-bar-fill" style="width:${pct}%"></div></div>`}
              </div>`;
          })
          .join("")}
      </div>

      ${calNotice}
      ${
        cap.overCapacity
          ? `<div class="tcs-paper-friction">
              <span>本周已装入 ${cap.openMoveCount} 块（建议上限 ${cap.recommendedMax} 块），可退回或收窄 1 项。</span>
            </div>`
          : ""
      }

      <div class="tcs-paper-cols">
        <div>
          <div class="tcs-slot-head" style="margin-bottom:14px;">
            <span class="tcs-slot-name">本周推进块</span>
            ${renderCapDots(cap.openMoveCount, cap.recommendedMax, true)}
          </div>

          ${
            weekGhosts.length > 0
              ? weekGhosts
                  .map(
                    (g) => `
                <div class="tcs-paper-ghost">
                  <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;">
                    <strong style="font-size:13.5px;">${esc(g.title)}</strong>
                    <span style="font-size:11.5px;color:var(--tcs-primary);">${esc(g.agent)} 虚态装盒</span>
                  </div>
                  <div style="font-size:12px;color:var(--tcs-muted);margin-top:3px;">${esc(g.reason)}</div>
                  ${g.frictionWarning ? `<div style="font-size:12px;color:var(--tcs-warning);margin-top:3px;">${esc(g.frictionWarning)}</div>` : ""}
                  <div style="display:flex;justify-content:flex-end;gap:4px;margin-top:8px;">
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-time-dismiss="${esc(g.id)}">散去</button>
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-time-accept="${esc(g.id)}">装入本周</button>
                  </div>
                </div>`,
                  )
                  .join("")
              : ""
          }

          ${
            time.weekMoves.length === 0
              ? `<div class="tcs-paper-empty">尚未装入推进块，可从右侧拉入或在下方输入。</div>`
              : time.weekMoves
                  .map((m, idx) => {
                    const areaName = m.areaId ? areaNameById.get(m.areaId) : undefined;
                    const isMain = idx === 0 && m.state === "open";
                    return `
                      <div class="tcs-paper-row ${isMain ? "is-main" : ""} ${m.state === "done" ? "is-done" : ""}" data-week-move-id="${esc(m.id)}">
                        <div style="min-width:0;">
                          <div class="tcs-paper-row-title">${esc(m.title)}</div>
                          <div class="tcs-paper-row-meta">
                            ${areaName ? `<span class="tcs-paper-row-area">${esc(areaName)}</span>` : ""}已投入 ${compactMinutes(m.actualMinutes)}
                          </div>
                          ${m.lastStopNote ? `<div class="tcs-paper-row-stop">${sculpt(stopText(m.lastStopNote))}</div>` : ""}
                        </div>
                        <span class="tcs-hover-acts">
                          ${
                            m.state === "open"
                              ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-week-to-day="${esc(m.id)}|morning" title="${destinationLabel(time.today,"morning")}">今上午</button>
                                 <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-week-to-day="${esc(m.id)}|afternoon" title="${destinationLabel(time.today,"afternoon")}">今下午</button>
                                 <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-week-to-tomorrow="${esc(m.id)}|morning">${destinationLabel(time.tomorrowDate,"morning")}</button>`
                              : ""
                          }
                          <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-week-toggle="${esc(m.id)}">${m.state === "done" ? "重开" : "完成"}</button>
                          <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-week-remove="${esc(m.id)}">移除</button>
                        </span>
                      </div>`;
                  })
                  .join("")
          }

          <form class="tcs-line-form" data-week-add-form style="margin-top:14px;">
            <input data-plan-draft="week:${esc(time.weekKey)}" class="tcs-line-input" type="text" name="title" placeholder="写一条本周推进块，回车装入..." maxlength="200" />
            <button type="submit" class="tcs-btn tcs-btn-sm tcs-btn-accent">装入</button>
          </form>
        </div>

        <div class="tcs-paper-right">
          <div class="tcs-r-label">本季主线 / 支线待选（${candidates.length}）</div>
          ${
            candidates.length === 0
              ? `<div class="tcs-paper-empty">—</div>`
              : candidates
                  .slice(0, 14)
                  .map(
                    (c, idx) => `
                <div class="tcs-paper-row">
                  <div style="min-width:0;">
                    <div class="tcs-paper-row-title" style="font-size:13.5px;">${esc(c.title)}</div>
                    <div class="tcs-paper-row-meta"><span class="tcs-paper-row-area">${esc(c.areaName)}</span>${esc(c.roleLabel)}</div>
                  </div>
                  <span class="tcs-hover-acts">
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-candidate-to-week="${idx}">装入</button>
                  </span>
                </div>`,
                  )
                  .join("")
          }
        </div>
      </div>
    </div>
  `;
  // Keep candidate list accessible for click handler
  stageEl.dataset.weekCandidates = JSON.stringify(candidates.slice(0, 14));
}
