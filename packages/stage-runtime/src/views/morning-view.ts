import { commitments, nextConstraint, type Choice } from "../attention-facts.ts";
import { captureText, escapeText as esc, sculpt } from "../keyword-sculpt.ts";
import { captureLine, promiseLine } from "../promise-line.ts";
import { dateKeyFromMs } from "../time-model.ts";
import type { StageSnapshot } from "../types.ts";
import { workDestination, workDestinationLabel } from "../work-target.ts";

export function calendarThread(snap: StageSnapshot, when: "today" | "tomorrow") {
  const event = nextConstraint(snap.time, when, snap.generatedAt);
  if (!event.known) return `<div class="tcs-slip tcs-cal-unknown" data-constraint="${when}">
    <span class="tcs-slip-label is-unknown">${esc(event.label)}</span></div>`;
  const line = (clock: string, title: string) => `<div class="tcs-slip" data-constraint="${when}">
    <span class="tcs-slip-label">${esc(clock)}</span>
    <span class="tcs-thread-text" title="${esc(title)}">${esc(title)}</span></div>`;
  if (when === "today" || !event.clock) return line(event.clock || "日程", event.label);
  // These are fixed meetings, not a claim that a task of unknown duration cannot fit.
  const time = snap.time!;
  const events = time.tomorrowSlots.flatMap(slot => slot.hardEvents)
    .filter(e => !e.isShield && e.date === time.tomorrowDate)
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
  const morning = events.filter(e => e.slotId === "morning");
  const first = morning.length ? morning : events.slice(0, 1);
  const more = events.filter(e => !first.includes(e));
  const show = (e: typeof events[number]) => line(e.startTime + "–" + e.endTime, e.title);
  return first.map(show).join("") +
    (more.length ? `<details class="tcs-fold"><summary>其余日程 ${more.length} 场</summary>${more.map(show).join("")}</details>` : "");
}

export function choiceNote(choice: Choice) {
  if (!choice.note) return "";
  return `<p class="tcs-context${choice.evidence === "update" ? " is-fact" : ""}">${sculpt(choice.note)}</p>`;
}

export function morningView(snap: StageSnapshot, choice: Choice | undefined, options: {
  alternatives: boolean; opensOriginal: boolean; journal: boolean; timerOpensSource: boolean;
}) {
  const today = snap.time?.today ?? dateKeyFromMs(snap.generatedAt);
  const small = snap.inbox.find(item => item.pocket === "sweep" && !item.cooled && !item.pendingJournalFlush);
  const promises = commitments(snap);
  const threads = `<div class="tcs-thread">${calendarThread(snap, "today")}${promiseLine(snap, promises)}
    ${small && !promises.length ? captureLine(small, "顺手", today) : ""}</div>`;
  const journal = options.journal ? `<button type="button" class="tcs-plain" data-journal>只写日记</button>` : "";
  if (!choice) return `${threads}<div class="tcs-next">${options.journal
      ? `<button type="button" class="tcs-btn tcs-btn-primary" data-journal>打开今天的日记</button>` : ""}
      <button type="button" class="tcs-link" data-choose-plan>看今天的安排</button></div>`;
  const destination = workDestination(choice.target);
  const linked = destination !== "missing";
  const opens = options.opensOriginal && linked;
  const brief = choice.title.length <= 38 && (choice.evidence === "update" || choice.note.length <= 30);
  const label = workDestinationLabel(choice.target);
  const lead = opens
    ? `<button type="button" class="${brief ? "tcs-paper-lead" : "tcs-btn tcs-btn-primary"}" data-continue-work>${label}</button>`
    : options.journal ? '<button type="button" class="tcs-paper-lead" data-journal>写日记</button>'
      : '<button type="button" class="tcs-paper-lead" data-choose-plan>看今天的安排</button>';
  const timer = snap.time && !snap.time.activeFocus
    ? `<button type="button" class="tcs-plain" data-start-attention>${opens && options.timerOpensSource
      ? destination === "block" ? "继续并计时" : "打开并计时" : "开始计时"}</button>` : "";
  return `<section class="${brief ? "tcs-light-line" : "tcs-sheet"}" data-morning-choice="${esc(choice.id)}" aria-live="polite">
      <p class="tcs-eyebrow">${choice.role === "main" ? '<span class="tcs-ink">本季主线</span>' : ""}${esc(choice.provenance)}
        ${!linked ? `<span>· ${label}</span>` : choice.target?.title && choice.target.title !== choice.title
          ? `<span>· ${esc(choice.target.title)}</span>` : ""}</p>
      <h2>${sculpt(captureText(choice.title))}</h2>${choiceNote(choice)}
      <div class="tcs-next">
        ${lead}
        ${options.alternatives ? '<button type="button" class="tcs-plain" data-choice-next>换一件</button>' : ""}
        ${opens ? journal : ""}${timer}
      </div>
    </section>${threads}`;
}
