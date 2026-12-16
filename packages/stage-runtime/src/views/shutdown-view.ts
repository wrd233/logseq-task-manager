import { escapeText as esc, sculpt } from "../keyword-sculpt.ts";
import { promiseLine } from "../promise-line.ts";
import { dateKeyFromMs, destinationLabel } from "../time-model.ts";
import type { StageSnapshot } from "../types.ts";
import { calendarThread } from "./morning-view.ts";

/** Never focus or replace the writing node when enabling the submit affordance. */
export function syncShutdownForm(root: HTMLElement, composing: boolean) {
  const form = root.querySelector<HTMLFormElement>("[data-shutdown-form]");
  if (!form) return;
  const text = form.querySelector<HTMLTextAreaElement>("textarea")?.value.trim();
  const button = form.querySelector<HTMLButtonElement>("button[type=submit]");
  if (button) button.disabled = composing || !text;
}

export function shutdownView(snap: StageSnapshot) {
  const time = snap.time;
  if (!time) return '<p>尚未读取明早的安排。</p>';
  const target = destinationLabel(time.tomorrowDate, "morning");
  const slot = time.tomorrowSlots.find((s) => s.spec.id === "morning");
  const placed = slot?.items.filter((item) => item.state === "open") ?? [];
  const first = placed[0];
  const voice = snap.inbox.find((item) =>
    item.sourceType === "ios-shortcut" && !item.cooled && dateKeyFromMs(item.createdAt) === time.today);
  return `<div class="tcs-intro"><h1>到这里就好</h1></div>
    <div class="tcs-thread">${promiseLine(snap)}</div>
    <form data-shutdown-form="${esc(time.tomorrowDate)}" class="tcs-sheet">
      <label class="tcs-eyebrow" for="tcs-first-step"><span class="tcs-ink">明早</span>${first ? "已安排" : "第一步"}</label>
      ${first ? `<p class="tcs-held">${sculpt(first.title)}
        ${placed.length > 1 ? ` <span>另有 ${placed.length - 1} 件</span>` : ""}</p>` : ""}
      <textarea class="tcs-ruled" id="tcs-first-step" rows="2" name="title" data-plan-draft="shutdown:${esc(time.tomorrowDate)}"
        maxlength="200" placeholder="${first ? "另留一步，原来的安排不变" : "打开电脑，先从哪一句接下去？"}"></textarea>
      <div class="tcs-next"><button type="submit" class="tcs-btn tcs-btn-primary" disabled>${first ? "一起留到" : "留到"} ${target}</button>
        <button type="button" class="tcs-plain" data-close-paper>到此</button></div>
    </form>
    <div class="tcs-footnotes">${calendarThread(snap, "tomorrow")}
      ${voice ? `<div class="tcs-slip"><span class="tcs-slip-label is-easy">随口记</span><span class="tcs-thread-text">${esc(voice.text.replace(/^随口记\s*[：:]\s*/u, ""))}</span><button type="button" class="tcs-plain" data-open-sweep="${voice.pocket}">看看</button></div>` : ""}
    </div>`;
}
