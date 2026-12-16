import type { DraftRevision } from "../field-drafts.ts";
import { DEFAULT_SWEEP_WINDOW_TIME } from "../inbox-classifier.ts";
import { escapeText as esc, sculpt, stopText } from "../keyword-sculpt.ts";
import { promiseLine } from "../promise-line.ts";
import { resolveWork } from "../work-target.ts";
import { calendarIssue, compactHours, compactMinutes, dateLabel, destinationLabel, offsetDate, slotDisplayLabel, slotShortLabel } from "../time-model.ts";
import type { TimeSlotId } from "../time-types.ts";
import type { StageSnapshot } from "../types.ts";
import { renderCapDots } from "./plan-marks.ts";

export interface PendingFriction {
  slotId: TimeSlotId;
  date?: string;
  title: string;
  message: string;
  weekMoveId?: string | null;
  areaId?: string | null;
  projectWorkKey?: string | null;
  inboxId?: string;
  draft?: DraftRevision;
}

export function renderDayPlan(stageEl: HTMLElement, snap: StageSnapshot, animCls: string, options: {
  dayViewMode: "today" | "tomorrow";
  finishingFocusInline: boolean;
  pendingFriction: PendingFriction | null;
  recentlyPlacedIds: ReadonlySet<string>;
  canOpenOriginal: boolean;
  sweepReadyNow: boolean;
}) {
  const { dayViewMode, finishingFocusInline, pendingFriction, recentlyPlacedIds, canOpenOriginal } = options;
  const time = snap.time;
  if (!time) {
    stageEl.innerHTML = `<div class="tcs-empty ${animCls}"><strong>今日容器尚未就绪</strong><div style="font-size:12px;color:var(--tcs-muted)">当前运行在离线降级视图，未连接到 Companion 时间服务。</div></div>`;
    return;
  }

  const isTomorrow = dayViewMode === "tomorrow";
  const activeDate = isTomorrow ? time.tomorrowDate : time.today;
  const activeSlots = isTomorrow ? time.tomorrowSlots : time.todaySlots;
  const areaNameById = new Map(snap.areas.map((a) => [a.id, a.name]));

  const activeFocus = time.activeFocus;
  const focusElapsedMin = activeFocus
    ? Math.floor(
        (activeFocus.accumulatedSeconds +
          (activeFocus.status === "running" ? Math.max(0, Math.floor((Date.now() - activeFocus.resumedAt) / 1000)) : 0)) /
          60,
      )
    : 0;

  const focusHtml =
    !isTomorrow && activeFocus
      ? `
    <div class="tcs-paper-focus">
      <div style="font-size:13px;">
        <span style="font-weight:500;">${esc(slotShortLabel(activeFocus.slotId))} · ${esc(activeFocus.roleLabel)}：${esc(activeFocus.title)}</span>
        <span style="color:var(--tcs-muted);margin-left:8px;font-size:12px;">已进行 ${focusElapsedMin}m${activeFocus.status === "paused" ? "（已暂停）" : ""}</span>
      </div>
      <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
        ${
          finishingFocusInline
            ? `<form class="tcs-line-form" data-focus-finish-form style="margin-top:0;">
                <input data-plan-draft="focus:${esc(activeFocus.id)}" class="tcs-line-input" type="text" name="stopNote" placeholder="留一句停点便条，回车结束..." maxlength="240" style="min-width:200px;" />
                <button type="submit" class="tcs-btn tcs-btn-sm tcs-btn-primary">确认结束</button>
                <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-focus-finish-cancel>取消</button>
              </form>`
            : `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-focus-toggle-pause>${activeFocus.status === "paused" ? "继续" : "暂停"}</button>
               <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-focus-finish-open>结束</button>`
        }
      </div>
    </div>`
      : "";

  const carryoverHtml =
    !isTomorrow && time.carryoverItems.length > 0
      ? `
    <details class="tcs-paper-carry" data-prior-plans>
      <summary class="tcs-paper-carry-head">先前安排（${time.carryoverItems.length}）</summary>
      ${time.carryoverItems
        .map(
          (c) => `
        <div class="tcs-paper-carry-row">
          <div style="min-width:0;">
            <span style="font-size:13.5px;color:var(--tcs-fg);">${esc(c.title)}</span>
            <span style="font-size:11.5px;color:${c.carryoverCount >= 3 ? "var(--tcs-warning)" : "var(--tcs-faint)"};margin-left:8px;">
              ${c.carryoverCount >= 3 ? `连续 ${c.carryoverCount} 次遗留` : esc(c.date)}
            </span>
          </div>
          <div style="display:flex;gap:2px;flex-shrink:0;">
            <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-carryover="${esc(c.id)}|to-today">放入 ${destinationLabel(time.today, c.slotId)}</button>
            <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-carryover="${esc(c.id)}|to-week">退回本周</button>
            <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-carryover="${esc(c.id)}|drop">撤掉</button>
          </div>
        </div>`,
        )
        .join("")}
    </details>`
      : "";

  const frictionHtml = pendingFriction
    ? `
    <div class="tcs-paper-friction">
      <span>${esc(pendingFriction.message)}</span>
      <div style="display:flex;gap:4px;flex-wrap:wrap;">
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-friction-resolve="replace">替换当前</button>
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-friction-resolve="defer-tomorrow">顺延到 ${destinationLabel(offsetDate(pendingFriction.date ?? activeDate, 1), pendingFriction.slotId)}</button>
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-friction-resolve="stack">仍然叠加</button>
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-friction-resolve="cancel">取消</button>
      </div>
    </div>`
    : "";

  const dayGhosts = time.ghostProposals.filter((g) => g.kind !== "week-add-move");
  const ghostHtml =
    dayGhosts.length > 0
      ? dayGhosts
          .map(
            (g) => `
        <div class="tcs-paper-ghost">
          <div style="display:flex;justify-content:space-between;gap:8px;align-items:baseline;">
            <strong style="font-size:13.5px;">${esc(g.title)}</strong>
            <span style="font-size:11.5px;color:var(--tcs-primary);">${esc(g.agent)} 虚态排期${g.slotId ? ` · ${esc(slotDisplayLabel(g.slotId))}` : ""}</span>
          </div>
          <div style="font-size:12px;color:var(--tcs-muted);margin-top:3px;">${esc(g.reason)}</div>
          ${g.frictionWarning ? `<div style="font-size:12px;color:var(--tcs-warning);margin-top:3px;">${esc(g.frictionWarning)}</div>` : ""}
          <div style="display:flex;justify-content:flex-end;gap:4px;margin-top:8px;">
            <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-time-dismiss="${esc(g.id)}">散去</button>
            <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-time-accept="${esc(g.id)}">确认落盘</button>
          </div>
        </div>`,
          )
          .join("")
      : "";

  const issue = calendarIssue(time.calendarDiagnostics);
  const calNotice = issue
    ? `<div class="tcs-cal-issue">${esc(issue)}${time.calendarDiagnostics?.guidance ? ` · ${esc(time.calendarDiagnostics.guidance)}` : ""}</div>`
    : "";

  const slotsHtml = activeSlots
    .map((slot) => {
      const openCount = slot.items.filter((i) => i.state === "open").length;
      const isMorning = slot.spec.id === "morning";
      const spaceText = issue ? "" : slot.busyMinutes > 0
        ? `固定日程 ${compactHours(slot.busyMinutes)}`
        : "没有固定日程";
      return `
        <div class="tcs-paper-slot" data-drop-slot="${slot.spec.id}">
          <div class="tcs-slot-head">
            <span class="tcs-slot-name">${esc(slot.spec.name)}</span>
            <span class="tcs-slot-right">
              <span class="tcs-slot-space">${esc(spaceText)}</span>
              ${renderCapDots(openCount, slot.spec.softCap, isMorning)}
            </span>
          </div>
          ${slot.frictionMessage ? `<div style="font-size:12px;color:var(--tcs-warning);margin-bottom:6px;">${esc(slot.frictionMessage)}</div>` : ""}
          ${slot.hardEvents
            .map(
              (ev) => `
            <div class="tcs-paper-cal ${ev.isShield ? "is-shield" : ""}">
              <span><span class="tcs-paper-cal-time">${esc(ev.startTime)}–${esc(ev.endTime)}</span>${esc(ev.title)}</span>
              <span style="font-size:11px;color:var(--tcs-faint);">${esc(ev.calendarName)}</span>
            </div>`,
            )
            .join("")}
          ${
            slot.items.length === 0 && slot.hardEvents.length === 0
              ? `<div class="tcs-paper-empty">${slot.spec.id === "evening" ? "允许留白" : "—"}</div>`
              : ""
          }
          ${slot.items
            .map((item, idx) => {
              const areaName = item.areaId ? areaNameById.get(item.areaId) : undefined;
              const isMainRow = isMorning && idx === 0 && item.state === "open";
              const flashCls = recentlyPlacedIds.has(item.id) ? "tcs-beacon-flash" : "";
              const metaParts: string[] = [];
              if (item.actualMinutes > 0) metaParts.push(`已投入 ${compactMinutes(item.actualMinutes)}`);
              if (item.calendarShield) {
                metaParts.push(`日历护盾 ${item.calendarShield.startTime}–${item.calendarShield.endTime}`);
              }
              return `
                <div class="tcs-paper-row ${isMainRow ? "is-main" : ""} ${item.state === "done" ? "is-done" : ""} ${flashCls}">
                  <div style="min-width:0;">
                    <div class="tcs-paper-row-title">${esc(item.title)}</div>
                    ${
                      areaName || metaParts.length > 0
                        ? `<div class="tcs-paper-row-meta">${areaName ? `<span class="tcs-paper-row-area">${esc(areaName)}</span>` : ""}${esc(metaParts.join(" · "))}</div>`
                        : ""
                    }
                    ${item.lastStopNote ? `<div class="tcs-paper-row-stop">${sculpt(stopText(item.lastStopNote))}</div>` : ""}
                  </div>
                  <span class="tcs-hover-acts">
                    ${
                      !isTomorrow && item.state === "open"
                        ? `${resolveWork(snap, item) && canOpenOriginal
                            ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-day-resume="${esc(item.id)}">${item.lastBlockUuid ? "继续原段" : "打开原文"}</button>` : ""}
                          ${!activeFocus ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-day-focus="${esc(item.id)}">${resolveWork(snap, item) ? "继续并计时" : "开始计时"}</button>` : ""}`
                        : ""
                    }
                    ${
                      !issue && !isTomorrow && isMorning && item.state === "open" && !item.calendarShield
                        ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-day-shield="${esc(item.id)}">日历护盾</button>`
                        : ""
                    }
                    ${
                      isTomorrow && item.state === "open"
                        ? `<button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-day-move-today="${esc(item.id)}|${slot.spec.id}">移到 ${destinationLabel(time.today, slot.spec.id)}</button>`
                        : ""
                    }
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-day-toggle="${esc(item.id)}">${item.state === "done" ? "重开" : "完成"}</button>
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-day-remove="${esc(item.id)}">移除</button>
                  </span>
                </div>`;
            })
            .join("")}
          <form class="tcs-line-form" data-slot-add-form="${slot.spec.id}">
            <input data-plan-draft="slot:${esc(activeDate)}:${slot.spec.id}" class="tcs-line-input" type="text" name="title" placeholder="放入「${esc(slot.spec.name)}」，回车确认..." maxlength="200" />
            <button type="submit" class="tcs-btn tcs-btn-sm tcs-btn-ghost">放入</button>
          </form>
        </div>`;
    })
    .join("");

  const sweepItems = snap.inbox.filter((i) => !i.cooled && i.pocket === "sweep");
  const commitCount = snap.inbox.filter((i) => !i.cooled && i.pocket === "commit").length;
  const sweepWindowTime = snap.inboxPockets?.sweepWindowTime ?? DEFAULT_SWEEP_WINDOW_TIME;
  const sweepReady = options.sweepReadyNow && sweepItems.length > 0;
  const sweepStripHtml = !isTomorrow
    ? `
    <details class="tcs-paper-sweep ${sweepReady ? "is-ready" : ""}" >
      <summary>
        <span style="font-size:12.5px;font-weight:600;color:${sweepReady ? "var(--tcs-warning)" : "var(--tcs-muted)"};">
          下午清扫时刻（${esc(sweepWindowTime)}） · 小尾巴 ${sweepItems.length}
        </span>
        <span style="font-size:11.5px;color:var(--tcs-faint);">${sweepReady ? "清扫窗口已到" : "展开查看"}</span>
      </summary>
      <div class="tcs-paper-sweep-body">
        ${
          sweepItems.length === 0
            ? `<div class="tcs-paper-empty">当前没有挂起的今日小尾巴。</div>`
            : sweepItems
                .map(
                  (item) => `
                <div class="tcs-paper-row">
                  <div style="min-width:0;flex:1;">
                    <div class="tcs-paper-row-title" style="font-size:13.5px;">${esc(item.text)}</div>
                    <div class="tcs-paper-row-meta">
                      ${esc(item.sourceLabel)}${(item.carryoverDays ?? 0) >= 2 ? ` · 已顺延 ${item.carryoverDays} 天` : item.failSafe ? " · 兜底防漏" : ""}
                    </div>
                  </div>
                  <span class="tcs-hover-acts">
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-accent" data-sweep-done="${esc(item.id)}">从清单划掉</button>
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-sweep-tomorrow="${esc(item.id)}">留到 ${destinationLabel(time.tomorrowDate)}</button>
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-move-pocket="${esc(item.id)}|commit">转别忘</button>
                    <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-move-pocket="${esc(item.id)}|spark">退回想法</button>
                  </span>
                </div>`,
                )
                .join("")
        }
      </div>
    </details>`
    : "";

  const morningOpenItem = time.todaySlots.find((s) => s.spec.id === "morning")?.items.find((i) => i.state === "open");
  const openWeekMoves = time.weekMoves.filter((m) => m.state === "open");
  const tomorrowRightHtml = isTomorrow
    ? `
      <div class="tcs-paper-right">
        <div class="tcs-r-label">本周推进块 · 可排入明日（${openWeekMoves.length}）</div>
        ${
          openWeekMoves.length === 0
            ? `<div class="tcs-paper-empty">本周暂无待排推进块，可在「本周容器」装入。</div>`
            : openWeekMoves
                .map((m) => {
                  const areaName = m.areaId ? areaNameById.get(m.areaId) : undefined;
                  return `
                    <div class="tcs-paper-row">
                      <div style="min-width:0;">
                        <div class="tcs-paper-row-title" style="font-size:13.5px;">${esc(m.title)}</div>
                        ${areaName ? `<div class="tcs-paper-row-meta"><span class="tcs-paper-row-area">${esc(areaName)}</span></div>` : ""}
                      </div>
                      <span class="tcs-hover-acts">
                        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-place-slot="morning" data-week-to-tomorrow="${esc(m.id)}|morning">上午</button>
                        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-place-slot="afternoon" data-week-to-tomorrow="${esc(m.id)}|afternoon">下午</button>
                        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" data-place-slot="evening" data-week-to-tomorrow="${esc(m.id)}|evening">晚上</button>
                      </span>
                    </div>`;
                })
                .join("")
        }
        <div class="tcs-paper-foot-link" style="margin-top:20px;">
          <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" style="padding-left:0;" data-open-commit-pocket>
            查看右侧「别忘」承诺（${commitCount}） ->
          </button>
        </div>
      </div>`
    : "";

  const todayFooterHtml = !isTomorrow
    ? `
      <div class="tcs-paper-foot-link">
        <button type="button" class="tcs-btn tcs-btn-sm tcs-btn-ghost" style="padding-left:0;" data-day-mode="tomorrow">
          去「明日 · 前晚构思」预排明天${commitCount > 0 ? `（别忘 ${commitCount}）` : ""} ->
        </button>
        <label style="font-size:11.5px;color:var(--tcs-faint);display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" data-toggle-footprint ${time.footprintCalendarEnabled ? "checked" : ""} />
          <span>专注结束写入「${esc(time.footprintCalendarName)}」</span>
        </label>
      </div>`
    : "";

  stageEl.innerHTML = `
    <div class="tcs-paper-wrap ${isTomorrow ? "" : "is-single"} ${animCls}">
      <div class="tcs-paper-top">
        <div class="tcs-paper-date-group">
          <span class="tcs-paper-date">${esc(dateLabel(activeDate))}</span>
          <div class="tcs-seg-text" role="tablist" aria-label="今日与明日视角">
            <button type="button" class="${!isTomorrow ? "is-active" : ""}" data-day-mode="today">今日 · 早间拍板</button>
            <button type="button" class="${isTomorrow ? "is-active" : ""}" data-day-mode="tomorrow">明日 · 前晚构思</button>
          </div>
        </div>
        ${
          !isTomorrow && morningOpenItem && !activeFocus && resolveWork(snap, morningOpenItem) && canOpenOriginal
            ? `<button type="button" class="tcs-btn tcs-btn-primary" data-day-resume="${esc(morningOpenItem.id)}">${morningOpenItem.lastBlockUuid ? "继续原段" : "打开上午的原文"}</button>`
            : ""
        }
      </div>
      ${focusHtml}
      ${calNotice}
      ${promiseLine(snap)}
      ${frictionHtml}
      ${ghostHtml}
      ${
        isTomorrow
          ? `<div class="tcs-paper-cols"><div>${slotsHtml}</div>${tomorrowRightHtml}</div>`
          : `<div>${slotsHtml}${carryoverHtml}${sweepStripHtml}${todayFooterHtml}</div>`
      }
    </div>
  `;
}
