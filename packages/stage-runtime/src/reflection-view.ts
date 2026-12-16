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

export const REFLECTION_CSS = `
.tcs-reflection {
  --paper-ink: var(--tcs-dusk, #ac86c3);
  --paper-rule: color-mix(in srgb, var(--tcs-muted) 21%, transparent);
  width: min(100%, 710px);
  container-type: inline-size;
  margin: 0 auto;
  padding: clamp(22px, 6vh, 70px) 0 28px;
  user-select: text;
  color: var(--tcs-fg);
}
.tcs-reflection [hidden] { display: none !important; }
.tcs-reflection .tcs-reflection-editor {
  display: block;
  color: inherit;
  caret-color: var(--paper-ink);
  font: inherit;
  font-size: 18px;
  font-weight: 400;
  line-height: 1.98;
  letter-spacing: .025em;
  box-sizing: border-box;
  width: 100%;
  height: clamp(174px, 34vh, 354px);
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
.tcs-reflection .tcs-reflection-editor::placeholder { color: var(--tcs-muted); opacity: .85; }
.tcs-reflection .tcs-reflection-editor:focus { outline: none; box-shadow: none; }
.tcs-reflection time, .tcs-rf-empty, .tcs-rf-receipt,
.tcs-reflection-original, .tcs-rf-provenance, .tcs-rf-status {
  color: var(--tcs-muted);
  font-size: 13px;
  line-height: 1.75;
}
.tcs-reflection time { display: block; margin-bottom: 18px; }
.tcs-rf-notes { display: grid; grid-template-rows: 34px 34px; margin: 4px 0 10px; }
.tcs-rf-side-line, .tcs-reflection-foot, .tcs-rf-actions,
.tcs-reflection-trace-acts, .tcs-reflection-meta { display: flex; align-items: center; gap: 12px; }
.tcs-rf-side-line { min-width: 0; font-size: 14px; color: var(--tcs-muted); }
.tcs-rf-side-line > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.tcs-rf-side-line[data-rf-companion] { grid-row: 1; }
.tcs-rf-side-line[data-rf-question] { grid-row: 2; color: var(--paper-ink); }
.tcs-reflection-foot { padding: 12px 0 0; border-top: 1px solid var(--paper-rule); flex-wrap: wrap; }
.tcs-reflection-foot, .tcs-reflection-meta { justify-content: space-between; }
.tcs-rf-actions { gap: 20px; }
.tcs-rf-actions [data-rf-reveal] { min-width: 4.2em; text-align: left; }
.tcs-rf-actions [data-rf-ask] { min-width: 6.3em; text-align: left; }
.tcs-rf-side-line [data-rf-next], .tcs-rf-side-line [data-rf-clear] { margin-inline-start: auto; }
.tcs-reflection .tcs-rf-provenance button {
  max-width: 100%; text-overflow: ellipsis; overflow: hidden; vertical-align: middle;
  text-decoration: underline; text-decoration-thickness: 1px;
  text-decoration-color: var(--paper-rule); text-underline-offset: 4px;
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
.tcs-reflection .tcs-rf-inline-btn:is(:hover, [aria-expanded=true]) { color: var(--paper-ink); }
.tcs-reflection .tcs-rf-save-btn {
  margin-inline-start: auto;
  padding: 8px 15px;
  background: color-mix(in srgb, var(--paper-ink) 14%, transparent);
  color: var(--paper-ink);
  border-radius: 9px;
  font-weight: 550;
}
.tcs-reflection button:focus-visible { outline: 2px solid var(--paper-ink); outline-offset: 3px; }
.tcs-reflection .tcs-rf-save-btn:disabled { color: var(--tcs-muted); background: transparent; cursor: default; }
.tcs-reflection .tcs-rf-save-btn:not(:disabled):hover { background: color-mix(in srgb, var(--paper-ink) 23%, transparent); }
.tcs-rf-receipt { min-height: 24px; margin: 6px 0; text-align: end; }
.tcs-rf-receipt[data-state="saved"] { color: var(--tcs-success, var(--tcs-muted)); }
.tcs-rf-receipt[data-state="unsent"] { color: var(--tcs-primary); }
.tcs-reflection-traces { padding: 8px 0 10px; }
.tcs-reflection-traces ul { list-style: none; margin: 0; padding: 0; }
.tcs-reflection-trace {
  padding: 7px 0 12px;
  font-size: 15px;
  line-height: 1.75;
  overflow-wrap: anywhere;
}
.tcs-reflection-trace.is-follow .tcs-rf-provenance { color: var(--paper-ink); }
.tcs-rf-provenance { min-width: 0; text-overflow: ellipsis; white-space: nowrap; overflow: hidden; }
.tcs-reflection-original { white-space: pre-wrap; padding: 8px 0 4px; }
.tcs-reflection-ideas {
  margin-top: 14px;
  font-size: 13px;
  color: var(--tcs-muted);
  padding: 14px 0;
  border-top: 1px solid var(--paper-rule);
}
.tcs-reflection-idea ol { padding: 0 0 0 18px; color: var(--tcs-fg); line-height: 1.75; white-space: pre-wrap; }
.tcs-reflection-idea time { display: inline; margin-right: 10px; }
@container (max-width: 490px) {
  .tcs-reflection-foot { gap: 4px; }
  .tcs-rf-side-line, .tcs-rf-actions, .tcs-reflection-trace-acts { gap: 10px; }
  .tcs-reflection .tcs-reflection-editor { font-size: 16px; }
  .tcs-reflection .tcs-rf-save-btn { padding-inline: 9px; }
  .tcs-rf-side-line[data-rf-question] span { white-space: normal; line-height: 1.4; }
  .tcs-rf-notes { grid-template-rows: 36px 52px; }
}
@media (max-height: 560px) {
  .tcs-reflection { padding-top: 8px; }
  .tcs-reflection .tcs-reflection-editor { height: 132px; }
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
    <time data-rf-date ${port.onDateChange ? "hidden" : ""}></time>
    <form data-rf-note>
      <textarea class="tcs-reflection-editor" id="tcs-reflection-editor" name="note" aria-label="晚间手记"
        aria-describedby="tcs-rf-receipt" placeholder="留一句给自己。"></textarea>
      <div class="tcs-rf-notes">
        <div data-rf-companion class="tcs-rf-side-line" hidden>
          <span></span>${inlineBtn("看原处", "data-rf-source hidden")}${inlineBtn("放下对照", "data-rf-clear")}
        </div>
        <div data-rf-question class="tcs-rf-side-line" hidden>
          <span></span>${inlineBtn("换一句", "data-rf-next")}
        </div>
      </div>
      <div class="tcs-reflection-foot">
        <div class="tcs-rf-actions">
          ${inlineBtn("看看今天", 'data-rf-reveal aria-controls="tcs-rf-traces" aria-expanded="false"')}
          ${inlineBtn("给一句轻提问", 'data-rf-ask aria-expanded="false"')}
        </div>
        <button type="submit" class="tcs-rf-save-btn" disabled>存进日记</button>
      </div>
      <p class="tcs-rf-receipt" id="tcs-rf-receipt" data-rf-receipt role="status"></p>
    </form>
    <aside id="tcs-rf-traces" class="tcs-reflection-traces" aria-label="只读对照" hidden>
      <div data-rf-traces></div>
      <div data-rf-project-status class="tcs-rf-status" role="status"></div>
      <section class="tcs-reflection-ideas">
        ${inlineBtn("另看想法", 'data-rf-show-ideas aria-expanded="false"')}
        <div data-rf-ideas hidden></div>
      </section>
    </aside>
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
  const ideas = get("[data-rf-ideas]");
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
  const ideaDrafts = new Map<string, string>();
  const pendingIdeas = new Map<string, { id: string; text: string }>();
  const savingIdeas = new Set<string>();

  const bound = () => !!owner && owner.graphId === live?.graphId;
  const readable = () => bound() && !!owner?.graphId && validDate(owner.date);
  const say = (text: string, state = "") => { receipt.textContent = text; receipt.dataset.state = state; };
  const frozen = () => owner ? dateLabel(owner.date) : "";
  const labelButtons = () => {
    const shifted = owner && owner.date !== live?.date;
    toggle.textContent = !aside.hidden ? "收起对照" : shifted ? "看看那天" : "看看今天";
    toggle.disabled = !bound();
    ask.toggleAttribute("disabled", !bound());
    const waiting = queued && queued.id === draft?.id;
    save.textContent = sending ? "正在写入" : waiting ? "等待写入" :
      receipt.dataset.state === "unsent" ? (shifted ? `重试写入 ${frozen()}` : "重试写入")
        : shifted ? `存进 ${frozen()} 日记` : "存进今天日记";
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
    resetAside();
    say(`已存进 ${dateLabel(note.date)} 日记`, "saved");
  };
  const resetAside = () => {
    aside.hidden = true;
    toggle.setAttribute("aria-expanded", "false");
    get("[data-rf-show-ideas]").setAttribute("aria-expanded", "false");
    ideas.hidden = true;
    projectGeneration++;
    traceLimit = FIRST_TRACES;
    projectRecords = [];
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
  };
  const allTraces = () => [...projectRecords, ...(visible?.traces ?? [])];
  const updateFollow = () => {
    const item = allTraces().find((trace) => trace.id === followed);
    for (const row of Array.from(tracesEl.querySelectorAll<HTMLElement>("[data-rf-trace]"))) {
      row.classList.toggle("is-follow", row.dataset.rfTrace === item?.id);
    }
    companion.hidden = !item;
    const source = get("[data-rf-source]");
    source.hidden = !(item?.workRef && port.onOpen);
    if (item?.workRef) source.dataset.rfOpen = item.id;
    else source.removeAttribute("data-rf-open");
    const span = companion.querySelector("span")!;
    span.textContent = item ? `对照 · ${item.summary}` : "";
    span.title = item?.summary ?? "";
  };

  const renderTrace = (item: ReflectionTrace) => {
    const id = esc(item.id);
    const source = (item.at !== undefined && Number.isFinite(item.at) ? clock.format(item.at) + " · " : "") + item.label;
    const link = item.workRef && port.onOpen
      ? inlineBtn(source, `data-rf-open="${id}" aria-label="看原处：${esc(source)}" title="看原处"`)
      : esc(source);
    const expand = item.summary !== item.original ? inlineBtn("原文", `data-rf-toggle-original="${id}"`) : "";
    return `<li class="tcs-reflection-trace" data-rf-trace="${id}">
      <div class="tcs-reflection-meta">
        <span class="tcs-rf-provenance">${link}</span>
        <div class="tcs-reflection-trace-acts">${expand}${inlineBtn("顺着写", `data-rf-follow="${id}"`)}</div>
      </div>
      <div>${esc(item.summary)}</div>
      <div class="tcs-reflection-original" data-rf-original="${id}" ${openOriginals.has(item.id) ? "" : "hidden"}>${esc(item.original)}</div>
    </li>`;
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
    const sig = JSON.stringify([shown, remaining, visible?.journalAvailable]);
    if (lastTraceSig === sig) return;
    lastTraceSig = sig;
    tracesEl.innerHTML = `
      ${shown.length ? `<ul>${shown.map(renderTrace).join("")}</ul>` : ""}
      ${remaining ? inlineBtn(`再看 ${Math.min(MORE_TRACES, remaining)} 条`, "data-rf-more") : ""}
      ${!visible?.journalAvailable ? '<p class="tcs-rf-empty">这天的日记暂时读不到。</p>' : !top.length ? '<p class="tcs-rf-empty">这天还没有留下脚印。</p>' : ""}
    `;
    updateFollow();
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
      projects.textContent = "";
      renderTraces();
    } catch {
      if (generation !== projectGeneration || aside.hidden || !bound()) return;
      projects.innerHTML = `项目随记暂时读不到。${inlineBtn("再试一次", "data-rf-project-retry")}`;
    }
  };

  const ideaForm = (id: string) => `<form class="tcs-line-form" data-rf-idea="${esc(id)}">
    <input class="tcs-line-input" name="idea" aria-label="${id ? "补充想法" : "新想法"}" maxlength="600"
      placeholder="${id ? "再补一句" : "另记一条想法"}" value="${esc(ideaDrafts.get(id) ?? "")}" />
    <button type="submit" class="tcs-rf-inline-btn">${id ? "补充" : "记下"}</button></form>`;
  const renderIdeas = () => {
    if (ideas.hidden || aside.hidden || !bound()) return;
    const sig = JSON.stringify(visible?.ideas ?? []);
    if (lastIdeaSig === sig) return;
    lastIdeaSig = sig;
    const history = (visible?.ideas ?? []).map((idea) => `
      <section class="tcs-reflection-idea"><h4>${esc(idea.title)}</h4>
        <ol>${idea.entries.map((entry) =>
          `<li><time datetime="${esc(entry.date)}">${esc(entry.date.slice(5))}</time>${esc(entry.text)}</li>`,
        ).join("")}</ol>${ideaForm(idea.id)}
      </section>`).join("");
    ideas.innerHTML = `<p>单独记下，不写进日记。</p>${history}${ideaForm("")}`;
  };

  const update = (next: ReflectionSnapshot, entering = false) => {
    live = next;
    if (composing) return;
    const fresh = !owner || (entering && !sending);
    if (fresh) {
      resetAside();
      visible = undefined;
      ideaDrafts.clear();
      pendingIdeas.clear();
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
    renderTraces();
    renderIdeas();
  };

  const sendNote = async () => {
    if (!owner || !owner.graphId || !readable() || sending || composing || input.readOnly) return;
    const text = input.value;
    if (!text.trim() || text.length > 32_000) return;
    remember();
    if (!draft || (queued && draft.id === queued.id)) return;
    const paper = owner;
    const note = draft;
    if (!note.id) note.id = crypto.randomUUID();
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

  const submitIdea = async (form: HTMLFormElement) => {
    const id = form.dataset.rfIdea;
    const field = form.querySelector<HTMLInputElement>("input");
    if (id === undefined || !field?.value.trim() || savingIdeas.has(id) || !bound() || ideas.hidden || aside.hidden) return;
    const text = field.value;
    const prior = pendingIdeas.get(id);
    const entryId = prior?.text === text ? prior.id : crypto.randomUUID();
    const paper = owner;
    pendingIdeas.set(id, { id: entryId, text });
    ideaDrafts.set(id, text);
    savingIdeas.add(id);
    try {
      const ok = await port.dispatch({ type: "append-idea-note", ...(id ? { ideaId: id } : {}), entryId, text });
      if (!ok || paper !== owner || !bound()) return;
      pendingIdeas.delete(id);
      if (ideaDrafts.get(id) === text) {
        ideaDrafts.delete(id);
        const current = Array.from(ideas.querySelectorAll<HTMLFormElement>("form")).find((f) => f.dataset.rfIdea === id);
        const newField = current?.querySelector<HTMLInputElement>("input");
        if (newField?.value === text) newField.value = "";
      }
    } catch {
      if (paper === owner && bound()) projects.textContent = "想法未保存，可以再试。";
    } finally {
      savingIdeas.delete(id);
    }
  };

  element.addEventListener("compositionstart", () => { composing = true; labelButtons(); });
  element.addEventListener("compositionend", (event) => {
    if (event.target === input) remember();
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
      const id = field.form?.dataset.rfIdea;
      if (id !== undefined) ideaDrafts.set(id, field.value);
    }
  });
  element.addEventListener("click", (event) => {
    if (composing || !bound()) return;
    const button = (event.target as Element | null)?.closest("button");
    if (!button) return;
    const { rfFollow, rfToggleOriginal, rfOpen } = button.dataset;
    if (button === toggle) {
      aside.hidden = !aside.hidden;
      toggle.setAttribute("aria-expanded", String(!aside.hidden));
      labelButtons();
      if (!aside.hidden) {
        renderTraces();
        renderIdeas();
        void readProjects();
      } else {
        projectGeneration++;
        traceLimit = FIRST_TRACES;
      }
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
    } else if (button.hasAttribute("data-rf-show-ideas")) {
      ideas.hidden = !ideas.hidden;
      button.setAttribute("aria-expanded", String(!ideas.hidden));
      renderIdeas();
    } else if (rfFollow) {
      followed = rfFollow;
      updateFollow();
      aside.hidden = true;
      toggle.setAttribute("aria-expanded", "false");
      projectGeneration++;
      labelButtons();
      input.focus();
    } else if (rfToggleOriginal) {
      const box = button.closest("li")?.querySelector<HTMLElement>("[data-rf-original]");
      if (box) {
        box.hidden = !box.hidden;
        if (box.hidden) openOriginals.delete(rfToggleOriginal);
        else openOriginals.add(rfToggleOriginal);
      }
    } else if (button.hasAttribute("data-rf-clear")) {
      followed = undefined;
      updateFollow();
    } else if (rfOpen) {
      const item = allTraces().find((row) => row.id === rfOpen);
      if (item?.workRef && port.onOpen) {
        void Promise.resolve(port.onOpen({ workRef: item.workRef, title: item.summary })).catch(() => {
          if (bound()) projects.textContent = "找不到原记录，手记还在这里。";
        });
      }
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
    if (event.key !== "Enter" || event.isComposing || event.keyCode === 229 || composing || field.form?.dataset.rfIdea === undefined) return;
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
  return { element, update };
}
