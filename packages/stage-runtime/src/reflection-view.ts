import { dateLabel } from "./time-model.ts";
import type { ReflectionAction, ReflectionSnapshot } from "./reflection.ts";
import type { StageWorkTarget } from "./types.ts";

function esc(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function inlineBtn(label: string, attrs: string, accent = false): string {
  return `<button type="button" class="tcs-rf-inline-btn${accent ? " is-accent" : ""}" ${attrs}>${esc(label)}</button>`;
}

export const REFLECTION_CSS = `
.tcs-reflection {
  container-type: inline-size;
  max-width: 960px;
  width: 100%;
  padding: 10px 8px 80px;
  margin: 0 auto;
  user-select: text;
}
.tcs-reflection-top {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  margin-bottom: 28px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--tcs-hair);
}
.tcs-reflection-title {
  font-size: 20px;
  font-weight: 600;
  letter-spacing: -0.02em;
  color: var(--tcs-fg);
  margin: 0;
  line-height: 1.3;
}
.tcs-reflection-meta-top {
  font-size: 12px;
  color: var(--tcs-faint);
}
.tcs-reflection-grid {
  display: grid;
  grid-template-columns: minmax(0, 0.78fr) minmax(0, 1.32fr);
  gap: 52px;
  align-items: start;
}
@container (max-width: 640px) {
  .tcs-reflection-grid {
    grid-template-columns: minmax(0, 1fr);
    gap: 36px;
  }
}
.tcs-rf-head {
  display: block;
  font-size: 12px;
  font-weight: 600;
  color: var(--tcs-muted);
  letter-spacing: 0.03em;
  margin: 0 0 12px;
}
.tcs-reflection-traces {
  opacity: 0.8;
  transition: opacity 220ms ease;
}
.tcs-reflection-traces:hover,
.tcs-reflection-traces:focus-within {
  opacity: 1;
}
.tcs-reflection-traces ul {
  padding: 0;
  margin: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tcs-reflection-trace {
  margin: 0 0 0 -12px;
  padding: 6px 8px 6px 12px;
  border-left: 2px solid transparent;
  border-radius: 0 6px 6px 0;
  font-size: 13px;
  line-height: 1.65;
  color: var(--tcs-muted);
  overflow-wrap: anywhere;
  transition: opacity 220ms ease, background-color 180ms ease, border-color 180ms ease, color 180ms ease;
}
.tcs-reflection-trace:focus-within,
.tcs-reflection-trace:hover {
  background: var(--tcs-subtle);
  color: var(--tcs-fg);
}
.tcs-reflection-traces.has-follow .tcs-reflection-trace:not(.is-follow):not(:focus-within):not(:hover) {
  opacity: 0.36;
}
.tcs-reflection-trace.is-follow {
  color: var(--tcs-fg);
  border-left-color: var(--tcs-primary);
  background: var(--tcs-primary-soft);
}
.tcs-reflection-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  color: var(--tcs-faint);
  font-variant-numeric: tabular-nums;
  margin-bottom: 2px;
}
.tcs-reflection-trace-acts {
  display: inline-flex;
  align-items: baseline;
  gap: 2px;
  opacity: 0;
  transition: opacity 150ms ease;
}
.tcs-reflection-trace:hover .tcs-reflection-trace-acts,
.tcs-reflection-trace:focus-within .tcs-reflection-trace-acts,
.tcs-reflection-trace.is-follow .tcs-reflection-trace-acts {
  opacity: 1;
}
@media (hover: none) {
  .tcs-reflection-trace-acts { opacity: 1; }
}
.tcs-rf-inline-btn {
  border: 0;
  background: transparent;
  color: var(--tcs-muted);
  font-size: 11.5px;
  padding: 1px 5px;
  border-radius: 4px;
  white-space: nowrap;
  flex-shrink: 0;
  cursor: pointer;
  transition: color 140ms ease, background-color 140ms ease;
}
.tcs-rf-inline-btn:hover {
  color: var(--tcs-fg);
  background: var(--tcs-subtle);
}
.tcs-rf-inline-btn.is-accent {
  color: var(--tcs-primary);
  font-weight: 500;
}
.tcs-reflection-more {
  margin-top: 10px;
  color: var(--tcs-faint);
  font-size: 12px;
}
.tcs-reflection details summary {
  cursor: pointer;
  list-style: none;
}
.tcs-reflection details summary::-webkit-details-marker {
  display: none;
}
.tcs-reflection-original {
  margin: 6px 0 2px;
  padding-left: 10px;
  border-left: 2px solid var(--tcs-border);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  font-size: 12px;
  color: var(--tcs-muted);
}
.tcs-reflection-editor {
  width: 100%;
  min-height: 200px;
  padding: 0;
  border: 0;
  outline: none;
  box-shadow: none;
  background: transparent;
  resize: none;
  overflow: hidden;
  color: var(--tcs-fg);
  font: inherit;
  font-size: 15.5px;
  line-height: 1.9;
  user-select: text;
}
.tcs-reflection-editor::placeholder {
  color: var(--tcs-faint);
}
.tcs-reflection-follow {
  margin-bottom: 14px;
  padding-left: 10px;
  border-left: 2px solid var(--tcs-primary);
  color: var(--tcs-primary);
  font-size: 12.5px;
}
.tcs-reflection-follow:not([hidden]) {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}
.tcs-reflection-question {
  margin: 8px 0 14px;
  padding: 4px 0 4px 12px;
  border-left: 1px dashed var(--tcs-border);
  color: var(--tcs-muted);
  font-size: 13.5px;
}
.tcs-reflection-question:not([hidden]) {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.tcs-reflection-foot {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  padding-top: 12px;
  border-top: 1px solid var(--tcs-hair);
  margin-bottom: 10px;
}
.tcs-reflection-foot [data-rf-ask] {
  padding-left: 0;
  color: var(--tcs-faint);
  font-size: 12px;
}
.tcs-reflection-foot [data-rf-ask]:hover {
  color: var(--tcs-muted);
  background: transparent;
}
.tcs-rf-save-btn {
  border: 1px solid var(--tcs-border);
  background: transparent;
  color: var(--tcs-fg);
  padding: 5px 14px;
  border-radius: 6px;
  font-size: 12.5px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;
}
.tcs-rf-save-btn:hover {
  border-color: var(--tcs-primary);
  color: var(--tcs-primary);
  background: var(--tcs-primary-soft);
}
.tcs-rf-receipt {
  margin: 0 0 36px;
  min-height: 18px;
  font-size: 12px;
  color: var(--tcs-muted);
}
.tcs-rf-empty {
  margin: 0 0 10px;
  font-size: 12.5px;
  color: var(--tcs-faint);
}
.tcs-reflection-ideas {
  padding-top: 24px;
  border-top: 1px solid var(--tcs-hair);
}
.tcs-reflection-idea + .tcs-reflection-idea {
  margin-top: 26px;
}
.tcs-reflection-idea h4 {
  font-size: 14.5px;
  font-weight: 500;
  margin: 0 0 12px;
  color: var(--tcs-fg);
}
.tcs-reflection-idea ol {
  margin: 0 0 12px;
  padding-left: 14px;
  border-left: 2px solid var(--tcs-hair);
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.tcs-reflection-idea li {
  font-size: 13.5px;
  line-height: 1.75;
  margin: 0;
  color: var(--tcs-fg);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.tcs-reflection-idea time {
  color: var(--tcs-faint);
  margin-right: 10px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .tcs-reflection * { transition: none !important; }
}
`;

const SIMPLE_QUESTIONS = [
  "今天哪件事和你原先想的不一样？",
  "今天哪件事停在了哪一步？",
  "今天做过的哪一步值得记下来？",
];

type NoteReceipt = { id: string; date: string; graphId: string | undefined };

function generateUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `rf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface MountedReflectionView {
  element: HTMLDivElement;
  update(next: ReflectionSnapshot): void;
}

/**
 * Quiet Reflection Room view:
 * 100% user's own words — zero AI chat, zero multiple-choice questions, zero AI summaries.
 */
export function createReflectionView(
  doc: Document,
  port: {
    dispatch(action: ReflectionAction): Promise<boolean>;
    onOpen?(target: StageWorkTarget): void | Promise<void>;
  },
): MountedReflectionView {
  const element = doc.createElement("div");
  element.className = "tcs-reflection";
  element.innerHTML = `
    <header class="tcs-reflection-top">
      <h2 class="tcs-reflection-title" data-rf-date>安静回望室</h2>
      <span class="tcs-reflection-meta-top" data-rf-meta></span>
    </header>
    <div class="tcs-reflection-grid">
      <aside class="tcs-reflection-traces">
        <h3 class="tcs-rf-head">今天发生过</h3>
        <div data-rf-traces></div>
      </aside>
      <section>
        <div data-rf-companion class="tcs-reflection-follow" hidden>
          <span></span>
          ${inlineBtn("取消对照", "data-rf-clear")}
        </div>
        <form data-rf-note>
          <label for="tcs-reflection-editor" class="tcs-rf-head">今晚我想留下的</label>
          <textarea class="tcs-reflection-editor" id="tcs-reflection-editor" name="note" placeholder="扫一眼左边今天发生的事，顺着自己的感觉随便写几句。这里只留你自己的话，不写也没关系..."></textarea>
          <div data-rf-question class="tcs-reflection-question" hidden>
            <span></span>
            <span style="display:inline-flex;gap:4px;">
              ${inlineBtn("换一句", "data-rf-next")}
              ${inlineBtn("关掉", "data-rf-hide")}
            </span>
          </div>
          <div class="tcs-reflection-foot">
            ${inlineBtn("写不出来时，给 1 句简单提问", "data-rf-ask")}
            <button type="submit" class="tcs-rf-save-btn">存进今天日记</button>
          </div>
          <p class="tcs-rf-receipt" data-rf-receipt role="status"></p>
        </form>
        <section class="tcs-reflection-ideas">
          <h3 class="tcs-rf-head">正在养的想法</h3>
          <div data-rf-ideas></div>
          <form class="tcs-line-form" data-rf-idea="">
            <input class="tcs-line-input" aria-label="新想法" name="idea" placeholder="有新想法就顺手记一句，回车保存..." maxlength="600" />
            <button class="tcs-btn tcs-btn-sm tcs-btn-ghost" type="submit">记下</button>
          </form>
        </section>
      </section>
    </div>
  `;

  const input = element.querySelector<HTMLTextAreaElement>("textarea")!;
  const tracesEl = element.querySelector<HTMLElement>("[data-rf-traces]")!;
  const companionEl = element.querySelector<HTMLElement>("[data-rf-companion]")!;
  const questionEl = element.querySelector<HTMLElement>("[data-rf-question]")!;
  const ideaListEl = element.querySelector<HTMLElement>("[data-rf-ideas]")!;
  const receiptEl = element.querySelector<HTMLElement>("[data-rf-receipt]")!;
  const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });

  let snapshot: ReflectionSnapshot | undefined;
  let followed: string | undefined;
  let questionIndex = 0;
  let composing = false;
  let sendingNote = false;
  let pendingNote: (NoteReceipt & { text: string }) | undefined;
  let lastSent: NoteReceipt | undefined;
  let traceSig = "";
  let ideaSig = "";
  const openOriginals = new Set<string>();
  const ideaDrafts = new Map<string, string>();
  const pendingIdeas = new Map<string, { id: string; text: string }>();
  const savingIdeas = new Set<string>();

  const autosizeEditor = () => {
    input.style.height = "auto";
    input.style.height = `${Math.max(200, input.scrollHeight)}px`;
  };

  const updateFollow = () => {
    const item = snapshot?.traces.find((t) => t.id === followed);
    element.querySelector(".tcs-reflection-traces")?.classList.toggle("has-follow", Boolean(item));
    tracesEl.querySelectorAll<HTMLElement>("[data-rf-trace]").forEach((row) => {
      row.classList.toggle("is-follow", row.dataset.rfTrace === item?.id);
    });
    companionEl.hidden = !item;
    const span = companionEl.querySelector("span");
    if (span) span.textContent = item ? `对照着写：${item.summary}` : "";
  };

  const updateReceipt = () => {
    if (!lastSent || !snapshot || lastSent.graphId !== snapshot.graphId || lastSent.date !== snapshot.date) {
      receiptEl.textContent = "";
      return;
    }
    receiptEl.textContent = snapshot.pendingNoteIds.includes(lastSent.id)
      ? "已暂存，等待 Logseq 写入"
      : "已存进今天日记";
  };

  const update = (next: ReflectionSnapshot): void => {
    snapshot = next;
    if (composing) return;

    const dateEl = element.querySelector<HTMLElement>("[data-rf-date]");
    if (dateEl) {
      dateEl.textContent = `${dateLabel(next.date).replace(/^(\d+)月(\d+)日\s+/u, "$1 月 $2 日 · ")} · 晚间手记`;
    }
    const metaEl = element.querySelector<HTMLElement>("[data-rf-meta]");
    if (metaEl) {
      metaEl.textContent = next.traces.length ? `今日客观脚印 ${next.traces.length} 条` : "安静留白";
    }

    const nextTraceSig = JSON.stringify([next.traces, next.journalAvailable]);
    if (traceSig !== nextTraceSig) {
      traceSig = nextTraceSig;
      const moreOpen = tracesEl.querySelector<HTMLDetailsElement>(".tcs-reflection-more")?.open ?? false;
      const renderTrace = (item: ReflectionSnapshot["traces"][number]) => `
        <li class="tcs-reflection-trace" data-rf-trace="${esc(item.id)}">
          <div class="tcs-reflection-meta">
            <span>${item.at !== undefined ? `${esc(clock.format(item.at))} · ` : ""}${esc(item.label)}</span>
            <span class="tcs-reflection-trace-acts">
              ${inlineBtn("顺着写", `data-rf-follow="${esc(item.id)}"`, true)}
              ${inlineBtn("原记录", `data-rf-toggle-original="${esc(item.id)}"`)}
            </span>
          </div>
          <div>${esc(item.summary)}</div>
          <div class="tcs-reflection-original" data-rf-original="${esc(item.id)}" ${openOriginals.has(item.id) ? "" : "hidden"}>
            <div>${esc(item.original)}</div>
            ${item.workRef && port.onOpen ? `<div style="margin-top:4px;">${inlineBtn("打开原块", `data-rf-open="${esc(item.id)}"`, true)}</div>` : ""}
          </div>
        </li>
      `;
      const visible = next.traces.slice(-5);
      const older = next.traces.slice(0, -5);
      tracesEl.innerHTML = `
        ${visible.length > 0 ? `<ul>${visible.map(renderTrace).join("")}</ul>` : '<p class="tcs-rf-empty">今天还没有自动记下的脚印，直接写下感受也可以。</p>'}
        ${older.length > 0 ? `<details class="tcs-reflection-more" ${moreOpen ? "open" : ""}><summary>较早的脚印（${older.length}）</summary><ul>${older.map(renderTrace).join("")}</ul></details>` : ""}
        ${!next.journalAvailable ? '<p class="tcs-rf-empty">今日日记暂不可读</p>' : ""}
      `;
      updateFollow();
    }

    const nextIdeaSig = JSON.stringify(next.ideas);
    if (ideaSig !== nextIdeaSig) {
      ideaSig = nextIdeaSig;
      ideaListEl.innerHTML = next.ideas
        .map(
          (idea) => `
            <section class="tcs-reflection-idea">
              <h4>${esc(idea.title)}</h4>
              <ol>
                ${idea.entries
                  .map(
                    (entry) =>
                      `<li><time datetime="${esc(entry.date)}">${esc(entry.date.slice(5))}</time>${esc(entry.text)}</li>`,
                  )
                  .join("")}
              </ol>
              <form class="tcs-line-form" data-rf-idea="${esc(idea.id)}">
                <input class="tcs-line-input" aria-label="补充想法" name="idea" placeholder="有新体会就顺手往后补两句，回车记下..." maxlength="600" value="${esc(ideaDrafts.get(idea.id) ?? "")}" />
                <button class="tcs-btn tcs-btn-sm tcs-btn-ghost" type="submit">补充</button>
              </form>
            </section>
          `,
        )
        .join("");
    }

    updateReceipt();
  };

  element.addEventListener("compositionstart", () => {
    composing = true;
  });
  element.addEventListener("compositionend", () => {
    composing = false;
    if (snapshot) update(snapshot);
  });

  element.addEventListener("input", (event) => {
    const field = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (field === input) {
      autosizeEditor();
      return;
    }
    const id = field.form?.dataset.rfIdea;
    if (id !== undefined) ideaDrafts.set(id, field.value);
  });

  element.addEventListener("click", (event) => {
    if (composing) return;
    const btn = (event.target as Element | null)?.closest("button");
    if (!btn) return;
    if (btn.dataset.rfFollow) {
      followed = btn.dataset.rfFollow;
      updateFollow();
      input.focus();
    } else if (btn.dataset.rfToggleOriginal) {
      const id = btn.dataset.rfToggleOriginal;
      if (openOriginals.has(id)) openOriginals.delete(id);
      else openOriginals.add(id);
      const box = Array.from(tracesEl.querySelectorAll<HTMLElement>("[data-rf-original]")).find(
        (el) => el.dataset.rfOriginal === id,
      );
      if (box) box.hidden = !openOriginals.has(id);
    } else if (btn.hasAttribute("data-rf-clear")) {
      followed = undefined;
      updateFollow();
    } else if (btn.dataset.rfOpen) {
      const item = snapshot?.traces.find((trace) => trace.id === btn.dataset.rfOpen);
      if (item?.workRef) void port.onOpen?.({ workRef: item.workRef, title: item.summary });
    } else if (btn.hasAttribute("data-rf-hide")) {
      questionEl.hidden = true;
    } else if (btn.hasAttribute("data-rf-ask") || btn.hasAttribute("data-rf-next")) {
      if (btn.hasAttribute("data-rf-next")) questionIndex = (questionIndex + 1) % SIMPLE_QUESTIONS.length;
      const qSpan = questionEl.querySelector("span");
      if (qSpan) qSpan.textContent = SIMPLE_QUESTIONS[questionIndex]!;
      questionEl.hidden = false;
    }
  });

  element.addEventListener("keydown", (event) => {
    const field = event.target as HTMLInputElement;
    if (event.key !== "Enter" || event.isComposing || composing || field.form?.dataset.rfIdea === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    field.form.requestSubmit();
  });

  element.addEventListener("submit", (event) => {
    event.preventDefault();
    if (composing || !snapshot) return;
    const form = event.target as HTMLFormElement;

    if (form.hasAttribute("data-rf-note")) {
      const text = input.value;
      if (!text.trim() || sendingNote) return;
      const { date, graphId } = snapshot;
      if (pendingNote?.text !== text || pendingNote.date !== date || pendingNote.graphId !== graphId) {
        pendingNote = { id: generateUuid(), text, date, graphId };
      }
      const note = pendingNote;
      sendingNote = true;
      void port
        .dispatch({
          type: "save-evening-note",
          requestId: note.id,
          date,
          ...(graphId ? { graphId } : {}),
          text,
        })
        .then((ok) => {
          if (!ok) return;
          lastSent = { id: note.id, date, graphId };
          pendingNote = undefined;
          if (input.value === text) {
            input.value = "";
            autosizeEditor();
          }
          updateReceipt();
        })
        .finally(() => {
          sendingNote = false;
        });
      return;
    }

    const ideaId = form.dataset.rfIdea;
    const field = form.querySelector<HTMLInputElement>("input");
    if (ideaId === undefined || !field?.value.trim() || savingIdeas.has(ideaId)) return;
    const text = field.value.trim();
    const prior = pendingIdeas.get(ideaId);
    const entryId = prior?.text === text ? prior.id : generateUuid();
    pendingIdeas.set(ideaId, { id: entryId, text });
    savingIdeas.add(ideaId);
    void port
      .dispatch({
        type: "append-idea-note",
        ...(ideaId ? { ideaId } : {}),
        entryId,
        text,
      })
      .then((ok) => {
        if (!ok) return;
        pendingIdeas.delete(ideaId);
        if (ideaDrafts.get(ideaId) === field.value) {
          ideaDrafts.delete(ideaId);
          const live = Array.from(element.querySelectorAll<HTMLFormElement>("[data-rf-idea]")).find(
            (f) => f.dataset.rfIdea === ideaId,
          );
          const liveField = live?.querySelector<HTMLInputElement>("input");
          if (liveField) liveField.value = "";
        }
      })
      .finally(() => {
        savingIdeas.delete(ideaId);
      });
  });

  return { element, update };
}
