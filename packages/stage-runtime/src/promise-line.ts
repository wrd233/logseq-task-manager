import { commitments } from "./attention-facts.ts";
import { escapeText as esc, sculpt } from "./keyword-sculpt.ts";
import { destinationLabel } from "./time-model.ts";
import type { StageSnapshot } from "./types.ts";

/** The captured sentence is the reference. Do not manufacture a source UUID or due date. */
export function promiseLine(snap: StageSnapshot): string {
  const promises = commitments(snap);
  const first = promises[0];
  if (!first) return "";
  const { item, date } = first;
  const text = item.text.replace(/\s+/gu, " ").trim();
  const preview = text.length > 40 ? text.slice(0, 39) + "…" : text;
  return `<div class="tcs-promise" data-pinned-commitment="${esc(item.id)}">
    <details>
      <summary><span class="tcs-stamp">${date ? destinationLabel(date) : "日期待确认"}</span>
        <span class="tcs-thread-text">${esc(preview)}</span><span class="tcs-see">看原话</span></summary>
      <div class="tcs-origin"><span>${esc(item.sourceLabel)}</span><p>${sculpt(item.text)}</p></div>
    </details>
    ${promises.length > 1 ? `<button type="button" class="tcs-plain" data-open-commit-pocket>其余承诺 ${promises.length - 1}</button>` : ""}
  </div>`;
}
