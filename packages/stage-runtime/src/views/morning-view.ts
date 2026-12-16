import { nextConstraint, type Choice } from "../attention-facts.ts";
import { escapeText as esc, sculpt } from "../keyword-sculpt.ts";
import { promiseLine } from "../promise-line.ts";
import type { StageSnapshot } from "../types.ts";

export function calendarThread(snap: StageSnapshot, when: "today" | "tomorrow") {
  const event = nextConstraint(snap.time, when, snap.generatedAt);
  const caption = when === "today" ? "日程" : "明日";
  return `<div class="tcs-slip" data-constraint="${when}">
    <span class="tcs-slip-label${event.known ? "" : " is-unknown"}">${esc(event.clock || caption)}</span>
    <span class="tcs-thread-text" title="${esc(event.label)}">${esc(event.label)}</span></div>`;
}

export function morningView(snap: StageSnapshot, choice: Choice | undefined, options: {
  alternatives: boolean; opensOriginal: boolean; journal: boolean;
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
  const open = choice.target?.lastBlockUuid ? `继续《${esc(page ?? "")}》原段` : `打开《${esc(page ?? "")}》`;
  const timer = snap.time && !snap.time.activeFocus
    ? `<button type="button" class="${hasSource ? "tcs-plain" : "tcs-btn tcs-btn-primary"}" data-start-attention>
      ${hasSource && choice.target?.lastBlockUuid ? "继续并计时" : "开始计时"}</button>` : "";
  return `<div class="tcs-intro"><h1>今天，先做一件事</h1></div>
    ${threads}
    <section class="tcs-sheet" data-morning-choice="${esc(choice.id)}">
      <p class="tcs-eyebrow">${choice.role === "main" ? '<span class="tcs-ink">本季主线</span>' : ""}${esc(choice.provenance)}</p>
      <h2>${sculpt(choice.title)}</h2>
      ${choice.note ? `<p class="tcs-context">${sculpt(choice.note)}</p>` : ""}
      <div class="tcs-next">
        ${hasSource ? `<button type="button" class="tcs-btn tcs-btn-primary" data-continue-work>${open}</button>` : ""}
        ${timer}
        ${options.alternatives ? '<button type="button" class="tcs-plain" data-choice-next>换一件</button>' : ""}
        ${journal}
      </div>
    </section>`;
}
