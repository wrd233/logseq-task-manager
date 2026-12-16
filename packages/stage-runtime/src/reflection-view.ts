import { newUuid } from "./field-drafts.ts";
import { dateLabel, validDate } from "./time-model.ts";
import { projectNoteTraces, type ProjectNoteSource, type ReflectionAction, type ReflectionSnapshot, type ReflectionTrace } from "./reflection.ts";
import type { StageWorkTarget } from "./types.ts";

function esc(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

function inlineBtn(label: string, attrs: string): string {
  return `<button type="button" class="tcs-rf-inline-btn" ${attrs}>${esc(label)}</button>`;
}

function put(el: Element, text: string): void {
  // Polls must not collapse a selection in an original, or re-announce a receipt.
  if (el.textContent !== text) el.textContent = text;
}

export const REFLECTION_CSS = `
.tcs-reflection {
  --paper-ink: var(--tcs-dusk);
  --paper-rule: var(--tcs-hair);
  container: tcs-evening / inline-size;
  width: min(100%, 1160px);
  height: 100%;
  margin: 0 auto;
  user-select: text;
  color: var(--tcs-fg);
}
.tcs-reflection [hidden] { display: none !important; }
.tcs-rf-desk {
  display: grid;
  grid-template-columns: minmax(0, 34fr) minmax(0, 66fr);
  grid-template-rows: minmax(0, 1fr);
  gap: clamp(26px, 5cqw, 68px);
  height: 100%;
  padding: clamp(10px, 3vh, 30px) clamp(14px, 3cqw, 40px) clamp(15px, 4vh, 42px);
}
.tcs-rf-margin, .tcs-rf-paper {
  min-width: 0;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--tcs-border) transparent;
  overflow-wrap: anywhere;
}
.tcs-rf-margin { padding: clamp(6px, 2vh, 20px) 8px 16px; scroll-padding: 7px; }
.tcs-rf-paper {
  display: flex;
  flex-direction: column;
  margin: 0;
  padding: clamp(15px, 3.5cqw, 40px) clamp(16px, 4cqw, 48px) clamp(12px, 2cqw, 24px);
  border-radius: 22px;
  background: var(--tcs-card);
  box-shadow: var(--tcs-shadow-md);
}
.tcs-rf-paper label {
  flex: none;
  color: var(--tcs-muted);
  font-size: 14px;
  letter-spacing: .08em;
  margin-bottom: 14px;
}
.tcs-rf-paper:focus-within label { color: var(--paper-ink); }
.tcs-rf-paper:has(textarea:focus-visible) label {
  text-decoration: underline; text-underline-offset: 6px; text-decoration-thickness: 1px;
}
.tcs-reflection .tcs-reflection-editor {
  display: block;
  flex: 1 0 118px;
  min-height: 0;
  min-width: 0;
  color: inherit;
  caret-color: var(--paper-ink);
  font: inherit;
  font-size: 18px;
  font-weight: 400;
  line-height: 1.98;
  letter-spacing: .025em;
  box-sizing: border-box;
  width: 100%;
  margin: 0;
  padding: 4px 0;
  resize: none;
  scrollbar-width: thin;
  background: transparent;
  outline: none;
  border: none;
  border-radius: 0;
  box-shadow: none;
  overflow-wrap: anywhere;
}
.tcs-root .tcs-reflection .tcs-reflection-editor:focus-visible, .tcs-reflection .tcs-reflection-editor:focus {
  outline: none; box-shadow: none;
}
.tcs-reflection time, .tcs-rf-empty, .tcs-rf-receipt,
.tcs-reflection-original, .tcs-rf-provenance, .tcs-rf-status, .tcs-rf-count {
  color: var(--tcs-muted);
  font-size: 13px;
  line-height: 1.75;
}
.tcs-reflection time { display: block; margin-bottom: 18px; }
.tcs-rf-side-line, .tcs-reflection-foot, .tcs-rf-actions,
.tcs-reflection-trace-acts, .tcs-reflection-meta { display: flex; align-items: center; gap: 12px; }
.tcs-rf-side-line { min-width: 0; font-size: 14px; margin: 8px 0; color: var(--paper-ink); }
.tcs-rf-side-line > span { min-width: 0; }
.tcs-reflection-foot {
  flex: none; margin-top: 10px; padding: 12px 0 0;
  border-top: 1px solid var(--paper-rule); flex-wrap: wrap;
}
.tcs-reflection-foot, .tcs-reflection-meta { justify-content: space-between; }
.tcs-rf-actions { flex-wrap: wrap; gap: 14px; }
.tcs-rf-side-line [data-rf-next] { margin-inline-start: auto; }
.tcs-reflection .tcs-rf-provenance button {
  max-width: 100%; text-overflow: ellipsis; overflow: hidden; vertical-align: middle;
  text-decoration: underline; text-decoration-thickness: 1px;
  text-decoration-color: var(--tcs-border); text-underline-offset: 4px;
}
.tcs-reflection .tcs-rf-inline-btn, .tcs-reflection .tcs-rf-save-btn {
  flex: none;
  font: inherit;
  font-size: 13px;
  line-height: 1.6;
  color: var(--tcs-muted);
  font-weight: 450;
  padding: 6px 0;
  border: none;
  border-radius: 5px;
  background: transparent;
  cursor: pointer;
  white-space: nowrap;
}
.tcs-reflection .tcs-rf-inline-btn:is(:hover, [aria-expanded=true], [aria-pressed=true]) { color: var(--paper-ink); }
.tcs-reflection .tcs-rf-save-btn {
  margin-inline-start: auto;
  padding: 9px 16px;
  background: var(--paper-ink);
  color: var(--tcs-bg);
  border-radius: 10px;
  font-weight: 550;
  white-space: normal;
  max-width: 100%;
}
.tcs-reflection button:focus-visible { outline: 2px solid var(--paper-ink); outline-offset: 2px; }
.tcs-reflection .tcs-rf-save-btn:disabled { color: var(--tcs-muted); background: var(--tcs-subtle); cursor: default; }
.tcs-reflection .tcs-rf-save-btn:not(:disabled):hover { background: var(--tcs-heading); }
.tcs-rf-receipt { min-height: 24px; margin: 6px 0 0; text-align: end; flex: none; }
.tcs-rf-receipt[data-state="saved"] { color: var(--tcs-success); }
.tcs-rf-receipt[data-state="unsent"] { color: var(--tcs-primary); }
.tcs-reflection .tcs-rf-section {
  display: flex; align-items: baseline; gap: 8px; width: 100%; padding: 6px 0;
  white-space: normal; text-align: left;
}
.tcs-rf-section > span { color: var(--tcs-fg); font-size: 15px; letter-spacing: .025em; }
.tcs-rf-section > small { margin-left: auto; color: inherit; font: inherit; }
.tcs-rf-count { font-variant-numeric: tabular-nums; word-break: keep-all; text-wrap: balance; }
.tcs-rf-count:empty { display: none; }
.tcs-rf-pinned, .tcs-reflection-trace.is-follow {
  padding-left: 14px; border-inline-start: 2px solid var(--paper-ink);
}
.tcs-rf-pinned { margin: 18px 0 0; color: var(--tcs-fg); font-size: 15px; }
.tcs-rf-pinned .tcs-reflection-meta > span {
  color: var(--paper-ink); font-size: 13px;
  min-width: 0; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical;
  overflow: hidden; overflow-wrap: anywhere; line-height: 1.6;
}
.tcs-rf-pinned .tcs-rf-actions { flex: none; }
.tcs-rf-pinned .tcs-rf-inline-btn { padding-block: 3px; }
.tcs-reflection-trace:focus-within { background: var(--tcs-subtle); }
.tcs-rf-pinned blockquote {
  font: inherit; font-size: 16px; line-height: 1.85; border: none;
  margin: 5px 0; padding: 0; white-space: pre-wrap; color: inherit; background: none;
}
.tcs-reflection-traces { padding: 10px 0 0; }
.tcs-reflection [data-rf-ideas][hidden] ~ [data-rf-idea-status] { display: none; }
.tcs-reflection-traces ul { list-style: none; margin: 0; padding: 0; }
.tcs-reflection-trace {
  padding: 7px 0 12px;
  font-size: 15px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}
.tcs-reflection-trace.is-follow .tcs-rf-provenance { color: var(--paper-ink); }
.tcs-rf-provenance { min-width: 0; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.tcs-rf-provenance:focus-within { outline: 2px solid var(--paper-ink); }
.tcs-reflection-original { white-space: pre-wrap; padding: 8px 0 4px; }
.tcs-reflection-ideas {
  margin-top: 20px; font-size: 13px; color: var(--tcs-muted);
  padding: 14px 0; border-top: 1px solid var(--paper-rule);
}
.tcs-reflection-idea h4 { font-size: 14px; font-weight: 550; margin: 15px 0 0; color: var(--tcs-heading); }
.tcs-reflection-idea ol { margin: 8px 0; padding: 0 0 0 18px; color: var(--tcs-fg); line-height: 1.75; white-space: pre-wrap; }
.tcs-reflection-idea time { display: inline; margin-right: 10px; }
.tcs-reflection-ideas .tcs-line-input { min-width: 0; width: 0; }
.tcs-reflection-ideas [data-rf-ideas] p { margin: 4px 0; }
@container tcs-evening (max-width: 859px) {
  .tcs-rf-desk {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: fit-content(42%) minmax(0, 1fr);
    gap: 12px; padding: 0 8px 14px;
  }
  .tcs-rf-margin {
    padding: 0 8px 6px; display: grid; align-content: start;
    grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr); column-gap: clamp(12px, 4cqw, 30px);
  }
  /* The two switches stay side by side while the chosen reading spans both. */
  .tcs-rf-footprints, .tcs-reflection-ideas { display: contents; }
  .tcs-reflection [data-rf-show-ideas] { grid-area: 1 / 2; }
  .tcs-reflection [data-rf-count] { grid-area: 2 / 1; }
  .tcs-reflection [data-rf-idea-count] { grid-area: 2 / 2; }
  .tcs-reflection-traces, .tcs-rf-pinned, .tcs-reflection [data-rf-idea-status],
  .tcs-reflection [data-rf-ideas] { grid-area: 3 / 1 / auto / -1; }
  .tcs-reflection [data-rf-ideas] { grid-row: 4; color: var(--tcs-muted); font-size: 13px; }
  .tcs-rf-pinned { margin-top: 8px; }
  .tcs-rf-pinned blockquote { font-size: 14px; line-height: 1.65; }
  .tcs-reflection .tcs-reflection-editor { font-size: 16px; }
  .tcs-rf-paper { padding: 18px 24px 12px; border-radius: 16px; }
  .tcs-rf-paper label { margin-bottom: 6px; }
  .tcs-reflection-foot { padding-top: 7px; }
}
@container tcs-evening (max-width: 520px) {
  .tcs-rf-section > span { font-size: 14px; }
  .tcs-rf-section > small { flex: none; }
  .tcs-rf-paper { padding-inline: 14px; }
  .tcs-reflection-foot { gap: 4px; }
  .tcs-rf-side-line, .tcs-rf-actions, .tcs-reflection-trace-acts { gap: 10px; }
  .tcs-reflection .tcs-rf-save-btn { padding-inline: 9px; }
}
`;

const FIRST_TRACES = 5;
const MORE_TRACES = 12;
const SIMPLE_QUESTIONS = [
  "今天有哪一刻，想多停一会儿？",
  "有什么事，跟早上想的不一样？",
  "今天听到的哪句话，还留在心里？",
];

interface EveningDraft {
  id: string;
  date: string;
  text: string;
}

interface Paper {
  key: string;
  graphId: string | undefined;
  date: string;
  drafts: Map<string, string>;
}

function restoreDraft(saved: string | undefined): EveningDraft | undefined {
  if (!saved) return;
  try {
    const row = JSON.parse(saved) as Partial<EveningDraft>;
    if (typeof row?.text === "string" && typeof row.id === "string" && validDate(row.date)) {
      return { text: row.text, id: row.id, date: row.date };
    }
  } catch { /* Unrelated entries in a host's transient draft map are not Journal data. */ }
}

export interface MountedReflectionView {
  element: HTMLDivElement;
  /** Escape peels off a reading layer; the host owns leaving the paper itself. */
  back(): boolean;
  hasDraft(): boolean;
  update(next: ReflectionSnapshot, entering?: boolean): void;
}

export interface ReflectionViewPort {
  dispatch(action: ReflectionAction): Promise<boolean | { pending: boolean }>;
  onOpen?(target: StageWorkTarget): void | Promise<void>;
  onDateChange?(date: string): void;
  readProjectFreeNotes?(input: { graphId: string; date: string }): Promise<readonly ProjectNoteSource[]>;
  readonly drafts?: Map<string, string>;
}

/**
 * The paper, not a moving "today" snapshot, owns the note. References and questions
 * are a separate, read-only surface; only textarea.value is ever submitted.
 */
export function createReflectionView(doc: Document, port: ReflectionViewPort): MountedReflectionView {
  const element = doc.createElement("div");
  element.className = "tcs-reflection";
  element.innerHTML = `
    <div class="tcs-rf-desk">
      <section class="tcs-rf-margin" data-closure-overview aria-label="对照与想法">
        <div class="tcs-rf-footprints">
          <button type="button" class="tcs-rf-inline-btn tcs-rf-section" data-rf-reveal
            aria-controls="tcs-rf-traces" aria-expanded="false">
            <span></span><small>展开</small>
          </button>
          <div class="tcs-rf-count" data-rf-count></div>
          <aside id="tcs-rf-traces" class="tcs-reflection-traces" aria-label="只读对照" hidden>
            <div data-rf-project-status class="tcs-rf-status" role="status"></div>
            <div data-rf-traces></div>
          </aside>
        </div>
        <div data-rf-companion class="tcs-rf-pinned" hidden>
          <div class="tcs-reflection-meta">
            <span></span>
            <div class="tcs-rf-actions">
              ${inlineBtn("看原处", "data-rf-source hidden")}${inlineBtn("放下对照", "data-rf-clear")}
            </div>
          </div>
          <blockquote></blockquote>
          <div data-rf-open-status class="tcs-rf-status" role="status"></div>
        </div>
        <section class="tcs-reflection-ideas" aria-label="正在养的想法">
          <button type="button" class="tcs-rf-inline-btn tcs-rf-section" data-rf-show-ideas
            aria-expanded="false" aria-controls="tcs-rf-ideas">
            <span>正在养的想法</span><small>展开</small>
          </button>
          <div class="tcs-rf-count" data-rf-idea-count></div>
          <div id="tcs-rf-ideas" data-rf-ideas hidden></div>
          <div data-rf-idea-status class="tcs-rf-status" role="status"></div>
        </section>
      </section>
      <form data-rf-note data-closure-focus class="tcs-rf-paper">
        <time data-rf-date ${port.onDateChange ? "hidden" : ""}></time>
        <label for="tcs-reflection-editor">手记正文</label>
        <textarea class="tcs-reflection-editor" id="tcs-reflection-editor" name="note" aria-label="晚间手记"
          aria-describedby="tcs-rf-receipt"></textarea>
        <div data-rf-question class="tcs-rf-side-line" hidden aria-live="polite">
          <span></span>${inlineBtn("换一句", "data-rf-next")}
        </div>
        <div class="tcs-reflection-foot">
          ${inlineBtn("给一句轻提问", 'data-rf-ask aria-expanded="false"')}
          <button type="submit" class="tcs-rf-save-btn" disabled>存进日记</button>
        </div>
        <p class="tcs-rf-receipt" id="tcs-rf-receipt" data-rf-receipt role="status"></p>
      </form>
    </div>
  `;
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => element.querySelector<T>(selector)!;
  const input = get<HTMLTextAreaElement>("textarea");
  const save = get<HTMLButtonElement>(".tcs-rf-save-btn");
  const dateEl = get<HTMLTimeElement>("[data-rf-date]");
  const tracesEl = get("[data-rf-traces]");
  const aside = get("aside");
  const toggle = get<HTMLButtonElement>("[data-rf-reveal]");
  const projects = get("[data-rf-project-status]");
  const companion = get("[data-rf-companion]");
  const question = get("[data-rf-question]");
  const ask = get("[data-rf-ask]");
  const setQuestion = (show: boolean) => {
    question.hidden = !show;
    ask.textContent = show ? "收起提问" : "给一句轻提问";
    ask.toggleAttribute("data-rf-hide", show);
    ask.setAttribute("aria-expanded", String(show));
  };
  const margin = get("[data-closure-overview]");
  const ideas = get("[data-rf-ideas]");
  const ideasToggle = get<HTMLButtonElement>("[data-rf-show-ideas]");
  const ideaStatus = get("[data-rf-idea-status]");
  const traceCount = get("[data-rf-count]");
  const ideaCount = get("[data-rf-idea-count]");
  const sourceStatus = get("[data-rf-open-status]");
  const receipt = get("[data-rf-receipt]");
  const clock = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

  const privateDrafts = new Map<string, string>();
  let live: ReflectionSnapshot | undefined;
  let visible: ReflectionSnapshot | undefined;
  let owner: Paper | undefined;
  let draft: EveningDraft | undefined;
  let queued: EveningDraft | undefined;
  let composing = false;
  let sending = false;
  let questionIndex = 0;
  let followed: string | undefined;
  let projectRecords: ReflectionTrace[] = [];
  let projectGeneration = 0;
  let traceLimit = FIRST_TRACES;
  let lastTraceSig = "";
  let lastIdeaSig = "";
  const openOriginals = new Set<string>();
  let projectRead = false;
  let traceScroll = 0;
  let ideaScroll = 0;
  const savingIdeas = new Set<string>();

  const bound = () => !!owner && owner.graphId === live?.graphId;
  const readable = () => bound() && !!owner?.graphId && validDate(owner.date);
  const say = (text: string, state = "") => { put(receipt, text); receipt.dataset.state = state; };
  const frozen = () => !owner ? "" : (owner.date.slice(0, 4) !== live?.date.slice(0, 4)
    ? owner.date.slice(0, 4) + "年" : "") + dateLabel(owner.date);
  // These are private, graph-scoped drafts just like the Journal paper. No
  // append happens until its own form is submitted; retries keep the entry ID.
  const ideaPrefix = (paper: Paper) => paper.key + "/idea/";
  const ideaKey = (paper: Paper, id: string) => ideaPrefix(paper) + JSON.stringify(id);
  const ideaDraft = (paper: Paper, id: string) => restoreDraft(paper.drafts.get(ideaKey(paper, id)));
  const hasIdeaDraft = () => {
    if (!owner) return false;
    const prefix = ideaPrefix(owner);
    return Array.from(owner.drafts.keys()).some(key => key.startsWith(prefix));
  };
  const hasDraft = () => composing || sending || !!input.value || hasIdeaDraft();
  const labelIdeas = () => {
    const count = bound() ? live?.ideas.length : undefined;
    const pending = bound() && hasIdeaDraft();
    put(ideaCount, [count ? `${count} 个` : "", pending ? "有未存的想法" : ""].filter(Boolean).join(" · "));
  };
  const labelTraces = () => {
    const counts = new Map<string, number>();
    if (bound()) {
      for (const trace of visible?.traces ?? []) counts.set(trace.label, (counts.get(trace.label) ?? 0) + 1);
      if (projectRead) counts.set("项目随记", projectRecords.length);
    }
    put(traceCount, [...counts].map(([name, count]) => `${name} ${count}`).join(" · "));
  };
  const labelButtons = () => {
    const shifted = owner && owner.date !== live?.date;
    put(toggle.querySelector("span")!, (shifted ? "那天的脚印" : "今日脚印")
      + (port.readProjectFreeNotes ? "与项目随记" : ""));
    put(toggle.querySelector("small")!, aside.hidden ? "展开" : "收起");
    put(ideasToggle.querySelector("small")!, ideas.hidden ? "展开" : "收起");
    toggle.disabled = ideasToggle.disabled = !bound();
    ask.toggleAttribute("disabled", !bound());
    const waiting = queued && queued.id === draft?.id;
    put(save, sending ? "正在写入" : waiting ? "等待写入" :
      receipt.dataset.state === "unsent" ? (shifted ? `重试写入 ${frozen()}` : "重试写入")
        : shifted ? `存进 ${frozen()} 日记` : "存进今天日记");
    save.disabled = !readable() || composing || sending || Boolean(waiting) || !input.value.trim() || input.value.length > 32_000;
  };
  const remember = () => {
    if ((!bound() && !composing) || !owner || input.readOnly) return;
    if (!input.value) {
      owner.drafts.delete(owner.key);
      draft = undefined;
    } else if (!draft || draft.text !== input.value) {
      draft = { id: "", text: input.value, date: owner.date };
      owner.drafts.set(owner.key, JSON.stringify(draft));
    }
  };
  const confirm = (note: EveningDraft, paper: Paper) => {
    const current = restoreDraft(paper.drafts.get(paper.key));
    if (current?.id === note.id && current.text === note.text) paper.drafts.delete(paper.key);
    if (owner !== paper || !bound() || draft?.id !== note.id || input.value !== note.text || composing) return;
    input.value = "";
    draft = undefined;
    if (ideas.hidden) {
      resetAside();
      labelTraces();
      labelIdeas();
    } else setQuestion(false);
    say(`已存进 ${frozen()} 日记`, "saved");
  };
  const resetAside = () => {
    aside.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    ideasToggle.setAttribute("aria-expanded", "false");
    ideas.hidden = true;
    projectGeneration++;
    traceLimit = FIRST_TRACES;
    projectRecords = [];
    projectRead = false;
    traceCount.textContent = ideaCount.textContent = ideaStatus.textContent = sourceStatus.textContent = "";
    margin.scrollTop = traceScroll = ideaScroll = 0;
    openOriginals.clear();
    tracesEl.replaceChildren();
    projects.replaceChildren();
    ideas.replaceChildren();
    lastTraceSig = lastIdeaSig = "";
    followed = undefined;
    companion.hidden = true;
    setQuestion(false);
    const source = get("[data-rf-source]");
    source.hidden = true;
    source.removeAttribute("data-rf-open");
    companion.querySelector("span")!.textContent = "";
    companion.querySelector("span")!.removeAttribute("title");
    companion.querySelector("blockquote")!.textContent = "";
  };
  const allTraces = () => [...projectRecords, ...(visible?.traces ?? [])];
  const updateFollow = () => {
    const item = followed ? allTraces().find(trace => trace.id === followed) : undefined;
    for (const row of Array.from(tracesEl.querySelectorAll<HTMLElement>("[data-rf-trace]"))) {
      const selected = row.dataset.rfTrace === item?.id;
      row.classList.toggle("is-follow", selected);
      row.querySelector("[data-rf-follow]")?.setAttribute("aria-pressed", String(selected));
    }
    companion.hidden = !item || !aside.hidden || !ideas.hidden;
    const source = get("[data-rf-source]");
    source.hidden = !(item?.workRef && port.onOpen);
    if (item?.workRef) source.dataset.rfOpen = item.id;
    else source.removeAttribute("data-rf-open");
    const span = companion.querySelector("span")!;
    put(span, item ? `对照 · ${item.label}` : "");
    span.title = item?.label ?? "";
    put(companion.querySelector("blockquote")!, item?.original ?? "");
  };

  const renderTrace = (item: ReflectionTrace) => {
    const id = esc(item.id);
    const source = (item.at !== undefined && Number.isFinite(item.at) ? clock.format(item.at) + " · " : "") + item.label;
    const link = item.workRef && port.onOpen
      ? inlineBtn(source, `data-rf-open="${id}" aria-label="看原处：${esc(source)}" title="看原处"`)
      : esc(source);
    const expand = item.summary !== item.original ? inlineBtn("原文", `data-rf-toggle-original="${id}" aria-expanded="${openOriginals.has(item.id)}"`) : "";
    return `<li class="tcs-reflection-trace" data-rf-trace="${id}">
      <div class="tcs-reflection-meta">
        <span class="tcs-rf-provenance">${link}</span>
        <div class="tcs-reflection-trace-acts">${expand}${inlineBtn("顺着写", `data-rf-follow="${id}"`)}</div>
      </div>
      <div>${esc(item.summary)}</div>
      ${item.workRef && port.onOpen ? '<div class="tcs-rf-status" data-rf-link-status role="status"></div>' : ""}
      <div class="tcs-reflection-original" data-rf-original="${id}" ${openOriginals.has(item.id) ? "" : "hidden"}>${esc(item.original)}</div>
    </li>`;
  };
  const openSource = async (id: string, button: Element) => {
    const item = allTraces().find(row => row.id === id);
    const paper = owner;
    if (!item?.workRef || !port.onOpen || !paper || !bound()) return;
    const status = button.closest("li")?.querySelector("[data-rf-link-status]") ?? sourceStatus;
    status.textContent = "";
    try {
      await port.onOpen({ workRef: item.workRef, title: item.summary });
    } catch {
      if (paper === owner && bound() && (status !== sourceStatus || followed === id)) {
        status.textContent = "找不到原记录，手记还在这里。";
      }
    }
  };
  const renderTraces = () => {
    if (aside.hidden || !bound()) return;
    const records = allTraces().sort((a, b) => (b.at ?? -1) - (a.at ?? -1));
    // A collapsed <details> still creates every hidden row. Materialise only what
    // the reader asked for, keeping one project reference among the first five.
    const top = records.slice(0, FIRST_TRACES);
    const project = projectRecords[0];
    if (project && !top.includes(project)) top.splice(FIRST_TRACES - 1, 1, project);
    const shown = traceLimit === FIRST_TRACES ? top
      : top.concat(records.filter((row) => !top.includes(row)).slice(0, traceLimit - FIRST_TRACES));
    const remaining = records.length - shown.length;
    const knownEmpty = !top.length && (!port.readProjectFreeNotes || projectRead);
    const sig = JSON.stringify([shown, remaining, visible?.journalAvailable, knownEmpty]);
    if (lastTraceSig === sig) return;
    lastTraceSig = sig;
    const active = doc.activeElement as HTMLElement | null;
    const focus = tracesEl.contains(active) ? active?.closest<HTMLElement>("[data-rf-trace]") : null;
    const key = focus?.dataset.rfTrace;
    const action = active?.hasAttribute("data-rf-open") ? "[data-rf-open]"
      : active?.hasAttribute("data-rf-toggle-original") ? "[data-rf-toggle-original]" : "[data-rf-follow]";
    tracesEl.innerHTML = `
      ${shown.length ? `<ul>${shown.map(renderTrace).join("")}</ul>` : ""}
      ${remaining ? inlineBtn(`还有 ${remaining} 条，${remaining <= MORE_TRACES ? "展开全部" : `再看 ${MORE_TRACES} 条`}`, "data-rf-more") : ""}
      ${!visible?.journalAvailable ? '<p class="tcs-rf-empty">这天的日记暂时读不到。</p>' : knownEmpty ? '<p class="tcs-rf-empty">这天还没有留下脚印。</p>' : ""}
    `;
    updateFollow();
    if (key) {
      const row = Array.from(tracesEl.querySelectorAll<HTMLElement>("[data-rf-trace]"))
        .find(el => el.dataset.rfTrace === key);
      (row?.querySelector<HTMLElement>(action) ?? toggle).focus({ preventScroll: true });
    }
  };
  const readProjects = async () => {
    if (!port.readProjectFreeNotes || !owner?.graphId || !readable()) return;
    const generation = ++projectGeneration;
    const scope = { graphId: owner.graphId, date: owner.date };
    projects.textContent = "正在找这天的项目随记";
    try {
      const rows = await port.readProjectFreeNotes(scope);
      if (generation !== projectGeneration || aside.hidden || !bound()) return;
      projectRecords = projectNoteTraces(scope, rows);
      projectRead = true;
      labelTraces();
      projects.textContent = "";
      renderTraces();
    } catch {
      if (generation !== projectGeneration || aside.hidden || !bound()) return;
      projectRead = false;
      labelTraces();
      const stale = projectRecords.length ? "仍显示上次读到的随记。" : "";
      projects.innerHTML = `项目随记暂时读不到。${stale}${inlineBtn("再试一次", "data-rf-project-retry")}`;
    }
  };

  const ideaForm = (paper: Paper, id: string) => `<form class="tcs-line-form" data-rf-idea="${esc(id)}">
    <input class="tcs-line-input" name="idea" aria-label="${id ? "补充想法" : "新想法"}" maxlength="600"
      placeholder="${id ? "再补一句" : "另记一条想法"}" value="${esc(ideaDraft(paper, id)?.text ?? "")}" />
    <button type="submit" class="tcs-rf-inline-btn">${id ? "补充" : "记下"}</button></form>`;
  const ideaField = (id: string) => Array.from(ideas.querySelectorAll<HTMLFormElement>("form"))
    .find(form => form.dataset.rfIdea === id)?.querySelector<HTMLInputElement>("input");
  const renderIdeas = () => {
    const paper = owner;
    if (ideas.hidden || !paper || !bound()) return;
    const rows = live?.ideas ?? [];
    const sig = JSON.stringify(rows);
    if (lastIdeaSig === sig) return;
    lastIdeaSig = sig;
    const active = doc.activeElement as HTMLInputElement | null;
    const editing = ideas.contains(active) ? active?.form?.dataset.rfIdea : undefined;
    const start = active?.selectionStart;
    const end = active?.selectionEnd;
    const history = rows.map(idea => `
      <section class="tcs-reflection-idea"><h4>${esc(idea.title)}</h4>
        <ol>${idea.entries.map(entry =>
          `<li><time datetime="${esc(entry.date)}">${esc(entry.date.slice(5))}</time>${esc(entry.text)}</li>`,
        ).join("")}</ol>${ideaForm(paper, idea.id)}
      </section>`).join("");
    ideas.innerHTML = `<p>单独记下，不写进日记。</p>${ideaForm(paper, "")}${history}`;
    if (editing !== undefined) {
      const field = ideaField(editing);
      field?.focus({ preventScroll: true });
      if (start != null && end != null) field?.setSelectionRange(start, end);
    }
  };

  const switchMargin = (show: "ideas" | "traces" | "none") => {
    const wasReading = !aside.hidden;
    if (wasReading) traceScroll = margin.scrollTop;
    if (!ideas.hidden) ideaScroll = margin.scrollTop;
    aside.hidden = show !== "traces";
    ideas.hidden = show !== "ideas";
    toggle.setAttribute("aria-expanded", String(!aside.hidden));
    ideasToggle.setAttribute("aria-expanded", String(!ideas.hidden));
    if (wasReading && aside.hidden) projectGeneration++;
    labelButtons();
    updateFollow();
    if (show === "traces") {
      projectRead = false;
      labelTraces();
      renderTraces();
      void readProjects();
    } else if (show === "ideas") {
      renderIdeas();
    }
    margin.scrollTop = show === "traces" ? traceScroll : show === "ideas" ? ideaScroll : 0;
  };

  const back = (): boolean => {
    if (composing) return true;
    if (!ideas.hidden) {
      switchMargin("none");
      ideasToggle.focus({ preventScroll: true });
      return true;
    }
    if (aside.hidden) return false;
    const last = [...openOriginals].pop();
    if (last) {
      const button = Array.from(tracesEl.querySelectorAll<HTMLButtonElement>("[data-rf-toggle-original]"))
        .find(el => el.dataset.rfToggleOriginal === last);
      openOriginals.delete(last);
      if (button) {
        button.setAttribute("aria-expanded", "false");
        button.closest("li")!.querySelector<HTMLElement>("[data-rf-original]")!.hidden = true;
        button.focus({ preventScroll: true });
        button.scrollIntoView?.({ block: "nearest" });
        return true;
      }
    }
    switchMargin("none");
    toggle.focus({ preventScroll: true });
    return true;
  };

  const update = (next: ReflectionSnapshot, entering = false) => {
    live = next;
    if (composing) return;
    // A soft switch should not reset the side reading position or re-create
    // the editor. A new day gets a fresh paper only after the old one is clear.
    const fresh = !owner || (entering && !sending && (owner.graphId !== next.graphId
      || (owner.date !== next.date && !input.value) || owner.drafts !== (port.drafts ?? privateDrafts)));
    if (fresh) {
      resetAside();
      visible = undefined;
      const key = "reflection/note/" + JSON.stringify(next.graphId ?? null);
      const drafts = port.drafts ?? privateDrafts;
      draft = restoreDraft(drafts.get(key));
      owner = { key, drafts, date: draft?.date ?? next.date, graphId: next.graphId };
      queued = draft?.id && next.pendingNoteIds.includes(draft.id) ? draft : undefined;
      say("");
    }
    if (!owner) return;
    if (!bound()) {
      resetAside();
      input.value = "";
      input.readOnly = true;
      say("图谱已切换，切回原图谱后可以接着写。");
      labelButtons();
      return;
    }
    if (fresh || input.readOnly) {
      input.readOnly = false;
      draft = restoreDraft(owner.drafts.get(owner.key));
      input.value = draft?.text ?? "";
      say(draft ? `手记未提交，仍写在 ${frozen()}。` : "");
    }
    if (next.date === owner.date) visible = next;
    if (dateEl.dateTime !== owner.date) {
      dateEl.dateTime = owner.date;
      dateEl.textContent = frozen() + " · 晚间手记";
    }
    port.onDateChange?.(owner.date);
    if (!readable()) say("还没有确定图谱和日期。可以先写，不会自动提交。");
    if (draft?.id && (next.acknowledgedNoteIds?.includes(draft.id) || (next.date === owner.date
      && next.traces.some((row) => row.id === "journal:" + draft?.id && row.original === draft?.text)))) {
      confirm(draft, owner);
      queued = undefined;
    } else if (queued && queued.id === draft?.id) {
      if (next.pendingNoteIds.includes(queued.id)) say(`等待 Logseq 写入 ${frozen()} 日记`);
      else {
        // Losing a pending-list entry (e.g. on reconnect) is not a native acknowledgement.
        queued = undefined;
        say("还不能确认写入。可以先核对日记，原话仍在这里。", "unsent");
      }
    }
    labelButtons();
    labelTraces();
    labelIdeas();
    renderTraces();
    renderIdeas();
    if (followed) updateFollow();
  };

  const sendNote = async () => {
    if (!owner || !owner.graphId || !readable() || sending || composing || input.readOnly) return;
    const text = input.value;
    if (!text.trim() || text.length > 32_000) return;
    remember();
    if (!draft || (queued && draft.id === queued.id)) return;
    const paper = owner;
    const note = draft;
    if (!note.id) note.id = newUuid();
    paper.drafts.set(paper.key, JSON.stringify(note));
    sending = true;
    say("");
    labelButtons();
    try {
      const ok = await port.dispatch({
        type: "save-evening-note", requestId: note.id, date: paper.date, graphId: owner.graphId, text,
      });
      if (owner !== paper || !bound()) return;
      if (!ok) {
        if (draft === note) say("未写入日记。原话还在，可以再试。", "unsent");
      } else if (typeof ok === "object" ? ok.pending : live?.pendingNoteIds.includes(note.id)) {
        queued = note;
        if (draft === note) say(`等待 Logseq 写入 ${frozen()} 日记`);
      } else {
        confirm(note, paper);
      }
    } catch (error) {
      if (owner === paper && bound() && draft === note) {
        const message = error instanceof Error ? error.message : "";
        say(message.includes("图谱") ? "图谱已切换，请切回原图谱再试。"
          : /其他日记|内容与原文不同/u.test(message) ? "日记里已有不同的内容。请先核对，原话还在这里。"
          : "未能确认写入。原话还在，可以再试。", "unsent");
      }
    } finally {
      sending = false;
      labelButtons();
    }
  };

  const rememberIdea = (field: HTMLInputElement) => {
    const id = field.form?.dataset.rfIdea;
    if (id === undefined || !owner || (!bound() && !composing)) return;
    const key = ideaKey(owner, id);
    if (!field.value) owner.drafts.delete(key);
    else if (ideaDraft(owner, id)?.text !== field.value) {
      owner.drafts.set(key, JSON.stringify({ id: "", text: field.value, date: owner.date }));
    }
    ideaStatus.textContent = "";
    labelIdeas();
  };
  const submitIdea = async (form: HTMLFormElement) => {
    const id = form.dataset.rfIdea;
    const field = form.querySelector<HTMLInputElement>("input");
    const paper = owner;
    if (id === undefined || !field?.value.trim() || !paper || !bound() || ideas.hidden) return;
    const key = ideaKey(paper, id);
    if (savingIdeas.has(key)) return;
    rememberIdea(field);
    if (!readable()) {
      ideaStatus.textContent = "还没有确定图谱和日期，想法未保存。";
      return;
    }
    const text = field.value;
    const entryId = ideaDraft(paper, id)?.id || newUuid();
    const revision = JSON.stringify({ id: entryId, text, date: paper.date });
    paper.drafts.set(key, revision);
    savingIdeas.add(key);
    try {
      const ok = await port.dispatch({ type: "append-idea-note", ...(id ? { ideaId: id } : {}), entryId, text });
      if (!ok || (typeof ok === "object" && ok.pending)) {
        if (paper === owner && bound()) ideaStatus.textContent = "还不能确认已保存，原话仍在。";
        return;
      }
      if (paper.drafts.get(key) !== revision) return;
      paper.drafts.delete(key);
      if (paper === owner && bound()) {
        const current = ideaField(id);
        if (current?.value === text) current.value = "";
        labelIdeas();
        ideaStatus.textContent = "已记入想法。";
      }
    } catch {
      if (paper === owner && bound()) ideaStatus.textContent = "想法未保存，可以再试。";
    } finally {
      savingIdeas.delete(key);
    }
  };

  element.addEventListener("compositionstart", () => { composing = true; labelButtons(); });
  element.addEventListener("compositionend", (event) => {
    if (event.target === input) remember();
    else rememberIdea(event.target as HTMLInputElement);
    composing = false;
    if (live) update(live);
  });
  element.addEventListener("input", (event) => {
    const field = event.target as HTMLInputElement | HTMLTextAreaElement;
    if (field === input) {
      remember();
      if (readable()) {
        say(input.value.length > 32_000 ? "这段超过 32000 字，请分段保存。原话仍在这里。" : "");
      }
      labelButtons();
    } else {
      rememberIdea(field as HTMLInputElement);
    }
  });
  element.addEventListener("click", (event) => {
    if (composing || !bound()) return;
    const button = (event.target as Element | null)?.closest("button");
    if (!button) return;
    const { rfFollow, rfToggleOriginal, rfOpen } = button.dataset;
    if (button === toggle) {
      switchMargin(aside.hidden ? "traces" : "none");
    } else if (button.hasAttribute("data-rf-more")) {
      const firstNew = traceLimit;
      traceLimit += MORE_TRACES;
      renderTraces();
      if (!event.detail) {
        const row = tracesEl.querySelectorAll<HTMLElement>("[data-rf-trace]")[firstNew];
        if (row) {
          row.tabIndex = -1;
          row.focus({ preventScroll: true });
          row.scrollIntoView?.({ block: "nearest" });
        }
      }
    } else if (button.hasAttribute("data-rf-project-retry")) {
      void readProjects();
    } else if (button === ideasToggle) {
      switchMargin(ideas.hidden ? "ideas" : "none");
    } else if (rfFollow) {
      followed = rfFollow;
      sourceStatus.textContent = "";
      switchMargin("none");
      input.focus({ preventScroll: true });
    } else if (rfToggleOriginal) {
      const box = button.closest("li")?.querySelector<HTMLElement>("[data-rf-original]");
      if (box) {
        box.hidden = !box.hidden;
        button.setAttribute("aria-expanded", String(!box.hidden));
        if (box.hidden) openOriginals.delete(rfToggleOriginal);
        else openOriginals.add(rfToggleOriginal);
      }
    } else if (button.hasAttribute("data-rf-clear")) {
      followed = undefined;
      updateFollow();
      input.focus({ preventScroll: true });
    } else if (rfOpen) {
      void openSource(rfOpen, button);
    } else if (button.hasAttribute("data-rf-hide")) {
      setQuestion(false);
    } else if (button.hasAttribute("data-rf-ask") || button.hasAttribute("data-rf-next")) {
      if (button.hasAttribute("data-rf-next") || !question.hidden) questionIndex = (questionIndex + 1) % SIMPLE_QUESTIONS.length;
      question.querySelector("span")!.textContent = SIMPLE_QUESTIONS[questionIndex]!;
      setQuestion(true);
    }
  });
  element.addEventListener("keydown", (event) => {
    const field = event.target as HTMLInputElement;
    if (event.isComposing || event.keyCode === 229 || composing) return;
    const more = field.hasAttribute("data-rf-more");
    if (!aside.hidden && (event.key === "ArrowDown" || event.key === "ArrowUp")
      && (field === toggle || field.closest("[data-rf-trace]") || more)
      && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const rows = Array.from(tracesEl.querySelectorAll<HTMLElement>("[data-rf-trace]"));
      const index = more ? rows.length : rows.findIndex(row => row.contains(field));
      const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)]?.querySelector<HTMLElement>("[data-rf-follow]");
      event.preventDefault();
      event.stopPropagation();
      if (next) {
        next.focus({ preventScroll: true });
        next.scrollIntoView?.({ block: "nearest" });
      } else if (event.key === "ArrowDown") {
        tracesEl.querySelector<HTMLElement>("[data-rf-more]")?.focus();
      } else toggle.focus();
      return;
    }
    if (event.key !== "Enter" || field.form?.dataset.rfIdea === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    field.form.requestSubmit();
  });
  element.addEventListener("submit", (event) => {
    event.preventDefault();
    if (composing || !bound()) return;
    const form = event.target as HTMLFormElement;
    if (form.hasAttribute("data-rf-note")) void sendNote();
    else void submitIdea(form);
  });
  return { element, update, back, hasDraft };
}
