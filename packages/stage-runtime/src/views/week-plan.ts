import { workKey } from "@task-copilot/contracts";
import { datedDestination } from "../attention-facts.ts";
import { calendarIssue, compactHours, compactMinutes, dateLabel, destinationLabel } from "../time-model.ts";
import { focusRoleLabel } from "../pulse.ts";
import type { StageFocusRole, StageSnapshot } from "../types.ts";
import { captureText, escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { renderCapDots, scheduledAt } from "./plan-marks.ts";
import { workDestination, resolveWork } from "../work-target.ts";

export function renderWeekPlan(stageEl: HTMLElement, snap: StageSnapshot, animCls: string) {
  const time = snap.time;
  if (!time) {
    stageEl.innerHTML = `<div class="tcs-empty ${animCls}"><strong>暂时读不到本周的安排</strong><div style="font-size:12px;color:var(--tcs-muted)">伴随服务连上后，安排会在这里出现。</div></div>`;
    return;
  }
  const cap = time.weekCapacity;
  const areaNameById = new Map(snap.areas.map((a) => [a.id, a.name]));
  const weekGhosts = time.ghostProposals.filter((g) => g.kind === "week-add-move");
  const existingKeys = new Set(time.weekMoves.map(m => m.projectWorkKey ?? (m.workRef && workKey(m.workRef))).filter(Boolean));
  const existingTitles = new Set(time.weekMoves.filter(m => !m.workRef && !m.projectWorkKey).map(m => m.title));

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
      if (existingKeys.has(proj.workKey)) continue;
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
        <span class="tcs-paper-submeta">${issue || !cap.totalHardEventMinutes ? "" : "固定日程 " + compactHours(cap.totalHardEventMinutes)}</span>
      </div>

      <div class="tcs-week-strip">
        ${cap.dailyOverview
          .map((d) => {
            const isTomorrow = d.date === time.tomorrowDate;
            const pct = d.busyMinutes > 0 ? Math.min(100, Math.max(12, Math.round((d.busyMinutes / 240) * 100))) : 0;
            const dayNum = Number(d.date.slice(8, 10));
            const dayHead = `${d.weekdayLabel} ${dayNum}${d.isToday ? " · 今" : isTomorrow ? " · 明" : ""}`;
            const unknown = issue ?? (time.calendarDiagnostics?.throughDate && d.date > time.calendarDiagnostics.throughDate ? "未读取" : "");
            const daySub = unknown ? "未读取" : d.busyMinutes > 0 ? `${compactHours(d.busyMinutes)} 日程` : "无日程";
            return `
              <div class="tcs-week-day ${d.isToday ? "is-today" : ""} ${isTomorrow ? "is-tomorrow" : ""}" title="${esc(unknown || d.summary)}">
                <span>${esc(dayHead)}</span>
                <span class="tcs-week-day-sub">${esc(daySub)}</span>
                ${unknown ? "" : `<div class="tcs-week-bar"><div class="tcs-week-bar-fill" style="width:${pct}%"></div></div>`}
              </div>`;
          })
          .join("")}
      </div>

      ${calNotice}
      ${
        cap.overCapacity
          ? `<div class="tcs-paper-friction">
              <span>本周已排 ${cap.openMoveCount} 件，超过建议数 ${cap.openMoveCount - cap.recommendedMax} 件。</span>
            </div>`
          : ""
      }

      <div class="tcs-paper-cols">
        <div>
          <div class="tcs-slot-head" style="margin-bottom:14px;">
            <span class="tcs-slot-name">本周要做</span>
            ${issue ? `${cap.openMoveCount} 件` : renderCapDots(cap.openMoveCount, cap.recommendedMax, true)}
          </div>

          ${
            weekGhosts.length > 0
              ? weekGhosts
                  .map(
                    (g) => `
                <div class="tcs-paper-ghost">
                  <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;">
                    <strong style="font-size:13.5px;">${esc(g.title)}</strong>
                    <span style="font-size:11.5px;color:var(--tcs-primary);">${esc(g.agent)} 的建议</span>
                  </div>
                  <div style="font-size:12px;color:var(--tcs-muted);margin-top:3px;">${esc(g.reason)}</div>
                  ${g.frictionWarning ? `<div style="font-size:12px;color:var(--tcs-warning);margin-top:3px;">${esc(g.frictionWarning)}</div>` : ""}
                  <div style="display:flex;justify-content:flex-end;gap:4px;margin-top:8px;">
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-time-dismiss="${esc(g.id)}">略过</button>
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-time-accept="${esc(g.id)}">放入本周</button>
                  </div>
                </div>`,
                  )
                  .join("")
              : ""
          }

          ${
            time.weekMoves.length === 0
              ? `<div class="tcs-paper-empty">还没有安排。可以直接写下一件事。</div>`
              : time.weekMoves
                  .map((m, idx) => {
                    const areaName = m.areaId ? areaNameById.get(m.areaId) : undefined;
                    const isMain = idx === 0 && m.state === "open";
                    const today = scheduledAt(time.todaySlots, m.id, time.today);
                    const tomorrow = scheduledAt(time.tomorrowSlots, m.id, time.today);
                    const scheduled = [today, tomorrow].filter(Boolean).join("、");
                    const destination = workDestination(resolveWork(snap, m));
                    return `
                      <div class="tcs-paper-row ${isMain ? "is-main" : ""} ${m.state === "done" ? "is-done" : ""}" data-week-move-id="${esc(m.id)}">
                        <div style="min-width:0;">
                          <div class="tcs-paper-row-title">${esc(captureText(m.title))}</div>
                          <div class="tcs-paper-row-meta">
                            ${areaName ? `<span class="tcs-paper-row-area">${esc(areaName)}</span>` : ""}
                            ${destination === "missing" ? "没留位置" : destination === "block" ? "原段" : "项目页"}
                            ${m.actualMinutes ? " · 已投入 " + compactMinutes(m.actualMinutes) : ""}
                            ${scheduled ? `<span class="tcs-scheduled" data-scheduled-week="${esc(m.id)}">已排 ${esc(scheduled)}</span>` : ""}
                          </div>
                          ${m.lastStopNote ? `<div class="tcs-paper-row-stop">${sculpt(stopText(m.lastStopNote))}</div>` : ""}
                        </div>
                        <span class="tcs-hover-acts">
                          ${
                            m.state === "open" && !today
                              ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-week-to-day="${esc(m.id)}|morning" title="${destinationLabel(time.today,"morning")}">今天上午</button>
                                 <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-week-to-day="${esc(m.id)}|afternoon" title="${destinationLabel(time.today,"afternoon")}">今天下午</button>` : ""
                          }
                          ${m.state === "open" && !tomorrow ?
                                `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-week-to-tomorrow="${esc(m.id)}|morning">${datedDestination(time.tomorrowDate, time.today, "morning")}</button>`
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
            <input data-plan-draft="week:${esc(time.weekKey)}" class="tcs-line-input" type="text" name="title" placeholder="写下这周想做的事，回车确认" maxlength="200" />
            <button type="submit" class="tcs-btn tcs-btn-sm tcs-btn-accent">放入</button>
          </form>
        </div>

        <div class="tcs-paper-right">
          <div class="tcs-r-label">本季项目（${candidates.length}）</div>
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
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-candidate-to-week="${idx}">放入</button>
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
