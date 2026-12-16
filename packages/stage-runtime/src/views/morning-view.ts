import { nextConstraint, type Choice } from "../attention-facts.ts";
import { escapeText as esc, sculpt } from "../keyword-sculpt.ts";
import { promiseLine } from "../promise-line.ts";
import type { StageSnapshot } from "../types.ts";

export function calendarThread(snap: StageSnapshot, when: "today" | "tomorrow") {
  const event = nextConstraint(snap.time, when, snap.generatedAt);
  if (!event.known) return `<div class="tcs-slip tcs-cal-unknown" data-constraint="${when}">
    <span class="tcs-slip-label is-unknown">${esc(event.label)}</span></div>`;
  const caption = when === "today" ? "日程" : "明日";
  return `<div class="tcs-slip" data-constraint="${when}">
    <span class="tcs-slip-label">${esc(event.clock || caption)}</span>
    <span class="tcs-thread-text" title="${esc(event.label)}">${esc(event.label)}</span></div>`;
}

function openLabel(choice: Choice, page: string) {
  if (page.length > 22) return choice.target?.lastBlockUuid ? "继续上次那一段" : "打开原文";
  return choice.target?.lastBlockUuid ? `继续《${esc(page)}》原段` : `打开《${esc(page)}》`;
}

export function morningView(snap: StageSnapshot, choice: Choice | undefined, options: {
  alternatives: boolean; opensOriginal: boolean; journal: boolean; timerOpensSource: boolean;
}) {
  const small = snap.inbox.find((item) => item.pocket === "sweep" && !item.cooled && !item.pendingJournalFlush);
  const promise = promiseLine(snap);
  const threads = `<div class="tcs-thread">${calendarThread(snap, "today")}${promise}
    ${small && !promise ? `<div class="tcs-slip"><span class="tcs-slip-label is-easy">顺手</span>
      <span class="tcs-thread-text" title="${esc(small.text)}">${esc(small.text)}</span>
      <button type="button" class="tcs-plain" data-open-sweep>看一眼</button></div>` : ""}</div>`;
  const journal = options.journal ? `<button type="button" class="tcs-plain" data-journal>只写日记</button>` : "";
  if (!choice) return `<div class="tcs-intro"><h1>今天，先留一点空白</h1></div>${threads}
    <div class="tcs-next">${options.journal
      ? `<button type="button" class="tcs-btn tcs-btn-primary" data-journal>打开今天的日记</button>` : ""}
      <button type="button" class="tcs-link" data-choose-plan>挑一件事</button></div>`;
  const page = choice.target?.title;
  const hasSource = options.opensOriginal && page;
  const brief = choice.title.length <= 38 && !choice.note;
  const lead = hasSource
    ? `<button type="button" class="${brief ? "tcs-paper-lead" : "tcs-btn tcs-btn-primary"}" data-continue-work>${openLabel(choice, page)}</button>`
    : options.journal
      ? '<button type="button" class="tcs-paper-lead" data-journal>回日记写一行</button>'
      : '<button type="button" class="tcs-paper-lead" data-choose-plan>看今天安排</button>';
  const timer = snap.time && !snap.time.activeFocus
    ? `<button type="button" class="tcs-plain" data-start-attention>
      ${hasSource && options.timerOpensSource && choice.target?.lastBlockUuid ? "继续并计时" : "开始计时"}</button>` : "";
  return `<div class="tcs-intro"><h1>${new Date(snap.generatedAt).getHours() < 12 ? "今天，先做一件事" : "从这里接着做"}</h1></div>
    ${threads}
    <section class="${brief ? "tcs-light-line" : "tcs-sheet"}" data-morning-choice="${esc(choice.id)}">
      <p class="tcs-eyebrow">${choice.role === "main" ? '<span class="tcs-ink">本季主线</span>' : ""}${esc(choice.provenance)}</p>
      <h2>${sculpt(choice.title)}</h2>
      ${choice.note ? `<p class="tcs-context">${sculpt(choice.note)}</p>` : ""}
      <div class="tcs-next">
        ${lead}
        ${options.alternatives ? '<button type="button" class="tcs-plain" data-choice-next>换一件</button>' : ""}
        ${hasSource ? journal : ""}
        ${timer}
      </div>
    </section>`;
}
