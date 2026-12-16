import { commitments, datedDestination, recordedDate, shortDate } from "./attention-facts.ts";
import { captureText, escapeText as esc, sculpt } from "./keyword-sculpt.ts";
import { dateKeyFromMs } from "./time-model.ts";
import type { StageInboxViewItem, StageSnapshot } from "./types.ts";

function source(item: StageInboxViewItem, today: string, label?: string) {
  const recorded = recordedDate(item);
  return [recorded ? shortDate(recorded, today) + "记" : "", item.sourceLabel === label ? "" : item.sourceLabel, item.pendingJournalFlush ? "还未写入日记" : ""]
    .filter(Boolean).map(esc).join(" · ");
}

/** One text node for the sentence. Expanding the slip unwraps *that same sentence*
 * and shows its origin without switching the user to an entire inbox category. */
export function captureLine(item: StageInboxViewItem, label: string, today: string) {
  return `<details class="tcs-capture" data-capture-id="${esc(item.id)}">
    <summary class="tcs-slip"><span class="tcs-slip-label is-easy">${esc(label)}</span>
      <span class="tcs-thread-text">${sculpt(captureText(item.text.replace(/^随口记\s*[：:]\s*/u, "")))}</span>
      <span class="tcs-peek"><span>看这一条</span><span>收起</span></span></summary>
      <div class="tcs-source-line">${source(item, today, label)}</div></details>`;
}

export function promiseLine(snap: StageSnapshot, promises = commitments(snap), placement: "pinned" | "later" = "pinned"): string {
  const first = promises[0];
  if (!first) return "";
  const today = snap.time?.today ?? dateKeyFromMs(snap.generatedAt);
  const entry = ({ item, date }: typeof first) => {
    const stamp = date ? datedDestination(date, today) + (date < today ? " · 待核对" : "") : "日期待确认";
    return `<details class="tcs-capture" data-promise-id="${esc(item.id)}">
      <summary><span class="tcs-stamp">${stamp}</span>
        <span class="tcs-thread-text">${sculpt(captureText(item.text))}</span>
        <span class="tcs-peek"><span>${item.text.length > 40 ? "展开" : "来源"}</span><span>收起</span></span></summary>
      <div class="tcs-source-line">${source(item, today)}</div>
    </details>`;
  };
  if (placement === "later") {
    return `<details class="tcs-fold" data-later-promises>
      <summary>之后的约定 · ${promises.length}</summary>
      ${promises.map(row => `<div class="tcs-promise">${entry(row)}</div>`).join("")}
    </details>`;
  }
  return `<div class="tcs-promise" data-pinned-commitment="${esc(first.item.id)}">
    ${entry(first)}
    ${promises.length > 1 ? `<details class="tcs-others" data-more-promises>
      <summary>其余承诺 ${promises.length - 1}</summary>${promises.slice(1).map(entry).join("")}</details>` : ""}
  </div>`;
}
